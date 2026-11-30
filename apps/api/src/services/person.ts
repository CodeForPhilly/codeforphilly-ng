/**
 * PersonService — read operations against in-memory state.
 */
import type { Person, Project, ProjectMembership, ProjectUpdate } from '@cfp/shared/schemas';
import type { InMemoryState } from '../store/memory/state.js';
import type { FtsEngine } from '../store/fts.js';
import type { PrivateStore } from '../store/private/interface.js';
import { getPeopleFacets, type PeopleFacets } from '../store/memory/facets.js';
import type { CallerSession } from './permissions.js';
import { computePersonPermissions } from './permissions.js';
import {
  serializePersonDetail,
  serializePersonListItem,
  type PersonDetail,
  type PersonListItem,
} from './serializers/person.js';

export interface PersonListOptions {
  readonly q?: string;
  readonly tag?: string[];
  readonly accountLevel?: string;
  readonly sort?: string;
  readonly page?: number;
  readonly perPage?: number;
}

export interface PersonListResult {
  readonly items: PersonListItem[];
  readonly totalItems: number;
  readonly facets: PeopleFacets;
}

const ALLOWED_SORT_KEYS = new Set(['createdAt', 'fullName']);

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

function comparePeople(a: Person, b: Person, sortSpec: Array<{ key: string; desc: boolean }>): number {
  for (const { key, desc } of sortSpec) {
    let cmp = 0;
    if (key === 'fullName') {
      cmp = a.fullName.localeCompare(b.fullName);
    } else if (key === 'createdAt') {
      cmp = a.createdAt.localeCompare(b.createdAt);
    }
    if (cmp !== 0) return desc ? -cmp : cmp;
  }
  return 0;
}

export class PersonService {
  readonly #state: InMemoryState;
  readonly #fts: FtsEngine;
  readonly #privateStore: PrivateStore;

  constructor(state: InMemoryState, fts: FtsEngine, privateStore: PrivateStore) {
    this.#state = state;
    this.#fts = fts;
    this.#privateStore = privateStore;
  }

  list(
    opts: PersonListOptions,
    caller?: CallerSession,
  ): PersonListResult | { error: 'invalid_sort' | 'invalid_filter' } {
    const sortSpec = parseSortSpec(opts.sort ?? '-createdAt');
    if (!sortSpec) return { error: 'invalid_sort' };

    const facets = getPeopleFacets(this.#state);

    const isStaff =
      caller?.accountLevel === 'staff' || caller?.accountLevel === 'administrator';

    // accountLevel filter is staff-only
    if (opts.accountLevel && !isStaff) {
      return { items: [], totalItems: 0, facets };
    }

    let ftsSlugs: Set<string> | null = null;
    if (opts.q) {
      const slugs = this.#fts.searchPeople(opts.q);
      ftsSlugs = new Set(slugs);
    }

    let filterTagIds: Set<string> | undefined;
    if (opts.tag && opts.tag.length > 0) {
      filterTagIds = new Set();
      for (const handle of opts.tag) {
        const tagId = this.#state.tagIdByHandle.get(handle);
        if (tagId) filterTagIds.add(tagId);
      }
    }

    const filtered = [...this.#state.people.values()].filter((p) => {
      if (p.deletedAt && !isStaff) return false;

      if (ftsSlugs && !ftsSlugs.has(p.slug)) return false;

      if (opts.accountLevel && p.accountLevel !== opts.accountLevel) return false;

      if (filterTagIds && filterTagIds.size > 0) {
        const personAssignments = this.#state.tagAssignmentsByTaggable.get(p.id);
        if (!personAssignments) return false;
        const personTagIds = new Set(
          [...personAssignments]
            .map((taId) => this.#state.tagAssignments.get(taId)?.tagId)
            .filter((id): id is string => id !== undefined),
        );
        for (const tagId of filterTagIds) {
          if (!personTagIds.has(tagId)) return false;
        }
      }

      return true;
    });

    filtered.sort((a, b) => comparePeople(a, b, sortSpec));

    const totalItems = filtered.length;
    const page = Math.max(1, opts.page ?? 1);
    const perPage = Math.min(100, Math.max(1, opts.perPage ?? 30));
    const slice = filtered.slice((page - 1) * perPage, page * perPage);

    const items = slice.map((person) => this.#serializeListItem(person));

    return { items, totalItems, facets };
  }

  /**
   * `opts.moderationReader` is an agent reading the roster detail
   * (specs/api/moderation.md → Agent callers): it sees what staff see of the
   * record — deactivated people, `deletedAt`, the real `accountLevel` — but
   * never the email, and holds no permissions.
   */
  async get(
    slug: string,
    caller?: CallerSession,
    opts: { readonly moderationReader?: boolean } = {},
  ): Promise<PersonDetail | null> {
    const personId = this.#state.personIdBySlug.get(slug);
    if (!personId) return null;
    const person = this.#state.people.get(personId);
    if (!person) return null;

    const isStaff =
      caller?.accountLevel === 'staff' || caller?.accountLevel === 'administrator';
    const isSelfCaller = caller?.id === person.id;
    const moderationReader = opts.moderationReader === true;
    // Deactivated profiles 404 for everyone except staff and the person
    // themselves (self may view to reactivate). Per specs/behaviors/person-lifecycle.md.
    if (person.deletedAt && !isStaff && !isSelfCaller && !moderationReader) return null;

    const memberships = this.#getMembershipsForPerson(person.slug);
    const projectsMap = this.#getProjectsForMemberships(memberships);

    const recentUpdates = this.#getRecentUpdates(person.id);
    const updatesProjectsMap = this.#getProjectsForUpdates(recentUpdates);

    const tagAssignments = [...(this.#state.tagAssignmentsByTaggable.get(person.id) ?? [])]
      .map((taId) => this.#state.tagAssignments.get(taId))
      .filter((ta): ta is NonNullable<typeof ta> => ta !== undefined);

    const permissions = computePersonPermissions(caller, person);

    // email is gated to self + staff per specs/screens/person-detail.md.
    // The private-store read only happens when the caller is allowed to
    // see it — anonymous reads stay free of any private-store touch.
    const isSelf = caller?.id === person.id;
    let visibleEmail: string | null = null;
    if (isSelf || isStaff) {
      const profile = await this.#privateStore.getProfile(person.id);
      visibleEmail = profile?.email ?? null;
    }

    return serializePersonDetail(person, {
      memberships,
      projectsMap,
      recentUpdates,
      updatesProjectsMap,
      tagAssignments,
      allTags: this.#state.tags,
      permissions,
      callerAccountLevel: moderationReader ? 'staff' : caller?.accountLevel,
      callerPersonId: caller?.id,
      visibleEmail,
    });
  }

  #serializeListItem(person: Person): PersonListItem {
    const memberships = this.#getMembershipsForPerson(person.slug);
    const memberOfCount = memberships.length;
    const adminOfCount = memberships.filter((m) => m.isAdmin).length;

    const tagAssignments = [...(this.#state.tagAssignmentsByTaggable.get(person.id) ?? [])]
      .map((taId) => this.#state.tagAssignments.get(taId))
      .filter((ta): ta is NonNullable<typeof ta> => ta !== undefined);

    return serializePersonListItem(person, {
      memberOfCount,
      adminOfCount,
      tagAssignments,
      allTags: this.#state.tags,
    });
  }

  /**
   * The person's `member` records, admin first then newest joined. Follows
   * and applications are never listed, on anyone's profile.
   */
  #getMembershipsForPerson(personSlug: string): ProjectMembership[] {
    const mIds = this.#state.membershipsByPerson.get(personSlug) ?? new Set();
    return [...mIds]
      .map((id) => this.#state.projectMemberships.get(id))
      .filter((m): m is ProjectMembership => m !== undefined && m.state === 'member')
      .sort((a, b) =>
        a.isAdmin !== b.isAdmin ? (a.isAdmin ? -1 : 1) : (b.joinedAt ?? '').localeCompare(a.joinedAt ?? ''),
      );
  }

  #getProjectsForMemberships(memberships: ProjectMembership[]): Map<string, Project> {
    const map = new Map<string, Project>();
    for (const m of memberships) {
      const id = this.#state.projectIdBySlug.get(m.projectSlug);
      const p = id ? this.#state.projects.get(id) : undefined;
      if (p && !p.deletedAt) map.set(p.slug, p);
    }
    return map;
  }

  #getRecentUpdates(personId: string): ProjectUpdate[] {
    return [...this.#state.projectUpdates.values()]
      .filter((u) => u.authorId === personId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5);
  }

  #getProjectsForUpdates(updates: ProjectUpdate[]): Map<string, Project> {
    const map = new Map<string, Project>();
    for (const u of updates) {
      const id = this.#state.projectIdBySlug.get(u.projectSlug);
      const p = id ? this.#state.projects.get(id) : undefined;
      if (p) map.set(p.slug, p);
    }
    return map;
  }
}
