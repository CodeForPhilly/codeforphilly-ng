# API: Slack account link

A verified link between a site account and a Slack user, so the ops bot can
reach project admins in Slack and, when allowed, act on what they say there
([agent-applications.md](agent-applications.md)). Both sides are proven: the
site knows who is signed in when it issues a code, and Slack knows who sent
the code to the bot.

The site is already the SAML sign-in for the Slack workspace
([saml.md](saml.md)), but it does not learn the Slack user id from that, and
the self-typed `Person.slackHandle` proves nothing. This link is the only
mapping anything routes on.

## Endpoints

| Method | Path | Auth | Summary |
| ------ | ---- | ---- | ------- |
| `POST` | `/api/account/slack-link/code` | user (self) | Issue a one-time linking code. |
| `DELETE` | `/api/account/slack-link` | user (self) | Remove the caller's link. |
| `POST` | `/api/agent/slack-links` | agent:slack:link | Redeem a code for the Slack user who sent it. |

## POST /api/account/slack-link/code

No body. Returns a fresh code and invalidates any earlier unredeemed code for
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
userId, linkedAt }` for the person who issued the code and consumes the code.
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

Clears `PrivateProfile.slack`. `204`. No error if there was none.

## Notes

- **Private only.** The link lives on the private profile
  ([private-storage.md](../behaviors/private-storage.md)), changes no public
  record, and makes no public commit. The Slack user id is returned only to
  agents holding `projects:applications:read`, for the admins of an
  application they read ([agent-applications.md](agent-applications.md)).
- **One account per Slack user** (in-memory index `bySlackUserId`); one Slack
  user per account (a new link replaces the old).
- **Purge** removes it with the private profile. **Deactivation** leaves it in
  place but the deactivated person is never resolved as an admin.
- `GET /api/auth/me` reports `slack: { linked, linkedAt }` to the person
  themselves.
