# Screen: Project Detail

## Route

`/projects/:slug` — public. Replaces laddr's `project.tpl`.

## Data Requirements

- `GET /api/projects/:slug` — full Project shape including `permissions`
- `GET /api/projects/:slug/updates?perPage=20` — activity feed (lazy after first paint)
- `GET /api/projects/:slug/buzz?perPage=20` — buzz feed (lazy after first paint)
- `GET /api/projects/:slug/help-wanted?status=open` — open roles
- `GET /api/auth/me`

If slug is unknown or soft-deleted (and caller isn't staff): 404 page.

## Display Rules

### Header

- **H1** — `project.title`
- **Stage indicator** — full-width horizontal progress bar styled per [behaviors/project-stages.md](../behaviors/project-stages.md). Tooltip on the bar shows the stage description. Pill on the right end shows the stage name.
- **Action buttons** (top right) — visibility per `permissions`:
  - "Edit Project" — `permissions.canEdit`
  - Dropdown "More ▼":
    - "Add Member" → opens modal
    - "Log Buzz" → links to `/projects/:slug/buzz/new`
    - "Post Update" → opens modal (`permissions.canPostUpdate`)
    - "Post Help-Wanted Role" → opens modal (`permissions.canPostHelpWanted`)
    - "Manage Members" → opens modal (`permissions.canManageMembers`)
    - "Applications (N)" → `/projects/:slug/applications` (`permissions.canReviewApplications`; N is `counts.openApplications`, hidden when 0)
  - "Delete Project" — `permissions.canDelete` (administrator)

### Main column (two-thirds width at lg, full at sm)

1. **Overview**
   - Heading "Overview"
   - Rendered HTML from `overviewHtml`
   - If `overview` is null/empty: hide the section

2. **Open help-wanted roles** _(new section, between Overview and Activity)_
   - Heading "Help Wanted"
   - One card per open role, oldest to newest within the screen:
     - Title (bold)
     - Description (rendered markdown, truncated to 4 lines with "Read more")
     - Commitment chip if set ("~4 hrs/week" or "Flexible commitment")
     - Tag chips
     - "Details" link if `detailsUrl`
     - Action button per [help-wanted-roles.md → Display rules](../behaviors/help-wanted-roles.md#display-rules-across-screens): "Apply" (opens the apply form with this need selected), "Application sent ✓", or "Sign in to apply"; nothing for members
     - For project admins: a role menu with Fill / Close / Reopen
   - If `permissions.canPostHelpWanted`: "Post new role" button at top of section
   - If there are no open roles AND the caller can't post: hide the whole section

3. **Activity**
   - Heading "Project Activity" with right-side button group:
     - "Post Update" (if `permissions.canPostUpdate`)
     - "Log Buzz" (any signed-in user)
   - Combined list of ProjectUpdate and ProjectBuzz items in reverse-chronological order. Card rendering rules in [behaviors/activity-feed.md](../behaviors/activity-feed.md).
   - Empty state: "This project doesn't have any activity yet, post an update or log some buzz!"

### Sidebar (one-third width at lg, full below)

1. **Join** _(top of the sidebar)_

   The caller's relationship to the project, from `viewer`, `permissions` and `hasActiveAdmin`:

   | Caller | Shows |
   | ------ | ----- |
   | Anonymous | "Sign in to follow or apply" → `/login?return=/projects/<slug>` |
   | Signed in, no record | **Follow** button; **Apply to join** button (if `permissions.canApply`) |
   | Follower | "Following ✓" (menu: Mute emails / Unfollow); **Apply to join** (if `permissions.canApply`) |
   | Follower in the re-apply wait | "Following ✓"; "You can apply again on {reapplyAfter}" |
   | Applicant | "Application sent ✓ {relative submittedAt}" with "View" (shows the needs and offer they sent) and "Close my application" |
   | Member | "You're a member" (and "Admin" if `isAdmin`); menu: Mute emails / Leave project |
   | Project has no active admin (anyone not a member) | In place of Apply: "This project doesn't have an active admin right now. If you're interested in picking up the torch, talk to the organizers." linking to `/chat`. Follow stays. |

   Below, muted: "{followerCount} following" when `followerCount > 0`. No names.

2. **Project Info**

   Block of stacked CTAs:
   - "Users' Site" → `usersUrl` (primary button)
   - "Developers' Site" → `developersUrl` (success button)
   - "Chat Channel" → `/chat?channel=<chatChannel>` (success button) — falls back to plain text `#channel-name` if no chat linker configured

3. **Members**
   - Heading "Members"
   - Avatar grid of `memberships` (members only — never followers or applicants): admins first, 64px and marked "Admin"; others 48px
   - A deactivated member appears only to project admins and staff, named and labelled "Deactivated"; the public never sees the row or counts it
   - Hover tooltip shows full name + role (+ "Admin")
   - "+ Add" button (if `permissions.canManageMembers`) opens add-member modal

4. **Tags**
   - "Tech:" then a list of tag chips (linked to tag pages) — if `tags.tech.length`
   - "Topics:" then chips — if `tags.topic.length`
   - "Events:" then chips — if `tags.event.length`

5. **Share**
   - "Copy link" button (copies `https://codeforphilly.org/projects/<slug>`)
   - "Share to Slack" button — opens a system share or copies a pre-formatted Slack message
   - "Table card" button → `/projects/<slug>/table-card`, a printable sign with a QR code for the project's table at a hack night ([project-table-card.md](project-table-card.md))
   - _Twitter/X share removed_, see [deferred.md](../deferred.md)

6. **Info**
   - "Created" relative time + tooltip with absolute
   - "Last updated" relative time + tooltip with absolute
   - "Stage: <name>" with link "What does this stage mean?" → opens a modal with the full description from [behaviors/project-stages.md](../behaviors/project-stages.md)

### Footer

- "Edit on GitHub" link if `developersUrl` is a github.com URL — small, muted link
- Soft-delete banner across the top if `project.deletedAt is not null` and caller is staff: yellow strip "This project is deleted. [Restore]"

## Actions

| Action | Affects | Caused by |
| ------ | ------- | --------- |
| Edit project | Navigation to `/projects/:slug/edit` | "Edit Project" button |
| Post update | `POST /api/projects/:slug/updates`; modal then refetch activity | Modal submit |
| Log buzz | Navigation to `/projects/:slug/buzz/new` | "Log Buzz" button |
| Post help-wanted | `POST /api/projects/:slug/help-wanted`; modal then refetch help-wanted | Modal submit |
| Add member | `POST /api/projects/:slug/members` (person picker, role, "Make admin" checkbox) | Modal submit |
| Manage members | Modal listing members with role edit, "Make admin" / "Remove admin", and Remove; a change that leaves no active admin asks to confirm. A deactivated member's row shows their name with a "Deactivated" label and only Remove | "Manage Members" |
| Follow / unfollow / mute | `POST` / `DELETE` / `PATCH /api/projects/:slug/follow` | Join block |
| Apply to join | Opens the apply form: the project's open needs as checkboxes (one pre-ticked when opened from a need card), and "Tell the admins what you'd like to help with" (required if no need is ticked, 1,500 chars). Note under it: "This project's admins and site staff see your application." Submits `POST /api/projects/:slug/applications` | "Apply to join" / need card "Apply" |
| Close my application | `POST /api/projects/:slug/applications/mine/close` after a confirm | Join block |
| Leave project | `POST /api/projects/:slug/members/leave`; the dialog offers "Also stop following" and, for the last active admin, explains the project will have no admin | Join block menu |
| Mark role filled / close / reopen | Respective endpoints; the fill dialog picks members (several allowed) and "keep open" | Role card menu |
| Delete project | `DELETE /api/projects/:slug` then redirect to `/projects` | "Delete Project" button → confirm modal |

All modals are shadcn `Dialog` components. Forms post via fetch, show server validation errors inline (matching `error.fields`), and close on success.

## Navigation

**To here:** Project list, search results, member profile (memberships), activity feed cards, help-wanted browse.

**From here:**

- `/projects` (back)
- `/projects/<slug>/applications` (project admins and staff)
- `/chat` (no-active-admin message)
- `/members/<slug>` (member avatars, author links)
- `/projects/<slug>/edit`
- `/projects/<slug>/updates/<number>` (permalink on individual updates)
- `/projects/<slug>/buzz/<buzzSlug>` (permalink on individual buzz)
- `/projects/<slug>/buzz/new`
- `/projects/<slug>/table-card`
- `/tags/<namespace>/<slug>` (tag chips)
- External: `usersUrl`, `developersUrl`, Slack channel

## Authorization

`permissions` on the response is authoritative for UI gating. Server enforces the same rules on every mutation; the response is just a hint to suppress disabled buttons.

Columns: a **user** has no record or is a follower; an **applicant** has an open application; **project admin** is a member with `isAdmin`.

| Action | Anonymous | User / follower | Applicant | Member | Project admin | Staff | Administrator |
| ------ | :-------: | :-------------: | :-------: | :----: | :-----------: | :---: | :-----------: |
| View project, members, open needs | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Follow / unfollow | – | ✓ | – (inherent) | – (inherent) | – (inherent) | ✓ | ✓ |
| Apply to join | – | ✓ (active admin, no wait) | – | – | – | ✓ | ✓ |
| Close own application | – | – | ✓ | – | – | – | – |
| Leave project | – | – | – | ✓ | ✓ (confirm if last) | – | – |
| Post update | – | – | – | ✓ | ✓ | ✓ | ✓ |
| Log buzz | – | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Add / remove members, make or remove admins | – | – | – | – | ✓ | ✓ | ✓ |
| See and decide applications | – | – | – | – | ✓ | ✓ | ✓ |
| Post / edit / fill / close / reopen needs | – | – | – | – | ✓ | ✓ | ✓ |
| Edit project | – | – | – | – | ✓ | ✓ | ✓ |
| Edit slug | – | – | – | – | – | ✓ | ✓ |
| Delete project | – | – | – | – | – | – | ✓ |
| Restore project | – | – | – | – | – | ✓ | ✓ |
