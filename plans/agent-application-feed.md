---
status: done
depends: [membership-applications, slack-account-link]
specs:
  - specs/api/agent-applications.md
  - specs/api/agents.md
awaits:
  - "CodeForPhilly/grittybot — heartbeat stream that reads GET /api/agent/events and DMs admins, marked as AI (bot repo, by PR)"
  - "GrittyBot Slack app gains mpim:write (group DMs), merged in the bot repo and installed by a workspace admin"
pr: 270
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

- [x] Tests: each event type appears once at the right `at`; paging with `next` returns every event exactly once across pages and across a restart
- [x] Tests: a held application yields nothing until notified; a deactivated applicant's events vanish
- [x] Tests: `admins[].slackUserId` is set only for linked, active admins; no field anywhere carries an email (schema test on the response)
- [x] A grant without the scope is refused
- [ ] End to end: an application on sandbox produces an AI-marked DM to its linked admin (awaits the bot PR and `mpim:write`)
- [x] `npm run type-check && npm run lint && npm test` clean

## Risks / unknowns

- **Offer text leaves the site.** The bot receives it to DM admins; the bot's policy forbids showing it to anyone else ([agent-applications.md](../specs/api/agent-applications.md#what-the-agent-must-never-do)).

## Notes

- **End-to-end criterion open; both `awaits:` entries stay.** The bot's
  heartbeat stream and the `mpim:write` install are still to come.
- **`application.visible` is at `notifiedAt`, not `visibleAt`** (spec fixed
  in `docs(specs): settle the gaps…`, which this plan's Approach predates).
  For a held application the sweep sets `notifiedAt` after `visibleAt`, so
  an event at `visibleAt` could land behind a cursor already read.
- **A one-minute settle window.** An event shows once it is a minute old;
  and the sweep now stamps its notice bookkeeping when it commits, not when
  the run started (closes and their emails come first). Together they keep
  a late-committed stamp from landing behind a handed-out cursor. Spec says so.
- **Cursor** is base64url JSON `[at ms, record id, type index]`; comparison
  is numeric on `at`, so mixed timestamp spellings in records sort right.
  `metadata.next` is never null: with no events it is the `after` passed, or
  the settle horizon.
- **Hidden** also covers an application the applicant withdrew during its
  hold (closed before `visibleAt`): no event at all. A visible application
  the sweep has not yet notified has no `visible` event until it does.
- `application` carries `decidedBy`/`decidedVia`/`closedBy` as they stand
  now (spec addition); `status` is the current one, so a `visible` event read
  late may show `accepted`.
- The feed scans every membership on each read; fine at this scale.
- Smoke on a local app with made-up fixtures: the test grant read two
  `application.visible` events with admins and no `@` anywhere in the body.
- Gate at this commit's tree: check-contracts, type-check, lint, tests
  (API 69 files / 813, web 36 / 217, shared 5 / 120) clean.

## Follow-ups

None on the site side.
