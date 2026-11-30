/**
 * An agent records a project admin's accept or close — specs/api/agent-applications.md →
 * POST /api/agent/applications/:projectSlug/:personSlug/decision, and
 * specs/behaviors/authorization.md → On behalf of a project admin.
 *
 * The one place a grant acts for a person, so every check fails closed:
 *
 * - the grant holds `projects:applications:decide` and both companions
 *   (checked by the route, {@link agentScopeCaller});
 * - the named Slack user is in the workspace the site serves and resolves
 *   through a verified link (`PrivateProfile.slack`) to a person who exists,
 *   is not deactivated, is not an agent account, and is — right now — a
 *   `member` with `isAdmin` on this project. Staff powers do not carry over:
 *   the check is the site's `project-admin` marker alone;
 * - at most {@link AGENT_DECISIONS_PER_DAY} decisions per agent in any
 *   rolling 24 hours;
 * - the application is open and visible (else 404), so a replay of a decided
 *   application changes nothing.
 *
 * The effects are the site's accept and close, run as the named admin (for
 * `decidedById` and the authorization check) with `decidedVia = agent` and
 * `agentGrantId`; the route commits as the agent with `Actor-Kind: agent`,
 * `Grant-Id` and `On-Behalf-Of: <admin slug>`, and emails the admin a
 * confirmation.
 */
import type { Person, Project } from '@cfp/shared/schemas';

import { grantsOf, isAgentAccount, type AgentPrincipal } from '../auth/agent-grant.js';
import type { SessionContext } from '../auth/middleware.js';
import { requireAuth } from '../auth/require.js';
import { ApiNotFoundError, ApiValidationError, ForbiddenError, RateLimitedError } from '../lib/errors.js';
import { projectBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import type { DualStoreTx } from '../store/store.js';
import { membershipsOfProject } from './memberships.js';
import { NOTE_MAX, type DecideResult, type ProjectApplicationService } from './project-application.js';
import { linkAge, REVERIFY_AFTER_MS, type SlackAutoLinkService } from './slack-auto-link.js';

const DAY = 24 * 60 * 60 * 1000;
export const AGENT_DECISIONS_PER_DAY = 30;

export interface AgentDecisionInput {
  readonly decision: 'accept' | 'close';
  readonly onBehalfOf: { readonly slackTeamId: string; readonly slackUserId: string };
  readonly role?: string | null;
  readonly fillRoleIds?: string[];
  readonly note?: string | null;
}

export type AgentDecisionResult = DecideResult & { readonly admin: Person; readonly note: string | null };

const NOT_ADMIN = 'The named Slack user is not a linked, active admin of this project';

export class AgentDecisionService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  readonly #applications: ProjectApplicationService;
  readonly #teamId: string | undefined;
  readonly #autoLink: SlackAutoLinkService | undefined;
  /** agent slug → decisions recorded in this process (membership id and when), for the cap. */
  readonly #log = new Map<string, Array<{ id: string; at: number }>>();

  constructor(
    state: InMemoryState,
    privateStore: PrivateStore,
    applications: ProjectApplicationService,
    opts: { teamId?: string | undefined; autoLink?: SlackAutoLinkService },
  ) {
    this.#state = state;
    this.#privateStore = privateStore;
    this.#applications = applications;
    this.#teamId = opts.teamId;
    this.#autoLink = opts.autoLink;
  }

  /**
   * Re-verify the admin's automatic link if it is due (slack-link.md →
   * Re-verification). A mismatch removes the link; either failure leaves it
   * stale, and {@link resolveAdmin} then refuses `not_project_admin`.
   */
  async refreshLink(admin: Person, now: Date = new Date()): Promise<void> {
    if (this.#autoLink) await this.#autoLink.freshForDecision(admin, now);
  }

  /** Shape checks that need no state. */
  validate(input: Partial<AgentDecisionInput>): AgentDecisionInput {
    const fields: Record<string, string> = {};
    if (input.decision !== 'accept' && input.decision !== 'close') fields['decision'] = 'accept or close';
    const ob = input.onBehalfOf;
    if (!ob || typeof ob.slackTeamId !== 'string' || typeof ob.slackUserId !== 'string') {
      fields['onBehalfOf'] = '{ slackTeamId, slackUserId }';
    }
    if (input.decision === 'close' && (input.role !== undefined || input.fillRoleIds !== undefined)) {
      fields['role'] = 'role and fillRoleIds are for accept';
    }
    if (input.decision === 'accept' && input.note != null) fields['note'] = 'note is for close';
    if (typeof input.note === 'string' && input.note.length > NOTE_MAX) fields['note'] = `at most ${NOTE_MAX} characters`;
    if (Object.keys(fields).length > 0) throw new ApiValidationError('Invalid decision', fields);
    return input as AgentDecisionInput;
  }

  /**
   * The project admin the request names, or `403 not_project_admin`. Called
   * once before the write (to name them in the commit) and again under the
   * write lock, where it must resolve to the same person.
   */
  resolveAdmin(
    projectSlug: string,
    onBehalfOf: AgentDecisionInput['onBehalfOf'],
    opts: { requireFresh: boolean; now?: Date } = { requireFresh: true },
  ): { admin: Person; project: Project } {
    const project = projectBySlug(this.#state, projectSlug);
    if (!project || project.deletedAt) throw new ApiNotFoundError(`Project '${projectSlug}' not found`);
    const refuse = (): never => {
      throw new ForbiddenError(NOT_ADMIN, 'not_project_admin');
    };

    const teamId = this.#teamId;
    if (!teamId || onBehalfOf.slackTeamId !== teamId) return refuse();
    const personId = this.#privateStore.findPersonIdBySlackUser(teamId, onBehalfOf.slackUserId);
    if (!personId) return refuse();
    const admin = this.#state.people.get(personId);
    if (!admin || admin.deletedAt || isAgentAccount(this.#state, admin.slug)) return refuse();
    if (opts.requireFresh) {
      // An automatic link must have been verified within the last day (code links stand).
      const link = this.#privateStore.peekProfile(admin.id)?.slack;
      if (!link || link.userId !== onBehalfOf.slackUserId) return refuse();
      if (link.via === 'auto' && linkAge(link, (opts.now ?? new Date()).getTime()) > REVERIFY_AFTER_MS) return refuse();
    }

    // `project-admin` alone, as a plain user: staff and administrator powers do not carry over.
    const asAdmin: SessionContext = { person: admin, accountLevel: 'user', personId: admin.id };
    try {
      requireAuth('project-admin', { session: asAdmin, project, memberships: membershipsOfProject(this.#state, project.slug) });
    } catch {
      return refuse();
    }
    return { admin, project };
  }

  /** Decision times in the last 24 hours for every grant of this agent: the records and this process's log. */
  recentDecisions(agentSlug: string, now: number): number[] {
    const grants = new Set(grantsOf(this.#state, agentSlug).map((g) => g.id));
    const seen = new Set<string>();
    const times: number[] = [];
    const add = (id: string, at: number) => {
      const key = `${id}@${at}`;
      if (!Number.isFinite(at) || now - at >= DAY || seen.has(key)) return;
      seen.add(key);
      times.push(at);
    };
    for (const m of this.#state.projectMemberships.values()) {
      const app = m.application;
      if (app?.decidedVia === 'agent' && app.agentGrantId && grants.has(app.agentGrantId) && app.decidedAt) {
        add(m.id, Date.parse(app.decidedAt));
      }
    }
    const log = (this.#log.get(agentSlug) ?? []).filter((e) => now - e.at < DAY);
    this.#log.set(agentSlug, log);
    for (const e of log) add(e.id, e.at);
    return times.sort((a, b) => a - b);
  }

  /** Throws 429 when the agent has reached its daily cap. */
  checkCap(agentSlug: string, now: Date): void {
    const recent = this.recentDecisions(agentSlug, now.getTime());
    if (recent.length >= AGENT_DECISIONS_PER_DAY) {
      const frees = recent[recent.length - AGENT_DECISIONS_PER_DAY]! + DAY;
      throw new RateLimitedError(Math.max(1, Math.ceil((frees - now.getTime()) / 1000)));
    }
  }

  /**
   * Run under the write lock: cap, admin (must still be `expectedAdminId`),
   * then the site's accept or close as that admin, marked as the agent's.
   */
  async decide(
    tx: DualStoreTx,
    agent: AgentPrincipal,
    projectSlug: string,
    personSlug: string,
    input: AgentDecisionInput,
    expectedAdminId: string,
    now: Date = new Date(),
  ): Promise<AgentDecisionResult> {
    this.checkCap(agent.person.slug, now);
    const { admin } = this.resolveAdmin(projectSlug, input.onBehalfOf, { requireFresh: true, now });
    if (admin.id !== expectedAdminId) throw new ForbiddenError(NOT_ADMIN, 'not_project_admin');
    const asAdmin: SessionContext = { person: admin, accountLevel: 'user', personId: admin.id };
    const via = { agentGrantId: agent.grant.id };
    if (input.decision === 'accept') {
      const fill = input.fillRoleIds !== undefined ? { fillRoleIds: input.fillRoleIds } : {};
      const role = input.role !== undefined ? { role: input.role } : {};
      const result = await this.#applications.accept(tx, projectSlug, personSlug, { ...role, ...fill }, asAdmin, now, via);
      return { ...result, admin, note: null };
    }
    const result = await this.#applications.close(tx, projectSlug, personSlug, { note: input.note ?? null }, asAdmin, now, via);
    return { ...result, admin };
  }

  /** Count a decision toward the cap once its commit has landed. */
  noteDecision(agentSlug: string, membershipId: string, at: Date): void {
    const log = this.#log.get(agentSlug) ?? [];
    log.push({ id: membershipId, at: at.getTime() });
    this.#log.set(agentSlug, log);
  }
}
