# Behavior: Help-Wanted Roles

## Rule

A "help-wanted role" is a concrete, time-boxed volunteer ask attached to a project: "We need a React dev for ~4 hrs/wk to build the admin dashboard." Roles live on projects, have a status lifecycle, are what people select when they [apply to join](project-membership.md#applying), and roll up into a cross-project browse. On screen they are called **needs** where the project's own admins manage them, and "Help Wanted" on the public board.

**Zoom level: roles, not tasks.** A need is a standing ask that lasts weeks ("Frontend dev, React, ~4 hrs/wk, to build the admin dashboard"), not a ticket ("fix issue #212"). Tasks churn daily and already live where the work happens; `detailsUrl` points there. A role maps onto joining: someone accepted for it becomes a member with that label.

This is the headline new feature in v1. It exists because the laddr project directory left "how to actually contribute" up to each project's overview/README and Slack channel — high friction for newcomers.

## Applies To

- [data-model.md#helpwantedrole](../data-model.md#helpwantedrole)
- [api/projects-help-wanted.md](../api/projects-help-wanted.md)
- [screens/help-wanted-index.md](../screens/help-wanted-index.md)
- [screens/project-detail.md](../screens/project-detail.md) — Help Wanted section
- [screens/home.md](../screens/home.md) — Help-wanted rail

## Status lifecycle

```
                  ┌─────────────────────────┐
                  │                         │
                  ▼                         │
    [created] → open ──fill──> filled ──reopen──┐
                  │                             │
                  └──close──> closed ──reopen───┘
```

| Status | Set by | Set when |
| ------ | ------ | -------- |
| `open` | system | On creation. On `reopen`. |
| `filled` | project-admin/staff | Volunteers are committed; `filledAt = now`; `filledByIds` names zero or more members. Also set by accepting an application with "mark filled". |
| `closed` | project-admin/staff | Cancelled, expired, no-longer-needed. `closedAt = now`. |

Transitions are explicit endpoints, not a generic PATCH on `status`. This makes the audit trail clean and the UI obvious. See [api/projects-help-wanted.md](../api/projects-help-wanted.md) for endpoint details.

## Side effects

- **Fill names members only.** Filling adds people to `filledByIds`; it never adds anyone to the project. The ways in are an accepted application (whose "mark filled" fills the selected needs in the same commit) or an admin's add ([project-membership.md](project-membership.md)).
- **Several people per need.** A fill with `keepOpen` records who filled it and leaves it open, for a need more than one person can fill.
- **Posting an open need emails followers** — the project's followers, applicants and members, subject to the follower-email cap ([project-membership.md → Notifications](project-membership.md#notifications)).

## Auto-aging

- Roles with `status = 'open'` and no activity (no applications selecting them, no edits) for 90 days send an email reminder to the project's active admins: "Is this still open?". Two clickable actions: "Still open" (extends 90 days), "Close it" (sets status closed).
- After 180 days of no activity, status auto-flips to `closed` recorded as closed by the site. The admins are notified.

Deferred to a follow-up release; v1 ships without this and we measure how stale the help-wanted board gets organically before tuning.

## Display rules across screens

- The **Project Detail** page renders the project's open roles inline (between Overview and Activity). Closed/filled roles are accessible via a "View all roles" link.
- The **Help-Wanted Index** shows roles where `status = open` across all (non-deleted) projects.
- The **Home Page** rail shows the 4 most recently created open roles.
- Cards always show: title, project (where shown out-of-context), description excerpt, commitment chip, tag chips, a "Details" link when `detailsUrl` is set, and one of: "Apply" (opens the apply form with this need selected) / "Application sent ✓" (the caller has an open application selecting it) / "Member" (the caller is on the project) / "Sign in to apply". When the project has no active admin, the button is replaced by "Not taking applications".
- No card shows how many people applied for a need.

## Tags

Roles can be tagged in any namespace that applies to projects (`topic`, `tech`, `event`). The schema adds `help_wanted_role` to the polymorphic `taggableType` enum on `tag-assignments`. See [data-model.md#tagassignment](../data-model.md#tagassignment).

Browse defaults sort by `-createdAt`. Tag facets surface in `metadata.facets`.

## What `commitmentHoursPerWeek` means

- An integer estimate per week.
- `0` means "flexible / unspecified" — show as "Flexible commitment" in the chip.
- `null` means "not set" — equivalent to `0` for display. We always render *something* so the chip layout doesn't shift.
- The field is non-binding — it's a hint to volunteers, not a contract. Project admins can edit it any time.

## Interest expressions (retired)

The earlier "express interest" feature, its `help-wanted-interest` sheet and its public `interestCount` are retired in favour of [applications](project-membership.md#applying), which select needs. Two defects went with it: interest notifications never reached anyone (the route passed no recipient address to the notifier), and interest messages were written to the public data repo while this spec called the list private. Applications are public in the data repo by decision, shown on the site only to admins and staff, and notify every active admin by reading their addresses from the private store at send time.

## Why a separate concept from project memberships

Memberships answer "who's on this project." Help-wanted answers "who do we need." A project can have any number of help-wanted roles open while also having stable membership; the two are independent. An application links them — it selects needs — and a filled role keeps its record for accountability and reopenability.

## Open questions

- Should a role specify *required* tags vs *helpful* tags? Probably not in v1 — extra knobs without proof we need them.
- Should we allow non-admins to "endorse" a help-wanted role? Probably not — endorsement makes sense for projects, not for tasks.
- Should we cross-reference Slack `#projectname` channel join links? Worth doing once Slack integration exists.
