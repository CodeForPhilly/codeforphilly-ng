import { z } from 'zod';

import { references } from '../references.js';

const datetime = () => z.string().datetime({ offset: true });

export const MEMBERSHIP_STATES = ['follower', 'applicant', 'member'] as const;
export type MembershipState = (typeof MEMBERSHIP_STATES)[number];

export const MEMBERSHIP_VIAS = ['created', 'added', 'application', 'legacy'] as const;
export type MembershipVia = (typeof MEMBERSHIP_VIAS)[number];

export const APPLICATION_STATUSES = ['open', 'accepted', 'closed'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Offer length bound (specs/behaviors/project-membership.md → Applying). */
export const APPLICATION_OFFER_MAX = 1500;

/**
 * A person's latest application to a project, kept on the membership record
 * after it is decided (specs/data-model.md → ProjectMembership).
 */
export const ProjectApplicationSchema = z.object({
  status: z.enum(APPLICATION_STATUSES),
  roleIds: z.array(z.string().uuid()).default([]),
  offer: z.string().min(1).max(APPLICATION_OFFER_MAX).nullable().optional(),
  submittedAt: datetime(),
  visibleAt: datetime(),
  notifiedAt: datetime().nullable().optional(),
  remindedAt: datetime().nullable().optional(),
  decidedById: z.string().uuid().nullable().optional(),
  decidedAt: datetime().nullable().optional(),
  decidedVia: z.enum(['site', 'agent']).nullable().optional(),
  agentGrantId: z.string().uuid().nullable().optional(),
  closedBy: z.enum(['admin', 'applicant', 'site']).nullable().optional(),
  closedAt: datetime().nullable().optional(),
});

export type ProjectApplication = z.infer<typeof ProjectApplicationSchema>;

/**
 * A person's one relationship to a project: follower, applicant or member
 * (specs/behaviors/project-membership.md). Keyed on disk by both handles
 * (`project-memberships/${projectSlug}/${personSlug}`), so it references
 * both by slug (specs/data-model.md → References).
 *
 * The cross-field validators of specs/data-model.md run here; the published
 * contract carries only the field shapes.
 */
export const ProjectMembershipSchema = z
  .object({
    id: z.string().uuid(),
    projectSlug: z.string().min(1).meta(references('projects.slug')),
    personSlug: z.string().min(1).meta(references('people.slug')),
    state: z.enum(MEMBERSHIP_STATES),
    isAdmin: z.boolean().default(false),
    role: z.string().nullable().optional(),
    via: z.enum(MEMBERSHIP_VIAS).nullable().optional(),
    muted: z.boolean().default(false),
    followedAt: datetime(),
    joinedAt: datetime().nullable().optional(),
    application: ProjectApplicationSchema.nullable().optional(),
    createdAt: datetime(),
    updatedAt: datetime(),
  })
  .superRefine((m, ctx) => {
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };
    const member = m.state === 'member';
    if (m.isAdmin && !member) issue(['isAdmin'], 'isAdmin is true only when state = member');
    if (member) {
      if (m.via == null) issue(['via'], 'via is required when state = member');
      if (m.joinedAt == null) issue(['joinedAt'], 'joinedAt is required when state = member');
    } else {
      if (m.role != null) issue(['role'], 'role is present only when state = member');
      if (m.via != null) issue(['via'], 'via is present only when state = member');
      if (m.joinedAt != null) issue(['joinedAt'], 'joinedAt is present only when state = member');
    }
    const app = m.application ?? null;
    if ((m.state === 'applicant') !== (app?.status === 'open')) {
      issue(['state'], 'state = applicant iff application.status = open');
    }
    if (app) {
      if (app.roleIds.length === 0 && app.offer == null) {
        issue(['application', 'offer'], 'offer is required when no need is selected');
      }
      const closed = app.status === 'closed';
      if (closed !== (app.closedBy != null) || closed !== (app.closedAt != null)) {
        issue(['application', 'closedBy'], 'closedBy and closedAt are present iff status = closed');
      }
      if ((app.status === 'accepted' || app.closedBy === 'admin') && app.decidedById == null) {
        issue(['application', 'decidedById'], 'decidedById is required when accepted or closed by an admin');
      }
    }
  });

export type ProjectMembership = z.infer<typeof ProjectMembershipSchema>;
