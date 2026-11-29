---
status: done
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
pr: 269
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

- [x] Tests: apply from no record and from follower → `applicant`, `application.status = open`; second apply → `409 application_open`; member → `409 already_member`; no active admin → `409 no_active_admin`; empty `roleIds` without `offer` → `422`; a closed or foreign role id → `422`
- [x] Tests: admin close → `follower`, `closedBy = admin`, `decidedById` set; re-apply within 30 days → `409 reapply_too_soon` with `reapplyAfter`; after applicant close or close-for-age, re-apply succeeds at once
- [x] Tests: the 4th open application site-wide and the 6th in 24 hours return `429`
- [x] Tests: an account under 24 hours old applies; the application is not listed to admins and no email goes until `visibleAt`; the sweep then notifies once
- [x] Tests: the sweep sends the 14-day reminder once and closes at 30 days in one `cfp-api` commit; a second run the same day does nothing
- [x] Notifier test double: a new visible application emails every active admin of the project and no one else; an admin with a hard-bounced address is skipped; the close note appears in the applicant's email and in no record, commit message or log line
- [x] A deactivated applicant's application disappears from the list, counts and emails, and returns unchanged on reactivation; purge deletes it
- [x] The project page shows the no-active-admin message (with `/chat` link) instead of Apply on a fixture project whose only admin is deactivated
- [x] Applications screen: project admin and staff see it; a plain member gets 403
- [x] Browser: apply as a new user with an offer, see "Application sent"; as the admin, accept from the Applications screen and see the person in Members; repeat and close, and see the applicant return to "Following ✓" with the re-apply date
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Postmark.** New email kinds go through the existing server token and stream; that production has the sender and stream for them is unverified. Send one of each on sandbox before release.
- **Applications into the void.** Admins with a working address who never read mail will see applications close for age. The applicant email says so kindly; the agent feed's staff nudge is the backstop.
- **Applications in the public data repo.** Offer text is public to anyone with the data repo. The site's visibility rule does not change that; the apply form's note says who sees it on the site.

## Notes

- **Operator decision during this plan: deactivated members.** The operator
  reversed the placeholder rule this PR first wrote (`4df3ad1`): a
  membership is not content, so a deactivated member is left out of every
  public member list and count, and the project's admins and staff see the
  row with the person's name and a "Deactivated" label so they know which
  member they approved went away and can remove it (the one members act
  allowed on a deactivated person). Authored content keeps the "Deactivated
  user" placeholder for everyone. Spec in `017b714`, code in `476556a` and
  `9214cb4`, tests in `tests/deactivated-members.test.ts`. It touches the
  closed [`membership-admins`](membership-admins.md) area and is recorded
  here because that plan is frozen. **The operator may still adjust this
  point** (for instance whether staff and admins should see the row on the
  public page itself or only in Manage Members).
- **Sweep cadence.** The spec says the sweep runs "daily, and shortly after
  boot". It runs 30 seconds after boot and then hourly, so a held
  application reaches admins within an hour of its `visibleAt` rather than up
  to a day late. Every step is idempotent (`notifiedAt`, `remindedAt`, the
  close), so the extra runs do nothing but look.
- **Commits.** Apply, accept and both closes are one commit each with the
  default `<actor>: <METHOD> <path>` message, so neither the offer nor the
  note ever reaches a commit; closes add `Closed-By`. The sweep writes at
  most two commits per run as `cfp-api`: the closes for age (listing
  `project/person` slugs, `Action: project-membership.close`) and the
  `notifiedAt`/`remindedAt` bookkeeping, before any mail. An application
  from an account old enough records `notifiedAt` in its apply commit.
- **The note never lands.** It is passed straight to the applicant's email;
  the logging notifier and the app's own log lines leave it out (the test
  checks the record, the full `git log -p` and every app log call). The
  offer is likewise kept out of log lines.
- **Limits.** Three open applications counts the person's `applicant`
  records; five a day counts submissions in the last 24 hours from an
  in-process log plus each record's latest `submittedAt` (a re-application
  replaces the earlier one on the record, so the log covers it until a
  restart, like the other rate limits).
- **Hidden applications.** A deactivated applicant's application is left out
  of the list, counts and notices; its 30-day clock keeps running, so the
  sweep still closes it for age, without emailing them.
- **Recipients.** `activeAdminRecipients` reads each admin's private-profile
  address at send time and skips one that is missing or marked inactive by a
  bounce; no one stands in. An admin reachable only by a linked Slack account
  counts toward `hasActiveAdmin` (so Apply shows) but gets no email: the
  Slack channel for these notices comes with the agent plans.
- Agent accounts applying get `422 agent_account`, as the members endpoints
  do.
- The Accept dialog already shows "Mark filled" per open need; the API
  applies `fillRoleIds` from [`needs-on-applications`](needs-on-applications.md),
  the next commits on this branch.
- **Not verified here: real email.** New templates go through the existing
  Postmark token and stream; that production has what they need is
  unverified (Risks above). Send one of each on sandbox before release.
- Browser check done against a local app on a throwaway data repo of
  made-up people: a 2-hour-old account applied with an offer and saw
  "Application sent ✓" (held: no admin notice, not listed); as the admin I
  accepted an older account's application from the Applications screen
  (role pre-filled from its need) and saw them in Members, closed another
  with a note (no trace of the note in the data repo or the API log), and
  that applicant's Join block showed "Following ✓" and "You can apply again
  on December 29, 2026"; a project whose only admin is deactivated showed
  the no-active-admin message with the `/chat` link and kept Follow. The
  accepted applicant was not the held new account, since a held application
  is not listed to admins until its hold ends.

## Follow-ups

- Tracked as: send one of each new email kind (new application, reminder,
  accepted, closed with a note, closed for age, member added, follower
  update and need) on sandbox before the release, to confirm Postmark's
  sender and stream.
