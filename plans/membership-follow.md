---
status: in-progress
depends: [membership-admins]
specs:
  - specs/behaviors/project-membership.md
  - specs/api/projects-members.md
  - specs/api/projects.md
  - specs/api/moderation.md
  - specs/behaviors/help-wanted-roles.md
  - specs/screens/project-detail.md
  - specs/screens/admin-members.md
---

# Plan: Follow a project

## Scope

Open, one-click following, with follower email for new updates and new needs.
Followers are never listed; the project page shows a count.

**In:** `POST`/`DELETE`/`PATCH /api/projects/:slug/follow`; `followerCount`
and `counts.followers` (follower + applicant records, deactivated people
excluded); `viewer.muted`; the Join block's anonymous, no-record and follower
rows with the Mute / Unfollow menu and the "{n} following" line; follower
email on a new project update and a new open need, to followers, applicants
and members except the poster, skipping `muted`, capped at 3 per project per
24 hours; `follows` in the moderation footprint (count and detail list) and
on `/admin/members`.

**Out:** applying ([`membership-applications`](membership-applications.md)).

## Implements

- [project-membership.md](../specs/behaviors/project-membership.md) — follow and unfollow transitions; Notifications (the follower row and cap); Spam and deactivated accounts (for follows)
- [projects-members.md](../specs/api/projects-members.md) — the three follow endpoints
- [projects.md](../specs/api/projects.md) — `followerCount`, `counts.followers`, `viewer.muted`, `permissions.canFollow`
- [help-wanted-roles.md](../specs/behaviors/help-wanted-roles.md) — "posting an open need emails followers"
- [moderation.md](../specs/api/moderation.md), [admin-members.md](../specs/screens/admin-members.md) — `follows` footprint
- [project-detail.md](../specs/screens/project-detail.md) — Join block follow rows, follower count

## Approach

1. Follow endpoints on the membership write service; follow on an existing
   record of any state is a `200` no-op with no commit. Agent accounts refused.
2. Follower count from an in-memory count per project, maintained on every
   membership write and on deactivate/reactivate.
3. Follower email: hooks after the update-post and need-post commits; the cap
   is an in-memory per-project counter of sends in the last 24 hours (reset on
   restart is acceptable, like rate limits). Each email links to the project
   page, where Mute lives.
4. Web: Join block rows; "Following ✓" menu.
5. The member row of the Join block (built in
   [`membership-admins`](membership-admins.md) with Leave only) gets "Mute
   emails" beside Leave, through the same `PATCH …/follow`.

## Validation

- [ ] Tests: follow creates a `follower` record and commit `Action: project-membership.follow`; following again changes nothing and makes no commit; unfollow deletes it; unfollow as applicant or member returns `409 not_a_follower`
- [ ] Tests: `PATCH …/follow` toggles `muted` in every state and nothing else
- [ ] `followerCount` counts follower and applicant records and leaves out a deactivated follower; no endpoint returns a follower's identity (checked against project, people and list responses)
- [ ] Notifier test double: a new update emails each follower, applicant and member except the poster and muted records; the fourth post in 24 hours sends nothing
- [ ] Posting an open need sends the same follower email
- [ ] `/admin/members` footprint shows follows (count on the row when non-zero, list in the detail)
- [ ] The Join block's member row offers Mute emails beside Leave (deferred from [`membership-admins`](membership-admins.md))
- [ ] Browser: as a signed-in non-member, Follow, see "Following ✓" and the count rise, Mute, Unfollow
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Follow as a spam vector.** A follow is not public on the site, but it is a record in the data repo. If spam accounts follow en masse, follower counts inflate until spam review deactivates them (which drops them from counts).
- **Email volume.** The per-project cap bounds one project; a person following many active projects could still get a lot. Watch bounce and complaint rates in Postmark.

## Notes

## Follow-ups
