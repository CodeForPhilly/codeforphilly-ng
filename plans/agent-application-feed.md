---
status: in-progress
depends: [membership-applications, slack-account-link]
specs:
  - specs/api/agent-applications.md
  - specs/api/agents.md
awaits:
  - "CodeForPhilly/grittybot — heartbeat stream that reads GET /api/agent/events and DMs admins, marked as AI (bot repo, by PR)"
  - "GrittyBot Slack app gains mpim:write (group DMs), merged in the bot repo and installed by a workspace admin"
---

# Plan: Application event feed for agents

## Scope

The read side of Slack coordination: an agent with
`projects:applications:read` reads application events, including the offer
and the linked Slack ids of the project's active admins, so it can DM them.

**In:** `GET /api/agent/events` with the four event types, opaque stable
cursor, 7-day default window, deactivated applicants excluded; admins with
`slackUserId` only when linked; no email anywhere.

**Out:** decisions ([`agent-decide-on-behalf`](agent-decide-on-behalf.md));
the bot's stream and DMs (awaited).

## Implements

- [agent-applications.md](../specs/api/agent-applications.md) — GET /api/agent/events
- [agents.md](../specs/api/agents.md) — `projects:applications:read`

## Approach

Derive events from membership records' `application` timestamps
(`visibleAt` once `notifiedAt` is set, `remindedAt`, `decidedAt`, `closedAt`)
over the `openApplications` index plus recently decided records; sort by
`(at, record id)`; encode the cursor as base64url of that pair.

## Validation

- [ ] Tests: each event type appears once at the right `at`; paging with `next` returns every event exactly once across pages and across a restart
- [ ] Tests: a held application yields nothing until notified; a deactivated applicant's events vanish
- [ ] Tests: `admins[].slackUserId` is set only for linked, active admins; no field anywhere carries an email (schema test on the response)
- [ ] A grant without the scope is refused
- [ ] End to end: an application on sandbox produces an AI-marked DM to its linked admin (awaits the bot PR and `mpim:write`)
- [ ] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Offer text leaves the site.** The bot receives it to DM admins; the bot's policy forbids showing it to anyone else ([agent-applications.md](../specs/api/agent-applications.md#what-the-agent-must-never-do)).

## Notes

## Follow-ups
