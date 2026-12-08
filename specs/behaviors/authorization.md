# Behavior: Authorization

## Rule

Every action — viewing data, mutating it, calling an endpoint, rendering a UI control — is governed by an explicit authorization rule. The rule is decided server-side; clients receive `permissions` hints with each response to choose what to render but never **enforce** authorization themselves.

## Applies To

- Every endpoint in [api/](../api/) — each declares an auth marker
- Every screen in [screens/](../screens/) — each declares an Authorization section
- Service-layer code that enforces rules independent of the request layer

## Account levels

Four levels, in increasing power. Each row has the powers of all rows above it.

| Level | Slug | Source |
| ----- | ---- | ------ |
| Anonymous | `anonymous` | No session, or revoked/expired session |
| User | `user` | Default for new accounts |
| Staff | `staff` | Set by an administrator |
| Administrator | `administrator` | Set by another administrator (or manually in seed data — there's always at least one) |

The level is stored on `people.accountLevel`. It's mutable only by administrators, only via `POST /api/people/:slug/account-level` (a deferred endpoint not yet specified). Until that endpoint exists, account-level changes happen via a hand-authored commit to the data repo by an administrator.

## Per-context markers

Authorization rules in endpoint and screen specs use these markers. The vocabulary is intentionally specific so the server can implement each as a guard.

| Marker | Predicate |
| ------ | --------- |
| `public` | Always passes. |
| `user` | Session is valid and not revoked. `accountLevel != anonymous`. |
| `self` | The current user matches the resource owner (their own profile, their own session, their own membership). |
| `member` | Current user has a `ProjectMembership` record for the target project with `state = member`. A follower or applicant record does not satisfy it. |
| `project-admin` | Current user has a `member` record for the target project with `isAdmin = true` ([project-membership.md](project-membership.md)). Not to be confused with the `administrator` account level. |
| `poster` / `author` | Current user authored the resource (a buzz item, an update, a help-wanted role). |
| `staff` | `accountLevel ∈ {staff, administrator}`. |
| `administrator` | `accountLevel = administrator`. |
| `agent:<scope>` | The request carries an active [agent grant](#agent-grants) that includes `<scope>`. |

When multiple markers separated by `|` are listed (`project-admin | staff`), any one satisfying suffices.

Staff hold every project-admin power on every project. A staff action on a project where they are not an admin carries the usual `Actor-Account-Level` trailer, so it stays auditable.

## Permission hints in responses

Detail endpoints (e.g., `GET /api/projects/:slug`) return a `permissions` object — a flat map of `canX` booleans computed for the current caller. Clients use this to decide which UI to render.

```json
"permissions": {
  "canEdit": true,
  "canManageMembers": false,
  "canPostUpdate": true,
  ...
}
```

The hint is **not authoritative**. Every mutation endpoint re-evaluates the rule. A client that lies to itself ("set canEdit to true") can't bypass anything.

"State about the caller" fields appear alongside `canX` flags when relevant — for example the caller's own membership on a project (`viewer.state`, `viewer.reapplyAfter`; [api/projects.md](../api/projects.md#project-shape)).

## Session model — stateless JWTs

Sessions are **stateless JWTs**, not database rows. There is no `sessions` sheet. Per-request session lookups don't touch gitsheets.

### Tokens

- **Access JWT** — 15-minute lifetime. Sent on every API request in the `cfp_session` cookie. Payload: `{ sub: personId, jti: uuidv7, accountLevel, exp, iat }`.
- **Refresh JWT** — 90-day lifetime. Sent only on refresh requests in a separate `cfp_refresh` cookie (path-scoped to `/api/auth/refresh`). Payload: `{ sub: personId, jti, exp, iat }`. Every refresh issues a new one, so the 90 days run from the last visit, not from sign-in.
- **Session hint** — a `cfp_has_session=1` cookie set and cleared alongside the refresh cookie, with the same lifetime, path `/`, and **not** `HttpOnly`. It carries no secret; it only tells the SPA a refresh is worth attempting, so anonymous visitors never trigger one.

The token cookies: `HttpOnly`, `Secure`, `SameSite=Lax`. `Secure` is dropped only when host is `localhost` in development.

Signing: HS256 with `CFP_JWT_SIGNING_KEY` (server-managed secret, rotated on a cadence). Rotation triggers re-issue of all tokens on next refresh.

### Lifecycle

```text
GitHub OAuth callback resolves to a Person
(directly, or via /account-claim — see behaviors/account-migration.md)
        │
        ▼
  Issue access JWT (15m) + refresh JWT (90d) ─▶ Set cookies
        │
        ▼
  Subsequent requests carry access JWT
        │
        ├─ access JWT valid    → handler runs
        ├─ access JWT expired  → 401 with `error.code = "access_token_expired"`
        │                        Frontend hits POST /api/auth/refresh, gets a new pair, retries
        └─ refresh JWT expired → 401 with `error.code = "session_expired"` → user re-authenticates
```

There's a third short-lived JWT — the **claim-pending JWT** issued by the OAuth callback when legacy candidates exist. It has `scope: "claim"`, lifetime 5 minutes, and is accepted only by the `/api/account-claim/*` endpoints. See [api/account-claim.md](../api/account-claim.md).

The access-token TTL is intentionally short so revocation has a small blast radius. The refresh-token TTL is "session length" — 90 days of inactivity logs you out; anyone who visits at least once a season stays signed in indefinitely.

**The SPA keeps the session alive.** The access cookie expires 15 minutes after it was issued and the browser drops it, so a returning member's first request arrives without one. The SPA therefore:

1. On load, when `/api/auth/me` reports no person but `cfp_has_session` is present, calls `POST /api/auth/refresh` once and re-reads `/api/auth/me`.
2. On any `401` from another API call (hint or not — a 401 means the caller tried something that needs a session), calls `POST /api/auth/refresh` once (concurrent 401s share one refresh) and retries the request; if the refresh fails, the `401` stands and the member is treated as signed out.

Signing in is the slowest thing a member does on this site, and a lapsed session silently turns their next action into a sign-in detour. Stay signed in unless they sign out or don't come back for a season.

**Refresh writes nothing to the public store.** It issues the new pair and swaps the private session-metadata entry; the old refresh token is not revoked — it stays valid until it expires, the same exposure as the token that replaces it (see [Why not refresh-rotation tracking](#why-not-refresh-rotation-tracking)). A revocation per refresh would be a public commit per active member every quarter hour.

### Revocation

Explicit sign-out (or staff revoke) writes the JWT's `jti` to the [Revocation](../data-model.md#revocation) sheet with the token's original `expiresAt`. On every authenticated request, the API checks the in-memory `revokedJtis: Set<jti>` set (built from the Revocation sheet at boot, updated synchronously on every revoke).

A periodic in-process task sweeps the Revocation sheet for entries whose `expiresAt < now` and deletes them — revoked tokens that have naturally expired no longer need to be remembered.

This gives us:

- **Survives restart** — Revocation sheet is persisted, in-memory set is rebuilt at boot.
- **Cheap reads** — revocation check is a `Set.has(jti)`.
- **Cheap writes** — only on explicit sign-out, which is rare. No per-request writes anywhere.

### Sign-out everywhere

To sign out *all* devices for a person, write a `Revocation` entry per active `jti` we've issued for them — but since we don't store issued JWTs, we instead write a `Revocation` entry with a sentinel `jti = "*"` plus the `personId`, and the revocation check additionally rejects any JWT whose `iat` is before that sentinel revocation's `createdAt`. Functionally equivalent to "rotate this user's signing scope as of now."

(That sentinel pattern is implementation guidance, not part of the on-disk schema. The Revocation record shape can accommodate it via `jti = "*"` + `personId`.)

### Why not refresh-rotation tracking

A common pattern is to store the latest refresh-token `jti` per person and reject older ones, detecting refresh-token reuse as a compromise signal. v1 skips this. If we observe refresh-token-reuse incidents in practice, we add it then; it's a localized addition to the refresh endpoint's logic, no schema changes needed.

### When an authenticated request fails authorization

- `401 unauthenticated` if no valid session (cookie missing, JWT invalid, JWT revoked, or refresh required) — frontend redirects to `/login?return=<current path>`
- `403 forbidden` if the session is valid but the caller lacks the required marker — frontend shows an inline error or a 403 page; no redirect

## Agent grants

A grant is the one way a program reaches the API as itself rather than as a
person: an opaque bearer token an administrator mints for an [agent
account](../api/agents.md), with a fixed list of scopes and an expiry of at
most 180 days. It exists so an automated moderator never needs a person's
session, a browser sign-in, or staff powers.

- **Presented as** `Authorization: Bearer cfpa_…`. The session middleware
  hashes it (SHA-256), looks the hash up in the in-memory grant table (loaded
  from the private store at boot, updated on every mint and revoke), and
  checks: not revoked, not expired, the agent's person record exists, is not
  deactivated, and is `accountLevel = user`. Any failure → `401 unauthenticated`
  (`error.code = "grant_invalid"`), never a fall-through to anonymous, so a
  broken token is loud. A request with both a grant and a session cookie is
  refused the same way.
- **What it satisfies.** Only `agent:<scope>` markers for its own scopes. For
  every other marker — `user`, `self`, `member`, `project-admin`, `staff`, and
  the optional-session behaviour of `public` reads — the caller is anonymous.
  A grant cannot edit a profile, follow or apply to a project, refresh into a
  cookie session, or reach any endpoint that does not name its scope.
- **Acting for a person: one narrow exception.** A grant never acts as a
  person, with one exception: `projects:applications:decide` lets an agent
  record a project admin's **accept** or **close** of one application on that
  admin's behalf ([On behalf of a project admin](#on-behalf-of-a-project-admin)).
  No other scope acts for anyone, and no future scope does so without its own
  spec change naming the one action it covers.
- **Who it is.** The request's `person` is the agent account, so commits are
  authored by it and self-checks (no voting on yourself) apply. The commit adds
  `Actor-Kind: agent` and `Grant-Id: <id>` ([storage.md](storage.md#commit-message-shape)).
- **Revocation** is immediate and needs no signing-key rotation: the grant
  table is the source of truth on every request, unlike a stateless JWT.
- **Limits.** Agent requests count against the per-account rate limits like
  anyone's; endpoints add their own (agent spam votes:
  [api/moderation.md → Agent votes](../api/moderation.md#agent-votes); agent
  purges: [api/moderation.md → Agent purges](../api/moderation.md#agent-purges)).
- **Deleting is its own scope.** `moderation:purge` is never implied by another
  scope and is the only scope that deletes anything. It does not make an agent
  an administrator: it reaches one endpoint, for members under seven days old
  who posted spam, with evidence the API checks, at most twenty a day.
- **Secret handling.** The token is shown once at mint and never stored,
  logged (the `authorization` header is redacted from request logs), or written
  to either data store; only its hash is kept, in the private store.

### On behalf of a project admin

Project admins may answer an application in Slack, through the ops bot,
rather than on the site. The site lets the bot record that answer only when
it can name a person who could have made it themselves:

- **Who is named.** The request names the deciding person by their Slack user
  id. The site resolves it through the verified link on that person's private
  profile ([api/slack-link.md](../api/slack-link.md)); an id with no link is
  refused. A self-typed `slackHandle` never counts.
- **What is checked.** The named person must, at that moment, satisfy
  `project-admin` for the application's project and not be deactivated. Staff
  powers do not carry over: a staff member who is not an admin of the project
  decides on the site, not through an agent.
- **What it reaches.** Accept or close of an open application, nothing else
  — not adding, removing or promoting members, not editing needs or the
  project. The grant must also hold `projects:applications:read` and
  `slack:link`.
- **Both names on the record.** The commit is authored by the agent account
  with `Actor-Kind: agent`, `Grant-Id: <id>` and `On-Behalf-Of: <admin slug>`;
  the record stores `decidedById` (the admin), `decidedVia = agent` and
  `agentGrantId`. `git log --grep='^On-Behalf-Of: '` lists every such act.
- **The admin hears about it.** The site emails the named admin a
  confirmation of each decision recorded for them, so a decision they did not
  make surfaces at once. Accepting is undone by removing the member; a close
  is undone by any admin adding the person directly, which no re-apply wait
  blocks.
- **Limits.** At most 30 decisions per agent in any rolling 24 hours
  (`429 rate_limited`).

The site cannot see the Slack conversation. That the admin really said so is
the agent's duty, and the bot's operators answer for it; revoking the grant
stops it at once.

Why not a staff account with a long-lived session: the session JWT lives in
cookies minted by a browser sign-in, its refresh token is not rotated, and it
carries the full `staff` level (every staff endpoint, every member's email,
deactivating anyone). Votes cast that way would also be recorded as
`human-<slug>` — false in a public record. A grant is narrower on every count.
Likewise an agent never gets `administrator` to reach the existing purge: that
would let it purge anyone, of any age, with no stated reason.

## CSRF

- The session cookie is `SameSite=Lax`, so cross-origin POSTs from third parties can't carry it. This is sufficient for a same-origin SPA.
- If/when the API is opened to a different origin or a separate consumer (e.g., a mobile client), switch to:
  - A CSRF token issued at login, returned in a header on each mutating request, validated server-side
- v1 does not implement a header-based CSRF token. The decision is documented so it doesn't become an accidental hole when the deploy topology changes.

## Audit log

The commit log of the data repo **is** the audit log. There is no separate audit sheet or table.

Every mutation — staff action or self-service edit — lands as a structured commit with author, timestamp, full diff, and trailers. See [behaviors/storage.md](storage.md#commits-are-the-audit-log) for the commit-message + trailer convention.

Staff-relevant actions that get audit attention by virtue of being commits:

- Account-level changes (admin grants/revokes staff)
- Project soft-deletes and restores
- Tag merges and deletions
- Help-wanted role transitions and membership changes when performed by staff (not by one of the project's own admins)
- Decisions an agent recorded on a project admin's behalf (`On-Behalf-Of` trailer)
- Member removals when performed by staff

Common audit queries:

| Query | Command |
| ----- | ------- |
| Recent staff actions | `git log --grep='^Actor-Account-Level: \(staff\|administrator\)$'` |
| Everything an actor did | `git log --author='chris@example.com'` |
| All soft-deletes | `git log --grep='^Action: \w\+\.soft-delete$'` |
| History of one record | `git log -- people/janedoe.toml` |

A "Recent staff activity" UI is deferred — staff query via `git log` or the data repo's web interface (GitHub) until then.

## Anti-enumeration

- `GET /api/people/:slug` returns `404 not_found` for soft-deleted people when the caller isn't staff — the same response as a never-existed slug.
- Once the GitHub OAuth + account-claim flow is specified, claim-attempt failures (email match misses, password match misses) should also use a uniform response that doesn't distinguish "no such account" from "wrong proof." That's a constraint on the not-yet-written flow, captured here so it isn't forgotten.

## Account self-deletion

Out of scope for v1. The closest mechanism is requesting deletion from staff. A self-serve account-deletion flow is tracked in [deferred.md](../deferred.md).
