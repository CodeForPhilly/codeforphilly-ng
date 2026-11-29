/**
 * ProjectService — read operations against in-memory state.
 */
import type { HelpWantedRole, Person, Project, ProjectMembership, Tag } from '@cfp/shared/schemas';
import type { InMemoryState } from '../store/memory/state.js';
import type { FtsEngine } from '../store/fts.js';
import type { PrivateStore } from '../store/private/interface.js';
import { followerCount, hasActiveAdmin, isProjectAdmin, membersOfProject, membershipOf } from './memberships.js';
import { openApplicationCount, reapplyAfter, serializeApplication } from './project-application.js';
import { isAgentAccount } from '../auth/agent-grant.js';
import { computeProjectFacets, type ProjectFacets } from '../store/memory/facets.js';
import type { CallerSession } from './permissions.js';
import { computeProjectPermissions } from './permissions.js';
import {
  serializeProjectDetail,
  serializeProjectListItem,
  type ProjectDetail,
  type ProjectListItem,
  type ProjectViewer,
} from './serializers/project.js';

export interface ProjectListOptions {
  readonly q?: string;
  readonly stage?: string;
  readonly stageIn?: string[];
  readonly tag?: string[];
  /** Person slug: projects where they are an admin (`maintainer` is the route's alias). */
  readonly admin?: string;
  readonly memberSlug?: string;
  readonly helpWanted?: boolean;
  readonly featured?: boolean;
  readonly includeDeleted?: boolean;
  readonly sort?: string;
  readonly page?: number;
  readonly perPage?: number;
}

export interface ProjectListResult {
  readonly items: ProjectListItem[];
  readonly totalItems: number;
  readonly facets: ProjectFacets;
}

const ALLOWED_SORT_KEYS = new Set(['createdAt', 'updatedAt', 'title', 'stage', 'activity']);
const STAGE_ORDER = ['commenting', 'bootstrapping', 'prototyping', 'testing', 'maintaining', 'drifting', 'hibernating'];

function parseSortSpec(sort: string | undefined): Array<{ key: string; desc: boolean }> | null {
  if (!sort) return null;
  const parts = sort.split(',').map((s) => s.trim()).filter(Boolean);
  const result: Array<{ key: string; desc: boolean }> = [];
  for (const part of parts) {
    const desc = part.startsWith('-');
    const key = desc ? part.slice(1) : part;
    if (!ALLOWED_SORT_KEYS.has(key)) return null;
    result.push({ key, desc });
  }
  return result;
}

function compareProjects(
  a: Project,
  b: Project,
  sortSpec: Array<{ key: string; desc: boolean }>,
  activity?: Map<string, string>,
): number {
  for (const { key, desc } of sortSpec) {
    let cmp = 0;
    if (key === 'activity') {
      // Projects with no activity sort last in either direction
      // (specs/api/projects.md), then by most recently updated.
      const aAt = activity?.get(a.slug);
      const bAt = activity?.get(b.slug);
      if (!aAt || !bAt) {
        if (aAt) return -1;
        if (bAt) return 1;
        cmp = b.updatedAt.localeCompare(a.updatedAt);
        if (cmp !== 0) return cmp;
        continue;
      }
      cmp = aAt.localeCompare(bAt);
    } else if (key === 'title') {
      cmp = a.title.localeCompare(b.title);
    } else if (key === 'stage') {
      cmp = STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage);
    } else if (key === 'createdAt') {
      cmp = a.createdAt.localeCompare(b.createdAt);
    } else if (key === 'updatedAt') {
      cmp = a.updatedAt.localeCompare(b.updatedAt);
    }
    if (cmp !== 0) return desc ? -cmp : cmp;
  }
  return 0;
}

export class ProjectService {
  readonly #state: InMemoryState;
  readonly #fts: FtsEngine;
  readonly #privateStore: PrivateStore | undefined;

  constructor(state: InMemoryState, fts: FtsEngine, privateStore?: PrivateStore) {
    this.#state = state;
    this.#fts = fts;
    this.#privateStore = privateStore;
  }

  list(opts: ProjectListOptions): ProjectListResult | { error: 'invalid_sort' | 'invalid_filter' } {
    const sortSpec = parseSortSpec(opts.sort ?? '-updatedAt');
    if (!sortSpec) return { error: 'invalid_sort' };

    // ---- Resolve all filter inputs ----

    let ftsSlugs: Set<string> | null = null;
    /** Relevance rank per slug — the order a search without an explicit sort keeps. */
    let ftsRank: Map<string, number> | null = null;
    if (opts.q) {
      const slugs = this.#fts.searchProjects(opts.q);
      ftsSlugs = new Set(slugs);
      if (!opts.sort) ftsRank = new Map(slugs.map((slug, i) => [slug, i]));
    }


    // Tag filters grouped by namespace. OR within namespace, AND across
    // namespaces (per specs/api/projects.md). Unknown handles are dropped
    // silently — same behavior as the pre-OR-semantics implementation.
    const tagsByNamespace = new Map<string, Set<string>>();
    if (opts.tag) {
      for (const handle of opts.tag) {
        const dot = handle.indexOf('.');
        if (dot < 0) continue;
        const ns = handle.slice(0, dot);
        const tagId = this.#state.tagIdByHandle.get(handle);
        if (!tagId) continue;
        let set = tagsByNamespace.get(ns);
        if (!set) {
          set = new Set();
          tagsByNamespace.set(ns, set);
        }
        set.add(tagId);
      }
    }

    const stageInSet = opts.stageIn && opts.stageIn.length > 0 ? new Set(opts.stageIn) : null;

    // Resolve a project's tag IDs once — used by both the main filter and
    // the per-namespace facet computation below.
    const projectTagIdsCache = new Map<string, Set<string>>();
    const getProjectTagIds = (projectId: string): Set<string> => {
      let cached = projectTagIdsCache.get(projectId);
      if (cached) return cached;
      const assignments = this.#state.tagAssignmentsByTaggable.get(projectId);
      cached = new Set();
      if (assignments) {
        for (const taId of assignments) {
          const ta = this.#state.tagAssignments.get(taId);
          if (ta && ta.taggableType === 'project') cached.add(ta.tagId);
        }
      }
      projectTagIdsCache.set(projectId, cached);
      return cached;
    };

    // ---- Predicate factory ----
    //
    // Each facet group needs the project set filtered by every criterion
    // *except* the one being widened ("self-namespace exclusion" per
    // specs/api/projects.md → Counts reflect the filtered corpus). The
    // factory takes optional exclusions so we can build:
    //
    //   matches()                       — full filter (main listing + totalItems)
    //   matches({ excludeStage: true }) — for byStage facet
    //   matches({ excludeTagNs: 'topic' }) — for byTopic facet
    //   ...

    const buildMatcher = (excluded: {
      excludeStage?: boolean;
      excludeTagNs?: string;
    } = {}) => {
      return (p: Project): boolean => {
        if (p.deletedAt && !opts.includeDeleted) return false;
        if (ftsSlugs && !ftsSlugs.has(p.slug)) return false;
        if (!excluded.excludeStage) {
          if (opts.stage && p.stage !== opts.stage) return false;
          if (stageInSet && !stageInSet.has(p.stage)) return false;
        }
        if (opts.featured !== undefined && p.featured !== opts.featured) return false;
        if (opts.admin && !isProjectAdmin(this.#state, p.slug, opts.admin)) return false;

        // Tag predicate — for each namespace's filter set the project must
        // include at least one matching tag (OR within namespace). Across
        // namespaces the predicate is AND.
        if (tagsByNamespace.size > 0) {
          let projectTagIds: Set<string> | null = null;
          for (const [ns, tagIds] of tagsByNamespace) {
            if (ns === excluded.excludeTagNs) continue;
            if (!projectTagIds) projectTagIds = getProjectTagIds(p.id);
            let hit = false;
            for (const tId of tagIds) {
              if (projectTagIds.has(tId)) {
                hit = true;
                break;
              }
            }
            if (!hit) return false;
          }
        }

        if (opts.memberSlug && membershipOf(this.#state, p.slug, opts.memberSlug)?.state !== 'member') {
          return false;
        }

        if (opts.helpWanted) {
          const roles = this.#state.helpWantedByProject.get(p.slug);
          if (!roles) return false;
          let hasOpen = false;
          for (const rId of roles) {
            if (this.#state.helpWantedRoles.get(rId)?.status === 'open') {
              hasOpen = true;
              break;
            }
          }
          if (!hasOpen) return false;
        }

        return true;
      };
    };

    const allProjects = [...this.#state.projects.values()];

    // ---- Main listing ----

    const filtered = allProjects.filter(buildMatcher());
    // A search with no explicit sort lists by relevance (specs/api/projects.md);
    // otherwise by the sort spec (default -updatedAt).
    const activity = sortSpec.some((s) => s.key === 'activity') ? this.#lastActivity() : undefined;
    const rank = ftsRank;
    filtered.sort((a, b) =>
      rank ? (rank.get(a.slug) ?? Infinity) - (rank.get(b.slug) ?? Infinity) : compareProjects(a, b, sortSpec, activity),
    );
    const totalItems = filtered.length;

    const page = Math.max(1, opts.page ?? 1);
    const perPage = Math.min(100, Math.max(1, opts.perPage ?? 30));
    const slice = filtered.slice((page - 1) * perPage, page * perPage);
    const items = slice.map((project) => this.#serializeListItem(project));

    // ---- Facets ----

    const facets = computeProjectFacets({
      tags: this.#state.tags,
      projectsExcludingStage: allProjects.filter(buildMatcher({ excludeStage: true })),
      projectsExcludingTopic: allProjects.filter(buildMatcher({ excludeTagNs: 'topic' })),
      projectsExcludingTech: allProjects.filter(buildMatcher({ excludeTagNs: 'tech' })),
      projectsExcludingEvent: allProjects.filter(buildMatcher({ excludeTagNs: 'event' })),
      getProjectTagIds,
      selectedTagsByNamespace: tagsByNamespace,
    });

    return { items, totalItems, facets };
  }

  async get(slug: string, caller?: CallerSession): Promise<ProjectDetail | null> {
    const projectId = this.#state.projectIdBySlug.get(slug);
    if (!projectId) return null;
    const project = this.#state.projects.get(projectId);
    if (!project) return null;

    const isStaff =
      caller?.accountLevel === 'staff' || caller?.accountLevel === 'administrator';
    if (project.deletedAt && !isStaff) return null;

    const allRecords = this.#getMembershipsForProject(project.slug);
    const allMembers = allRecords.filter((m) => m.state === 'member');
    const memberPeople = this.#getPeopleForMemberships(allMembers);
    const activeAdmin = this.#privateStore
      ? await hasActiveAdmin(this.#state, this.#privateStore, project.slug)
      : false;

    const openHelpWantedRoles = this.#getOpenHelpWantedRoles(project.slug);
    const helpWantedTags = this.#getHelpWantedTags(openHelpWantedRoles.map((r) => r.id));

    const projectTags = this.#getTagsForEntity(project.id, 'project');

    const updateCount = this.#state.updatesByProject.get(project.slug)?.size ?? 0;
    const buzzCount = this.#state.buzzByProject.get(project.slug)?.size ?? 0;

    const now = new Date();
    const own = caller ? allRecords.find((m) => m.personSlug === caller.slug) : undefined;
    const wait = reapplyAfter(own, now);
    const permissions = computeProjectPermissions(caller, project, allRecords, {
      hasActiveAdmin: activeAdmin,
      callerIsAgent: caller ? isAgentAccount(this.#state, caller.slug) : false,
      reapplyWaitRunning: wait !== null,
    });
    // A deactivated member is not shown to the public; admins and staff see the row.
    const memberships = permissions.canManageMembers
      ? allMembers
      : allMembers.filter((m) => !memberPeople.get(m.personSlug)?.deletedAt);
    const viewer: ProjectViewer | null = own
      ? {
          state: own.state,
          isAdmin: own.isAdmin === true,
          muted: own.muted === true,
          // The applicant's own view: without decidedBy.
          application: own.application
            ? serializeApplication(this.#state, own.application, { withDecidedBy: false })
            : null,
          reapplyAfter: wait,
        }
      : null;

    return serializeProjectDetail(project, {
      memberships,
      memberPeople,
      showVia: permissions.canManageMembers,
      openApplications: permissions.canReviewApplications ? openApplicationCount(this.#state, project.slug, now) : null,
      followerCount: followerCount(this.#state, project.slug),
      hasActiveAdmin: activeAdmin,
      viewer,
      openHelpWantedRoles,
      helpWantedTags,
      tags: projectTags,
      updateCount,
      buzzCount,
      permissions,
    });
  }

  /**
   * Each project's most recent sign of life: an RSVP naming it, an update, or
   * a buzz item logged (specs/api/projects.md → `sort=activity`).
   */
  // Keyed by project slug.
  #lastActivity(): Map<string, string> {
    const latest = new Map<string, string>();
    const note = (projectSlug: string | undefined, at: string) => {
      if (!projectSlug) return;
      const prev = latest.get(projectSlug);
      if (!prev || at > prev) latest.set(projectSlug, at);
    };
    for (const r of this.#state.eventRsvps.values()) {
      // An RSVP still names its project by id (not a path field).
      if (r.plan === 'project' && r.projectId) note(this.#state.projects.get(r.projectId)?.slug, r.updatedAt);
    }
    for (const u of this.#state.projectUpdates.values()) note(u.projectSlug, u.createdAt);
    for (const b of this.#state.projectBuzz.values()) note(b.projectSlug, b.createdAt);
    return latest;
  }

  #serializeListItem(project: Project): ProjectListItem {
    const all = membersOfProject(this.#state, project.slug);
    const memberPeople = this.#getPeopleForMemberships(all);
    // Lists are public: a deactivated member is left out of members, admins and memberCount.
    const memberships = all.filter((m) => !memberPeople.get(m.personSlug)?.deletedAt);

    const openHelpWantedCount = [...(this.#state.helpWantedByProject.get(project.slug) ?? [])]
      .filter((rId) => this.#state.helpWantedRoles.get(rId)?.status === 'open').length;

    const tagAssignments = [...(this.#state.tagAssignmentsByTaggable.get(project.id) ?? [])]
      .map((taId) => this.#state.tagAssignments.get(taId))
      .filter((ta): ta is NonNullable<typeof ta> => ta !== undefined);

    return serializeProjectListItem(project, {
      memberships,
      memberPeople,
      openHelpWantedCount,
      tags: [],
      tagAssignments,
      allTags: this.#state.tags,
    });
  }

  #getMembershipsForProject(projectSlug: string): ProjectMembership[] {
    const mIds = this.#state.membershipsByProject.get(projectSlug) ?? new Set();
    return [...mIds]
      .map((id) => this.#state.projectMemberships.get(id))
      .filter((m): m is ProjectMembership => m !== undefined);
  }

  /** Member people keyed by slug (memberships reference people by slug). */
  #getPeopleForMemberships(memberships: ProjectMembership[]): Map<string, Person> {
    const map = new Map<string, Person>();
    for (const m of memberships) {
      const id = this.#state.personIdBySlug.get(m.personSlug);
      const p = id ? this.#state.people.get(id) : undefined;
      if (p) map.set(p.slug, p);
    }
    return map;
  }

  #getOpenHelpWantedRoles(projectSlug: string): HelpWantedRole[] {
    const rIds = this.#state.helpWantedByProject.get(projectSlug) ?? new Set();
    return [...rIds]
      .map((id) => this.#state.helpWantedRoles.get(id))
      .filter((r): r is HelpWantedRole => r !== undefined && r.status === 'open');
  }

  #getHelpWantedTags(roleIds: string[]): Map<string, Tag[]> {
    const map = new Map<string, Tag[]>();
    for (const roleId of roleIds) {
      const taIds = this.#state.tagAssignmentsByTaggable.get(roleId) ?? new Set();
      const tags = [...taIds]
        .map((taId) => this.#state.tagAssignments.get(taId))
        .filter((ta): ta is NonNullable<typeof ta> => ta?.taggableType === 'help_wanted_role')
        .map((ta) => this.#state.tags.get(ta.tagId))
        .filter((t): t is Tag => t !== undefined);
      map.set(roleId, tags);
    }
    return map;
  }

  #getTagsForEntity(entityId: string, type: 'project' | 'person' | 'help_wanted_role'): Tag[] {
    const taIds = this.#state.tagAssignmentsByTaggable.get(entityId) ?? new Set();
    return [...taIds]
      .map((taId) => this.#state.tagAssignments.get(taId))
      .filter((ta): ta is NonNullable<typeof ta> => ta?.taggableType === type)
      .map((ta) => this.#state.tags.get(ta.tagId))
      .filter((t): t is Tag => t !== undefined);
  }
}
