# Screen: Project Applications

## Route

`/projects/:slug/applications` — requires `project-admin | staff` for the project (anyone else gets 403; anonymous redirected to `/login?return=…`). Linked from the project page's "Applications (N)" action and from every application email.

## Data Requirements

- `GET /api/projects/:slug` — title, open needs, `permissions.canReviewApplications`
- `GET /api/projects/:slug/applications?status=<tab>` — the list ([api/projects-applications.md](../api/projects-applications.md))

## Display Rules

### Header

- H1 "Applications" with the project title linked back to `/projects/:slug`
- Tabs: **Open** (default, with count), **Accepted**, **Closed**
- A line under the tabs: "Applicants can't see each other, and only this project's admins and site staff can see this page."

### Application cards

One per application, newest first:

- Applicant avatar, full name (linked to `/members/<slug>`)
- Facts row: "Joined {relative accountCreatedAt}", "GitHub linked" or "No GitHub linked", "Member of: {project links}" or "Not on any other project"
- **Needs picked** — each as a chip with its title; a need no longer open shows its status ("filled", "closed") beside it
- **Offer** — plain text, line breaks kept, never linked or rendered as markdown
- "Applied {relative submittedAt}"
- On the Accepted and Closed tabs: who decided and when ("Accepted by {name}, 3 days ago"; "Closed by {name}" / "Closed by the applicant" / "Closed — no one got to it in 30 days"), and "via the ops bot" when `decidedVia = agent`

Open cards carry two buttons:

- **Accept** → dialog: role label (pre-filled with the first picked need's title, editable), a "Mark filled" checkbox per picked need that is still open, and "Make admin" (unchecked). Submit calls accept.
- **Close application** → dialog: optional note (1,000 chars) with the hint "Sent to them by email; not saved anywhere." The dialog shows what they'll receive: that the project isn't taking this on right now, the note, and that they're still following. Submit calls close.

Empty states: Open — "No open applications." Accepted / Closed — "None yet."

## Actions

| Action | API call | On success |
| ------ | -------- | ---------- |
| Accept | `POST /api/projects/:slug/applications/:personSlug/accept` | Card leaves Open; toast "{name} is now a member" |
| Close application | `POST /api/projects/:slug/applications/:personSlug/close` | Card leaves Open; toast "Application closed" |
| Switch tab | URL `?status=` | Re-fetch |

## Navigation

**To here:** project page "Applications (N)"; links in the new-application and reminder emails; the ops bot's Slack message.

**From here:** `/projects/:slug`, `/members/<slug>`.

## Authorization

| Caller | Sees | Decides |
| ------ | ---- | ------- |
| Project admin | ✓ | ✓ |
| Staff / administrator | ✓ (every project) | ✓ |
| Anyone else | 403 | – |

Applications from deactivated applicants, and those still in the [new-account hold](../behaviors/project-membership.md#new-account-hold), are not listed.

## Principles

**Local:**

- **Facts, not verdicts.** The screen states what the site knows about an applicant and never scores or labels them. Judging is the admin's job; spam handling stays with staff.
- **A close is not a rejection.** Copy on this screen and in what the applicant receives never says "declined" or "rejected"; the project isn't taking it on right now, and the person stays a follower.
