/**
 * Project applications — the apply / accept / close transitions of
 * specs/behaviors/project-membership.md, made through
 * specs/api/projects-applications.md. An application is the `application`
 * table on the person's membership record; applying moves the record to
 * `state = applicant`.
 *
 * Commit bodies never quote the offer or a closing note. A closing note is
 * returned to the caller for the email and never stored.
 */
import { uuidv7 } from 'uuidv7';
import {
  APPLICATION_OFFER_MAX,
  ProjectMembershipSchema,
  type ApplicationStatus,
  type Person,
  type Project,
  type ProjectApplication,
  type ProjectMembership,
} from '@cfp/shared/schemas';

import { requireAuth } from '../auth/require.js';
import type { SessionContext } from '../auth/middleware.js';
import { ApiNotFoundError, ApiValidationError, ConflictError, RateLimitedError } from '../lib/errors.js';
import { personBySlug, projectBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import { StateApply } from '../store/state-apply.js';
import type { DualStoreTx } from '../store/store.js';
import { hasActiveAdmin, membershipOf, membershipsOfPerson, membershipsOfProject } from './memberships.js';
import { asFollower, checkRole, refuseAgent } from './project-membership.write.js';
import { filledWith } from './help-wanted.write.js';
import { serializePersonAvatar, type PersonAvatar } from './serializers/common.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** New-account hold (project-membership.md → New-account hold). */
export const NEW_ACCOUNT_HOLD_MS = DAY;
/** After an admin closes an application (project-membership.md → Re-apply limits). */
export const REAPPLY_WAIT_MS = 30 * DAY;
export const MAX_OPEN_APPLICATIONS = 3;
export const MAX_APPLICATIONS_PER_DAY = 5;
export const NOTE_MAX = 1000;

const iso = (d: Date): string => d.toISOString();

/** When an admin-closed application's re-apply wait ends, if it is still running. */
export function reapplyAfter(m: ProjectMembership | undefined, now: Date): string | null {
  const app = m?.application;
  if (!app || app.status !== 'closed' || app.closedBy !== 'admin' || !app.closedAt) return null;
  const until = new Date(Date.parse(app.closedAt) + REAPPLY_WAIT_MS);
  return until > now ? iso(until) : null;
}

/** The application is visible to admins: the hold is over. */
export function isVisible(app: ProjectApplication, now: Date): boolean {
  return Date.parse(app.visibleAt) <= now.getTime();
}

/** Applications (in any status) whose applicant is not deactivated and whose hold is over. */
export function visibleApplications(state: InMemoryState, projectSlug: string, now: Date): ProjectMembership[] {
  return membershipsOfProject(state, projectSlug).filter((m) => {
    if (!m.application || !isVisible(m.application, now)) return false;
    const person = personBySlug(state, m.personSlug);
    return person !== undefined && !person.deletedAt;
  });
}

/** `counts.openApplications` for admins and staff. */
export function openApplicationCount(state: InMemoryState, projectSlug: string, now: Date): number {
  return visibleApplications(state, projectSlug, now).filter((m) => m.state === 'applicant').length;
}

export interface ApplicationRoleRef {
  readonly id: string;
  readonly title: string;
  readonly status: string;
}

/** specs/api/projects-applications.md → Application shape. */
export interface ApplicationResponse {
  readonly status: ApplicationStatus;
  readonly roles: ApplicationRoleRef[];
  readonly offer: string | null;
  readonly submittedAt: string;
  readonly visibleAt: string;
  readonly decidedBy?: PersonAvatar | null;
  readonly decidedAt: string | null;
  readonly decidedVia: 'site' | 'agent' | null;
  readonly closedBy: 'admin' | 'applicant' | 'site' | null;
  readonly closedAt: string | null;
}

export function serializeApplication(
  state: InMemoryState,
  app: ProjectApplication,
  opts: { withDecidedBy: boolean },
): ApplicationResponse {
  const roles = app.roleIds.map((id) => {
    const role = state.helpWantedRoles.get(id);
    // A role deleted since keeps its id on the application; show it as closed.
    return { id, title: role?.title ?? 'Removed need', status: role?.status ?? 'closed' };
  });
  const decider = app.decidedById ? state.people.get(app.decidedById) : undefined;
  return {
    status: app.status,
    roles,
    offer: app.offer ?? null,
    submittedAt: app.submittedAt,
    visibleAt: app.visibleAt,
    ...(opts.withDecidedBy ? { decidedBy: decider ? serializePersonAvatar(decider) : null } : {}),
    decidedAt: app.decidedAt ?? null,
    decidedVia: app.decidedVia ?? null,
    closedBy: app.closedBy ?? null,
    closedAt: app.closedAt ?? null,
  };
}

export interface ApplicationListItem {
  readonly person: PersonAvatar;
  readonly applicant: {
    readonly accountCreatedAt: string;
    readonly hasGitHubLink: boolean;
    readonly memberOf: Array<{ slug: string; title: string }>;
  };
  readonly state: ProjectMembership['state'];
  readonly application: ApplicationResponse;
}

/** Facts about an applicant, from public records only: never scores, votes or private fields. */
export function applicantFacts(state: InMemoryState, person: Person, exceptProject: string): ApplicationListItem['applicant'] {
  const memberOf = membershipsOfPerson(state, person.slug)
    .filter((m) => m.state === 'member' && m.projectSlug !== exceptProject)
    .map((m) => projectBySlug(state, m.projectSlug))
    .filter((p): p is Project => p !== undefined && !p.deletedAt)
    .map((p) => ({ slug: p.slug, title: p.title }));
  return {
    accountCreatedAt: person.createdAt,
    hasGitHubLink: typeof person.githubUserId === 'number',
    memberOf,
  };
}

export interface ApplyInput {
  readonly roleIds?: string[];
  readonly offer?: string | null;
}

/**
 * How a decision was made: on the site by the session's person, or by an
 * agent on that person's behalf (`decidedVia = agent`, `agentGrantId`) —
 * specs/api/agent-applications.md. The session is always the deciding
 * admin; the agent is the commit author, set by the caller.
 */
export interface DecisionVia {
  readonly agentGrantId: string;
}

function viaFields(via: DecisionVia | undefined): { decidedVia: 'site' | 'agent'; agentGrantId?: string } {
  return via ? { decidedVia: 'agent', agentGrantId: via.agentGrantId } : { decidedVia: 'site' };
}

export interface DecideResult {
  readonly membership: ProjectMembership;
  readonly stateApply: StateApply;
  readonly project: Project;
  readonly applicant: Person;
}

export class ProjectApplicationService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  /** personSlug → recent submissions; with the records, the 5-per-24h limit. */
  readonly #submissions = new Map<string, Array<{ project: string; at: number }>>();

  constructor(state: InMemoryState, privateStore: PrivateStore) {
    this.#state = state;
    this.#privateStore = privateStore;
  }

  // ---------------------------------------------------------------------------
  // apply / close my application
  // ---------------------------------------------------------------------------

  /**
   * Every check apply makes, before the write lock: who may apply, the
   * project's active admin, the re-apply wait, the needs and offer, and the
   * site-wide limits. Returns the cleaned input.
   */
  async checkApply(
    projectSlug: string,
    input: ApplyInput,
    session: SessionContext,
    now: Date,
  ): Promise<{ project: Project; person: Person; roleIds: string[]; offer: string | null }> {
    requireAuth('user', { session });
    const project = this.#projectOrThrow(projectSlug);
    const person = session.person!;
    refuseAgent(this.#state, person);

    const existing = membershipOf(this.#state, project.slug, person.slug);
    if (existing?.state === 'member') throw new ConflictError('You are already a member of this project', 'already_member');
    if (existing?.state === 'applicant') {
      throw new ConflictError('You already have an open application here', 'application_open');
    }
    if (!(await hasActiveAdmin(this.#state, this.#privateStore, project.slug))) {
      throw new ConflictError("This project doesn't have an active admin right now", 'no_active_admin');
    }
    const wait = reapplyAfter(existing, now);
    if (wait) {
      throw new ConflictError('You can apply to this project again later', 'reapply_too_soon', { reapplyAfter: wait });
    }

    const roleIds = [...new Set(input.roleIds ?? [])];
    for (const id of roleIds) {
      const role = this.#state.helpWantedRoles.get(id);
      if (!role || role.projectSlug !== project.slug || role.status !== 'open') {
        throw new ApiValidationError('Each selected need must be an open need of this project', { roleIds: 'invalid' });
      }
    }
    const offer = typeof input.offer === 'string' && input.offer.trim() !== '' ? input.offer : null;
    if (offer !== null && offer.length > APPLICATION_OFFER_MAX) {
      throw new ApiValidationError(`offer is at most ${APPLICATION_OFFER_MAX} characters`, { offer: 'too_long' });
    }
    if (roleIds.length === 0 && offer === null) {
      throw new ApiValidationError('Pick a need or tell the admins what you would like to help with', { offer: 'required' });
    }

    const open = membershipsOfPerson(this.#state, person.slug).filter((m) => m.state === 'applicant').length;
    if (open >= MAX_OPEN_APPLICATIONS) throw new RateLimitedError(DAY / 1000);
    const recent = this.#recentSubmissions(person.slug, now.getTime());
    if (recent.length >= MAX_APPLICATIONS_PER_DAY) {
      const frees = recent[recent.length - MAX_APPLICATIONS_PER_DAY]! + DAY;
      throw new RateLimitedError(Math.max(1, Math.ceil((frees - now.getTime()) / 1000)));
    }

    return { project, person, roleIds, offer };
  }

  /** apply — none or follower → applicant. Call {@link checkApply} first, under the same request. */
  async apply(
    tx: DualStoreTx,
    projectSlug: string,
    input: ApplyInput,
    session: SessionContext,
    now: Date = new Date(),
  ): Promise<{ membership: ProjectMembership; stateApply: StateApply; project: Project; notifyNow: boolean }> {
    const { project, person, roleIds, offer } = await this.checkApply(projectSlug, input, session, now);
    const existing = membershipOf(this.#state, project.slug, person.slug);

    const holdEnds = Date.parse(person.createdAt) + NEW_ACCOUNT_HOLD_MS;
    const visibleAt = new Date(Math.max(now.getTime(), holdEnds));
    const notifyNow = visibleAt.getTime() <= now.getTime();
    const at = iso(now);

    const membership = ProjectMembershipSchema.parse({
      id: existing?.id ?? uuidv7(),
      projectSlug: project.slug,
      personSlug: person.slug,
      state: 'applicant',
      isAdmin: false,
      muted: existing?.muted ?? false,
      followedAt: existing?.followedAt ?? at,
      // One application per record: this one replaces any earlier, decided one.
      application: {
        status: 'open',
        roleIds,
        offer,
        submittedAt: at,
        visibleAt: iso(visibleAt),
        notifiedAt: notifyNow ? at : null,
      },
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    });
    await tx.public['project-memberships'].upsert(membership);
    return { membership, stateApply: new StateApply().upsertMembership(membership), project, notifyNow };
  }

  /** Record a submission for the per-day limit, once its commit has landed. */
  noteSubmission(personSlug: string, projectSlug: string, at: Date): void {
    const list = this.#submissions.get(personSlug) ?? [];
    list.push({ project: projectSlug, at: at.getTime() });
    this.#submissions.set(personSlug, list);
  }

  /** Submission times in the last 24 hours: the in-process log and the records, deduplicated. */
  #recentSubmissions(personSlug: string, now: number): number[] {
    const seen = new Set<string>();
    const times: number[] = [];
    const add = (project: string, at: number) => {
      const key = `${project}@${at}`;
      if (now - at >= DAY || seen.has(key)) return;
      seen.add(key);
      times.push(at);
    };
    for (const s of this.#submissions.get(personSlug) ?? []) add(s.project, s.at);
    for (const m of membershipsOfPerson(this.#state, personSlug)) {
      if (m.application) add(m.projectSlug, Date.parse(m.application.submittedAt));
    }
    this.#submissions.set(
      personSlug,
      (this.#submissions.get(personSlug) ?? []).filter((s) => now - s.at < DAY),
    );
    return times.sort((a, b) => a - b);
  }

  /** close by the applicant — applicant → follower, `closedBy = applicant`. */
  async closeMine(
    tx: DualStoreTx,
    projectSlug: string,
    session: SessionContext,
    now: Date = new Date(),
  ): Promise<{ membership: ProjectMembership; stateApply: StateApply }> {
    requireAuth('user', { session });
    const project = this.#projectOrThrow(projectSlug);
    const existing = membershipOf(this.#state, project.slug, session.person!.slug);
    if (existing?.state !== 'applicant' || existing.application?.status !== 'open') {
      throw new ApiNotFoundError('You have no open application here');
    }
    const membership = this.#closed(existing, 'applicant', now, null);
    await tx.public['project-memberships'].upsert(membership);
    return { membership, stateApply: new StateApply().upsertMembership(membership) };
  }

  // ---------------------------------------------------------------------------
  // admin side
  // ---------------------------------------------------------------------------

  list(
    projectSlug: string,
    opts: { status?: string; page?: number; perPage?: number },
    session: SessionContext,
    now: Date = new Date(),
  ): { items: ApplicationListItem[]; totalItems: number; counts: Record<ApplicationStatus, number> } {
    const project = this.#projectOrThrow(projectSlug);
    requireAuth('project-admin | staff', { session, project, memberships: membershipsOfProject(this.#state, project.slug) });
    const status = opts.status ?? 'open';
    if (!['open', 'accepted', 'closed', 'all'].includes(status)) {
      throw new ApiValidationError('status must be open, accepted, closed or all', { status: 'invalid' });
    }

    const visible = visibleApplications(this.#state, project.slug, now);
    const counts: Record<ApplicationStatus, number> = { open: 0, accepted: 0, closed: 0 };
    for (const m of visible) counts[m.application!.status] += 1;

    const chosen = visible
      .filter((m) => status === 'all' || m.application!.status === status)
      .sort((a, b) => b.application!.submittedAt.localeCompare(a.application!.submittedAt));
    const page = Math.max(1, opts.page ?? 1);
    const perPage = Math.min(100, Math.max(1, opts.perPage ?? 20));
    const items = chosen.slice((page - 1) * perPage, page * perPage).map((m) => {
      const person = personBySlug(this.#state, m.personSlug)!;
      return {
        person: serializePersonAvatar(person)!,
        applicant: applicantFacts(this.#state, person, project.slug),
        state: m.state,
        application: serializeApplication(this.#state, m.application!, { withDecidedBy: true }),
      };
    });
    return { items, totalItems: chosen.length, counts };
  }

  /** accept — applicant → member (`via = application`). */
  async accept(
    tx: DualStoreTx,
    projectSlug: string,
    personSlug: string,
    input: { role?: string | null; isAdmin?: boolean; fillRoleIds?: string[] },
    session: SessionContext,
    now: Date = new Date(),
    via?: DecisionVia,
  ): Promise<DecideResult> {
    const { project, applicant, existing } = this.#openApplicationOrThrow(projectSlug, personSlug, session, now);
    checkRole(input.role);
    if (input.isAdmin === true) refuseAgent(this.#state, applicant);
    const app = existing.application!;
    // "Mark filled": a subset of the needs this application picked that are still open.
    const toFill = [...new Set(input.fillRoleIds ?? [])].map((id) => {
      const role = this.#state.helpWantedRoles.get(id);
      if (!role || !app.roleIds.includes(id) || role.projectSlug !== project.slug || role.status !== 'open') {
        throw new ApiValidationError('fillRoleIds must be open needs this application picked', { fillRoleIds: 'invalid' });
      }
      return role;
    });
    const firstNeed = app.roleIds.length > 0 ? this.#state.helpWantedRoles.get(app.roleIds[0]!) : undefined;
    const role = input.role === undefined ? (firstNeed?.title ?? null) : input.role;
    const at = iso(now);

    const membership = ProjectMembershipSchema.parse({
      ...existing,
      state: 'member',
      isAdmin: input.isAdmin === true,
      role: role === null ? null : role.slice(0, 80),
      via: 'application',
      joinedAt: at,
      application: { ...app, status: 'accepted', decidedById: session.person!.id, decidedAt: at, ...viaFields(via) },
      updatedAt: at,
    });
    await tx.public['project-memberships'].upsert(membership);
    const stateApply = new StateApply().upsertMembership(membership);
    // The fills ride in the same commit as the accept.
    for (const role of filledWith(toFill, applicant.id, at)) {
      await tx.public['help-wanted-roles'].upsert(role);
      stateApply.upsertHelpWantedRole(role);
    }
    return { membership, stateApply, project, applicant };
  }

  /** close by an admin ("Close application") — applicant → follower, `closedBy = admin`. */
  async close(
    tx: DualStoreTx,
    projectSlug: string,
    personSlug: string,
    input: { note?: string | null },
    session: SessionContext,
    now: Date = new Date(),
    via?: DecisionVia,
  ): Promise<DecideResult & { note: string | null }> {
    const { project, applicant, existing } = this.#openApplicationOrThrow(projectSlug, personSlug, session, now);
    const note = typeof input.note === 'string' && input.note.trim() !== '' ? input.note : null;
    if (note !== null && note.length > NOTE_MAX) {
      throw new ApiValidationError(`note is at most ${NOTE_MAX} characters`, { note: 'too_long' });
    }
    const membership = this.#closed(existing, 'admin', now, session.person!.id, via);
    await tx.public['project-memberships'].upsert(membership);
    return { membership, stateApply: new StateApply().upsertMembership(membership), project, applicant, note };
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  /** The record closed: back to follower, the application kept as history. */
  #closed(
    m: ProjectMembership,
    closedBy: 'admin' | 'applicant' | 'site',
    now: Date,
    decidedById: string | null,
    via?: DecisionVia,
  ): ProjectMembership {
    const at = iso(now);
    return asFollower(m, at, {
      application: {
        ...m.application!,
        status: 'closed',
        closedBy,
        closedAt: at,
        ...(decidedById ? { decidedById, decidedAt: at, ...viaFields(via) } : {}),
      },
    });
  }

  /** Close for age by the site sweep. */
  closedForAge(m: ProjectMembership, now: Date): ProjectMembership {
    return this.#closed(m, 'site', now, null);
  }

  #openApplicationOrThrow(
    projectSlug: string,
    personSlug: string,
    session: SessionContext,
    now: Date,
  ): { project: Project; applicant: Person; existing: ProjectMembership } {
    const project = this.#projectOrThrow(projectSlug);
    requireAuth('project-admin | staff', { session, project, memberships: membershipsOfProject(this.#state, project.slug) });
    const applicant = personBySlug(this.#state, personSlug);
    const existing = applicant ? membershipOf(this.#state, project.slug, applicant.slug) : undefined;
    // Deactivated applicants and held applications are not there for admins.
    if (
      !applicant ||
      applicant.deletedAt ||
      existing?.state !== 'applicant' ||
      existing.application?.status !== 'open' ||
      !isVisible(existing.application, now)
    ) {
      throw new ApiNotFoundError(`No open application from '${personSlug}'`);
    }
    return { project, applicant, existing };
  }

  #projectOrThrow(slug: string): Project {
    const p = projectBySlug(this.#state, slug);
    if (!p || p.deletedAt) throw new ApiNotFoundError(`Project '${slug}' not found`);
    return p;
  }
}
