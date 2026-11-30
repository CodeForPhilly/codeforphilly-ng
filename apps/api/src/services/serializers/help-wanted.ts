/**
 * HelpWantedRole serializer.
 */
import type { HelpWantedRole, Person, Project, Tag, TagAssignment } from '@cfp/shared/schemas';
import type { HelpWantedPermissions } from '../permissions.js';
import { groupTagsByNamespace, renderMarkdown, serializePersonAvatar, type PersonAvatar, type TagItem } from './common.js';

export interface HelpWantedRoleResponse {
  readonly id: string;
  readonly project: { readonly slug: string; readonly title: string };
  readonly postedBy: PersonAvatar | null;
  readonly title: string;
  readonly description: string;
  readonly descriptionHtml: string;
  readonly commitmentHoursPerWeek: number | null;
  readonly status: string;
  readonly detailsUrl: string | null;
  readonly filledBy: PersonAvatar[];
  readonly filledAt: string | null;
  readonly closedAt: string | null;
  readonly tags: { topic: TagItem[]; tech: TagItem[] };
  readonly permissions: HelpWantedPermissions;
  /** The caller's standing on the project, for the card's button; null when signed out. */
  readonly viewer: { readonly state: 'follower' | 'applicant' | 'member' | null; readonly appliedForThis: boolean } | null;
  readonly projectHasActiveAdmin: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export function serializeHelpWantedRole(
  role: HelpWantedRole,
  opts: {
    project: Project;
    postedBy: Person | null;
    filledBy: Person[];
    tagAssignments: TagAssignment[];
    allTags: Map<string, Tag>;
    permissions: HelpWantedPermissions;
    viewer: HelpWantedRoleResponse['viewer'];
    projectHasActiveAdmin: boolean;
  },
): HelpWantedRoleResponse {
  const roleTags = opts.tagAssignments
    .filter((ta) => ta.taggableType === 'help_wanted_role' && ta.taggableId === role.id)
    .map((ta) => opts.allTags.get(ta.tagId))
    .filter((t): t is Tag => t !== undefined);

  const tagsByNamespace = groupTagsByNamespace(roleTags);

  return {
    id: role.id,
    project: { slug: opts.project.slug, title: opts.project.title },
    postedBy: serializePersonAvatar(opts.postedBy),
    title: role.title,
    description: role.description,
    descriptionHtml: renderMarkdown(role.description).html,
    commitmentHoursPerWeek: role.commitmentHoursPerWeek ?? null,
    status: role.status,
    detailsUrl: role.detailsUrl ?? null,
    filledBy: opts.filledBy.map(serializePersonAvatar).filter((a): a is PersonAvatar => a !== null),
    filledAt: role.filledAt ?? null,
    closedAt: role.closedAt ?? null,
    tags: { topic: tagsByNamespace.topic, tech: tagsByNamespace.tech },
    permissions: opts.permissions,
    viewer: opts.viewer,
    projectHasActiveAdmin: opts.projectHasActiveAdmin,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
  };
}
