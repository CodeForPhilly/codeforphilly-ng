---
status: in-progress
depends: [membership-admins]
specs:
  - specs/behaviors/project-membership.md
  - specs/api/projects-applications.md
  - specs/api/projects.md
  - specs/api/moderation.md
  - specs/behaviors/person-lifecycle.md
  - specs/screens/project-detail.md
  - specs/screens/project-applications.md
  - specs/screens/admin-members.md
---

# Plan: Apply to join, with email to admins

## Scope

The application flow on the site, with email as the only channel: a person
applies (selecting open needs and/or writing an offer), the project's active
admins are emailed, and an admin accepts or closes it on the Applications
screen.

**In:**

- `POST /api/projects/:slug/applications`, `…/mine/close`, `GET …/applications`,
  `…/:personSlug/accept`, `…/:personSlug/close`, with every error in the API
  spec; `roleIds` validated against the project's open needs.
- Re-apply wait (30 days after an admin close), the 3-open and 5-per-day
  limits, the 24-hour new-account hold (`visibleAt`).
- The sweep: notify at `visibleAt` (`notifiedAt`), 14-day reminder
  (`remindedAt`), close for age at 30 days (`closedBy = site`, one commit per
  run by `cfp-api`).
- Emails: new application and reminder to each active admin (addresses read
  from private profiles at send time); accepted, closed-by-admin (with the
  unstored note) and closed-for-age to the applicant.
- `hasActiveAdmin` gates Apply; the no-active-admin message.
- `viewer.application`, `viewer.reapplyAfter`, `permissions.canApply`,
  `canReviewApplications`, `counts.openApplications`.
- Hidden applications of deactivated applicants; purge deletes them.
- Screens: the Applications screen; the apply form; Join block applicant and
  re-apply rows; "Applications (N)" action.
- `applications` in the moderation footprint and on `/admin/members`.

**Out:** "mark filled" on accept and need-card Apply buttons
([`needs-on-applications`](needs-on-applications.md)); agent feed and
decisions ([`agent-application-feed`](agent-application-feed.md),
[`agent-decide-on-behalf`](agent-decide-on-behalf.md)).

## Implements

- [project-membership.md](../specs/behaviors/project-membership.md) — apply, accept, close transitions; Re-apply limits; Applying; New-account hold; What admins see; Accepting (without fills); Closing; Spam and deactivated accounts; Notifications (application rows)
- [projects-applications.md](../specs/api/projects-applications.md) — all endpoints, shapes, sweeps
- [projects.md](../specs/api/projects.md) — `viewer`, `hasActiveAdmin`, application permissions and counts
- [moderation.md](../specs/api/moderation.md), [admin-members.md](../specs/screens/admin-members.md) — `applications` footprint
- [person-lifecycle.md](../specs/behaviors/person-lifecycle.md) — deactivation hides applications
- [project-detail.md](../specs/screens/project-detail.md), [project-applications.md](../specs/screens/project-applications.md)

## Approach

1. Application write service over the membership record; each transition one
   commit; commit bodies never quote `offer` or `note`.
2. `openApplications` index ordered by `visibleAt`; the sweep runs daily and
   shortly after boot, like event reminders, and records `notifiedAt` /
   `remindedAt` in its own commit before sending.
3. One notifier method per email kind; one resolver `activeAdminRecipients(slug)`
   that reads each admin's private-profile email and skips undeliverable ones.
   This is the fix for the old null-recipient defect, so it gets its own test.
4. Applicant facts (`accountCreatedAt`, `hasGitHubLink`, `memberOf`) from
   public records only.
5. Web: apply form (needs as checkboxes, offer box, the visibility note),
   Applications screen with Accept and Close application dialogs, Join block
   rows. Copy follows the screen's principles: never "declined" or "rejected".

## Validation

- [ ] Tests: apply from no record and from follower → `applicant`, `application.status = open`; second apply → `409 application_open`; member → `409 already_member`; no active admin → `409 no_active_admin`; empty `roleIds` without `offer` → `422`; a closed or foreign role id → `422`
- [ ] Tests: admin close → `follower`, `closedBy = admin`, `decidedById` set; re-apply within 30 days → `409 reapply_too_soon` with `reapplyAfter`; after applicant close or close-for-age, re-apply succeeds at once
- [ ] Tests: the 4th open application site-wide and the 6th in 24 hours return `429`
- [ ] Tests: an account under 24 hours old applies; the application is not listed to admins and no email goes until `visibleAt`; the sweep then notifies once
- [ ] Tests: the sweep sends the 14-day reminder once and closes at 30 days in one `cfp-api` commit; a second run the same day does nothing
- [ ] Notifier test double: a new visible application emails every active admin of the project and no one else; an admin with a hard-bounced address is skipped; the close note appears in the applicant's email and in no record, commit message or log line
- [ ] A deactivated applicant's application disappears from the list, counts and emails, and returns unchanged on reactivation; purge deletes it
- [ ] The project page shows the no-active-admin message (with `/chat` link) instead of Apply on a fixture project whose only admin is deactivated
- [ ] Applications screen: project admin and staff see it; a plain member gets 403
- [ ] Browser: apply as a new user with an offer, see "Application sent"; as the admin, accept from the Applications screen and see the person in Members; repeat and close, and see the applicant return to "Following ✓" with the re-apply date
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Postmark.** New email kinds go through the existing server token and stream; that production has the sender and stream for them is unverified. Send one of each on sandbox before release.
- **Applications into the void.** Admins with a working address who never read mail will see applications close for age. The applicant email says so kindly; the agent feed's staff nudge is the backstop.
- **Applications in the public data repo.** Offer text is public to anyone with the data repo. The site's visibility rule does not change that; the apply form's note says who sees it on the site.

## Notes

## Follow-ups
