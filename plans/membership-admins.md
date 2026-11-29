---
status: done
depends: []
specs:
  - specs/behaviors/project-membership.md
  - specs/data-model.md
  - specs/behaviors/authorization.md
  - specs/api/conventions.md
  - specs/api/projects-members.md
  - specs/api/projects.md
  - specs/api/people.md
  - specs/api/moderation.md
  - specs/behaviors/person-lifecycle.md
  - specs/behaviors/account-migration.md
  - specs/behaviors/project-stages.md
  - specs/screens/project-detail.md
  - specs/screens/project-edit.md
  - specs/screens/person-detail.md
  - specs/screens/people-index.md
  - specs/screens/projects-index.md
pr: 269
---

# Plan: Project admins and the membership record

## Scope

The foundation slice: the one-record membership model, any number of project
admins in place of the single maintainer, and the end of open join. After
this plan, people join a project only when an admin adds them; following and
applying arrive in [`membership-follow`](membership-follow.md) and
[`membership-applications`](membership-applications.md).

**In:**

- `project-memberships` contract v3: `state`, `isAdmin`, `via`, `muted`,
  `followedAt`, optional `joinedAt`, and the full `application` table (unused
  until applications ship, so the contract moves once). `projects` contract v3
  without `maintainerId`.
- The migration script (every membership → `member`, `via = legacy`; admins
  from `isMaintainer` ∪ `maintainerId`; drop both old fields).
- The `project-admin` marker everywhere `maintainer` was; staff override.
- Members API: add (any prior state, notice email), patch `role`/`isAdmin`
  (promote/demote), remove (deletes record), leave (→ follower, or delete with
  `alsoUnfollow`), `last_admin` with `confirmLastAdmin`. `join` and
  `change-maintainer` answer `410 gone`.
- Project create writes the founder as admin. `GET /api/projects/:slug`:
  `memberships` members only, admins first; `hasActiveAdmin`; `viewer`
  (state/isAdmin; `application` and `reapplyAfter` stay `null` until
  applications ship); `counts.members` members only. List item `admins`;
  `admin` filter with `maintainer` alias; `memberSlug` members only.
- People: `memberOfCount`/`adminOfCount`, `memberships` members only, `isAdmin`.
- Moderation: agent purge rule 6 (admin of a shared project, or a `via`
  `added`/`application` membership on a shared project, blocks); purge's
  `createdById` fallback uses "an admin"; purge and account merge handle
  memberships in every state.
- Screens: Manage Members (make/remove admin, remove, confirm last admin), Add
  Member with "Make admin", Join block's member row (Leave / Mute), admin
  chips and ordering on project, person, people and projects lists.

**Out:** follow endpoints and follower email ([`membership-follow`](membership-follow.md));
applications and the no-active-admin Apply state
([`membership-applications`](membership-applications.md)); needs changes
([`needs-on-applications`](needs-on-applications.md)).

## Implements

- [project-membership.md](../specs/behaviors/project-membership.md) — States, the add/promote/demote/leave/remove/update transitions, Project creation, The last admin, Migration from single maintainers, the Add notification
- [data-model.md](../specs/data-model.md) — ProjectMembership (all fields), Project without `maintainerId`
- [authorization.md](../specs/behaviors/authorization.md), [conventions.md](../specs/api/conventions.md) — `member` and `project-admin` markers; staff override
- [projects-members.md](../specs/api/projects-members.md) — every endpoint except follow
- [projects.md](../specs/api/projects.md) — create, Project and list shapes, `admin` filter, Admins section
- [people.md](../specs/api/people.md), [moderation.md](../specs/api/moderation.md) (Agent purges rule 6), [person-lifecycle.md](../specs/behaviors/person-lifecycle.md), [account-migration.md](../specs/behaviors/account-migration.md) (merge)
- Screens: project-detail (Members, Manage Members, Add Member, member row of Join), project-edit, person-detail, people-index, projects-index

## Approach

1. **Schemas and contracts.** Update `ProjectMembershipSchema` and
   `ProjectSchema` in `@cfp/shared` with the validators in data-model.md;
   generate `project-memberships/v3.json` and `projects/v3.json`. Push them on
   a branch, adopt on the data repo's `empty`, `fixture` and `legacy-import`
   branches and mirror into `apps/api/gitsheets/` in the same PR
   ([storage.md → Order of a change](../specs/behaviors/storage.md#schema-contracts)).
   Adoption on `published` goes out with the release.
2. **Migration** at `apps/api/scripts/migrations/<ts>-project-admins.ts`: one
   tree write, one commit, idempotent (a second run changes nothing). It
   prints counts only: memberships migrated, admins set, projects left with
   no admin. Run on `fixture` and `legacy-import` in the data-repo PR; on
   `published` immediately before deploy.
3. **In-memory state.** `adminsByProject` index; `isProjectAdmin(caller,
   slug)` replaces `isMaintainerOf`; `hasActiveAdmin(slug)` (an admin who is
   not deactivated and has a deliverable email or a Slack link — the Slack half
   reads `PrivateProfile.slack`, absent until
   [`slack-account-link`](slack-account-link.md)). Public serializers filter
   `state = member` and deactivated people.
4. **Routes.** Rework `project-membership.write.ts` around the transition
   table; each transition is one commit with `Action:
   project-membership.<transition>`. `410` handlers for `join` and
   `change-maintainer` carry a removal note for the release after next.
5. **Notifier.** `notifyMemberAdded` (who added them, how to leave), reading
   the address from the private profile at send time.
6. **Web.** Join block member row, Manage Members modal, admin markers and
   ordering. Remove the Join button.

## Validation

- [ ] `project-memberships/v3` and `projects/v3` are generated, committed, adopted on the data repo's `empty`, `fixture` and `legacy-import` branches, and mirrored; CI's contract and mirror checks pass
- [ ] Migration on a copy of `legacy-import`: every membership is `state = member`, `via = legacy`; a membership is admin iff it was `isMaintainer` or its person was the project's `maintainerId`; no record keeps `isMaintainer`, no project keeps `maintainerId`; a second run makes no commit; output is counts only
- [x] Creating a project writes the founder membership (`member`, admin, `Founder`, `via = created`) in the project's commit
- [x] Tests: a project admin and staff can add (from no record, follower and applicant records written by fixture), promote, demote, remove and relabel; a plain member gets `403`; a member may change only their own `role`
- [x] Tests: demote, remove or leave that would leave no active admin returns `409 last_admin` without `confirmLastAdmin` and succeeds with it
- [x] Tests: leave moves the record to `follower` clearing `role`/`isAdmin`/`via`/`joinedAt`; `alsoUnfollow` deletes it; remove deletes it
- [x] `POST …/members/join` and `POST …/change-maintainer` return `410 gone`
- [x] Add sends one notice email to the added person (notifier test double), with no address written to any record or commit
- [x] `GET /api/projects/:slug` lists members only, admins first; `memberOfCount`/`adminOfCount` and person `memberships` count members only; a follower fixture appears in none of them
- [x] Agent purge test: a member added by an admin to a project with another member is refused `409 shared_project`; a follower-only footprint is not
- [x] Account merge test: two records on one project collapse to the one further along
- [x] Browser: on a project page as admin, make a co-admin, remove admin from yourself with the last-admin confirmation, add a member; as a non-member, no Join button exists
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Dormant admins.** Most live projects are hibernating; their migrated admins may never answer. `hasActiveAdmin` only checks for a deliverable email, not recent activity. Watch how many applications close for age after launch.
- **Contract lockstep.** Three contract bumps across this DAG (`project-memberships`, `projects` here; `help-wanted-roles`, `agent-grants` later) each need a data-repo adoption and a `published` adoption at deploy. Batch the `published` adoptions per release.
- **Old links.** `?maintainer=` on `/projects` keeps working as an alias; anything else that read `maintainerId` (exports, the scrubbed snapshot) must be found by grep before the field goes.

## Notes

- **Not verified here: the data repo.** The v3 contracts are generated,
  committed and mirrored into `apps/api/gitsheets/` (vendored with
  `gitsheets contracts adopt`; provenance lands when the data repo adopts
  from the published URL), and `check-contracts` passes. Adopting them on
  the data repo's `empty`, `fixture` and `legacy-import` branches is work in
  `codeforphilly-data` that this branch could not do, so the first criterion
  stays open; CI's `check:sheet-configs` will report drift until it lands.
- **Not verified here: the migration on a copy of `legacy-import`.** It ran
  only against made-up fixtures (`tests/migration-project-admins.test.ts`):
  the admin union (a flag-only admin, a `maintainerId`-only admin, a plain
  member, a `maintainerId` naming someone with no membership), no
  `isMaintainer`/`maintainerId` left, counts-only output, no commit on a
  second run, and `gitsheets contracts verify` passing. Closes out when it is
  run on a copy of `legacy-import` in the data-repo PR.
- **Deploy order for the migration.** v2-shape memberships lack `state` and
  `followedAt`, so adopting v3 first fails (`contracts adopt --sheet`
  validates every record; the test shows `verify` rejecting them). Run the
  migration while the sheets declare v2 (its records satisfy v2, which is
  open for extension), then adopt v3, then deploy. The test exercises that
  order. The old API reading migrated records in that window sees no
  maintainers, so do it in the maintenance window right before the deploy.
- **Spec fix in this PR.** `project-membership.md` and `projects.md` said
  deactivated people are left out of the members list; `person-lifecycle.md`
  and the site show them as the "Deactivated user" placeholder. Fixed in
  `docs(specs): keep deactivated members as placeholders on member lists`:
  follower and applicant records go quiet, a deactivated member keeps the
  placeholder, gets no email and is never an active admin. The Approach line
  above ("filter … deactivated people") predates that fix.
- **"Active" in the last-admin rule** counts admins who are not deactivated.
  `hasActiveAdmin` (the Apply gate) additionally needs a deliverable email or
  a Slack link; the last-admin check does not, so an admin whose address
  bounced still counts as someone running the project.
- **`hasActiveAdmin`'s Slack half** reads `PrivateProfile.slack` loosely
  (present and non-null). No profile carries it until
  [`slack-account-link`](slack-account-link.md) adds the field, at which point
  it works with no change here.
- `ProjectService.get` is async now (it reads private profiles for
  `hasActiveAdmin`). The project detail and list item no longer carry
  `maintainer`; the list item carries `admins`.
- `permissions.canApply` stays `false` until
  [`membership-applications`](membership-applications.md) passes
  `hasActiveAdmin` into it; `canFollow` is computed but has no endpoint until
  [`membership-follow`](membership-follow.md).
- The help-wanted fill side effect still adds the filler as a member
  (now `via = added`, v3 shape) until
  [`needs-on-applications`](needs-on-applications.md) makes fills
  members-only.
- In-memory `adminsByProject` index (personSlugs of `member` records with
  `isAdmin`), maintained by `indexMembership`/`unindexMembership`. The
  account merge applies removals before upserts because a dropped record and
  the re-pointed one share the (project, person) key that index uses.
- Error envelopes can carry `error.details` now (`ConflictError` takes it);
  retired endpoints throw `GoneError` (410). `join` answers
  `error.code = "join_removed"`, `change-maintainer` `gone`.
- Browser check done against a local app on a throwaway data repo of
  made-up people: made a co-admin, removed admin from a co-admin and then
  from myself with the last-admin confirmation (the project then had
  `hasActiveAdmin = false`), staff added a member with Make admin (notice
  logged), a member left from the Join block, and a signed-in non-member saw
  no Join button.

## Follow-ups

- Tracked as: adopt `project-memberships/v3` and `projects/v3` on the data
  repo's `empty`, `fixture` and `legacy-import` branches (and run the
  migration on `fixture` and `legacy-import`) in a `codeforphilly-data` PR;
  migrate then adopt on `published` right before the release deploys.
- Tracked as: delete the `410` handlers for `POST …/members/join` and
  `POST …/change-maintainer` in the release after next (comments at both
  handlers say so), so the paths answer `404`.
- Deferred to [`membership-follow`](membership-follow.md) — the Join block's
  member row gets Mute emails beside Leave once `PATCH …/follow` exists.
