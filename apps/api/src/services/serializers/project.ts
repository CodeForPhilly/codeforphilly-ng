/**
 * Project serializers: ProjectListItem and Project (detail) shapes.
 */
import type {
  HelpWantedRole,
  Person,
  Project,
  ProjectMembership,
  Tag,
  TagAssignment,
} from '@cfp/shared/schemas';
import { renderMarkdown } from './common.js';
import type { ProjectPermissions } from '../permissions.js';
import { compareMembers } from '../memberships.js';
import {
  groupTagsByNamespace,
  serializePersonAvatar,
  serializeTagItem,
  truncate,
  type PersonAvatar,
  type TagItem,
} from './common.js';

export interface ProjectListItem {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly stage: string;
  readonly overviewExcerpt: string;
  /** Members with `isAdmin`, by `joinedAt`. */
  readonly admins: PersonAvatar[];
  readonly memberCount: number;
  readonly members: PersonAvatar[];
  readonly links: {
    readonly usersUrl: string | null;
    readonly developersUrl: string | null;
    readonly chatChannel: string | null;
  };
  readonly openHelpWantedCount: number;
  readonly tags: TagItem[];
  readonly updatedAt: string;
}

/** specs/api/projects-members.md → ProjectMembership response shape. */
export interface ProjectMembershipResponse {
  readonly id: string;
  readonly projectSlug: string;
  readonly person: PersonAvatar;
  readonly role: string | null;
  readonly isAdmin: boolean;
  /** Shown only to project admins and staff; `null` for everyone else. */
  readonly via: string | null;
  readonly joinedAt: string;
}

/** The caller's own record (specs/api/projects.md → Project shape `viewer`). */
export interface ProjectViewer {
  readonly state: 'follower' | 'applicant' | 'member';
  readonly isAdmin: boolean;
  readonly muted: boolean;
  readonly application: unknown | null;
  readonly reapplyAfter: string | null;
}

export interface ProjectDetail {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly overview: string | null;
  readonly overviewHtml: string;
  readonly stage: string;
  readonly stageProgress: number;
  readonly memberships: ProjectMembershipResponse[];
  /** Records in state follower or applicant, deactivated people left out. No names. */
  readonly followerCount: number;
  readonly hasActiveAdmin: boolean;
  readonly viewer: ProjectViewer | null;
  readonly openHelpWantedRoles: HelpWantedRoleSummary[];
  readonly tags: { topic: TagItem[]; tech: TagItem[]; event: TagItem[] };
  readonly links: {
    readonly usersUrl: string | null;
    readonly developersUrl: string | null;
    readonly chatChannel: string | null;
  };
  readonly counts: {
    readonly updates: number;
    readonly buzz: number;
    readonly members: number;
    readonly followers: number;
    /** `null` unless the caller is a project admin or staff. */
    readonly openApplications: number | null;
  };
  readonly permissions: ProjectPermissions;
  readonly featured: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface HelpWantedRoleSummary {
  readonly id: string;
  readonly title: string;
  readonly commitmentHoursPerWeek: number | null;
  readonly status: string;
  readonly tags: { topic: TagItem[]; tech: TagItem[] };
}

const STAGE_ORDER = [
  'commenting',
  'bootstrapping',
  'prototyping',
  'testing',
  'maintaining',
  'drifting',
  'hibernating',
] as const;

function stageProgress(stage: string): number {
  const idx = STAGE_ORDER.indexOf(stage as (typeof STAGE_ORDER)[number]);
  if (idx < 0) return 0;
  return idx / (STAGE_ORDER.length - 1);
}

/** One member record in the public response shape. */
export function serializeProjectMembership(
  m: ProjectMembership,
  person: Person | undefined,
  opts: { showVia: boolean },
): ProjectMembershipResponse {
  return {
    id: m.id,
    projectSlug: m.projectSlug,
    // Not the "Deactivated user" placeholder: a membership is not content. Only
    // project admins and staff are ever served a deactivated member's row,
    // and they see who it is (project-membership.md → Spam and deactivated accounts).
    person: person?.deletedAt
      ? {
          slug: person.slug,
          fullName: person.fullName,
          avatarUrl: person.avatarKey ? `/api/attachments/${person.avatarKey}` : null,
          deactivated: true,
        }
      : (serializePersonAvatar(person) ?? { slug: null, fullName: 'Unknown', avatarUrl: null }),
    role: m.role ?? null,
    isAdmin: m.isAdmin === true,
    via: opts.showVia ? (m.via ?? null) : null,
    joinedAt: m.joinedAt ?? m.createdAt,
  };
}

export function serializeProjectListItem(
  project: Project,
  opts: {
    /** `state = member` records only. */
    memberships: ProjectMembership[];
    memberPeople: Map<string, Person>;
    openHelpWantedCount: number;
    tags: Tag[];
    tagAssignments: TagAssignment[];
    allTags: Map<string, Tag>;
  },
): ProjectListItem {
  const { excerpt: rawExcerpt } = project.overview
    ? renderMarkdown(project.overview)
    : { excerpt: '' };

  const overviewExcerpt = truncate(rawExcerpt, 600);

  const projectTags = opts.tagAssignments
    .filter((ta) => ta.taggableType === 'project' && ta.taggableId === project.id)
    .map((ta) => opts.allTags.get(ta.tagId))
    .filter((t): t is Tag => t !== undefined);

  // First 10 members: admins first, then role, then full name.
  const sortedMemberships = [...opts.memberships].sort(compareMembers(opts.memberPeople));
  const admins = opts.memberships
    .filter((m) => m.isAdmin)
    .sort((a, b) => (a.joinedAt ?? '').localeCompare(b.joinedAt ?? ''))
    .map((m) => serializePersonAvatar(opts.memberPeople.get(m.personSlug)))
    .filter((a): a is PersonAvatar => a !== null);

  const members = sortedMemberships
    .slice(0, 10)
    .map((m) => opts.memberPeople.get(m.personSlug))
    .filter((p): p is Person => p !== undefined)
    .map(serializePersonAvatar)
    .filter((a): a is PersonAvatar => a !== null);

  return {
    id: project.id,
    slug: project.slug,
    title: project.title,
    summary: project.summary ?? null,
    stage: project.stage,
    overviewExcerpt,
    admins,
    memberCount: opts.memberships.length,
    members,
    links: {
      usersUrl: project.usersUrl ?? null,
      developersUrl: project.developersUrl ?? null,
      chatChannel: project.chatChannel ?? null,
    },
    openHelpWantedCount: opts.openHelpWantedCount,
    tags: projectTags.map(serializeTagItem),
    updatedAt: project.updatedAt,
  };
}

export function serializeProjectDetail(
  project: Project,
  opts: {
    /** `state = member` records only. */
    memberships: ProjectMembership[];
    memberPeople: Map<string, Person>;
    /** Show each member's `via` (project admins and staff). */
    showVia: boolean;
    openApplications: number | null;
    followerCount: number;
    hasActiveAdmin: boolean;
    viewer: ProjectViewer | null;
    openHelpWantedRoles: HelpWantedRole[];
    helpWantedTags: Map<string, Tag[]>;
    tags: Tag[];
    updateCount: number;
    buzzCount: number;
    permissions: ProjectPermissions;
  },
): ProjectDetail {
  const overviewHtml = project.overview ? renderMarkdown(project.overview).html : '';

  const tagsByNamespace = groupTagsByNamespace(opts.tags);

  const memberships: ProjectMembershipResponse[] = [...opts.memberships]
    .sort(compareMembers(opts.memberPeople))
    .map((m) => serializeProjectMembership(m, opts.memberPeople.get(m.personSlug), { showVia: opts.showVia }));

  const openHelpWantedRoles: HelpWantedRoleSummary[] = opts.openHelpWantedRoles.map((role) => {
    const roleTags = opts.helpWantedTags.get(role.id) ?? [];
    const grouped = groupTagsByNamespace(roleTags);
    return {
      id: role.id,
      title: role.title,
      commitmentHoursPerWeek: role.commitmentHoursPerWeek ?? null,
      status: role.status,
      tags: { topic: grouped.topic, tech: grouped.tech },
    };
  });

  return {
    id: project.id,
    slug: project.slug,
    title: project.title,
    summary: project.summary ?? null,
    overview: project.overview ?? null,
    overviewHtml,
    stage: project.stage,
    stageProgress: stageProgress(project.stage),
    memberships,
    followerCount: opts.followerCount,
    hasActiveAdmin: opts.hasActiveAdmin,
    viewer: opts.viewer,
    openHelpWantedRoles,
    tags: tagsByNamespace,
    links: {
      usersUrl: project.usersUrl ?? null,
      developersUrl: project.developersUrl ?? null,
      chatChannel: project.chatChannel ?? null,
    },
    counts: {
      updates: opts.updateCount,
      buzz: opts.buzzCount,
      // Active members only, whoever is asking.
      members: opts.memberships.filter((m) => !opts.memberPeople.get(m.personSlug)?.deletedAt).length,
      followers: opts.followerCount,
      openApplications: opts.openApplications,
    },
    permissions: opts.permissions,
    featured: project.featured,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    deletedAt: project.deletedAt ?? null,
  };
}
