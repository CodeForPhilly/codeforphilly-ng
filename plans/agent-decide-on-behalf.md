---
status: done
depends: [agent-application-feed, needs-on-applications]
specs:
  - specs/api/agent-applications.md
  - specs/behaviors/authorization.md
  - specs/behaviors/storage.md
  - specs/api/agents.md
  - specs/screens/project-applications.md
awaits:
  - "CodeForPhilly/grittybot — DM reply/button handling that records an admin's accept or close via the decision endpoint (bot repo, by PR)"
pr: 270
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

- [x] Tests: a linked active admin's accept and close succeed; commit author is the agent with `Actor-Kind: agent`, `Grant-Id` and `On-Behalf-Of: <admin slug>`; the record has `decidedById` = admin, `decidedVia = agent`, `agentGrantId`
- [x] Tests: unlinked Slack user, linked non-admin, linked staff who is not a project admin, and a deactivated admin all get `403 not_project_admin`
- [x] Tests: the grant cannot add, remove, promote or touch needs through any route
- [x] Tests: the named admin gets one confirmation email per decision; the 31st decision in 24 hours → `429`
- [x] `git log --grep='^On-Behalf-Of: '` on the test repo lists exactly the agent's decisions
- [ ] End to end: an admin answers in a Slack DM and the application moves on the site (awaits the bot PR)
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **A stolen token can decide for any linked admin.** Bounded by the daily cap, visible through the confirmation email to the admin, reversible (remove the member; re-add after a close), and stopped by revoking the grant.

## Notes

- **End-to-end criterion open; its `awaits:` entry stays** until the bot's
  DM reply handling lands.
- **Fail-closed order.** The route checks the scope and both companions
  before the body (401; a hand-written grant record without them is refused
  too), refuses unknown body fields with 422 rather than letting the schema
  strip them (so `isAdmin` can never ride along), checks the cap, and
  resolves the admin; under the write lock it checks the cap again and
  re-resolves the admin, who must be the same person the commit names.
- **Who counts as the admin.** The Slack user must be in `SLACK_TEAM_ID`
  (unset → everyone is refused), resolve through `bySlackUserId` to a person
  who exists, is not deactivated, is not an agent account, and passes the
  site's `project-admin` marker evaluated as a plain `user`: staff and
  administrator levels add nothing, while a staff member who is a project
  admin counts (tested). Refusals tested: unlinked id, link in another
  workspace, an admin's id named under another workspace, linked non-admin,
  linked staff not an admin here, deactivated admin, admin of another
  project, admin demoted since, admin who disconnected, no workspace
  configured, missing scope, decide without either companion, revoked grant.
  Each writes no commit and sends no email.
- **Replay** of a decided application, a held one, or an unknown person is
  `404` with no commit.
- **The cap** counts the agent's decisions in 24 hours across all its
  grants, from records (`decidedVia = agent`, `agentGrantId` of any of its
  grants) plus an in-process log, so removing a member it accepted does not
  free a slot (tested). The log resets on restart; records still count.
- **Service reuse.** `accept`/`close` take an optional `{ agentGrantId }`;
  the session passed is the admin's (for `decidedById` and the marker
  check), the commit session is the agent's. Applicant email is as for a
  site decision; the admin's confirmation is a new template.
- "via the ops bot" on the Applications screen already existed on this
  branch; a web test now covers it.
- Smoke on a local app with made-up fixtures: linked a test admin through
  the code flow, then the test grant accepted one application and closed
  another (with a note) for her. Commits were authored by the agent with
  `Actor-Kind: agent`, `On-Behalf-Of: ada` (and `Closed-By: admin`); the
  note appeared nowhere in the data repo; an unlinked Slack id got `403
  not_project_admin`; the Applications screen showed "Accepted by … via the
  ops bot" and "Closed by … via the ops bot". Email went to the logging
  notifier (no Postmark locally).
- Gate at this commit's tree: check-contracts, type-check, lint, tests
  (API 70 files / 835, web 36 / 218, shared 5 / 120) and `npm run build`
  clean. `check:sheet-configs` not run (needs the data repo; known v3/v2
  drift until codeforphilly-data adopts).

## Follow-ups

- Send one agent-decision confirmation email on sandbox before release, with
  the other new templates, to confirm Postmark's sender and stream.
