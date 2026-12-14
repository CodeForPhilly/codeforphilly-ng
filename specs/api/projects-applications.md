# API: Project Applications

Apply to join a project, and decide applications. An application is not a record of its own: it is the `application` table on the person's [ProjectMembership](../data-model.md#projectmembership), and applying moves the record to `state = applicant`. An application is `open`, then `accepted` or `closed` — the same words as [needs](../behaviors/help-wanted-roles.md). Rules, limits and emails: [behaviors/project-membership.md](../behaviors/project-membership.md).

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `POST` | `/api/projects/:slug/applications` | user | Apply (or re-apply) to the project. |
| `POST` | `/api/projects/:slug/applications/mine/close` | user (self) | Close your own open application. |
| `GET` | `/api/projects/:slug/applications` | project-admin \| staff | List the project's applications. |
| `POST` | `/api/projects/:slug/applications/:personSlug/accept` | project-admin \| staff | Accept: the applicant becomes a member. |
| `POST` | `/api/projects/:slug/applications/:personSlug/close` | project-admin \| staff | "Close application": the applicant stays a follower. |

Applications are addressed by the applicant's slug: a person has at most one application per project.

## POST /api/projects/:slug/applications

### Request

```json
{
  "roleIds": ["<uuid>"],
  "offer": "I've built two React apps and have about 4 hours a week."
}
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| roleIds | no | Open needs of this project. Each must exist, belong to the project and have `status = open`. Default `[]`. |
| offer | when `roleIds` is empty | Plain text, 1–1,500 chars. |

Creates the record (`state = applicant`) or moves the caller's `follower` record to `applicant`, replacing any earlier, decided application on it. `application.visibleAt` is `now`, or the caller's `createdAt + 24h` if later. Admins are emailed when `visibleAt` arrives.

### Response — 201

```json
{ "success": true, "data": { "state": "applicant", "application": Application } }
```

### Errors

- `409 conflict`, `error.code`:
  - `already_member` — the caller is a member
  - `application_open` — the caller already has an open application here
  - `no_active_admin` — the project has no active admin ([Applying](../behaviors/project-membership.md#applying))
  - `reapply_too_soon` — an admin closed the caller's last application here under 30 days ago; `error.details.reapplyAfter` gives the date
- `422 validation_failed` — unknown, foreign or not-open `roleIds`; missing or too-long `offer`; caller is an agent account
- `429 rate_limited` — more than 3 open applications site-wide, or 5 submitted in 24 hours

## POST /api/projects/:slug/applications/mine/close

No body. Closes the caller's open application (`closedBy = applicant`); the caller stays a follower.

### Response — 200

### Errors

- `404 not_found` — no open application

## GET /api/projects/:slug/applications

### Query

| Param | Type | Notes |
| ----- | ---- | ----- |
| `status` | enum | `open` (default) \| `accepted` \| `closed` \| `all` |
| `page`, `perPage` | int | Default `perPage = 20`. |

Lists records with an `application`, newest `submittedAt` first. Leaves out applications whose `visibleAt` is in the future (the new-account hold) and applicants who are deactivated. Staff see the same list as an admin.

### Response — 200

```json
{
  "success": true,
  "data": [
    {
      "person": PersonAvatar,
      "applicant": {
        "accountCreatedAt": "...",
        "hasGitHubLink": true,
        "memberOf": [{ "slug": "phlask", "title": "PHLASK" }]
      },
      "state": "applicant",
      "application": Application
    }
  ],
  "metadata": { "counts": { "open": 2, "accepted": 5, "closed": 3 } }
}
```

`applicant` holds facts only — never spam scores, votes, or private fields.

### Application shape

```json
{
  "status": "open",
  "roles": [{ "id": "<uuid>", "title": "Frontend dev", "status": "open" }],
  "offer": "I've built two React apps...",
  "submittedAt": "...",
  "visibleAt": "...",
  "decidedBy": PersonAvatar | null,
  "decidedAt": null,
  "decidedVia": null,
  "closedBy": null,
  "closedAt": null
}
```

The applicant sees their own application in this shape as `viewer.application` on `GET /api/projects/:slug`, without `decidedBy`.

## POST /api/projects/:slug/applications/:personSlug/accept

### Request

```json
{ "role": "Frontend dev", "fillRoleIds": ["<uuid>"], "isAdmin": false }
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| role | no | Defaults to the title of the first selected need, else absent. ≤ 80 chars. |
| fillRoleIds | no | Subset of the application's `roleIds` that are still open. Each gets the applicant added to `filledByIds` and moves to `filled`. |
| isAdmin | no | Default `false`. |

One commit: membership to `member` (`via = application`), `application.status = accepted` with `decidedById`, `decidedAt`, `decidedVia = site`, and any fills. The applicant is emailed.

### Response — 200

```json
{ "success": true, "data": ProjectMembership }
```

### Errors

- `404 not_found` — no open application from that person (or they are deactivated, or still held)
- `422 validation_failed` — `fillRoleIds` not a subset of the application's open needs

## POST /api/projects/:slug/applications/:personSlug/close

### Request

```json
{ "note": "We're full on frontend this season — keep an eye on our needs." }
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| note | no | Plain text, ≤ 1,000 chars. **Emailed to the applicant and never stored** or written to the commit. |

Sets `state = follower`, `application.status = closed`, `closedBy = admin`, `closedAt`, `decidedById`, `decidedAt`, `decidedVia = site`. The applicant gets an email that says the project isn't taking this on right now, with the note if any, and that they're still following.

### Response — 200

### Errors

- `404 not_found` — as for accept

## Notes

- **Commits.** `Action: project-membership.apply`, `…accept`, `…close`. The commit body never quotes `offer` or `note`. A close by the site for age is one sweep commit by `cfp-api`.
- **Sweeps.** An in-process job (hourly, and shortly after boot) — **only on the deployment where `CFP_APPLICATION_SWEEP=true`, which is production alone** — sends the 14-day reminder to admins, closes applications open 30 days past `visibleAt` (`closedBy = site`), and sends notifications whose `visibleAt` has arrived. Sends are at most once: the job records `notifiedAt` or `remindedAt` on the application, in its own commit, before sending (the same pattern as event reminders, [behaviors/events.md](../behaviors/events.md#reminders)). An application from an account old enough is notified in the request that creates it, recording `notifiedAt` in that commit. Sandbox and production serve the same `published` branch, so a pod that sweeps records `notifiedAt`, `remindedAt` and site closes on production data, and a pod with no mail token would mark notices sent that nobody receives: exactly one deployment may have the switch on. With it off the pod never sweeps and logs that at boot. The request-time notice is not gated: only the pod that served the request writes it.
- **Agents** read open applications and record decisions on an admin's behalf through [agent-applications.md](agent-applications.md), not these endpoints.
- **Visibility.** The data repo holds applications like every membership record. The site shows them only to the applicant, the project's admins and staff.
