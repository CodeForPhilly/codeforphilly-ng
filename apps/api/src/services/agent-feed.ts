/**
 * The application event feed for agents — specs/api/agent-applications.md →
 * GET /api/agent/events.
 *
 * A view, not a stored log: events are derived from the membership records'
 * `application` timestamps on every read.
 *
 * | type                   | at           |
 * | ---------------------- | ------------ |
 * | application.visible    | notifiedAt   |
 * | application.reminder   | remindedAt   |
 * | application.accepted   | decidedAt    |
 * | application.closed     | closedAt     |
 *
 * Hidden records never appear: an application whose hold has not ended (or
 * that was closed before admins could see it), and every event of a
 * deactivated or missing applicant or a deleted project. No email address
 * is in any event; an admin's Slack user id is there only when they have a
 * verified link in the workspace the site serves.
 *
 * Ordered by `(at, record id, type)`. The cursor is that triple, base64url
 * JSON, so it survives restarts. An event appears once it is
 * {@link FEED_SETTLE_MS} old, so a write whose timestamp was taken just
 * before it committed cannot land behind a cursor already handed out.
 */
import type { Person, ProjectMembership } from '@cfp/shared/schemas';

import { ApiValidationError } from '../lib/errors.js';
import { personBySlug, projectBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import { adminPeople } from './memberships.js';
import { applicantFacts } from './project-application.js';
import { FEED_ATTEMPTS_PER_REQUEST, type AutoLinkBudget, type SlackAutoLinkService } from './slack-auto-link.js';

const DAY = 24 * 60 * 60 * 1000;
export const FEED_DEFAULT_WINDOW_MS = 7 * DAY;
export const FEED_SETTLE_MS = 60 * 1000;
export const FEED_DEFAULT_LIMIT = 100;
export const FEED_MAX_LIMIT = 200;

export const FEED_EVENT_TYPES = [
  'application.visible',
  'application.reminder',
  'application.accepted',
  'application.closed',
] as const;
export type FeedEventType = (typeof FEED_EVENT_TYPES)[number];

interface Position {
  readonly at: number;
  readonly id: string;
  /** Index into FEED_EVENT_TYPES; -1 sorts before every event at (at, id). */
  readonly t: number;
}

export function encodeCursor(p: Position): string {
  return Buffer.from(JSON.stringify([p.at, p.id, p.t]), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): Position {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(v) &&
      v.length === 3 &&
      Number.isFinite(v[0]) &&
      typeof v[1] === 'string' &&
      Number.isInteger(v[2]) &&
      v[2] >= -1 &&
      v[2] < FEED_EVENT_TYPES.length
    ) {
      return { at: v[0] as number, id: v[1], t: v[2] as number };
    }
  } catch {
    // fall through
  }
  throw new ApiValidationError('after is not a cursor from this feed', { after: 'invalid' });
}

function compare(a: Position, b: Position): number {
  if (a.at !== b.at) return a.at - b.at;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.t - b.t;
}

interface PersonRef {
  readonly slug: string;
  readonly fullName: string;
}

export interface FeedEvent {
  readonly cursor: string;
  readonly type: FeedEventType;
  readonly at: string;
  readonly project: { readonly slug: string; readonly title: string; readonly chatChannel: string | null };
  readonly applicant: PersonRef & {
    readonly accountCreatedAt: string;
    readonly hasGitHubLink: boolean;
    readonly memberOf: Array<{ slug: string; title: string }>;
  };
  readonly application: {
    readonly status: 'open' | 'accepted' | 'closed';
    readonly roles: Array<{ id: string; title: string }>;
    readonly offer: string | null;
    readonly submittedAt: string;
    readonly decidedBy: PersonRef | null;
    readonly decidedVia: 'site' | 'agent' | null;
    readonly closedBy: 'admin' | 'applicant' | 'site' | null;
  };
  readonly admins: Array<PersonRef & { readonly slackUserId: string | null }>;
}

/** The raw events one record yields, before visibility and window filters. */
function eventsOf(m: ProjectMembership): Array<Position & { type: FeedEventType }> {
  const app = m.application;
  if (!app) return [];
  const out: Array<Position & { type: FeedEventType }> = [];
  const push = (type: FeedEventType, iso: string | null | undefined) => {
    if (!iso) return;
    const at = Date.parse(iso);
    if (Number.isFinite(at)) out.push({ at, id: m.id, t: FEED_EVENT_TYPES.indexOf(type), type });
  };
  const visibleAt = Date.parse(app.visibleAt);
  push('application.visible', app.notifiedAt);
  push('application.reminder', app.remindedAt);
  if (app.status === 'accepted') push('application.accepted', app.decidedAt);
  // Closed before admins could see it (the applicant withdrew during the hold): never shown.
  if (app.status === 'closed' && app.closedAt && Date.parse(app.closedAt) >= visibleAt) {
    push('application.closed', app.closedAt);
  }
  return out;
}

export class AgentFeedService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  readonly #teamId: string | undefined;
  readonly #autoLink: SlackAutoLinkService | undefined;

  constructor(
    state: InMemoryState,
    privateStore: PrivateStore,
    opts: { teamId?: string | undefined; autoLink?: SlackAutoLinkService },
  ) {
    this.#state = state;
    this.#privateStore = privateStore;
    this.#teamId = opts.teamId;
    this.#autoLink = opts.autoLink;
  }

  async events(
    query: { after?: string | undefined; limit?: number | undefined },
    now: Date = new Date(),
  ): Promise<{ data: FeedEvent[]; next: string }> {
    const limit = query.limit ?? FEED_DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > FEED_MAX_LIMIT) {
      throw new ApiValidationError(`limit is 1–${FEED_MAX_LIMIT}`, { limit: 'out_of_range' });
    }
    const after: Position | null = query.after ? decodeCursor(query.after) : null;
    const t = now.getTime();
    const horizon = t - FEED_SETTLE_MS;
    const floor = t - FEED_DEFAULT_WINDOW_MS;

    const s = this.#state;
    const raw: Array<Position & { type: FeedEventType; m: ProjectMembership }> = [];
    for (const m of s.projectMemberships.values()) {
      const app = m.application;
      // Held (hold not over) → nothing, whatever else is on the record.
      if (!app || Date.parse(app.visibleAt) > t) continue;
      const applicant = personBySlug(s, m.personSlug);
      if (!applicant || applicant.deletedAt) continue;
      const project = projectBySlug(s, m.projectSlug);
      if (!project || project.deletedAt) continue;
      for (const e of eventsOf(m)) {
        if (e.at > horizon) continue;
        if (after ? compare(e, after) <= 0 : e.at < floor) continue;
        raw.push({ ...e, m });
      }
    }
    raw.sort(compare);
    const page = raw.slice(0, limit);

    // Up to a few automatic links or re-checks per request; never a fan-out.
    const budget: AutoLinkBudget = { left: FEED_ATTEMPTS_PER_REQUEST };
    const admins = new Map<string, FeedEvent['admins']>();
    const data: FeedEvent[] = [];
    for (const e of page) {
      let list = admins.get(e.m.projectSlug);
      if (!list) {
        list = await this.#admins(e.m.projectSlug, budget, now);
        admins.set(e.m.projectSlug, list);
      }
      data.push(this.#serialize(e, e.type, e.m, list));
    }
    const last = page[page.length - 1];
    const next = last
      ? encodeCursor(last)
      : (query.after ?? encodeCursor({ at: Math.max(horizon, floor), id: '', t: -1 }));
    return { data, next };
  }

  #serialize(pos: Position, type: FeedEventType, m: ProjectMembership, admins: FeedEvent['admins']): FeedEvent {
    const s = this.#state;
    const project = projectBySlug(s, m.projectSlug)!;
    const applicant = personBySlug(s, m.personSlug)!;
    const app = m.application!;
    const facts = applicantFacts(s, applicant, project.slug);
    const decider = app.decidedById ? s.people.get(app.decidedById) : undefined;
    return {
      cursor: encodeCursor(pos),
      type,
      at: new Date(pos.at).toISOString(),
      project: { slug: project.slug, title: project.title, chatChannel: project.chatChannel ?? null },
      applicant: {
        slug: applicant.slug,
        fullName: applicant.fullName,
        accountCreatedAt: facts.accountCreatedAt,
        hasGitHubLink: facts.hasGitHubLink,
        memberOf: facts.memberOf,
      },
      application: {
        status: app.status,
        roles: app.roleIds.map((id) => ({ id, title: s.helpWantedRoles.get(id)?.title ?? 'Removed need' })),
        offer: app.offer ?? null,
        submittedAt: app.submittedAt,
        decidedBy: decider && !decider.deletedAt ? ref(decider) : null,
        decidedVia: app.decidedVia ?? null,
        closedBy: app.closedBy ?? null,
      },
      admins,
    };
  }

  /** The project's active admins, each with a Slack user id only when verified-linked in this workspace. */
  async #admins(projectSlug: string, budget: AutoLinkBudget, now: Date): Promise<FeedEvent['admins']> {
    const out: Array<PersonRef & { slackUserId: string | null }> = [];
    for (const person of adminPeople(this.#state, projectSlug)) {
      if (person.deletedAt) continue;
      if (this.#autoLink) {
        out.push({ ...ref(person), slackUserId: await this.#autoLink.slackIdForFeed(person, budget, now) });
        continue;
      }
      const slack = (await this.#privateStore.getProfile(person.id))?.slack;
      const linked = slack && this.#teamId !== undefined && slack.teamId === this.#teamId;
      out.push({ ...ref(person), slackUserId: linked ? slack.userId : null });
    }
    return out;
  }
}

function ref(p: Person): PersonRef {
  return { slug: p.slug, fullName: p.fullName };
}
