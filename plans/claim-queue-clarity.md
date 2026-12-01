---
status: in-progress
depends: [account-claim, agent-application-feed]
specs:
  - specs/api/account-claim.md
  - specs/screens/staff-account-claim-queue.md
  - specs/behaviors/app-shell.md
  - specs/behaviors/account-migration.md
  - specs/api/agents.md
  - specs/data-model.md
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

- [ ] Tests: the staff queue carries `claimedPerson` with the member's facts, `null` for an unresolved slug; `requesterPerson` for a merge
- [ ] Tests: the agent feed refuses a grant without the scope, a staff session and anonymous (401)
- [ ] Tests: the agent feed returns only the allowed keys, no evidence, no `@` anywhere, `claimedText` withheld when not slug-shaped
- [ ] Tests: minting a grant with `account-claims:read` works
- [ ] Web tests: a card names both sides with links, says when no member has the username, and disables Approve; the menu shows the count for staff only
- [ ] `check-contracts`, `npm run type-check && npm run lint && npm test` clean
- [ ] Browser check of the queue screen and menu
- [ ] In production: the data repo adopts agent-grants/v3 and the ops bot's grant gains the scope (awaited)

## Risks / unknowns

- **Contract lockstep.** The API opens `agent-grants` in declared mode, so a
  build carrying v3 does not boot against a branch that still declares v2,
  and the reverse. The data repo adopts v3 on `empty`, `fixture` and
  `legacy-import` while this PR is open (then the mirror's `sources.toml`
  gains the v3 provenance), and on `published` right before the release
  deploys ([releases.md](../docs/operations/releases.md#releases-that-change-a-schema-contract)).
