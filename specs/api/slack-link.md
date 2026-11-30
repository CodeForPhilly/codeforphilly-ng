# API: Slack account link

A verified link between a site account and a Slack user, so the ops bot can
reach project admins in Slack and, when allowed, act on what they say there
([agent-applications.md](agent-applications.md)). A link is made one of two
ways, and the link records which (`via`):

- **Automatically** (`via = auto`), by the site alone, when two independent
  facts agree: the Slack user Slack finds for the account's email has the
  handle the site asserted for this person at Slack sign-in. See
  [Automatic link](#automatic-link).
- **By code** (`via = code`), the fallback for anyone the automatic path
  cannot link: the site knows who is signed in when it issues a code, and
  Slack knows who sent the code to the bot.

The site is the SAML sign-in for the Slack workspace ([saml.md](saml.md)),
but the assertion does not tell it the Slack user id, and the self-typed
`Person.slackHandle` proves nothing. This link is the only mapping anything
routes on; an agent never asserts one.

## Automatic link

Every Slack account in the workspace is created through the site's SAML
sign-in, and Slack keeps the NameID the site asserted (`slackSamlNameId`) as
the account's handle (`user.name`). Neither the handle nor the email alone is
trusted (a member may be able to change either in Slack); both must agree.

The site links a person to a Slack user when **all** hold:

1. `SLACK_BOT_TOKEN` and `SLACK_TEAM_ID` are configured. The token is the
   site's own, read-only, with the scopes `users:read` and `users:read.email`.
   Without both, the automatic path is off and nothing else changes.
2. `users.lookupByEmail` for the person's private-profile email returns a
   user whose `name` **exactly** equals the person's `slackSamlNameId` (no
   case folding, no punctuation normalising).
3. That user's `team_id` is `SLACK_TEAM_ID`, and it is not `deleted`, not a
   bot (`is_bot`, or Slackbot), and not a guest (`is_restricted`,
   `is_ultra_restricted`).
4. The person exists, is not deactivated, is not an agent account, has a
   private profile, has no link already, and has not opted out (below).
5. No other account is linked to that Slack user. (If one is, nothing
   happens; the code path's `409` still applies there.)

The link is stored as for a code link, with `via = auto` and `verifiedAt`.
A failed match, a Slack error or a rate limit changes nothing and never fails
the request that triggered the attempt.

### When it runs

The site has no list of members to sweep and never fans out across all of
them; it checks one person at a time, when it has a reason to:

- **At Slack SAML sign-in**, about a minute after the assertion is issued
  (a first sign-in creates the Slack account only once Slack consumes the
  assertion). This clears that person's cached "no match".
- **On `GET /api/auth/me`** for a signed-in person with no link and no
  opt-out, when no result for them is cached. `/me` waits at most 1.5
  seconds for it; a slower lookup finishes in the background and shows on
  the next load.
- **When the agent feed needs an admin's Slack id** and the admin has no
  link (or an automatic link due for re-verification), for at most 5 admins
  per feed request; the rest wait for a later request.

Limits and caching, all in memory (a restart forgets them):

- At most 20 Slack calls a minute across the site, below `users.lookupByEmail`'s
  rate tier; a `429` from Slack stops all calls for its `Retry-After`.
  Calls over budget are skipped, not queued.
- A "no match" for a person is cached for 24 hours; a Slack error for 15
  minutes. One attempt per person runs at a time.

### Re-verification

An automatic link is re-checked (the same lookup and the same five
conditions, for the same Slack user) when it is used and its `verifiedAt` is
more than **24 hours** old:

- **Before an on-behalf decision** ([agent-applications.md](agent-applications.md)),
  always, before the write. If it no longer matches, the link is removed and
  the decision is refused `403 not_project_admin`; if Slack cannot be
  asked (no token, an error, a rate limit), the decision is refused the same
  way and the link is kept.
- **When the feed or `/me` uses it**, within the budget above. A re-check
  that no longer matches removes the link. If a re-check cannot run, the
  link is still used until it is **7 days** past `verifiedAt`; after that
  the feed carries `slackUserId: null` for that admin until a re-check
  succeeds.

Code links are not re-verified: the member proved them by DM.

### Opt-out

Disconnecting (`DELETE /api/account/slack-link`) records
`slackAutoLinkOptOutAt` on the private profile, and the automatic path never
links that person again. Redeeming a code clears the opt-out: reconnecting is
always on purpose.

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `POST` | `/api/account/slack-link/code` | user (self) | Issue a one-time linking code. |
| `DELETE` | `/api/account/slack-link` | user (self) | Remove the caller's link. |
| `POST` | `/api/agent/slack-links` | agent:slack:link | Redeem a code for the Slack user who sent it. |

## POST /api/account/slack-link/code

The fallback for a member the automatic path cannot link. No body. Returns a fresh code and invalidates any earlier unredeemed code for
the caller.

```json
{ "success": true, "data": { "code": "K7QW-4MZP", "expiresAt": "...", "botDmUrl": "https://…" } }
```

- 8 characters from an unambiguous alphabet (no `0/O`, `1/I/L`), shown as two
  groups of four with a hyphen; matched case-insensitively, hyphen optional.
- `botDmUrl` is a link that opens a direct message with the ops bot in Slack,
  from configuration (`SLACK_OPS_BOT_DM_URL`), or `null` when none is set; the
  Account screen links the bot's name to it.
- Lives **10 minutes**, redeemable once.
- Held **in memory only**, as a hash; a restart drops pending codes and the
  member asks for a new one. Codes are never written to either store or a log.
- Counts as a credential endpoint for rate limiting
  ([conventions.md](conventions.md#rate-limiting)); at most 5 codes per account
  per hour.
- Refused for agent accounts (`422`, `error.code = "agent_account"`) and for
  an account with no private profile (`422`, `error.code =
  "no_private_profile"`), since the link is stored there.

## POST /api/agent/slack-links

The bot calls this when a member DMs it a code.

```json
{ "code": "K7QW-4MZP", "slackTeamId": "T…", "slackUserId": "U…" }
```

On success, in the same request: sets `PrivateProfile.slack = { teamId,
userId, linkedAt, via: "code", verifiedAt }` for the person who issued the
code, clears any `slackAutoLinkOptOutAt`, and consumes the code.
`slackTeamId` must be the workspace the site serves (`SLACK_TEAM_ID`;
mismatch `422`). With no workspace configured every redemption is refused
(`422`): the site fails closed rather than link to an unknown workspace.

```json
{ "success": true, "data": { "personSlug": "jane", "linkedAt": "..." } }
```

The bot replies to the member in the DM; the site emails nothing.

### Errors

- `404 not_found` (`error.code = "code_invalid"`) — unknown, expired or used
  code; one response for all three
- `409 conflict` (`error.code = "slack_user_linked"`) — that Slack user is
  already linked to a different site account; the member disconnects the other
  account first. The code is not consumed, so it still works for its ten
  minutes once they have.
- `429 rate_limited` — more than 10 failed redemptions per agent per hour
  (guessing); further calls are refused for an hour

## DELETE /api/account/slack-link

Clears `PrivateProfile.slack` and records `slackAutoLinkOptOutAt`, so the
automatic path does not link the account again ([Opt-out](#opt-out)). `204`.
No error if there was no link (the opt-out is recorded either way).

## Notes

- **Private only.** The link and the opt-out live on the private profile
  ([private-storage.md](../behaviors/private-storage.md)), changes no public
  record, and makes no public commit. The Slack user id is returned only to
  agents holding `projects:applications:read`, for the admins of an
  application they read ([agent-applications.md](agent-applications.md)).
- **One account per Slack user** (in-memory index `bySlackUserId`); one Slack
  user per account (a new link replaces the old).
- **Purge** removes it with the private profile. **Deactivation** leaves it in
  place but the deactivated person is never resolved as an admin.
- `GET /api/auth/me` reports `slack: { linked, linkedAt, via }` to the
  person themselves.
- **No email leaves the site toward anyone but Slack.** The automatic path
  sends the person's email to Slack's API (which already holds it for that
  member) and to nothing else; neither the email nor the Slack user id is
  logged, and no response says whether a lookup found anyone.
