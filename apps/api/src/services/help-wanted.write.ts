/**
 * Help-wanted role (need) writes, all project-admin | staff
 * (specs/api/projects-help-wanted.md):
 *  - POST   /api/projects/:slug/help-wanted
 *  - PATCH  /api/projects/:slug/help-wanted/:roleId
 *  - POST   /api/projects/:slug/help-wanted/:roleId/fill
 *  - POST   /api/projects/:slug/help-wanted/:roleId/close
 *  - POST   /api/projects/:slug/help-wanted/:roleId/reopen
 *
 * Filling names members only and never adds anyone to the project
 * (specs/behaviors/help-wanted-roles.md → Side effects): the ways in are an
 * accepted application, whose "mark filled" fills in the same commit, or an
 * admin's add.
 */
import { uuidv7 } from 'uuidv7';
import {
  HelpWantedRoleSchema,
  type HelpWantedRole,
  type Person,
  type Project,
  type ProjectMembership,
} from '@cfp/shared/schemas';
import type { DualStoreTx } from '../store/store.js';
import { personBySlug, type InMemoryState } from '../store/memory/state.js';
import { StateApply } from '../store/state-apply.js';
import { ApiNotFoundError, ApiValidationError, ConflictError } from '../lib/errors.js';
import { requireAuth } from '../auth/require.js';
import type { SessionContext } from '../auth/middleware.js';
import { applyTagsForEntity, type TagAssignmentInput, type TagNamespace } from './tag.write.js';

const MAX_DESCRIPTION = 4_000;

/** `detailsUrl`: an https URL, or null/absent. */
function checkDetailsUrl(url: string | null | undefined): void {
  if (url === undefined || url === null || url === '') return;
  let ok = false;
  try {
    ok = new URL(url).protocol === 'https:';
  } catch {
    ok = false;
  }
  if (!ok) throw new ApiValidationError('detailsUrl must be an https URL', { detailsUrl: 'invalid' });
}

/**
 * Fill these needs with `person` (they must already be members), as part of
 * another write: accepting an application with "mark filled". Returns the
 * updated roles; the caller upserts them.
 */
export function filledWith(roles: readonly HelpWantedRole[], personId: string, now: string): HelpWantedRole[] {
  return roles.map((role) =>
    HelpWantedRoleSchema.parse({
      ...role,
      status: 'filled',
      filledByIds: [...new Set([...role.filledByIds, personId])],
      filledAt: now,
      closedAt: null,
      updatedAt: now,
    }),
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

export class HelpWantedWriteService {
  readonly #state: InMemoryState;

  constructor(state: InMemoryState) {
    this.#state = state;
  }

  async create(
    tx: DualStoreTx,
    projectSlug: string,
    input: {
      title: string;
      description: string;
      commitmentHoursPerWeek?: number | null;
      detailsUrl?: string | null;
      tags?: { topic?: string[]; tech?: string[]; event?: string[] };
    },
    session: SessionContext,
  ): Promise<{ role: HelpWantedRole; stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    requireAuth('project-admin | staff', { session, project, memberships });
    checkDetailsUrl(input.detailsUrl);

    if (!input.title || input.title.length < 1 || input.title.length > 120) {
      throw new ApiValidationError('title required, 1-120 chars', { title: 'required' });
    }
    if (
      !input.description ||
      input.description.length < 1 ||
      input.description.length > MAX_DESCRIPTION
    ) {
      throw new ApiValidationError(`description required, 1-${MAX_DESCRIPTION} chars`, {
        description: 'required',
      });
    }
    if (
      input.commitmentHoursPerWeek !== undefined &&
      input.commitmentHoursPerWeek !== null &&
      (input.commitmentHoursPerWeek < 0 || !Number.isInteger(input.commitmentHoursPerWeek))
    ) {
      throw new ApiValidationError('commitmentHoursPerWeek must be a non-negative integer', {
        commitmentHoursPerWeek: 'invalid',
      });
    }

    const now = nowIso();
    const role: HelpWantedRole = HelpWantedRoleSchema.parse({
      id: uuidv7(),
      projectSlug: project.slug,
      postedById: session.person!.id,
      title: input.title,
      description: input.description,
      commitmentHoursPerWeek: input.commitmentHoursPerWeek ?? null,
      detailsUrl: input.detailsUrl || null,
      status: 'open',
      filledByIds: [],
      createdAt: now,
      updatedAt: now,
    });

    await tx.public['help-wanted-roles'].upsert(role);

    const stateApply = new StateApply().upsertHelpWantedRole(role);

    if (input.tags) {
      await applyTagsForEntity(tx, {
        taggableType: 'help_wanted_role',
        taggableId: role.id,
        assignedById: session.person!.id,
        state: this.#state,
        requested: this.#buildTagInputs(input.tags),
        existing: [],
        session,
        stateApply,
      });
    }

    return { role, stateApply };
  }

  async update(
    tx: DualStoreTx,
    projectSlug: string,
    roleId: string,
    input: {
      title?: string;
      description?: string;
      commitmentHoursPerWeek?: number | null;
      detailsUrl?: string | null;
      tags?: { topic?: string[]; tech?: string[]; event?: string[] };
    },
    session: SessionContext,
  ): Promise<{ role: HelpWantedRole; stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    const existing = this.#roleOrThrow(project.slug, roleId);
    // A poster who is no longer an admin can no longer edit their role.
    requireAuth('project-admin | staff', { session, project, memberships });
    checkDetailsUrl(input.detailsUrl);

    if (input.title !== undefined && (input.title.length < 1 || input.title.length > 120)) {
      throw new ApiValidationError('title 1-120 chars', { title: 'invalid' });
    }
    if (
      input.description !== undefined &&
      (input.description.length < 1 || input.description.length > MAX_DESCRIPTION)
    ) {
      throw new ApiValidationError(`description 1-${MAX_DESCRIPTION} chars`, {
        description: 'invalid',
      });
    }

    const updated: HelpWantedRole = HelpWantedRoleSchema.parse({
      ...existing,
      title: input.title ?? existing.title,
      description: input.description ?? existing.description,
      commitmentHoursPerWeek:
        input.commitmentHoursPerWeek === undefined
          ? (existing.commitmentHoursPerWeek ?? null)
          : input.commitmentHoursPerWeek,
      detailsUrl: input.detailsUrl === undefined ? (existing.detailsUrl ?? null) : input.detailsUrl || null,
      updatedAt: nowIso(),
    });

    await tx.public['help-wanted-roles'].upsert(updated);

    const stateApply = new StateApply().upsertHelpWantedRole(updated);

    if (input.tags) {
      const existingTas = [...(this.#state.tagAssignmentsByTaggable.get(existing.id) ?? [])]
        .map((taId) => this.#state.tagAssignments.get(taId))
        .filter((ta): ta is NonNullable<typeof ta> => ta?.taggableType === 'help_wanted_role');
      await applyTagsForEntity(tx, {
        taggableType: 'help_wanted_role',
        taggableId: existing.id,
        assignedById: session.person?.id ?? null,
        state: this.#state,
        requested: this.#buildTagInputs(input.tags),
        existing: existingTas,
        replaceNamespaces: Object.keys(input.tags) as Array<TagNamespace>,
        session,
        stateApply,
      });
    }

    return { role: updated, stateApply };
  }

  /**
   * fill — names zero or more members in `filledByIds`; unless `keepOpen`,
   * the need moves to `filled`. Never creates a membership.
   */
  async fill(
    tx: DualStoreTx,
    projectSlug: string,
    roleId: string,
    input: { filledBySlugs?: string[]; keepOpen?: boolean },
    session: SessionContext,
  ): Promise<{ role: HelpWantedRole; project: Project; filledBy: Person[]; stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    const role = this.#roleOrThrow(project.slug, roleId);
    requireAuth('project-admin | staff', { session, project, memberships });

    const filledBy: Person[] = [];
    for (const slug of [...new Set(input.filledBySlugs ?? [])]) {
      const person = personBySlug(this.#state, slug);
      const isMember = memberships.some((m) => m.personSlug === slug && m.state === 'member');
      if (!person || person.deletedAt || !isMember) {
        throw new ApiValidationError(
          `'${slug}' is not a member of this project; add them or accept their application first`,
          { filledBySlugs: 'not_a_member' },
          'not_a_member',
        );
      }
      filledBy.push(person);
    }

    const now = nowIso();
    const keepOpen = input.keepOpen === true;
    const updated: HelpWantedRole = HelpWantedRoleSchema.parse({
      ...role,
      filledByIds: [...new Set([...(keepOpen ? role.filledByIds : []), ...filledBy.map((p) => p.id)])],
      ...(keepOpen ? {} : { status: 'filled', filledAt: now, closedAt: null }),
      updatedAt: now,
    });

    await tx.public['help-wanted-roles'].upsert(updated);
    return { role: updated, project, filledBy, stateApply: new StateApply().upsertHelpWantedRole(updated) };
  }

  async close(
    tx: DualStoreTx,
    projectSlug: string,
    roleId: string,
    session: SessionContext,
  ): Promise<{ role: HelpWantedRole; stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    const role = this.#roleOrThrow(project.slug, roleId);
    requireAuth('project-admin | staff', { session, project, memberships });

    const now = nowIso();
    const updated: HelpWantedRole = HelpWantedRoleSchema.parse({
      ...role,
      status: 'closed',
      closedAt: now,
      updatedAt: now,
    });

    await tx.public['help-wanted-roles'].upsert(updated);

    const stateApply = new StateApply().upsertHelpWantedRole(updated);
    return { role: updated, stateApply };
  }

  async reopen(
    tx: DualStoreTx,
    projectSlug: string,
    roleId: string,
    session: SessionContext,
  ): Promise<{ role: HelpWantedRole; stateApply: StateApply }> {
    const { project, memberships } = this.#projectOrThrow(projectSlug);
    const role = this.#roleOrThrow(project.slug, roleId);
    requireAuth('project-admin | staff', { session, project, memberships });

    const updated: HelpWantedRole = HelpWantedRoleSchema.parse({
      ...role,
      status: 'open',
      filledAt: null,
      filledByIds: [],
      closedAt: null,
      updatedAt: nowIso(),
    });

    await tx.public['help-wanted-roles'].upsert(updated);

    const stateApply = new StateApply().upsertHelpWantedRole(updated);
    return { role: updated, stateApply };
  }

  // ---------------------------------------------------------------------------
  // helpers
  // ---------------------------------------------------------------------------

  #projectOrThrow(slug: string): { project: Project; memberships: ProjectMembership[] } {
    const id = this.#state.projectIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Project '${slug}' not found`);
    const p = this.#state.projects.get(id);
    if (!p || p.deletedAt) throw new ApiNotFoundError(`Project '${slug}' not found`);

    const mIds = this.#state.membershipsByProject.get(p.slug) ?? new Set();
    const memberships = [...mIds]
      .map((mId) => this.#state.projectMemberships.get(mId))
      .filter((m): m is ProjectMembership => m !== undefined);
    return { project: p, memberships };
  }

  #roleOrThrow(projectSlug: string, roleId: string): HelpWantedRole {
    const r = this.#state.helpWantedRoles.get(roleId);
    if (!r || r.projectSlug !== projectSlug) {
      throw new ApiNotFoundError(`Help-wanted role '${roleId}' not found`);
    }
    return r;
  }

  #buildTagInputs(
    tags: { topic?: string[]; tech?: string[]; event?: string[] },
  ): TagAssignmentInput[] {
    const out: TagAssignmentInput[] = [];
    for (const ns of ['topic', 'tech', 'event'] as const) {
      const slugs = tags[ns] ?? [];
      for (const s of slugs) out.push({ namespace: ns, slug: s });
    }
    return out;
  }
}
