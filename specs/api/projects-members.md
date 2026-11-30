# API: Project Memberships

Follow a project, and manage who is on it. One [ProjectMembership](../data-model.md#projectmembership) record per person per project carries every state; the rules, transitions and who may make each one are in [behaviors/project-membership.md](../behaviors/project-membership.md). Applying and deciding applications are in [projects-applications.md](projects-applications.md).

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `POST` | `/api/projects/:slug/follow` | user | Follow the project. |
| `DELETE` | `/api/projects/:slug/follow` | user (self) | Stop following (followers only). |
| `PATCH` | `/api/projects/:slug/follow` | user (self) | Mute or unmute this project's follower email. |
| `POST` | `/api/projects/:slug/members` | project-admin \| staff | Add a person as a member, at once. |
| `PATCH` | `/api/projects/:slug/members/:personSlug` | project-admin \| staff; self for own `role` | Update `role` and `isAdmin`. |
| `DELETE` | `/api/projects/:slug/members/:personSlug` | project-admin \| staff | Remove a member (deletes the record). |
| `POST` | `/api/projects/:slug/members/leave` | user (self) | Leave the project (member → follower). |

There is no join endpoint: membership comes from an accepted application or an admin's add. `POST /api/projects/:slug/members/join` answers `410 gone` (`error.code = "join_removed"`) for one release after this change, then `404`.

Listing members is part of `GET /api/projects/:slug` (members only). Applicants are listed by `GET /api/projects/:slug/applications` to admins and staff. Followers are never listed by any endpoint; the project shows their count.

Every endpoint here treats a person who is deactivated as absent, except that a project admin or staff may remove a deactivated member's record (`DELETE …/members/:personSlug`), and refuses agent accounts as the subject (`422`, `error.code = "agent_account"`): an agent never follows, applies or joins.

## POST /api/projects/:slug/follow

No body. Creates a `follower` record. If the caller already has a record in any state, `200` with it unchanged (following is inherent in every state).

### Response — 201 / 200

```json
{ "success": true, "data": { "state": "follower", "muted": false, "followedAt": "..." } }
```

## DELETE /api/projects/:slug/follow

Deletes the caller's `follower` record.

### Response — 204

### Errors

- `409 conflict` with `error.code = "not_a_follower"` — the caller is an applicant (close the application first) or a member (leave first)
- `404 not_found` — no record

## PATCH /api/projects/:slug/follow

```json
{ "muted": true }
```

Works in every state. Changes only `muted`.

### Response — 200

## POST /api/projects/:slug/members

Add an existing person as a member, immediately. No confirmation from them.

### Request

```json
{ "personSlug": "newperson", "role": "Backend Engineer", "isAdmin": false }
```

| Field | Required | Notes |
| ----- | -------- | ----- |
| personSlug | yes | Existing, active person's slug. |
| role | no | Freeform, ≤ 80 chars. Absent means no label. |
| isAdmin | no | Default `false`. |

Works whether the person has no record, is a follower, or is an applicant (an applicant's open application becomes `accepted`, decided by the caller). Sets `state = member`, `via = added`, `joinedAt = now`. The person gets an email notice saying who added them and that they can leave from the project page.

### Response — 201

```json
{ "success": true, "data": ProjectMembership }
```

### Errors

- `404 not_found` — person doesn't exist or is deactivated
- `409 conflict` with `error.code = "already_member"`

## PATCH /api/projects/:slug/members/:personSlug

```json
{ "role": "Designer", "isAdmin": true }
```

| Field | Who | Notes |
| ----- | --- | ----- |
| role | project-admin, staff, or the member themselves | ≤ 80 chars; `null` clears. |
| isAdmin | project-admin, staff | `true` promotes, `false` demotes. Any admin may demote any admin. |
| confirmLastAdmin | — | Required `true` when the change leaves the project with no active admin. |

Only `member` records can be patched (`409 not_a_member` otherwise). A promote commits `Action: project-membership.promote`, a demote `…demote`, a role-only change `…update`.

### Response — 200

```json
{ "success": true, "data": ProjectMembership }
```

### Errors

- `409 conflict` with `error.code = "last_admin"` — demote would leave no active admin and `confirmLastAdmin` is not `true`
- `409 conflict` with `error.code = "not_a_member"`

## DELETE /api/projects/:slug/members/:personSlug

Removes a member: deletes the record. The person is not left following; they may follow again. Query `?confirmLastAdmin=true` when removing the last active admin. An admin removing themselves should leave instead; this endpoint allows it.

### Response — 204

### Errors

- `409 conflict` with `error.code = "last_admin"`
- `409 conflict` with `error.code = "not_a_member"` — the person is a follower or applicant (followers are not admins' to manage)

## POST /api/projects/:slug/members/leave

```json
{ "alsoUnfollow": false, "confirmLastAdmin": false }
```

Both fields optional. Moves the caller from `member` to `follower` (clearing `role`, `isAdmin`, `via`, `joinedAt`), or deletes the record when `alsoUnfollow` is `true`.

### Response — 200 (still following) / 204 (record deleted)

### Errors

- `409 conflict` with `error.code = "last_admin"`
- `409 conflict` with `error.code = "not_a_member"`

## ProjectMembership response shape

Members, as listed on `GET /api/projects/:slug` (public):

```json
{
  "id": "<uuid>",
  "projectSlug": "squadquest",
  "person": PersonAvatar,
  "role": "Designer",
  "isAdmin": true,
  "via": "application",
  "joinedAt": "..."
}
```

Ordered admins first, then `role` ascending, then full name. `via` is shown only to project admins and staff (`null` for others).

## Notes

- Every write here is one commit, `Action: project-membership.<transition>` per [project-membership.md](../behaviors/project-membership.md#transitions).
- Staff hold project-admin powers on every project ([authorization.md](../behaviors/authorization.md#per-context-markers)).
