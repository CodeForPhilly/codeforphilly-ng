/**
 * Read helpers over the one-record membership model
 * (specs/behaviors/project-membership.md). Every caller that asks "who is on
 * this project", "who runs it" or "does it have an active admin" goes
 * through here, so the state rules live in one place.
 */
import type { Person, PrivateProfile, ProjectMembership } from '@cfp/shared/schemas';

import { personBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';

/** Every record on a project, in any state. */
export function membershipsOfProject(state: InMemoryState, projectSlug: string): ProjectMembership[] {
  const out: ProjectMembership[] = [];
  for (const id of state.membershipsByProject.get(projectSlug) ?? []) {
    const m = state.projectMemberships.get(id);
    if (m) out.push(m);
  }
  return out;
}

/** Every record a person holds, in any state. */
export function membershipsOfPerson(state: InMemoryState, personSlug: string): ProjectMembership[] {
  const out: ProjectMembership[] = [];
  for (const id of state.membershipsByPerson.get(personSlug) ?? []) {
    const m = state.projectMemberships.get(id);
    if (m) out.push(m);
  }
  return out;
}

/** The one record (projectSlug, personSlug), if any. */
export function membershipOf(
  state: InMemoryState,
  projectSlug: string,
  personSlug: string,
): ProjectMembership | undefined {
  for (const id of state.membershipsByPerson.get(personSlug) ?? []) {
    const m = state.projectMemberships.get(id);
    if (m && m.projectSlug === projectSlug) return m;
  }
  return undefined;
}

/** `state = member` records of a project. */
export function membersOfProject(state: InMemoryState, projectSlug: string): ProjectMembership[] {
  return membershipsOfProject(state, projectSlug).filter((m) => m.state === 'member');
}

/** The `project-admin` marker: a `member` record with `isAdmin`. */
export function isProjectAdmin(state: InMemoryState, projectSlug: string, personSlug: string): boolean {
  return state.adminsByProject.get(projectSlug)?.has(personSlug) ?? false;
}

/** The `member` marker: a record in state `member`. */
export function isProjectMember(state: InMemoryState, projectSlug: string, personSlug: string): boolean {
  return membershipOf(state, projectSlug, personSlug)?.state === 'member';
}

/**
 * The project's follower count: records in state follower or applicant
 * whose person is not deactivated (specs/api/projects.md → Project shape).
 */
export function followerCount(state: InMemoryState, projectSlug: string): number {
  let n = 0;
  for (const m of membershipsOfProject(state, projectSlug)) {
    if (m.state === 'member') continue;
    const p = personBySlug(state, m.personSlug);
    if (p && !p.deletedAt) n += 1;
  }
  return n;
}

/** Admins of a project as people, deactivated ones included. */
export function adminPeople(state: InMemoryState, projectSlug: string): Person[] {
  const out: Person[] = [];
  for (const slug of state.adminsByProject.get(projectSlug) ?? []) {
    const p = personBySlug(state, slug);
    if (p) out.push(p);
  }
  return out;
}

/**
 * Admins who are not deactivated. The last-admin rule
 * (project-membership.md → The last admin) counts these.
 */
export function activeAdminSlugs(state: InMemoryState, projectSlug: string): string[] {
  return adminPeople(state, projectSlug)
    .filter((p) => !p.deletedAt)
    .map((p) => p.slug);
}

/**
 * Whether a change that takes `personSlug` out of the admins leaves the
 * project with no admin who is an active member.
 */
export function wouldLeaveNoActiveAdmin(state: InMemoryState, projectSlug: string, personSlug: string): boolean {
  if (!isProjectAdmin(state, projectSlug, personSlug)) return false;
  return activeAdminSlugs(state, projectSlug).every((slug) => slug === personSlug);
}

/** A private profile's address works: present and not marked inactive by a bounce. */
export function hasDeliverableEmail(profile: PrivateProfile | null | undefined): boolean {
  return Boolean(profile?.email) && profile?.emailBounce?.inactive !== true;
}

/**
 * A verified Slack link on the profile (specs/api/slack-link.md). The field
 * arrives with the Slack-linking plan; until then no profile carries it.
 */
export function hasSlackLink(profile: PrivateProfile | null | undefined): boolean {
  const slack = (profile as { slack?: unknown } | null | undefined)?.slack;
  return slack !== undefined && slack !== null;
}

/**
 * The admins who can actually hear about the project: not deactivated, and
 * reachable by a deliverable email or a linked Slack account
 * (project-membership.md → Applying, condition 3).
 */
export async function activeAdmins(
  state: InMemoryState,
  privateStore: PrivateStore,
  projectSlug: string,
): Promise<Array<{ person: Person; profile: PrivateProfile | null }>> {
  const out: Array<{ person: Person; profile: PrivateProfile | null }> = [];
  for (const person of adminPeople(state, projectSlug)) {
    if (person.deletedAt) continue;
    const profile = await privateStore.getProfile(person.id);
    if (hasDeliverableEmail(profile) || hasSlackLink(profile)) out.push({ person, profile });
  }
  return out;
}

export async function hasActiveAdmin(
  state: InMemoryState,
  privateStore: PrivateStore,
  projectSlug: string,
): Promise<boolean> {
  return (await activeAdmins(state, privateStore, projectSlug)).length > 0;
}

/** Member ordering: admins first, then `role` ascending (unlabelled last), then full name. */
export function compareMembers(
  peopleBySlug: ReadonlyMap<string, Person>,
): (a: ProjectMembership, b: ProjectMembership) => number {
  return (a, b) => {
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    const ra = a.role ?? '';
    const rb = b.role ?? '';
    if (ra !== rb) {
      if (!ra) return 1;
      if (!rb) return -1;
      return ra.localeCompare(rb);
    }
    const na = peopleBySlug.get(a.personSlug)?.fullName ?? '';
    const nb = peopleBySlug.get(b.personSlug)?.fullName ?? '';
    return na.localeCompare(nb);
  };
}
