/**
 * Project membership writes — the transitions of
 * specs/behaviors/project-membership.md that the members API makes
 * (specs/api/projects-members.md):
 *
 *  - POST   /api/projects/:slug/members              add       (project-admin | staff)
 *  - PATCH  /api/projects/:slug/members/:personSlug  promote / demote / update
 *                                                    (project-admin | staff; self for own role)
 *  - DELETE /api/projects/:slug/members/:personSlug  remove    (project-admin | staff)
 *  - POST   /api/projects/:slug/members/leave        leave     (user, self)
 *  - POST   /api/projects/:slug/follow               follow    (user)
 *  - DELETE /api/projects/:slug/follow               unfollow  (user, self; followers only)
 *  - PATCH  /api/projects/:slug/follow               update    (user, self; `muted` only)
 *
 * Every transition is one write and one commit; the route names it in the
 * `Action` trailer. A change that takes the last active admin out needs
 * `confirmLastAdmin` (project-membership.md → The last admin). Every
 * endpoint treats a deactivated person as absent.
 */
import { uuidv7 } from 'uuidv7';
import {
  ProjectMembershipSchema,
  type Person,
  type Project,
  type ProjectMembership,
} from '@cfp/shared/schemas';
import type { DualStoreTx } from '../store/store.js';
import type { InMemoryState } from '../store/memory/state.js';
import { StateApply } from '../store/state-apply.js';
import { ApiNotFoundError, ApiValidationError, ConflictError } from '../lib/errors.js';
import { requireAuth } from '../auth/require.js';
import { isAgentAccount } from '../auth/agent-grant.js';
import type { SessionContext } from '../auth/middleware.js';
import { membershipOf, membershipsOfProject, wouldLeaveNoActiveAdmin } from './memberships.js';

const ROLE_MAX = 80;

function nowIso(): string {
  return new Date().toISOString();
}

export type PatchTransition = 'promote' | 'demote' | 'update';

export interface MembershipPatch {
  readonly role?: string | null;
  readonly isAdmin?: boolean;
  readonly confirmLastAdmin?: boolean;
}

export interface MembershipResult {
  readonly membership: ProjectMembership;
  readonly stateApply: StateApply;
}

export function checkRole(role: string | null | undefined): void {
  if (role !== undefined && role !== null && role.length > ROLE_MAX) {
    throw new ApiValidationError(`role too long (max ${ROLE_MAX} chars)`, { role: 'too_long' });
  }
}

function lastAdminConflict(): ConflictError {
  return new ConflictError(
    'This change would leave the project with no active admin; resend with confirmLastAdmin',
    'last_admin',
  );
}

/** The record as a follower: member-only fields cleared, everything else kept. */
export function asFollower(m: ProjectMembership, now: string, over: Partial<ProjectMembership> = {}): ProjectMembership {
  return ProjectMembershipSchema.parse({
    ...m,
    ...over,
    state: 'follower',
    isAdmin: false,
    role: null,
    via: null,
    joinedAt: null,
    updatedAt: now,
  });
}

/** Refuse an agent account as the subject of a membership act (specs/api/agents.md). */
export function refuseAgent(state: InMemoryState, person: Person): void {
  if (isAgentAccount(state, person.slug)) {
    throw new ApiValidationError(
      'An agent account never follows, applies to or joins a project',
      { personSlug: 'agent_account' },
      'agent_account',
    );
  }
}

export class ProjectMembershipWriteService {
  readonly #state: InMemoryState;

  constructor(state: InMemoryState) {
    this.#state = state;
  }

  /**
   * add — none, follower or applicant → member, at once (`via = added`). An
   * applicant's open application resolves as accepted, decided by the caller.
   */
  async add(
    tx: DualStoreTx,
    projectSlug: string,
    input: { personSlug: string; role?: string | null; isAdmin?: boolean },
    session: SessionContext,
  ): Promise<MembershipResult & { person: Person; project: Project }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    requireAuth('project-admin | staff', { session, project, memberships });

    const person = this.#personOrThrow(input.personSlug);
    refuseAgent(this.#state, person);
    checkRole(input.role);

    const existing = membershipOf(this.#state, project.slug, person.slug);
    if (existing?.state === 'member') {
      throw new ConflictError(`${person.slug} is already a member of this project`, 'already_member');
    }

    const now = nowIso();
    const application =
      existing?.application?.status === 'open'
        ? {
            ...existing.application,
            status: 'accepted' as const,
            decidedById: session.person!.id,
            decidedAt: now,
            decidedVia: 'site' as const,
          }
        : (existing?.application ?? null);

    const membership = ProjectMembershipSchema.parse({
      id: existing?.id ?? uuidv7(),
      projectSlug: project.slug,
      personSlug: person.slug,
      state: 'member',
      isAdmin: input.isAdmin === true,
      role: input.role ?? null,
      via: 'added',
      muted: existing?.muted ?? false,
      followedAt: existing?.followedAt ?? now,
      joinedAt: now,
      application,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });

    await tx.public['project-memberships'].upsert(membership);
    return { membership, stateApply: new StateApply().upsertMembership(membership), person, project };
  }

  /** Which transition a PATCH makes, for the commit's `Action` trailer. */
  patchTransition(projectSlug: string, personSlug: string, input: MembershipPatch): PatchTransition {
    const existing = membershipOf(this.#state, projectSlug, personSlug);
    if (input.isAdmin === true && existing?.isAdmin !== true) return 'promote';
    if (input.isAdmin === false && existing?.isAdmin === true) return 'demote';
    return 'update';
  }

  /** promote / demote / update role on a `member` record. */
  async update(
    tx: DualStoreTx,
    projectSlug: string,
    personSlug: string,
    input: MembershipPatch,
    session: SessionContext,
  ): Promise<MembershipResult> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    const person = this.#personOrThrow(personSlug);

    // The admin flag is project-admin | staff; a member may relabel themselves.
    if (input.isAdmin !== undefined) {
      requireAuth('project-admin | staff', { session, project, memberships });
    } else {
      requireAuth('project-admin | staff | self', { session, project, memberships, selfSlug: person.slug });
    }

    const existing = membershipOf(this.#state, project.slug, person.slug);
    if (!existing) throw new ApiNotFoundError(`${person.slug} has no record on this project`);
    if (existing.state !== 'member') {
      throw new ConflictError(`${person.slug} is not a member of this project`, 'not_a_member');
    }
    checkRole(input.role);
    if (input.isAdmin === true) refuseAgent(this.#state, person);
    if (
      input.isAdmin === false &&
      input.confirmLastAdmin !== true &&
      wouldLeaveNoActiveAdmin(this.#state, project.slug, person.slug)
    ) {
      throw lastAdminConflict();
    }

    const updated = ProjectMembershipSchema.parse({
      ...existing,
      role: input.role === undefined ? (existing.role ?? null) : input.role,
      isAdmin: input.isAdmin ?? existing.isAdmin,
      updatedAt: nowIso(),
    });

    await tx.public['project-memberships'].upsert(updated);
    return { membership: updated, stateApply: new StateApply().upsertMembership(updated) };
  }

  /** remove — member → none. A person an admin removed is not left following. */
  async remove(
    tx: DualStoreTx,
    projectSlug: string,
    personSlug: string,
    opts: { confirmLastAdmin?: boolean },
    session: SessionContext,
  ): Promise<{ stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    requireAuth('project-admin | staff', { session, project, memberships });

    // The one act allowed on a deactivated person: an admin removing their
    // member record (projects-members.md).
    const person = this.#personOrThrow(personSlug, { allowDeactivated: true });
    const existing = membershipOf(this.#state, project.slug, person.slug);
    if (!existing) throw new ApiNotFoundError(`${person.slug} has no record on this project`);
    if (person.deletedAt && existing.state !== 'member') throw new ApiNotFoundError(`Person '${personSlug}' not found`);
    if (existing.state !== 'member') {
      // Followers and applicants are not admins' to manage.
      throw new ConflictError(`${person.slug} is not a member of this project`, 'not_a_member');
    }
    if (opts.confirmLastAdmin !== true && wouldLeaveNoActiveAdmin(this.#state, project.slug, person.slug)) {
      throw lastAdminConflict();
    }

    await tx.public['project-memberships'].delete(existing);
    return { stateApply: new StateApply().removeMembership(existing) };
  }

  /**
   * leave — member → follower (role, isAdmin, via and joinedAt cleared), or
   * the record deleted with `alsoUnfollow`.
   */
  async leave(
    tx: DualStoreTx,
    projectSlug: string,
    opts: { alsoUnfollow?: boolean; confirmLastAdmin?: boolean },
    session: SessionContext,
  ): Promise<{ membership: ProjectMembership | null; stateApply: StateApply }> {
    requireAuth('user', { session });
    const { project } = this.#projectOrThrow(projectSlug);
    const person = session.person!;

    const existing = membershipOf(this.#state, project.slug, person.slug);
    if (!existing || existing.state !== 'member') {
      throw new ConflictError('You are not a member of this project', 'not_a_member');
    }
    if (opts.confirmLastAdmin !== true && wouldLeaveNoActiveAdmin(this.#state, project.slug, person.slug)) {
      throw lastAdminConflict();
    }

    if (opts.alsoUnfollow === true) {
      await tx.public['project-memberships'].delete(existing);
      return { membership: null, stateApply: new StateApply().removeMembership(existing) };
    }

    const follower = asFollower(existing, nowIso());
    await tx.public['project-memberships'].upsert(follower);
    return { membership: follower, stateApply: new StateApply().upsertMembership(follower) };
  }

  /**
   * The caller's record on a project, for the follow no-op: following is
   * inherent in every state, so a caller with any record gets it back
   * unchanged, with no write and no commit.
   */
  ownRecord(projectSlug: string, session: SessionContext): ProjectMembership | undefined {
    requireAuth('user', { session });
    const { project } = this.#projectOrThrow(projectSlug);
    refuseAgent(this.#state, session.person!);
    return membershipOf(this.#state, project.slug, session.person!.slug);
  }

  /** follow — none → follower. One click, no approval. */
  async follow(tx: DualStoreTx, projectSlug: string, session: SessionContext): Promise<MembershipResult> {
    requireAuth('user', { session });
    const { project } = this.#projectOrThrow(projectSlug);
    const person = session.person!;
    refuseAgent(this.#state, person);
    if (membershipOf(this.#state, project.slug, person.slug)) {
      throw new ConflictError('You already have a record on this project', 'already_following');
    }
    const now = nowIso();
    const membership = ProjectMembershipSchema.parse({
      id: uuidv7(),
      projectSlug: project.slug,
      personSlug: person.slug,
      state: 'follower',
      isAdmin: false,
      muted: false,
      followedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await tx.public['project-memberships'].upsert(membership);
    return { membership, stateApply: new StateApply().upsertMembership(membership) };
  }

  /** unfollow — follower → none. Applicants close their application first; members leave first. */
  async unfollow(tx: DualStoreTx, projectSlug: string, session: SessionContext): Promise<{ stateApply: StateApply }> {
    requireAuth('user', { session });
    const { project } = this.#projectOrThrow(projectSlug);
    const existing = membershipOf(this.#state, project.slug, session.person!.slug);
    if (!existing) throw new ApiNotFoundError('You are not following this project');
    if (existing.state !== 'follower') {
      throw new ConflictError(
        existing.state === 'applicant'
          ? 'Close your application before you stop following'
          : 'Leave the project before you stop following',
        'not_a_follower',
      );
    }
    await tx.public['project-memberships'].delete(existing);
    return { stateApply: new StateApply().removeMembership(existing) };
  }

  /** Mute or unmute the project's follower email, in any state. Changes only `muted`. */
  async setMuted(
    tx: DualStoreTx,
    projectSlug: string,
    muted: boolean,
    session: SessionContext,
  ): Promise<MembershipResult> {
    requireAuth('user', { session });
    const { project } = this.#projectOrThrow(projectSlug);
    const existing = membershipOf(this.#state, project.slug, session.person!.slug);
    if (!existing) throw new ApiNotFoundError('You are not following this project');
    const updated = ProjectMembershipSchema.parse({ ...existing, muted, updatedAt: nowIso() });
    await tx.public['project-memberships'].upsert(updated);
    return { membership: updated, stateApply: new StateApply().upsertMembership(updated) };
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  #projectOrThrow(slug: string): { project: Project; memberships: ProjectMembership[] } {
    const id = this.#state.projectIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Project '${slug}' not found`);
    const p = this.#state.projects.get(id);
    if (!p || p.deletedAt) throw new ApiNotFoundError(`Project '${slug}' not found`);
    return { project: p, memberships: membershipsOfProject(this.#state, p.slug) };
  }

  /** The subject person; a deactivated person is absent to every members endpoint. */
  #personOrThrow(slug: string, opts: { allowDeactivated?: boolean } = {}): Person {
    const id = this.#state.personIdBySlug.get(slug);
    const p = id ? this.#state.people.get(id) : undefined;
    if (!p || (p.deletedAt && !opts.allowDeactivated)) throw new ApiNotFoundError(`Person '${slug}' not found`);
    return p;
  }
}
