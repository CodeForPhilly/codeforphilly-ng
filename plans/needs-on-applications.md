---
status: done
depends: [membership-applications]
specs:
  - specs/behaviors/help-wanted-roles.md
  - specs/api/projects-help-wanted.md
  - specs/api/projects-applications.md
  - specs/data-model.md
  - specs/behaviors/storage.md
  - specs/behaviors/slug-handles.md
  - specs/behaviors/spam-exclusion.md
  - specs/screens/project-detail.md
  - specs/screens/help-wanted-index.md
  - specs/screens/home.md
---

# Plan: Needs on applications, and retiring express-interest

## Scope

Make help-wanted roles the needs people apply for, and remove the old
interest feature with its two defects.

**In:** `help-wanted-roles` contract v3 (`filledByIds`, `detailsUrl`);
fill by several members with `keepOpen`, never adding anyone; "mark filled"
on accept (`fillRoleIds`); need cards' Apply / Application sent / Member /
Sign in / Not taking applications states on the project page, `/help-wanted`
and home rail; `detailsUrl` on cards and forms; the role menu for project
admins; `express-interest` → `410`; the `help-wanted-interest` sheet, schema,
contract, indices and every reference (purge, prune, slug rename, account
claim) removed; `interestCount` gone.

**Out:** the 90-day stale-need reminder stays deferred as its spec says.

## Implements

- [help-wanted-roles.md](../specs/behaviors/help-wanted-roles.md) — lifecycle by project-admin, Side effects, Display rules, Interest expressions (retired)
- [projects-help-wanted.md](../specs/api/projects-help-wanted.md) — auth markers, `detailsUrl`, fill with `filledBySlugs`/`keepOpen`, shape without `interestCount`
- [projects-applications.md](../specs/api/projects-applications.md) — `fillRoleIds` on accept
- [data-model.md](../specs/data-model.md) — HelpWantedRole; HelpWantedInterestExpression removed
- [storage.md](../specs/behaviors/storage.md), [slug-handles.md](../specs/behaviors/slug-handles.md), [spam-exclusion.md](../specs/behaviors/spam-exclusion.md) — interest sheet gone
- Screens: project-detail (need cards), help-wanted-index, home

## Approach

1. Schema and contract v3 for `help-wanted-roles`; a migration turning any
   `filledById` into `filledByIds` (live data has no roles; fixtures may).
2. Drop the `help-wanted-interest` sheet from the data repo's `empty`,
   `fixture` and `legacy-import` branches and the API mirror; remove its
   schema, loader, incremental-reload entry, reference cascade, account-claim
   re-pointing, purge and prune steps. Leave `contracts/…/help-wanted-interest/`
   files in place (published contracts are immutable) but unused.
3. Accept with `fillRoleIds` writes the fills in the accept commit.
4. Web: need-card states shared by project page, index and rail; fill dialog
   with member multi-picker and "keep open".

## Validation

- [ ] `help-wanted-roles/v3` adopted and mirrored; the `help-wanted-interest` sheet is absent from `empty`, `fixture`, `legacy-import` and `apps/api/gitsheets/`; grep finds no runtime reference to it
- [x] `POST …/express-interest` returns `410 gone`; no response carries `interestCount`
- [x] Tests: fill with two member slugs records both and sets `filled`; `keepOpen` records them and stays `open`; a non-member slug → `422 not_a_member`; fill never creates a membership
- [x] Tests: accept with `fillRoleIds` fills those needs in the same commit; a role not in the application or not open → `422`
- [x] Need cards show the right one of Apply / Application sent / Member / Sign in to apply / Not taking applications for each caller state (component tests)
- [x] Browser: from `/help-wanted`, Apply on a need opens the apply form with it ticked; as admin, accept with "mark filled" and see the need leave the board
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Interest records on `published`.** The sketch found no help-wanted roles on live data, so no interest records; confirm with a count before dropping the sheet, and stop if any exist.

## Notes

- **This PR (#269) carries four plans**: [membership-admins](membership-admins.md),
  [membership-follow](membership-follow.md),
  [membership-applications](membership-applications.md) and this one, in
  that order, each with its own in-progress and done commits.
- **First criterion left open: the data repo was not touched.** The
  contract is written (`contracts/codeforphilly.org/help-wanted-roles/v3.json`,
  commit `b85d5ea`) and the API mirror declares it with the interest sheet's
  config and v2 contract removed (`748444d`), but adopting v3 and dropping
  `help-wanted-interest` from `empty`, `fixture` and `legacy-import` happen
  in codeforphilly-data, outside this change. Until then CI's
  `check:sheet-configs` step fails on this PR. Order: run
  `script:migrate-help-wanted-fills` on each branch while it still declares
  v2 (it also counts interest records), drop the interest sheet only where
  that count is 0, then adopt v3, then copy `empty`'s `.gitsheets/` back into
  `apps/api/gitsheets/` (which also refreshes `contracts/sources.toml`, still
  listing the interest contracts here). The rest of that criterion holds: no
  runtime code reads or writes the sheet; the only mentions left are the
  fills migration's count, a historical note in the old slug-references
  migration, and the retired-contract comment in `packages/shared`.
- **Spec addition**: `a0ef925` gives the role shape `viewer {state,
  appliedForThis}` and `projectHasActiveAdmin`, so a card picks its button
  without loading the project.
- **The old slug-references migration** (`202610150400`) no longer touches
  help-wanted-interest, since the sheet has no config now. It ran long ago;
  only its sheet list, a comment and its test changed.
- **Card for an applicant whose application did not pick this need**: the
  spec's list has no state for it, so the card shows no action (re-applying
  is the project page's "View" / close flow). Raise it if a button is wanted.
- **Apply off the project page** loads the project and opens the same apply
  form in place, so the card turns to "Application sent ✓" without leaving
  the board.
- **Fill emails retired.** The old fill notification went with the
  interest feature; the welcome email on accept covers the person joining.
- **Edit** reuses the post form, which now also takes the details link.
- **Browser smoke** (local API with made-up fixtures): from `/help-wanted`
  as a non-member, Apply opened the form with the need ticked and the card
  became "Application sent ✓"; as the admin, accepting with "Mark filled"
  wrote the membership and the role in one commit and the board showed no
  open roles. Also checked: a member sees "Member", the admin menu has Edit /
  Mark filled / Close, and the fill dialog lists members and marked the need
  filled. Several members and keep-open are covered by API tests only.
- Gate: check-contracts, type-check, lint, and tests (API 67 files / 792,
  web 36 / 215, shared 5 / 120) clean; `npm run build` clean.

## Follow-ups

- codeforphilly-data: migrate, drop `help-wanted-interest`, adopt
  `help-wanted-roles/v3` on `empty`, `fixture`, `legacy-import`, then
  `published` at release; then refresh `apps/api/gitsheets/` from `empty`.
- Release after next: delete the `express-interest` 410 handler.
- The 90-day stale-need reminder stays deferred (`specs/deferred.md`).
