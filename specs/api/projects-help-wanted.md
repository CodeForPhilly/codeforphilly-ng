# API: Project Help-Wanted Roles

Specific volunteer asks — **needs** — posted by project admins. People apply to a project selecting one or more open needs ([projects-applications.md](projects-applications.md)). See [data-model.md](../data-model.md#helpwantedrole) and [behaviors/help-wanted-roles.md](../behaviors/help-wanted-roles.md).

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `GET` | `/api/projects/:slug/help-wanted` | public | List a project's help-wanted roles (open and closed). |
| `POST` | `/api/projects/:slug/help-wanted` | project-admin \| staff | Post a new role. |
| `PATCH` | `/api/projects/:slug/help-wanted/:roleId` | project-admin \| staff | Edit a role. |
| `POST` | `/api/projects/:slug/help-wanted/:roleId/fill` | project-admin \| staff | Mark as filled, by zero or more people. |
| `POST` | `/api/projects/:slug/help-wanted/:roleId/close` | project-admin \| staff | Close without filling (cancelled, no longer needed). |
| `POST` | `/api/projects/:slug/help-wanted/:roleId/reopen` | project-admin \| staff | Reopen a previously filled/closed role. |

"Express interest" is gone: a person interested in a need applies to the project with that need selected. `POST …/express-interest` answers `410 gone` for one release, then `404`. A poster who is no longer an admin can no longer edit their role.
| `GET` | `/api/help-wanted` | public | Cross-project browse of open roles. |

## GET /api/projects/:slug/help-wanted

### Query

| Param | Type | Notes |
| ----- | ---- | ----- |
| `status` | enum | `open` \| `filled` \| `closed`. Default returns all. |
| `page`, `perPage` | int | Default `perPage = 20`. |
| `sort` | sort | Default `-createdAt`. Allowed: `createdAt`, `commitmentHoursPerWeek`. |

### Response — 200

```json
{ "success": true, "data": [HelpWantedRole, ...] }
```

## POST /api/projects/:slug/help-wanted

### Request

```json
{
  "title": "React developer for admin dashboard",
  "description": "Markdown details on what we need.",
  "commitmentHoursPerWeek": 4,
  "detailsUrl": "https://github.com/example/repo/issues?q=label%3Afrontend",
  "tags": {
    "tech": ["react", "typescript"]
  }
}
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| title | yes | 1–120 chars. |
| description | yes | Markdown. 1–4,000 chars. |
| commitmentHoursPerWeek | no | Int ≥ 0. 0 means flexible/unspecified. |
| detailsUrl | no | HTTPS URL to task-level detail. |
| tags | no | Same shape as projects. Tags are scoped via `taggableType = 'help_wanted_role'`. |

### Response — 201

```json
{ "success": true, "data": HelpWantedRole }
```

Applications may select only `open` roles. An open application that selected a role keeps the id after the role closes; the Applications screen shows the role's current status.

## PATCH /api/projects/:slug/help-wanted/:roleId

Editable fields: `title`, `description`, `commitmentHoursPerWeek`, `detailsUrl`, `tags`. Status changes go through the dedicated transition endpoints.

### Response — 200

```json
{ "success": true, "data": HelpWantedRole }
```

## POST /api/projects/:slug/help-wanted/:roleId/fill

### Request

```json
{ "filledBySlugs": ["newperson"], "keepOpen": false }
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| filledBySlugs | no | Slugs of the project's **members** who filled it. Omitted or empty marks it filled without attribution. |
| keepOpen | no | `true` records the people in `filledByIds` but leaves the need `open`, for a need several people can fill. Default `false`. |

Adds the people to `filledByIds` and, unless `keepOpen`, sets `status = 'filled'`, `filledAt = now()`. Filling never adds anyone to the project: a person must already be a member (`422`, `error.code = "not_a_member"` otherwise). To bring someone new in for a need, accept their application with "mark filled", or add them first — see [behaviors/help-wanted-roles.md](../behaviors/help-wanted-roles.md).

### Response — 200

```json
{ "success": true, "data": HelpWantedRole }
```

## POST /api/projects/:slug/help-wanted/:roleId/close

Sets `status = 'closed'`, `closedAt = now()`. Does not modify project membership.

### Response — 200

```json
{ "success": true, "data": HelpWantedRole }
```

## POST /api/projects/:slug/help-wanted/:roleId/reopen

Reverts to `status = 'open'`, clears `filledAt`/`filledByIds`/`closedAt`. Memberships are untouched.

### Response — 200

```json
{ "success": true, "data": HelpWantedRole }
```

## GET /api/help-wanted

Cross-project browse of open roles. Used by the `/help-wanted` screen.

### Query

| Param | Type | Notes |
| ----- | ---- | ----- |
| `status` | enum | Default `open`. |
| `tag` | string | Multi-value via repeat. Filters on the role's tags. |
| `commitmentMax` | int | Only show roles whose `commitmentHoursPerWeek <= commitmentMax`. |
| `q` | string | Full-text on `title` + `description`. |
| `sort` | sort | Default `-createdAt`. |
| `page`, `perPage` | int | Default `perPage = 30`. |

### Response — 200

```json
{
  "success": true,
  "data": [HelpWantedRole, ...],
  "metadata": {
    "facets": {
      "byTech": [{ "tag": "tech.react", "count": 7 }, ...],
      "byTopic": [...]
    }
  }
}
```

## HelpWantedRole shape

```json
{
  "id": "<uuid>",
  "project": { "slug": "squadquest", "title": "SquadQuest" },
  "postedBy": PersonAvatar | null,
  "title": "React developer for admin dashboard",
  "description": "Markdown details...",
  "descriptionHtml": "<p>...</p>",
  "commitmentHoursPerWeek": 4,
  "status": "open",
  "detailsUrl": "https://..." | null,
  "filledBy": [PersonAvatar, ...],
  "filledAt": null,
  "closedAt": null,
  "tags": { "topic": [...], "tech": [...] },
  "permissions": {
    "canEdit": false,
    "canApply": true,
    "canFill": false,
    "canClose": false
  },
  "viewer": {                       // the caller's standing, for the card's button; null when signed out
    "state": "follower" | "applicant" | "member" | null,
    "appliedForThis": false        // an open application of the caller's selects this role
  } | null,
  "projectHasActiveAdmin": true,
  "createdAt": "...",
  "updatedAt": "..."
}
```

The card's action ([help-wanted-roles.md → Display rules](../behaviors/help-wanted-roles.md#display-rules-across-screens)) follows from these: signed out → "Sign in to apply"; `viewer.state = member` → "Member"; `viewer.appliedForThis` → "Application sent ✓"; `projectHasActiveAdmin = false` → "Not taking applications"; `permissions.canApply` → "Apply". `canApply` is the project's `canApply` for the caller and the role being `open`.
