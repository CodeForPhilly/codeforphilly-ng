# Behavior: Storage (public)

## Rule

**Public-by-design** persistent data lives in a **gitsheets-backed git repository** — TOML records in templated paths, committed atomically, pushed to the `codeforphilly-data` GitHub remote. The repo is access-controlled (private) today, but its contents are curated to be publicly shareable (civic transparency), and the commit log is redacted of PII accordingly — treat everything in it as forever-public (see [PII-aware redaction](#pii-aware-redaction)). There is no relational database. At runtime the API loads all records into typed in-memory structures and serves reads from there; mutations write to the gitsheets repo and update the in-memory state synchronously.

**Private** data — emails, password hashes during migration, newsletter subscription state — lives in a separate S3-compatible bucket. See [behaviors/private-storage.md](private-storage.md). This spec covers only the public side.

The two stores are siblings, not nested. Most mutations touch only one side; the rare dual-write moment (e.g., account creation) is documented in [private-storage.md](private-storage.md#atomicity-with-the-public-commit).

## Applies To

- Public records in [data-model.md](../data-model.md) — Person (public fields), Project, ProjectMembership, ProjectUpdate, ProjectBuzz, Tag, TagAssignment, HelpWantedRole, Revocation, SlugHistory
- [architecture.md](../architecture.md) — process model, deploy, dev experience
- [behaviors/private-storage.md](private-storage.md) — the private sibling
- [behaviors/legacy-id-mapping.md](legacy-id-mapping.md) — `legacyId` lookups happen against the in-memory state
- [behaviors/activity-feed.md](activity-feed.md) — feed composition is an in-memory merge
- [api/conventions.md](../api/conventions.md) — pagination/sort/filter are JS operations over in-memory state

## Process model

Single-replica Fastify API. Mutations are serialized in-process by an async mutex on the gitsheets repo write path. No multi-pod scaling in v1.

```
┌────────────────────────────────────────────────────────────────────┐
│                      Fastify API (1 replica)                       │
│                                                                    │
│   ┌──────────────┐    ┌─────────────────────┐    ┌──────────────┐  │
│   │ Route handler│──▶ │ In-memory state     │ ─▶ │ FTS index    │  │
│   │              │    │ (Map<id, Record>    │    │ (SQLite      │  │
│   │              │    │  per sheet)         │    │  in-memory)  │  │
│   └──────┬───────┘    └──────────┬──────────┘    └──────────────┘  │
│          │                       ▲                                 │
│          │ (write)                │ (refresh on commit)             │
│          ▼                       │                                 │
│   ┌──────────────────────┐       │                                 │
│   │ gitsheets writer     │───────┘                                 │
│   │ (async mutex)        │                                         │
│   └──────────┬───────────┘                                         │
│              │                                                     │
└──────────────┼─────────────────────────────────────────────────────┘
               │ (commit)
               ▼
    ┌─────────────────────────────────────┐    ┌──────────────────┐
    │ Working git repo on disk            │ ─▶ │ GitHub remote    │
    │ (volume / PVC)                      │    │ (async push)     │
    └─────────────────────────────────────┘    └──────────────────┘
```

## Repositories

There are two git repositories:

| Repo | Purpose | Visibility |
| ---- | ------- | ---------- |
| `codeforphilly-rewrite` | The application code (this repo) | Public |
| `codeforphilly-data` | The live gitsheets data | **Private repo today**, but **public-by-design** content — member names + projects are public-facing; the commit log is redacted (no emails, IPs, or password hashes — those live in the private store). Treat as forever-public. |

The code repo references the data repo by env (`CFP_DATA_REPO_PATH`). They are not git submodules — too much friction. Sibling clones, locally and in production.

### The data clone is bare

The API always operates against a **bare** clone of the data repo. gitsheets reads and writes via hologit's tree-object interface; a checked-out working tree is redundant data on disk *and* an active drift hazard — hologit's `getWorkspace()` hashes the working tree on every workspace construction when one is present, which both costs CPU and exposes a class of staleness bugs when API-side commits advance HEAD while the working tree lags.

Invariants:

- `CFP_DATA_REPO_PATH` points at the **bare gitdir** (no `.git` subdirectory inside it; the path itself is the gitdir).
- `openPublicStore` calls `openRepo({ gitDir: repoPath })` with `workTree` omitted, putting hologit on the `createWorkspaceFromRef(HEAD)` path.
- The reconcile state machine is gitsheets' `repo.sync()`, which fast-forwards, replays and preserves conflicts against the object database and moves refs with compare-and-swap, never touching a working tree (no `merge --ff-only`, `rebase` or `reset --hard`). See [`apps/api/src/store/reconcile.ts`](../../apps/api/src/store/reconcile.ts).
- The pod's data volume is `emptyDir` — re-cloned on every pod start, updated incrementally via `git fetch` within a pod's lifetime.

Local dev mirrors this: the sibling clone the app reads is bare. Contributors who want a working tree to browse/edit by hand clone *from* the bare local into a second working directory and push/pull between them.

### Dev-environment data

A scrubbed snapshot of the data repo is published as a public tag (e.g., `snapshot-2026-q2-scrubbed`) on a separate public repo `codeforphilly-data-snapshot`. Scrubbing:

- Emails → `<slug>@example.invalid`
- Real names → faker-generated names
- IP addresses → `0.0.0.0`
- `slackHandle` → null
- `bio`, `overview`, `body` content → unchanged (assumed safe; staff may flag specific records for redaction)

An `apps/api/scripts/scrub-data.ts` in the code repo produces the snapshot. The contributor bootstrap is:

```bash
git clone https://github.com/CodeForPhilly/codeforphilly-ng.git
git clone --bare https://github.com/CodeForPhilly/codeforphilly-data-snapshot.git ../codeforphilly-data
npm install
npm run dev   # api + web boot, data already there
```

The data clone is `--bare` to match the runtime invariant above. Contributors who want a working tree for browsing/hand-editing records clone *again* from the local bare:

```bash
git clone ../codeforphilly-data ../codeforphilly-data-wt
# edit in ../codeforphilly-data-wt, then push back to ../codeforphilly-data
```

That's the "no moving pieces" win — a contributor sees real-shape data without ever touching a database, and can `git checkout`, `git reset`, or branch to experiment in their working-tree clone without the app caring.

## Sheet layout

Each entity lives in one sheet. The path template determines how records are stored on disk.

| Entity | Sheet | Path template |
| ------ | ----- | ------------- |
| Person | `people` | `people/${slug}.toml` |
| Project | `projects` | `projects/${slug}.toml` |
| ProjectMembership | `project-memberships` | `project-memberships/${projectSlug}/${personSlug}.toml` |
| ProjectUpdate | `project-updates` | `project-updates/${projectSlug}/${number}.toml` |
| ProjectBuzz | `project-buzz` | `project-buzz/${projectSlug}/${slug}.toml` |
| BlogPost | `blog-posts` | `blog-posts/${slug}.md` (markdown format, body in `body`) |
| HelpWantedRole | `help-wanted-roles` | `help-wanted-roles/${projectSlug}/${id}.toml` |
| Event | `events` | `events/${year}/${slug}.md` — markdown body `description`; `year` rendered from `startsAt` |
| EventRsvp | `event-rsvps` | `event-rsvps/${year}/${eventSlug}/${personSlug}.toml` |
| EventSeries | `event-series` | `event-series/${slug}.md` — markdown body `description` |
| Tag | `tags` | `tags/${namespace}/${slug}.toml` |
| TagAssignment | `tag-assignments` | `tag-assignments/${taggableType}/${taggableId}/${tagId}.toml` |
| SlugHistory | `slug-history` | `slug-history/${entityType}/${oldSlug}.toml` |
| Revocation | `revocations` | `revocations/${jti}.toml` |
| PersonEvaluation | `person-evaluations` | `person-evaluations/${personSlug}/${evaluator}.toml` |
| LegacyPasswordCredential | `legacy-password-credentials` | `legacy-password-credentials/${personId}.toml` |

### Why these path shapes

The path template is the only "index" gitsheets provides natively. Choose it to support the *dominant* access pattern; in-memory secondary indices handle reverse lookups.

- **Composite paths** (`${projectSlug}/${personSlug}.toml`) make "list everything for this parent" a single directory scan. Reverse lookups ("which projects is this person in?") use an in-memory index built at boot.
- **Time-partitioned paths** keep directory size bounded for sheets that grow monotonically. None of the v1 sheets currently use time partitioning, but the pattern is reserved for future high-volume sheets (e.g., webhook ingestion logs).
- **Polymorphic paths** (`tag-assignments/${taggableType}/${taggableId}/${tagId}.toml`) make "tags on this thing" a single directory scan; "things with this tag" uses an in-memory index.

Every `${field}` in a path template must be a field every record of that sheet carries. A template naming a field the record lacks makes every upsert throw, aborting the whole transaction. Every template field is a required field of the record's schema, so gitsheets (≥ 2.8) can refuse at open time a sheet whose template names anything else; a child keyed by its parent's handle stores that handle as its reference to the parent ([principles.md → A record holds everything its path needs](../principles.md#a-record-holds-everything-its-path-needs)).

The data repo's `empty` branch is the source of truth for the `.gitsheets/` directory: sheet configs (layout: root, path template, format) and the adopted schema contracts. The API vendors a byte-for-byte mirror at `apps/api/gitsheets/`, and tests seed every test data repo from it. CI fails when a mirrored file differs from `empty` or is missing there. A file only in `empty` is a warning, because sheets land in the data repo before the API opens them. CI reads the private data repo with a read-only deploy key; without the key the check is skipped with a warning.

### Schema contracts

Every public sheet's record shape is a versioned gitsheets schema contract, **published by this repo and adopted by the data repo**.

- **Name and source.** Sheet `<sheet>` implements `codeforphilly.org/<sheet>/v<N>`. The documents live in this repo at `contracts/codeforphilly.org/<sheet>/v<N>.json`, generated from the Zod schemas in `@cfp/shared`. The Zod schema is the source of truth for record shape; the contract is its published, language-neutral form.
- **Generation rules.** JSON Schema draft-07, open for extension (no `additionalProperties: false` anywhere), no null-bearing keywords (TOML has no null, so a `.nullable()` field becomes its non-null type and stays optional), `required` sorted, no Zod-emitted safe-integer bounds. `$id` is `https://codeforphilly.org/<sheet>/v<N>`.
- **Immutability.** A published version never changes. CI regenerates every contract and fails if the result differs from a committed `v<N>`; a schema change that alters a contract adds `v<N+1>` beside it and moves the sheet to it.
- **Adoption.** The data repo adopts each contract with `gitsheets contracts adopt` from this repo's raw URL pinned to the commit that published it, so `.gitsheets/contracts/sources.toml` records where it came from and `gitsheets contracts sync` reports drift. Each sheet config declares `implements = ["codeforphilly.org/<sheet>/v<N>"]`, which makes gitsheets enforce the contract on every write, whoever the writer is (the API, importer, operator scripts, the spam pipeline, hand edits).
- **Verification.** At boot the API opens every public sheet against the contract version it was built with, in gitsheets' `declared` mode: the sheet must declare that exact contract, byte-identical, or the boot fails. No records are read, and there is no structural fallback.
- **Order of a change.** The data repo moves in lockstep with the app. Push the new contract version on a PR branch (its commit URL is the published source), adopt it on the data repo's `empty`, `fixture` and `legacy-import` branches (adoption validates every existing record) and mirror the result into `apps/api/gitsheets/` in the same PR, then merge. Adopt on `published` immediately before deploying the release that verifies it; an API built against the previous version fails to boot against the new declaration, so the release and the `published` adoption go out together.

### Record format

Records are TOML. Example:

```toml
# people/janedoe.toml
id          = "01951a3c-8901-7000-8000-000000000042"
legacyId    = 1234
slug        = "janedoe"
email       = "jane@example.com"
fullName    = "Jane Doe"
firstName   = "Jane"
lastName    = "Doe"
bio         = """
Markdown source here
"""
avatarKey   = "people-avatars/01951a3c-8901-7000-8000-000000000042/orig.jpg"
slackHandle = "janedoe"
accountLevel    = "user"
emailVerifiedAt = "2024-01-15T18:42:00Z"
createdAt       = "2024-01-15T18:42:00Z"
updatedAt       = "2024-01-15T18:42:00Z"
```

Field names match the in-memory representation. Nulls are omitted (TOML can't represent `null`; treat absence as null).

### Attachments

Binary blobs (avatars, buzz images, featured-project hero images) live alongside their owning record via gitsheets' `setAttachment` API. Concretely, attachments land at predictable paths next to the record:

```
people/janedoe.toml
people/janedoe/avatar.jpg
people/janedoe/avatar-128.jpg
```

The on-record key (`avatarKey`) references the attachment path relative to the data repo root, `<sheet>/<record path>/<name>`. Web serves attachments via `GET /api/attachments/<key>`, which resolves the key through the sheet's current read snapshot. The response streams the blob with `Content-Length`, `ETag: "<blob hash>"` and `Cache-Control: public, max-age=3600`; a request whose `If-None-Match` matches gets `304` with no body. A key outside any sheet, or with no blob, is `404`; an empty blob is a `200` with an empty body.

Attachments are served from the site's own origin, so the route never lets one run script or reach the site's session there. The `Content-Type`, disposition and policy follow the key's extension (case-insensitive):

| Extension | `Content-Type` | `Content-Disposition` | `Content-Security-Policy` |
| --- | --- | --- | --- |
| `jpg`, `jpeg` | `image/jpeg` | `inline` | strict |
| `png` | `image/png` | `inline` | strict |
| `gif` | `image/gif` | `inline` | strict |
| `webp` | `image/webp` | `inline` | strict |
| `avif` | `image/avif` | `inline` | strict |
| `svg` | `image/svg+xml` | `inline` | SVG |
| `pdf` | `application/pdf` | `attachment; filename="<name>"` | strict |
| anything else, or none | `application/octet-stream` | `attachment; filename="<name>"` | strict |

- **strict** is `default-src 'none'; sandbox`.
- **SVG** is `default-src 'none'; style-src 'unsafe-inline'; sandbox`, the policy GitHub serves raw SVG with.

`<name>` is the key's last segment with every character outside `A-Z a-z 0-9 . _ -` replaced by `_`. Every `200` and `304` carries `X-Content-Type-Options: nosniff` and its policy. A policy governs the attachment's own response only; an `<img>` that embeds it is unaffected.

- **SVG renders inline only under its policy.** An SVG can carry script; opened directly, `sandbox` (no `allow-scripts`, no `allow-same-origin`) runs it with script disabled in an opaque origin, so it never sees the site's cookies or session. `style-src 'unsafe-inline'` lets its own inline styles paint; it loads nothing else, `data:` images and fonts included, when opened directly. Inside an `<img>` the browser runs no script and loads no external resources anyway.
- **An upload path that accepts SVG must sanitize it on the way in.** None exists today: avatars are re-encoded to JPEG. The change that first adds one also strips script, event handlers, external references, DOCTYPE and entities, and caps the size.
- **A PDF downloads** rather than rendering in the browser's viewer on our origin.

## In-memory representation

At boot the API reads every blob in every sheet, parses TOML, validates against the Zod schemas in `packages/shared`, and constructs a typed in-memory representation:

```typescript
type Store = {
  people:                 Map<UUID, Person>
  projects:               Map<UUID, Project>
  projectMemberships:     Map<UUID, ProjectMembership>
  // …one Map per sheet…

  // Secondary indices built at boot:
  bySlug: {
    person:  Map<string, UUID>
    project: Map<string, UUID>
    tag:     Map<string /* namespace.slug */, UUID>
  }
  byLegacyId: {
    person:  Map<number, UUID>
    project: Map<number, UUID>
    // …
  }
  membershipsByPerson:  Map<UUID, UUID[]>  // person.id → membership.id[]
  membershipsByProject: Map<UUID, UUID[]>
  tagsByAssignment:     Map<string /* type:id */, UUID[]>
  assignmentsByTag:     Map<UUID, Array<{ type, id }>>
  // …etc, one per access pattern that needs a non-path-template direction
}
```

Mutations are scoped to the HTTP request — see the [Request-bound commit lifecycle](#request-bound-commit-lifecycle) below.

### Read freshness

Standing gitsheets `Sheet` handles read from a snapshot of the tree. gitsheets rebinds every open sheet to the new HEAD after each of our own committing transactions, so direct reads (`sheet.query()`, `sheet.get()`, `sheet.getAttachment()`) see a write as soon as its `transact` returns. A ref moved outside a transaction — reconcile's fast-forward, rebase or escape hatch — isn't seen until `store.public.refresh()`; reconcile calls it whenever it moves the branch, at boot and on hot reload.

Route handlers still read entities from the typed in-memory `Store`; direct sheet reads are for sheets that aren't loaded into it (`slug-history`, `revocations`) and for attachments.

## Commits are the audit log

There is no separate audit-log table or sheet. Every mutation is a git commit with author, timestamp, full diff, structured message, and trailers. Queries that a SQL audit log would serve (`who soft-deleted project X?`, `recent staff actions this month?`) are answered by `git log --grep`, `git log --author`, and `git log -- path/to/sheet/`.

This is a load-bearing decision. It saves us a sheet, and it makes the data repo's full mutation history first-class — visible in `git log`, scriptable, scrubbable, and naturally tamper-evident.

### Request-bound commit lifecycle

Each state-mutating HTTP request produces exactly one commit, built from the request context. **Commit only on success** — if the handler throws, no commit lands.

A Fastify hook wraps every request that could mutate state:

1. Acquire the per-process write mutex.
2. Open a tree-writer over the current data tree.
3. Run the handler. The handler stages writes via the gitsheets API but does not commit.
4. After the handler resolves:
   - **If it succeeded AND the tree was modified** — finalize the commit (author, message, trailers, parent), update the in-memory store + secondary indices + FTS index, release the mutex, schedule an async push.
   - **If it threw OR the tree is unchanged** — discard staged writes, release the mutex, no commit.

Read-only handlers (`GET`, `HEAD`, `OPTIONS`) skip the mutex and the commit machinery entirely.

A mutation thus either fully succeeds (gitsheets commit + in-memory update + scheduled push) or fully fails (nothing persists). The mutex makes the handler's view of state stable for the duration of the request.

### Commit message shape

```text
<actor-slug>: <method> <path>

<optional human-readable summary>

Action: <namespaced action, e.g. project.soft-delete>
Subject-Type: <project | person | tag | ...>
Subject-Id: <uuid>
Subject-Slug: <slug>
Actor-Slug: <slug>
Actor-Account-Level: <user | staff | administrator>
Reason: <optional free-form>
Host: <request host>
Content-Type: <request content-type>
Response-Code: <http status>
Response-Message: <http status text>
```

Rules:

- The **subject line** is `<actor-slug>: <method> <path>`. For anonymous requests, the actor segment is `anon`.
- The **author and committer identity is pseudonymous** in the public repo: `<Person.fullName> <<slug>@users.noreply.codeforphilly.org>`. **Real email addresses are never written as commit authors** — git stores author identity forever and the data repo is public. The pseudonymous form keeps `git log --author=<slug>` and `git blame` working naturally for audit purposes without leaking PII.
  - For anonymous requests, author is `Anonymous <anon@users.noreply.codeforphilly.org>`.
  - For system/automated commits (migration import, reconciliation), author is `Code for Philly API <api@users.noreply.codeforphilly.org>`.
  - For requests made with an [agent grant](authorization.md#agent-grants), author is the agent account's pseudonymous identity like any person's, and the commit adds two trailers: `Actor-Kind: agent` and `Grant-Id: <grant id>` (never the token). `git log --grep='^Actor-Kind: agent$'` lists everything agents did. A decision an agent records for a project admin adds `On-Behalf-Of: <admin slug>` ([authorization.md → On behalf of a project admin](authorization.md#on-behalf-of-a-project-admin)). An agent purge also carries `Purge-Id: <spam-purges id>` and one `Evidence: <data-repo path>[#<field>]` per cited record, with the agent's reason as the body ([api/moderation.md → Agent purges](../api/moderation.md#agent-purges)); the reason may not contain a URL, so the spam link is never republished in a commit message.
- **`User-Ip` and `User-Agent` trailers are NOT included.** The public commit history is forever-public; client IPs and user agents are PII that doesn't belong there. If a security incident needs request forensics, that's what the optional access-log sidecar (private store) is for — not the public git log.
- The **trailers** follow git's standard trailer format (parseable by `git interpret-trailers --parse`). Key convention is HTTP-header style: first letter capitalized, multi-word keys hyphenated, rest lowercase. Examples: `Subject-Type`, `Response-Code`. Single-word keys: `Action`, `Reason`, `Host`.
- `Action` is namespaced with a dot (`project.soft-delete`, `tag.merge`, `account-level.change`) so trailer filters like `git log --grep='^Action: project\.'` work cleanly.
- Trailers describe the request and the semantic action together. There's no separate "regular commit" vs "audit commit" format — every mutation is audit-loggable.

### PII-aware redaction

The data repo is public-by-design (and may be made public outright) — redaction is essential, not defense-in-depth:

- **No real emails as commit authors.** Author = `<slug>@users.noreply.codeforphilly.org`, never the user's actual email.
- **No `User-Ip` or `User-Agent` trailers in public commits** (rule above).
- `Authorization` and `Cookie` request headers are never embedded anywhere.
- **Commit message bodies carry only the caller-provided `summary` string — never the raw request body** — so request PII can't reach the commit message in the first place. If a `summary` is ever derived from request input, fields matching `/email|password|token|secret/i` must be `[REDACTED]` before embedding.
- `Set-Cookie` response headers and JWT bodies are not embedded.
- Trailers for actions on the private store (`PrivateProfile`, `LegacyPasswordCredential`) appear in the public log as semantic action only — `Action: private-profile.update`, with no field-level diff. The actual change details live in the private bucket's object-version history (see [private-storage.md](private-storage.md)).

## Full-text search

Search hits `title + summary + overview` for projects and `fullName + bio` for people (per the API specs). At boot, the API builds an **in-memory SQLite database** (via `better-sqlite3` with `:memory:` or `bun:sqlite` if we end up on bun) with FTS5 virtual tables for projects and people. On every mutation that touches an indexed field, the corresponding row is upserted.

- Throwaway: never persisted, rebuilt on every restart. Boot cost is acceptable at civic scale (<1s for our corpus).
- Engine choice: SQLite FTS5 has built-in ranking, prefix matching, and BM25 scoring — equivalent to what Postgres `tsvector` would give us.
- Matching: each word of `q` must match, and the **last word matches as a prefix** — the query is what someone has typed so far, so `civic eng` finds "Civic Engagement Launchpad" and `hack` finds "Hackathon" and "DataHack". Earlier words are whole tokens. Results come back in relevance order, with a match in the name (project title, person's name, role title) ranking above the same match in body text.
- Fallback: for v1 we may ship with **MiniSearch** (a few KB of JS, no native deps) and escalate to SQLite FTS5 only if MiniSearch's ranking is insufficient. Either choice is invisible to callers — the `?q=` API doesn't change.

## Sync to GitHub

After every commit, an async background task pushes to the configured `origin` (the private `codeforphilly-data` GitHub repo). Pushes are non-blocking — the mutation returns to the caller as soon as the local commit lands.

- Every push of the working branch goes through the one push daemon, including the push after a reconcile replays local commits onto the remote. At boot, before the daemon starts, reconcile leaves ahead commits to the daemon's startup backlog.
- If a push fails (network blip, GitHub outage), it's retried with exponential backoff up to a 1-hour ceiling.
- If retries are still failing after 1 hour, the API logs an error and emits a Prometheus alert metric. The local commit history is intact; the remote just catches up later.
- No commits are ever rewritten or force-pushed by the runtime. The data repo is append-only from the API's perspective.

## Concurrency on the data repo

We expect three writer concurrency cases. They all collapse onto the single in-process mutex:

| Case | Behavior |
| ---- | -------- |
| Two HTTP requests racing | Serialized by the mutex; second waits for first. |
| API restart with pending push | On boot, push any unpushed local commits. |
| Direct edit to the working repo by a developer | Disallowed in production. In dev it's intentional — developers can `git commit` against the data repo to seed state. The API's in-memory state will drift until restart; a `--watch` flag is desirable but not required for v1. |

## Schema migrations

Adding a field: the new field is optional in the Zod schema; older records have the field absent (treated as null). The next time a record is updated through the API, the field gets written. No migration step required.

Renaming or removing a field: write a one-shot migration script that reads every record in the sheet, transforms each, and commits the lot as one tree write. The migration is a normal commit in the data repo's history — reviewable and revertable.

Migration scripts live in `apps/api/scripts/migrations/<timestamp>-<description>.ts`. They are not auto-run; staff run them explicitly during a maintenance window. Run history is tracked by checking for the migration's commit in the data repo's log.

## Boot sequence

```
1. Connect to local gitsheets repo (CFP_DATA_REPO_PATH)
2. For each sheet declared in the schema:
   a. Iterate every blob under the sheet's path
   b. Parse TOML, validate Zod schema, build Map<id, Record>
3. Build secondary in-memory indices
4. Build FTS index from indexed records
5. Start serving HTTP
```

At our corpus size (~5,000 records, mostly small), boot is sub-second on a modest container. Boot time grows linearly with corpus size; at 50K records expect 5–10s. If that becomes painful, partition the read or cache the in-memory representation to disk — but neither is needed at civic scale.

## Hot reload

A push to the configured `CFP_DATA_BRANCH` from outside the API (typically a merge of the importer branch into `published`) makes the local working tree stale. Rather than rolling the pod, the API exposes a hidden webhook that the data repo's GitHub Actions workflow calls on each push.

- **Endpoint** — `POST /api/_internal/reload-data`. Hidden from the public OpenAPI doc; not advertised externally.
- **Auth** — `Authorization: Bearer <token>` where the token matches the `CFP_DATA_RELOAD_SECRET` env var (a Kubernetes Secret in production). Constant-time comparison. When the env var is unset, the endpoint is registered but every request gets 503 ("hot-reload not configured").
- **Body** — `{ branch?: string, commitHash?: string }`. Both optional. `branch`, if given, must equal `CFP_DATA_BRANCH`, otherwise `400`: the public store reads `HEAD`, so reconciling any other ref would desync silently. `commitHash` is the commit the caller observed pushing; the endpoint uses it to short-circuit when the pod already has it.
- **Cheap pre-check** — if `commitHash` is an ancestor of local HEAD (gitsheets `repo.isAncestor`), respond 200 noChanges immediately without fetching or taking the write lock. This covers the common self-trigger where the API's own push daemon prompted the workflow.
- **Reconcile + rebuild** — otherwise run the same reconciliation state machine the boot path uses (`fastify.reconcileDataRepo`):
  - If the branch didn't move (`in-sync`, `pushed-ahead`, `fetch-failed`), skip the rebuild and return 200 noChanges with the outcome.
  - Otherwise refresh the public store, rebuild the in-memory state, the revocation set and the FTS index from the new tree, then return 200 with the outcome, the old and new commit, and `rebuilt: true`.
- **Incremental by default** — the rebuild applies only what changed: for each in-memory sheet, the records that differ between the pre-reconcile commit and the new HEAD are unindexed (old version) and re-indexed (new version) in the live state and the FTS index. The result must equal a full rebuild from the new tree, every primary map and secondary index included, so no lookup path can serve pre-reload contents.
- **Full-rebuild fallback** — a full rebuild replaces the incremental one when any `.gitsheets/` config changed between the two commits, or when more than 5,000 records changed (a bulk import merge). The full rebuild constructs a fresh `InMemoryState` first; only after that succeeds does it mutate the live Maps in place, replacing **every** collection from the fresh one. The FTS engine's `reload(state)` drops and re-inserts every FTS5 table.
- **Failure** — if either rebuild throws partway, the route returns 500 and the operator should restart the pod.
- **Concurrency** — the fetch runs outside any lock, so a slow network never blocks writes. The ref move, store refresh, rebuild and swap all run inside one critical section of the repository's write lock, the same mutex `transact` holds: gitsheets `repo.sync()` moves the ref under the lock and awaits its `afterMove` hook (the refresh and rebuild) before releasing it. A write issued during a reload waits for it and then applies on top of the reloaded state; no write can land between the ref move and the swap, so none is lost.

The GitHub Actions workflow that calls this endpoint lives in the `codeforphilly-data` repo (`.github/workflows/notify-deployments.yml`), not in this app repo. It fires on push to `CFP_DATA_BRANCH` and posts `{ branch, commitHash: <github.sha> }` with the secret as a bearer token.

## Disaster recovery

The data repo is git. Recovery from total local loss:

```bash
git clone <origin> codeforphilly-data
```

The API reads from this fresh clone on next boot. Lost = at most the writes since the last push (which, given async background pushing, may be seconds of writes).

For RPO < 1s, set push to synchronous mode (`CFP_DATA_PUSH_MODE=sync`). The mutation latency cost is a network round-trip to GitHub on every write; only enable if the data-loss budget demands it.

## What this is NOT

- **Not a multi-tenant or multi-writer store.** Single Fastify replica is a hard requirement. Horizontal scaling would require a writer-leader election or sharded data repos — out of scope.
- **Not a real-time collaboration platform.** Updates from one client are visible to others only after the API instance has finished its mutation. No WebSocket fan-out from gitsheets.
- **Not a long-term audit-log compaction strategy.** Every mutation is a commit forever. Repo size grows monotonically. At civic scale this is fine; at 10×–100× the volume, `git filter-repo` becomes a periodic-maintenance step.
