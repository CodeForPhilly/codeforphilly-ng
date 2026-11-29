---
status: in-progress
depends: [agent-application-feed, needs-on-applications]
specs:
  - specs/api/agent-applications.md
  - specs/behaviors/authorization.md
  - specs/behaviors/storage.md
  - specs/api/agents.md
  - specs/screens/project-applications.md
awaits:
  - "CodeForPhilly/grittybot — DM reply/button handling that records an admin's accept or close via the decision endpoint (bot repo, by PR)"
---

# Plan: Agent records an admin's decision from Slack

## Scope

The one place a grant acts for a person: an agent with
`projects:applications:decide` records a named, verified project admin's
accept or close of one open application.

**In:** `POST /api/agent/applications/:projectSlug/:personSlug/decision`;
resolution of `onBehalfOf` through the Slack link; the live project-admin
check (staff powers do not carry over); same effects as the site's accept and
close with `decidedVia = agent` and `agentGrantId`; `On-Behalf-Of` trailer;
confirmation email to the named admin; 30 per agent per day; "via the ops
bot" on the Applications screen.

**Out:** any other on-behalf act ([deferred.md](../specs/deferred.md)).

## Implements

- [agent-applications.md](../specs/api/agent-applications.md) — the decision endpoint
- [authorization.md](../specs/behaviors/authorization.md) — On behalf of a project admin
- [storage.md](../specs/behaviors/storage.md) — `On-Behalf-Of` trailer
- [agents.md](../specs/api/agents.md) — `projects:applications:decide`
- [project-applications.md](../specs/screens/project-applications.md) — "via the ops bot"

## Approach

Reuse the site accept/close service with an actor that carries the agent
(for authorship and trailers) and the deciding person (for `decidedById` and
the authorization check). The authorization check is the same function the
site uses for `project-admin`, run against the resolved person with staff
override disabled.

## Validation

- [ ] Tests: a linked active admin's accept and close succeed; commit author is the agent with `Actor-Kind: agent`, `Grant-Id` and `On-Behalf-Of: <admin slug>`; the record has `decidedById` = admin, `decidedVia = agent`, `agentGrantId`
- [ ] Tests: unlinked Slack user, linked non-admin, linked staff who is not a project admin, and a deactivated admin all get `403 not_project_admin`
- [ ] Tests: the grant cannot add, remove, promote or touch needs through any route
- [ ] Tests: the named admin gets one confirmation email per decision; the 31st decision in 24 hours → `429`
- [ ] `git log --grep='^On-Behalf-Of: '` on the test repo lists exactly the agent's decisions
- [ ] End to end: an admin answers in a Slack DM and the application moves on the site (awaits the bot PR)
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **A stolen token can decide for any linked admin.** Bounded by the daily cap, visible through the confirmation email to the admin, reversible (remove the member; re-add after a close), and stopped by revoking the grant.

## Notes

## Follow-ups
