---
status: in-progress
depends: []
specs:
  - specs/api/slack-link.md
  - specs/api/agents.md
  - specs/data-model.md
  - specs/behaviors/private-storage.md
  - specs/behaviors/person-lifecycle.md
  - specs/screens/account.md
awaits:
  - "CodeForPhilly/grittybot — DM handler that takes a linking code and calls POST /api/agent/slack-links (bot repo, by PR)"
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

**Out:** the bot's side (awaited); anything that uses the link.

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

## Validation

- [ ] Tests: a code redeems once for the person who issued it; expired, reused and unknown codes all return the same `404 code_invalid`; issuing a new code voids the old one
- [ ] Tests: a Slack user linked to account A cannot be linked to B (`409 slack_user_linked`); disconnect clears it; wrong `slackTeamId` → `422`
- [ ] Tests: a grant without `slack:link` gets `401`/`403` on the agent route; 11 failed redemptions in an hour are refused
- [ ] No code or Slack id appears in either data store's public side, any commit, or request logs (log redaction test)
- [ ] Minting `projects:applications:decide` without `projects:applications:read` and `slack:link` returns `422`
- [ ] `agent-grants/v2` adopted and mirrored; CI passes
- [ ] Browser: Account → Connect Slack shows a code; redeeming it with a test grant via the API turns the row to "Connected"
- [ ] End to end with the ops bot in the real workspace (awaits the bot PR)
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Restart drops codes.** Acceptable: a member asks for a new code. Single replica keeps the in-memory store coherent.
- **Bot compromise.** A stolen `slack:link` token cannot link anyone without a code only the signed-in person sees.

## Notes

## Follow-ups
