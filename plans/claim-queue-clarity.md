---
status: done
depends: [account-claim, agent-application-feed]
specs:
  - specs/api/account-claim.md
  - specs/screens/staff-account-claim-queue.md
  - specs/behaviors/app-shell.md
  - specs/behaviors/account-migration.md
  - specs/api/agents.md
  - specs/data-model.md
pr: 272
awaits:
  - "CodeForPhilly/codeforphilly-data — adopt agent-grants/v3 on empty, fixture and legacy-import from this PR's published contract URL and declare it on the agent-grants sheet; adopt on published at release time (docs/operations/releases.md)"
  - "Ops bot's grant re-minted with account-claims:read, and a bot stream that reads GET /api/agent/account-claims (bot repo)"
---

# Plan: A claim queue staff can read, find and be told about

## Scope

A staff-review claim request sat a month. The queue page showed a slug and a
GitHub login with no words on what approving does; nothing linked to the page
or counted what waited there; and the ops bot could not see the requests to
alert anyone.

**In:**

- `GET /api/staff/account-claim/queue` gains `claimedPerson` (slug, name,
  created, imported, GitHub link, project count, agent) and `requesterPerson`.
- The queue screen per its new spec: a sentence naming both sides with links,
  the member's facts, one warning when approve cannot work, the consequence
  of approve, and a note field that says truthfully where the note goes.
- "Account claims" in the account menu's staff tools with the pending count,
  and a count badge on the menu button.
- Scope `account-claims:read` (agent-grants contract v3) and
  `GET /api/agent/account-claims`, open requests reduced to what an alert
  needs.

**Out:** emailing a denial ([deferred](../specs/deferred.md#denial-email-for-account-claim-requests));
email or Slack notices from the site; the claim flow itself; the bot's stream
(bot repo).

## Implements

- [api/account-claim.md](../specs/api/account-claim.md) — the queue fields, deny wording, the agent feed
- [screens/staff-account-claim-queue.md](../specs/screens/staff-account-claim-queue.md)
- [behaviors/app-shell.md](../specs/behaviors/app-shell.md) — Account claims in staff tools
- [api/agents.md](../specs/api/agents.md), [data-model.md](../specs/data-model.md) — the new scope

## Approach

- One resolver in `AccountClaimService` gives both feeds the same answer to
  "does this request name a live member, and which": `claimedPersonId` to a
  person that exists and is not deactivated.
- The agent route copies `/api/agent/events`: `agentScopeCaller` in
  `preValidation` and again in the handler, `/api/agent/` prefix, response
  built field by field from an allow-list.
- `claimedText` is passed only when it has slug shape, so a typed address
  never leaves the site.
- The menu count reuses the queue query (same key) so a decision on the
  queue screen updates it.
- `AGENT_SCOPES` gains the scope; contract `agent-grants/v3` generated and
  vendored into `apps/api/gitsheets/` as the v2 change was.

## Validation

- [x] Tests: the staff queue carries `claimedPerson` with the member's facts, `null` for an unresolved slug; `requesterPerson` for a merge
- [x] Tests: the agent feed refuses a grant without the scope, a staff session and anonymous (401)
- [x] Tests: the agent feed returns only the allowed keys, no evidence, no `@` anywhere, `claimedText` withheld when not slug-shaped
- [x] Tests: minting a grant with `account-claims:read` works
- [x] Web tests: a card names both sides with links, says when no member has the username, and disables Approve; the menu shows the count for staff only
- [x] `check-contracts`, `npm run type-check && npm run lint && npm test` clean
- [x] Browser check of the queue screen and menu
- [ ] In production: the data repo adopts agent-grants/v3 and the ops bot's grant gains the scope (awaited)

## Risks / unknowns

- **Contract lockstep.** The API opens `agent-grants` in declared mode, so a
  build carrying v3 does not boot against a branch that still declares v2,
  and the reverse. The data repo adopts v3 on `empty`, `fixture` and
  `legacy-import` while this PR is open (then the mirror's `sources.toml`
  gains the v3 provenance), and on `published` right before the release
  deploys ([releases.md](../docs/operations/releases.md#releases-that-change-a-schema-contract)).

## Notes

- **The deny note is not emailed, and the spec said it was.** No code ever
  sent one, and a pre-onboarding request keeps no address for the
  requester. The API spec now says so, the email is listed in
  [deferred.md](../specs/deferred.md#denial-email-for-account-claim-requests),
  and the note field's help text says where each note goes: approve puts it
  in the public commit's `Reason:` trailer, deny keeps it privately. A test
  pins both.
- **`claimedText` is withheld unless it is username-shaped.** The claim field
  is free text (up to 100 characters); a requester can type an old address
  there. The agent feed passes it only when it matches the slug pattern, any
  case; otherwise `null`.
- **One resolver for both feeds** (`resolveClaimed`): `claimedPersonId` to a
  live, not deactivated person, which is exactly when approve does not refuse
  with `no_claimed_person`. A member renamed since the request shows the
  current slug.
- **The menu count reuses the queue query** (`CLAIM_QUEUE_KEY` in
  `lib/api.ts`, 60 s stale time), so it fetches the full queue, evidence
  included, for staff only. Fine at this queue's size.
- **Accessible names are set with `aria-label`** on the GitHub link and the
  menu item: jsdom's name computation dropped the space before an
  `sr-only` span ("2pending").
- The queue page now sends a signed-in member who is not staff to `/404`,
  like the roster, instead of a toast and `/`, which is what
  admin-members.md already said it did.
- `startAgentTestEnv` gained `privateFiles` for seeding private-store files.
- Browser check on a local API seeded with made-up fixtures and the Vite dev
  server: three cards (link, unresolved, merge) read as specced, the menu
  showed "Account claims, 3 pending", and a deny dropped the count to 2.
- Gate at this commit's tree: build, check-contracts, type-check, lint,
  tests (API 72 files / 856, web 37 / 227, shared 5 / 120) clean.
  `check:sheet-configs` not run here (needs the data repo's deploy key); it
  will report `agent-grants.toml` and the v3 document as differing from
  `empty` until the data repo adopts v3.

## Follow-ups

- Data repo: adopt agent-grants/v3 (see `awaits:`), then mirror its
  `.gitsheets/contracts/sources.toml` entry into `apps/api/gitsheets/`.
- Bot repo: a stream on `GET /api/agent/account-claims` that tells staff in
  Slack, and a grant with `account-claims:read`.
- Denial email: deferred, see Notes.
