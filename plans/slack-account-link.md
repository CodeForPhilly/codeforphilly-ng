---
status: done
depends: []
specs:
  - specs/api/slack-link.md
  - specs/api/saml.md
  - specs/api/auth.md
  - specs/architecture.md
  - specs/api/agents.md
  - specs/data-model.md
  - specs/behaviors/private-storage.md
  - specs/behaviors/person-lifecycle.md
  - specs/screens/account.md
awaits:
  - "CodeForPhilly/grittybot — DM handler that takes a linking code and calls POST /api/agent/slack-links (bot repo, by PR)"
pr: 270
---

# Plan: Link a site account to a Slack user

## Scope

The verified link the ops bot needs before it can reach admins in Slack or
act on their word.

**In:** `PrivateProfile.slack` and the `bySlackUserId` index; `POST
/api/account/slack-link/code` (in-memory hashed codes, 10 minutes, single
use, rate limited); `DELETE /api/account/slack-link`; `POST
/api/agent/slack-links` under `slack:link`; the three new agent scopes in the
`agent-grants` schema and contract v2, with the companion rules at mint (the
read and decide endpoints themselves land in later plans); `me.slack`; the
Account screen's Slack row; purge removes the link.

**Reopened (operator-approved, PR #270): automatic linking.** Every Slack
account in the workspace is created through the site's SAML sign-in, and
for most members Slack's handle equals the `slackSamlNameId` the site
asserted. The site gets its own read-only Slack token and links an account
by itself when two independent facts agree: the Slack user that
`users.lookupByEmail` finds for the account's private-profile email has a
handle exactly equal to `slackSamlNameId`, and is a full, active, human
member of the configured workspace. Links record how they were made
(`via: auto | code`) and when last verified; automatic links are
re-verified with age and before an on-behalf decision; a member who
disconnects is not silently re-linked. The code stays as the fallback.

**Out:** the bot's side (awaited); anything that uses the link;
punctuation-normalised handle matching.

## Implements

- [slack-link.md](../specs/api/slack-link.md) — all of it
- [agents.md](../specs/api/agents.md) — Grants scope table and companion rules
- [data-model.md](../specs/data-model.md) — PrivateProfile `slack`, AgentGrant scopes
- [private-storage.md](../specs/behaviors/private-storage.md) — `slack` on profiles; codes not stored
- [person-lifecycle.md](../specs/behaviors/person-lifecycle.md) — purge takes the link
- [account.md](../specs/screens/account.md) — Slack row

## Approach

1. Extend `PrivateProfileSchema`; index on load and on write.
2. Code store: a `Map<sha256(code), {personId, expiresAt}>` plus a
   per-person latest-code pointer; swept on read.
3. Agent route under the existing grant middleware; failed-redemption counter
   per grant.
4. `AGENT_SCOPES` gains the three scopes; mint enforces the companion rules;
   `agent-grants/v2` contract adopted and mirrored.
5. Web: Slack row with code display and polling of `/api/auth/me`.
6. (Reopened) A `SlackDirectory` interface with a fetch client for
   `users.lookupByEmail` and a fake for tests; an auto-link service with a
   site-wide call budget, Retry-After backoff, per-person result cache and
   in-flight dedupe; triggers at Slack SAML sign-in (delayed), on `/me`, and
   when the feed needs an admin's id; re-verification of automatic links
   before use and before decisions; the opt-out on disconnect.

## Validation

- [x] Tests: a code redeems once for the person who issued it; expired, reused and unknown codes all return the same `404 code_invalid`; issuing a new code voids the old one
- [x] Tests: a Slack user linked to account A cannot be linked to B (`409 slack_user_linked`); disconnect clears it; wrong `slackTeamId` → `422`
- [x] Tests: a grant without `slack:link` gets `401`/`403` on the agent route; 11 failed redemptions in an hour are refused
- [x] No code or Slack id appears in either data store's public side, any commit, or request logs (log redaction test)
- [x] Minting `projects:applications:decide` without `projects:applications:read` and `slack:link` returns `422`
- [ ] `agent-grants/v2` adopted and mirrored; CI passes
- [x] Browser: Account → Connect Slack shows a code; redeeming it with a test grant via the API turns the row to "Connected"
- [ ] End to end with the ops bot in the real workspace (awaits the bot PR)
- [x] Tests (automatic): both matches link (`via: auto`); an email match with a different handle, a handle match with a different email, a guest, a bot, a deleted user and another workspace do not; no token → no attempt
- [x] Tests (automatic): a Slack error or rate limit fails closed without failing the request that triggered it; a member who disconnected is not re-linked automatically and can reconnect by code
- [x] Tests (automatic): a re-check that no longer matches removes the link and the on-behalf decision is refused `not_project_admin`; the email never appears in logs or responses
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Restart drops codes.** Acceptable: a member asks for a new code. Single replica keeps the in-memory store coherent.
- **Bot compromise.** A stolen `slack:link` token cannot link anyone without a code only the signed-in person sees.

## Notes

- **Reopened and closed again on PR #270 for the automatic link**
  (operator-approved). Spec in `docs(specs): link Slack accounts
  automatically…`; the earlier Notes below still describe the code path.
- **When it runs, and why.** At Slack SAML sign-in (the moment the site knows
  the person is entering Slack; delayed a minute because a first sign-in
  creates the Slack account only after Slack consumes the assertion, and it
  clears a cached no-match); on `/me` (what the Account screen reads; waits
  at most 1.5 s so a slow Slack never slows page loads, and only when
  nothing is cached, so it is not a lookup per page view); when the feed
  needs an admin's Slack id (the one consumer that needs it; at most 5 per
  request). No sweep: the site never fans out across members.
- **Budget and cache** (in memory, reset on restart): 20 Slack calls a
  minute site-wide, under `users.lookupByEmail`'s rate tier; a Slack 429
  stops all calls for its Retry-After; over-budget calls are skipped, not
  queued. No-match cached 24 h, errors 15 min; one lookup per person at a time.
- **Re-verification ages.** An automatic link is re-checked when used past
  24 h, and always before an on-behalf decision (mismatch → link removed and
  `403 not_project_admin`; Slack unavailable → refused the same way, link
  kept; the decision service re-checks freshness under the write lock). The
  feed keeps using a link it could not re-check for up to 7 days, then
  carries `slackUserId: null` until a re-check succeeds. Code links are not
  re-checked.
- **Exact matching only.** No case folding or punctuation normalising (the
  coordinator measured 298 members who would match only if dots and
  underscores were ignored). Widening that is a possible later change and
  would need its own spec decision.
- **Opt-out.** Disconnect records `slackAutoLinkOptOutAt` even when there was
  no link; a code link clears it. A re-check mismatch removes the link but
  does not record an opt-out.
- **Not verified against real Slack.** Every test uses a fake directory; the
  fetch client is tested against a fake `fetch`. Untested in the real
  workspace: field values (`team_id` on an Enterprise Grid install, handle
  spelling), the real rate tier, and whether members can change their
  handle or email.
- The profile rewrites (GitHub email change, claim, claim merge, staff email
  edit) carry the opt-out as well as the link. An email change does not drop
  an automatic link at once; its next re-check uses the new email and
  removes it if it no longer matches.
- Gate at this commit's tree: check-contracts, type-check, lint, tests
  (API 71 files / 849, web 36 / 218, shared 5 / 120) and `npm run build` clean.

- **Two criteria open.** `agent-grants/v2` is generated, published in
  `contracts/` and mirrored into `apps/api/gitsheets/` (vendored with
  `gitsheets contracts adopt`; the sheet config declares v2), but adopting
  it on the data repo's branches is codeforphilly-data work, so CI's
  `check:sheet-configs` will report drift until then (as for the v3
  contracts in this branch's base). The end-to-end check waits on the bot's
  DM handler; its `awaits:` entry stays because that PR is still to come.
- **Spec fixes** (`docs(specs): settle the gaps…`): the code is 8 characters
  shown as two groups of four (the example had 7); the code response carries
  `botDmUrl` (`SLACK_OPS_BOT_DM_URL`) so the row can link the bot's name; an
  account with no private profile is refused (`422 no_private_profile`);
  redemption fails closed with no `SLACK_TEAM_ID`; a 409 does not spend the
  code; `/me`'s `slack` in auth.md; both linking paths are credential
  endpoints; agent-grants contract v2 in data-model.
- **Lockout is per agent account** (the spec says per agent; the plan's
  Approach said per grant): ten `code_invalid` answers in an hour lock that
  agent out for an hour, even for a valid code. A wrong workspace or a 409
  does not count as a failure.
- **`/api/agent/*` checks the scope before the body** (a `preValidation`
  hook), and the scope's companions at use as well as at mint, so a grant
  record written by hand without them is refused (`401`).
- **Profile rewrites keep the link.** Four places rebuilt the private profile
  field by field (GitHub email change, claim, claim merge, staff email edit)
  and would have dropped `slack`; they carry it. A claim merge keeps a link
  made from either account. Not guarded: a lost update if a GitHub sign-in
  rewrites the profile in the same instant as a redemption (both
  read-then-write the private profile).
- Redemptions run one at a time in-process, so two cannot link one Slack
  user to two accounts. Codes are swept on read; a restart drops them.
- Browser check on a local app with made-up fixtures: signed in as a test
  member by legacy password, Account → Connect Slack showed a code and the
  DM instruction with the bot link; redeeming it with a test grant via the
  API turned the row to "Connected to Slack ✓ since …" with Disconnect, on
  its next poll. Neither data repo history nor the API log held the code or
  the Slack id; the private profiles file held the id.
- Gate at this commit's tree: check-contracts, type-check, lint, tests
  (API 68 files / 807, web 36 / 218, shared 5 / 120) clean.

## Follow-ups

- Deploy: create the site's own Slack app with `users:read` and
  `users:read.email`, install it, and set `SLACK_BOT_TOKEN` in the sealed
  Secret; spot-check one automatic link on sandbox.

- codeforphilly-data: adopt `agent-grants/v2` on `empty`, `fixture`,
  `legacy-import`, then `published` at release (no migration: v2 only widens
  the scope enum).
- Deploy: set `SLACK_TEAM_ID` (and optionally `SLACK_OPS_BOT_DM_URL`) in the
  ConfigMap; without it no link can be made.
