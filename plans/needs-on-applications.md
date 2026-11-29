---
status: in-progress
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
- [ ] `POST …/express-interest` returns `410 gone`; no response carries `interestCount`
- [ ] Tests: fill with two member slugs records both and sets `filled`; `keepOpen` records them and stays `open`; a non-member slug → `422 not_a_member`; fill never creates a membership
- [ ] Tests: accept with `fillRoleIds` fills those needs in the same commit; a role not in the application or not open → `422`
- [ ] Need cards show the right one of Apply / Application sent / Member / Sign in to apply / Not taking applications for each caller state (component tests)
- [ ] Browser: from `/help-wanted`, Apply on a need opens the apply form with it ticked; as admin, accept with "mark filled" and see the need leave the board
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Interest records on `published`.** The sketch found no help-wanted roles on live data, so no interest records; confirm with a count before dropping the sheet, and stop if any exist.

## Notes

## Follow-ups
