# Screen: Staff account-claim queue

## Route

`/staff/account-claim` — staff and administrators. A signed-out visitor is
sent to `/login?return=/staff/account-claim`; any other signed-in member gets
the site's 404, as on [admin-members.md](admin-members.md).

## Purpose

A member who cannot sign in to their old account (dead email, lost password)
asks staff to connect it to their GitHub account
([account-claim.md](account-claim.md#account-claim-request-staff-review-sub-screen),
[account.md](account.md) for the post-onboarding merge). Each request waits
here until a staff member approves or denies it.

Approving changes who can sign in as a member, so every card says in words
**which GitHub user wants to sign in as which member**, what approving will
do, and what the reviewer has to go on. A reviewer should never have to guess
which account a slug or a login refers to.

## How staff find it

- The account menu's staff tools list **Account claims**, beside **Members
  roster**, with the number of pending requests when it is above zero
  ([app-shell.md → Auth controls](../behaviors/app-shell.md#auth-controls)).
- The ops bot can alert staff when a request arrives: it reads
  [`GET /api/agent/account-claims`](../api/account-claim.md#get-apiagentaccount-claims)
  and links here.

## Data Requirements

- `GET /api/staff/account-claim/queue` on entry and after each decision
- `POST /api/staff/account-claim/:requestId/approve` / `.../deny`

## Display Rules

Heading "Account-claim queue". One sentence under it: "Each request asks to
connect a GitHub account to an existing member account. Check the note
against the member before you approve; approving lets that GitHub account
sign in as the member."

Empty queue: a card "Nothing pending".

Requests oldest first. Each card:

### Title line

The request in one sentence, with both sides linked:

- Pre-onboarding: "GitHub user **@login** wants to sign in as **Full Name**
  (`slug`)."
- Post-onboarding merge: "GitHub user **@login**, now signed in as **Full
  Name** (`slug`), wants to merge into **Full Name** (`slug`)."

`@login` links to `https://github.com/<login>` (new tab). The member links to
`/members/<slug>`. When the claimed text resolves to no member, the member
part reads "the username `<typed text>`" and no link.

A small type label after the sentence: "link" for pre-onboarding, "merge" for
post-onboarding. The submitted time, relative with the absolute date on hover.

### Facts about the claimed member

When the claim resolves, one line of facts from `claimedPerson`:

- "Member since {createdAt: MMM yyyy}"
- "Imported from the old site" when `imported`, else "Created on this site"
- "Member of N project(s)"
- "Not linked to GitHub" or, when `githubLogin` is set, "Already linked to
  GitHub @{githubLogin}"

### Warnings (one at most, above the note)

- **No member:** "No member has this username. Approve is not possible; deny
  it, and if you can tell who they are, reply through the contact in their
  note."
- **Already linked:** "This member is already linked to GitHub @{login}.
  Approve is not possible; deny it."
- **Agent account:** "This is an agent account. It cannot be claimed."

### Requester's note

The requester's free text (`evidence`), as written, under the label "Their
note". It may hold a contact address; it is private and never shown
elsewhere.

### Decision

- A one-line consequence above the buttons (left out when a warning
  applies, since approve is then off and the warning says why):
  - Pre-onboarding: "Approve: @login signs in as `slug` from now on, with its
    projects and history. The old password stops working."
  - Merge: "Approve: `requester-slug` is merged into `slug` and deleted; its
    projects and posts move to `slug`, and @login signs in as `slug`."
- A note field, labelled "Staff note (optional)", with help text under it:
  "On approve, the note goes into the public commit log; keep private details
  out. On deny, it is kept with the request and not sent to the requester;
  reply to them yourself through the contact in their note."
- **Approve** (primary) and **Deny** (outline). Approve is disabled when a
  warning above applies. Each button's accessible name names the request
  ("Approve @login as slug"), since the page repeats them per card.

## Actions

| Action | API call | On success |
| ------ | -------- | ---------- |
| Approve | `POST /api/staff/account-claim/:requestId/approve { reason? }` | Toast "Claim approved"; refetch queue (the card leaves, the menu count drops) |
| Deny | `POST /api/staff/account-claim/:requestId/deny { reason? }` | Toast "Claim denied"; refetch queue |

On an error the toast shows the API's message and the card stays.

## Authorization

Staff and administrators. The queue response holds private evidence, so the
page fetches nothing until the viewer is known to be staff. Agents never see
this page; the agent feed carries no evidence.

## Coordinates with

- [api/account-claim.md](../api/account-claim.md)
- [behaviors/account-migration.md](../behaviors/account-migration.md)
- [behaviors/app-shell.md](../behaviors/app-shell.md)
- [screens/account-claim.md](account-claim.md)
- [screens/admin-members.md](admin-members.md)
