# Behavior: Project Membership

## Rule

A person's relationship to a project is **one record**, a
[ProjectMembership](../data-model.md#projectmembership), that moves through
three states: **follower → applicant → member**. A member may also be a
**project admin**. The record is created by the first step (a follow, an
application, or an admin adding someone) and removed when the person stops
following.

- **Project admins run the project.** Only project admins (and staff) edit the
  project, add and remove members, make or unmake admins, post and manage
  needs, and decide applications. A project has any number of admins; there is
  no single maintainer.
- **Joining is by application or by an admin's add.** There is no open join. A
  person applies, picking one or more of the project's open
  [needs](help-wanted-roles.md) or writing their own offer. An application
  is `open` until it is `accepted` or `closed`, the same vocabulary as needs. An admin can also add anyone with an account directly.
- **Following is open.** Any signed-in person can follow a project with one
  click and no approval. Followers get the project's updates by email.
  Applicants, members and admins are inherently following: they get everything
  a follower gets.
- **Only members are public on the site.** A project page lists members and
  admins. Followers and applicants appear as a count at most; applicants are
  visible to the project's admins and staff. A follow or an application gives
  a spam account no link from a real project's page to its profile.

## Applies To

- [data-model.md → ProjectMembership](../data-model.md#projectmembership)
- [api/projects-members.md](../api/projects-members.md) — follow, add, remove, leave, admin flag
- [api/projects-applications.md](../api/projects-applications.md) — apply, accept, close
- [api/agent-applications.md](../api/agent-applications.md) — the agent feed and decisions on an admin's behalf
- [behaviors/authorization.md](authorization.md) — the `project-admin` marker
- [behaviors/help-wanted-roles.md](help-wanted-roles.md) — needs, which applications select
- [screens/project-detail.md](../screens/project-detail.md), [screens/project-applications.md](../screens/project-applications.md)

## States

| State | Meaning | Public on the site | Gets project emails |
| ----- | ------- | ------------------ | ------------------- |
| `follower` | Follows the project. No standing on it. | In the follower count only | Yes |
| `applicant` | Has an open application. Still following. | In the follower count only | Yes |
| `member` | On the project. Listed on the project page. | Yes, with `role` | Yes |

`isAdmin` is a flag on a `member` record. It is `false` in every other state.

There is no "none" record: a person with no record has no relationship to the
project.

## Transitions

```text
           follow                    apply
 (none) ─────────────▶ follower ─────────────▶ applicant
   │  ◀───────────────    │  ◀──────────────────  │  │
   │      unfollow        │   close (admin,       │  │ accept
   │                      │   applicant or site)  │  ▼
   │         apply (also follows)                 │ member ◀──▶ member + admin
   └──────────────────────────────────────────────┘   │    promote / demote
                                                      │
   add (from none, follower or applicant) ───────────▶│
                                                      │ leave ──▶ follower
                                                      │ remove ─▶ (none)
```

| Transition | From | To | Who | Notes |
| ---------- | ---- | -- | --- | ----- |
| **follow** | none | follower | self (`user`) | One click, no approval. |
| **unfollow** | follower | none | self | Deletes the record. Applicants close their application first; members leave first. |
| **apply** | none, follower | applicant | self (`user`) | Selects open needs and/or writes an offer. Applying from none creates the record already following. Refused while the [re-apply wait](#re-apply-limits) runs. |
| **accept** | applicant | member | `project-admin` \| `staff`, or an agent on a project admin's behalf ([agent-applications.md](../api/agent-applications.md)) | `via = application`. Optionally marks the selected needs filled. |
| **close** | applicant | follower | `project-admin` \| `staff`, or an agent on a project admin's behalf ("Close application"); the applicant themselves; or the site, 30 days after the application became visible to admins with no decision | `application.status = closed`, with who closed it (`closedBy`: `admin`, `applicant` or `site`) kept on the record. An admin may add a note, which goes to the applicant by email and is never stored. The person stays a follower. |
| **add** | none, follower, applicant | member | `project-admin` \| `staff` | Immediate; no confirmation step. `via = added`. Adding an applicant also resolves their application as `accepted`. The added person gets an email notice. |
| **promote** | member | member + admin | `project-admin` \| `staff` | Only a member can be made admin. |
| **demote** | member + admin | member | `project-admin` \| `staff` | Any admin may demote any admin, themselves included. Leaving no admin needs [confirmation](#the-last-admin). |
| **leave** | member | follower | self | The person keeps following; `role`, `isAdmin` and `joinedAt` are cleared. Leaving with `alsoUnfollow` deletes the record instead. |
| **remove** | member | none | `project-admin` \| `staff` | Deletes the record: a person an admin removed is not left following. They may follow again. |
| **update role** | member | member | `project-admin` \| `staff`, or self for their own `role` | Freeform label. |

Every transition is one write through the write mutex and one public commit
([storage.md](storage.md#commit-message-shape)), `Action:
project-membership.<transition>` (`follow`, `unfollow`, `apply`, `accept`,
`close`, `add`, `promote`, `demote`, `leave`, `remove`, `update`). A commit's message body never quotes the offer text; the record's
diff is the record. A close by the site is committed as the site (`cfp-api`),
once per sweep run, listing the records it closed.

### Project creation

Creating a project writes the creator's membership as `member`,
`isAdmin = true`, `role = "Founder"`, `via = created`, in the same commit as
the project.

### The last admin

A project may end up with no admin, and that is a state the site handles
rather than forbids: people must always be able to leave. A **leave**,
**demote** or **remove** that would leave the project with no admin who is an
active member is refused with `409 last_admin` unless the request carries
`confirmLastAdmin: true`. Staff may do the same with the same confirmation.

### Re-apply limits

- **One application at a time** per person per project: the record has one
  state.
- **After an admin closes an application,** the person may not apply to that project again for
  **30 days** from `application.closedAt` (`409 reapply_too_soon` with
  `reapplyAfter`). The project page tells them the date.
- **After they close it themselves, or the site closes it for age,** they may
  apply again at once.
- **Site-wide:** at most **3** open applications per person across all
  projects, and at most **5** applications submitted per person in any rolling
  24 hours (`429 rate_limited`). These sit on top of the general write limits
  in [conventions.md](../api/conventions.md#rate-limiting).

## Applying

An application selects **zero or more open needs** of the project and carries
an **offer**: free text, 1–1,500 characters, required when no need is
selected and optional otherwise ("Tell the admins what you'd like to help
with"). The offer is plain text everywhere: never rendered as markdown, never
auto-linked, on screens and in email.

Applying is available when **all** hold; otherwise the project page explains
why instead of showing the button:

1. The caller is signed in (`user`), is not an agent account, and has no
   record on the project in state `applicant` or `member`.
2. The project is not soft-deleted.
3. The project **has an active admin**: at least one `member` record with
   `isAdmin = true` whose person is not deactivated and has a deliverable email
   (a private profile email with no `emailBounce.inactive`) or a
   [linked Slack account](../api/slack-link.md). When none, the page says:
   "This project doesn't have an active admin right now. If you're interested
   in picking up the torch, talk to the organizers," linking to
   [`/chat`](../screens/chat.md). Following stays available.
4. No re-apply wait is running.

### New-account hold

An application from an account under **24 hours** old is recorded at once but
**held**: admins are not notified and it is not listed to them until the
account is 24 hours old (`application.visibleAt`). This gives spam review its
first day, when most spam is caught
([api/moderation.md](../api/moderation.md)). The applicant sees their
application as sent either way.

### What admins see

On the [Applications screen](../screens/project-applications.md) and in the
notification, facts only: the applicant's name and profile link, account age,
whether a GitHub account is linked, their other projects as a member, the
needs they picked, and the offer. Never spam scores, evaluator verdicts or
any private field; those stay with staff.

### Accepting

Accept writes, in one commit: `state = member`, `via = application`,
`joinedAt = now`, `role` (the admin may edit it; it defaults to the title of
the first selected need, or empty), and `application.status = accepted`,
`decidedById` and `decidedAt`. If the admin ticks "mark filled" for any selected need,
the same commit adds the person to that need's `filledByIds` and sets it
`filled` ([help-wanted-roles.md](help-wanted-roles.md)). The applicant gets an
email.

### Closing

"Close application" writes `state = follower`, `application.status = closed`,
`closedBy = admin`, `closedAt` and `decidedById`. The record keeps the
application (needs, offer, how it was closed) as the history; there is one
application per record, so the next application replaces it. The admin may
write a note (≤ 1,000 chars) that is emailed to the applicant and **never
stored**: the data repo is public by design and a written reason does not
belong in it. The applicant gets a short, kind email whether or not there is a
note. It says the project "isn't taking this on right now" and that they are
still following; nothing in the copy reads as a rejection.

An applicant closing their own application (`closedBy = applicant`) and the
site closing one for age (`closedBy = site`) write the same fields, without
`decidedById`.

## Spam and deactivated accounts

- **Hidden everywhere.** Follower and applicant records whose person is
  deactivated (by themselves or by a spam vote) are left out of every list,
  count, admin view, notification and agent feed, the way deactivated people
  are left out of public lists ([person-lifecycle.md](person-lifecycle.md)).
- **A deactivated member is not shown to the public.** A membership is not
  content, so it gets no placeholder: the public member list, member counts,
  project cards and the person's profile leave it out. The project's admins
  and staff still see the row, with the person's name and a "Deactivated"
  label, so they know which member they approved went away and can remove
  the record. A deactivated member gets no email and never counts as an
  active admin. (Content they posted keeps the "Deactivated user" author
  placeholder for everyone.)
- **Nothing is rewritten.** A `legit` vote that reactivates the person brings
  every record back as it was. A held or open application's 30-day clock
  keeps running while hidden.
- **Purge** deletes the person's records in every state with the rest of their
  data ([person-lifecycle.md](person-lifecycle.md#purge-cascading-hard-delete-admin-only)).
- **No reward.** An application or a follow puts nothing on a project's public
  page. The only path onto the public member list is an admin's decision.

## Notifications

Email goes through the notifier ([architecture.md](../architecture.md)),
fire-and-forget: a transition succeeds whether or not mail is delivered.
Recipients' addresses are read from their private profiles at send time and
never written to any record or commit.

| Event | To | Content |
| ----- | -- | ------- |
| Application visible to admins (at once, or when the hold ends) | each active admin of the project | Applicant facts, picked needs, offer, link to the Applications screen |
| Open 14 days with no decision | each active admin, once | Reminder, same link |
| Accept | applicant | Welcome to the project, with its chat channel if set |
| Close by an admin | applicant | The project isn't taking this on right now; the admin's note if any; they are still following |
| Close by the site (age) | applicant | No one got to it in time; they may apply again, and they are still following |
| Add | the added person | Who added them, and how to leave from the project page |
| New project update or new open need | every follower, applicant and member except the poster, unless `muted` | The update or need, a link to the project, a "mute these emails" link to the project page |

Follower email is capped at **3 per project per 24 hours**; posts past the cap
send nothing (they are on the page). A person mutes a project's email by
setting `muted` on their own record from the project page; muting does not
change their state.

A notifier that finds no deliverable address for a recipient logs and skips
that recipient; it never falls back to another person.

The hold-end notice, the 14-day reminder and the close for age come from the
application sweep ([api/projects-applications.md → Sweeps](../api/projects-applications.md#notes)),
which runs **only on the deployment where `CFP_APPLICATION_SWEEP=true`,
production alone**. Sandbox and production share the `published` branch and
the sweep records a send before making it, so a second deployment sweeping
would stamp notices on production data that it then fails to deliver (the
sandbox has no mail token). Exactly one deployment may have the switch on.

## Migration from single maintainers

A one-shot migration script (see [storage.md → Schema migrations](storage.md#schema-migrations))
moves every record to this model in one commit:

- Every existing membership becomes `state = member`, `via = legacy`, keeping
  `role` and `joinedAt`.
- A membership becomes `isAdmin = true` when its `isMaintainer` was true **or**
  its person is the project's `maintainerId`. (This union also settles the
  live projects whose flag and `maintainerId` disagree.)
- `isMaintainer` is removed from memberships and `maintainerId` from projects.
- A project whose `maintainerId` names a person with no membership gets no
  membership from it; if no other admin results, the project has no admin
  until staff add one.

Staff keep every project-admin power on every project, so a project with no
admin can be given one from its Manage Members panel by staff.

## Principles

**Local:**

- **The site is a door that admins open.** When convenience for a would-be
  joiner and an admin's control of their roster conflict, the admin wins:
  nothing reaches the public member list without an admin's act (or the
  person's own founding of the project).
- **Following asks nothing of anyone.** It never needs approval, never shows a
  name on the site, and never blocks or delays any other transition.
