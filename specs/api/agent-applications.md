# API: Agent applications feed and decisions

What an [agent](agents.md) needs to coordinate project applications in Slack:
a feed of application events to read, and one endpoint to record a project
admin's accept or close on their behalf. Email from the site stays the first
channel; Slack is the second, and every decision still lands as a site write
naming a person.

The site stays the record and the authority. The bot is a place for admins to
see an application and say yes or no; it never decides one itself.

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `GET` | `/api/agent/events` | agent:projects:applications:read | Application events after a cursor. |
| `POST` | `/api/agent/applications/:projectSlug/:personSlug/decision` | agent:projects:applications:decide | Accept or close an open application for a named project admin. |

## GET /api/agent/events

### Query

| Param | Type | Notes |
| ----- | ---- | ----- |
| `after` | string | Opaque cursor from a previous response. Omitted: events from the last 7 days. |
| `limit` | int | 1–200, default 100. |

### Response — 200

```json
{
  "success": true,
  "data": [
    {
      "cursor": "…",
      "type": "application.visible",
      "at": "…",
      "project": { "slug": "phlask", "title": "PHLASK", "chatChannel": "phlask" },
      "applicant": { "slug": "newperson", "fullName": "New Person", "accountCreatedAt": "…", "hasGitHubLink": true, "memberOf": [] },
      "application": { "status": "open", "roles": [{ "id": "…", "title": "Frontend dev" }], "offer": "…", "submittedAt": "…" },
      "admins": [{ "slug": "jane", "fullName": "Jane Doe", "slackUserId": "U…" }, { "slug": "sam", "fullName": "Sam Roe", "slackUserId": null }]
    }
  ],
  "metadata": { "next": "…" }
}
```

Event types, each derived from the membership records (the feed is a view,
not a stored log):

| Type | When (`at`) |
| ---- | ----------- |
| `application.visible` | admins were notified (`notifiedAt`: at once, or when a held application's hold ended) |
| `application.reminder` | the 14-day reminder went out (`remindedAt`) |
| `application.accepted` | accepted (`decidedAt`), with `decidedBy` and `decidedVia` |
| `application.closed` | closed (`closedAt`), with `closedBy` and, for an admin close, `decidedBy` |

- `application` also carries `decidedBy` (`{ slug, fullName }`, or `null`),
  `decidedVia` and `closedBy`, as they stand now.
- `admins` lists the project's active admins; `slackUserId` is set only for an
  admin with a verified [Slack link](slack-link.md) (an automatic link
  unverified for more than 7 days does not count). Building the feed may
  link or re-verify a few admins automatically
  ([slack-link.md → When it runs](slack-link.md#when-it-runs)). No email
  address, ever.
- Applications from deactivated applicants produce no events, and their
  earlier events drop out of the feed.
- Ordered by `at`, then record id. The cursor is stable across restarts
  (it encodes the last `at` and id). `metadata.next` is the cursor to pass
  next time: the last event's, or, when there are none, the position reached,
  so it is never `null`.
- An event appears once it is a minute old, so a write whose timestamp was
  taken just before it committed cannot land behind a cursor already read.

## POST /api/agent/applications/:projectSlug/:personSlug/decision

Records an accept or a close that a project admin made in Slack.

### Request

```json
{
  "decision": "accept",
  "onBehalfOf": { "slackTeamId": "T…", "slackUserId": "U…" },
  "role": "Frontend dev",
  "fillRoleIds": ["…"],
  "note": null
}
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| decision | yes | `accept` \| `close` |
| onBehalfOf | yes | The Slack user who decided; `slackTeamId` must be the workspace the site serves. An automatic link more than 24 hours past its `verifiedAt` is re-verified first ([slack-link.md → Re-verification](slack-link.md#re-verification)). Must resolve through a verified link to a person who is, now, an active project admin of `:projectSlug` ([authorization.md → On behalf of a project admin](../behaviors/authorization.md#on-behalf-of-a-project-admin)). |
| role, fillRoleIds | no | As for the site's accept ([projects-applications.md](projects-applications.md)). |
| note | no | For `close`: emailed to the applicant, never stored. |

Same effects as the site's accept and close, except: `decidedById` is the
named admin, `decidedVia = agent`, `agentGrantId` is the grant, and the commit
is authored by the agent with `Actor-Kind: agent`, `Grant-Id` and
`On-Behalf-Of: <admin slug>`. The site emails the named admin a confirmation
("The ops bot recorded that you accepted …"), with a link to the Applications
screen.

### Response — 200

```json
{ "success": true, "data": { "state": "member", "decidedBy": { "slug": "jane" } } }
```

### Errors

- `401 unauthenticated` — no grant with `projects:applications:decide`, or a
  grant that holds it without `projects:applications:read` and `slack:link`
  (refused at use as well as at mint)
- `403 forbidden` (`error.code = "not_project_admin"`) — the Slack user is not
  linked (or names another workspace), the linked person is not an active
  admin of this project, or an automatic link failed or could not get its
  re-verification
- `404 not_found` — no open, visible application from that person
- `429 rate_limited` — more than 30 decisions per agent in 24 hours

## What the agent must never do

These are duties of the agent's operators; the site enforces what it can
(the admin check, the scope, the limits) and the rest is policy:

- Decide on its own, or on anyone's word but the named admin's own message.
- Add, remove or promote members, or touch needs or the project. No scope
  allows it.
- Show an application's offer to anyone but that project's admins and staff.
- Judge applicants for admins. It may repeat the facts the feed gives (account
  age, GitHub linked, other projects), never a verdict.

What it may do alone: notify admins, remind them, and treat an obvious spam
account through its moderation scopes as it would any spam ([moderation.md](moderation.md)).
A spam vote deactivates the account, which hides its application everywhere.
