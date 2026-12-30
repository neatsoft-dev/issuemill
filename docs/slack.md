# Slack app

The [engine sender](engine-pushes.md) mirrors live pushes to one channel per Slack workspace.
Everyone in the channel can read the scanned text, including questions and failed gates.
Test pushes stay on ntfy. A supplied digest goes to both services. The daily report stays
in the panel.
On a linked install, everyone in the channel can also see [answer choices](#answer-buttons).
Only the installer can submit one.

## Connect a workspace

Profile, Notifications has a Slack card while the app is on. "Add to Slack" opens Slack in the same
tab; back in the app, the person picks a public channel, which saves at once. The card says whether
Issuemill is in that channel: until it is, someone adds the app to the channel in Slack.
"Disconnect" asks first. When the same person adds the workspace again, the token is replaced and
the channel stays, which is also the way out when Slack no longer accepts the token. A guest account
has to [keep the account](guests.md#keep-the-account) first.

Give the engine host the same `SLACK_TOKEN_KEY` as the API and enable live pushes
(`ENGINE_PUSHES_LIVE=true`) with a valid ntfy destination. Without the key only ntfy receives
pushes. The host checks the current selection on each push. The installer must still be an
administrator with an account that is neither blocked, deleted nor a guest. Disconnecting,
uninstalling or revoking the bot stops delivery once the API removes the install.

The picker searches up to 2,000 fetched channels and shows up to 100 at once. Opening it keeps
the saved channel active if it was fetched. Typing an exact name with or without `#` puts it
first, even when other names differ only by punctuation. Enter picks the active channel.
The field already explains how to find more channels, and the browser test scrolls to the last
option. A second hint at the end of the list can wait.

## What it does

- `GET /api/slack`: whether the app is on, and the person's workspaces with their channels, never a
  token.
- `GET /api/slack/:id/channels`: the workspace's public, unarchived channels, read from Slack in at
  most ten pages of 200 and 20 seconds. A token Slack refuses answers 409 with reason
  `SLACK_REFUSED`; any other failure of Slack's answers 502.
  Each page allows three attempts including retries, so one read sends at most 30 requests,
  all within the same 20 seconds. The [normal limit](settings.md) is shared per person
  (example configuration: 100 requests per minute, hence at most 3,000 attempts for those reads
  if the whole allowance goes to channels). It lets requests through if Valkey fails.
  This is sufficient for the single operator here. Only the owner of the install can start a
  read, the profile loads each workspace once and further reads require a manual retry or reload.
  Revisit the limit before opening sign-up.
- `PATCH /api/slack/:id`: keeps the channel to post in. Only the format of its id is checked.

- `GET /api/slack/install`: a signed-in person with their second factor is sent to Slack to pick a
  workspace. The API keeps a random `state` for them in Valkey for ten minutes.
- `GET /api/slack/oauth`: Slack sends the browser back here. The API takes the `state` out of
  Valkey in one step, so a second callback with it is refused, checks it belongs to the same
  person, trades the code for the bot token and stores the install. The browser always lands on
  `/profile?slack=installed`, `cancelled` or `failed`. When the API cannot store a token,
  because the save failed or the install is on a whole Enterprise organization and names no
  workspace, it asks Slack once to revoke it, and the browser lands on `failed`. If Slack does not
  revoke it, the API logs that and does not try again, so the token stays valid until someone
  removes the app in Slack. When the save of a reinstall fails, the older row stays. If that row
  holds the same token, nothing is revoked and the older install keeps working. If the row cannot
  be read, the API asks Slack to revoke the token.
- `DELETE /api/slack/:id`: the person disconnects. The API asks Slack to revoke the token
  (`auth.revoke`) for up to 20 seconds, then deletes the install even on timeout. An unknown or
  unowned install returns 404. If two disconnects read the same install before either removes it,
  both succeed. If the person reinstalled meanwhile, the API keeps the new install and returns 409.
- `POST /api/webhooks/slack`: Events and button presses require a valid Slack signature
  (checked over the body, at most 1 MiB, with a timestamp at most 5 minutes off). A larger body
  answers 413, and one that sends nothing for ten seconds answers 408. `app_uninstalled` deletes the
  workspace's install. `tokens_revoked` deletes it when its bot is among the revoked. Both ignore
  events whose `event_time` is earlier than the latest install, in whole seconds. Events in the
  same second or without a timestamp still apply. Choosing a channel leaves the install time
  (`updated_at`) unchanged. Other events are answered and dropped.

The app asks for two scopes: `chat:write` to post and `channels:read` to list channels.

## Answer buttons

For each new or retried decision, the engine checks the installer's current access to the project.
Only channels whose installer can see it get the question, even on installs without a Slack link.
The question and choices hide the same issue references as the installer's dashboard.
Buttons require a linked install, choices and an open decision with no pending or recorded answer.
The engine scans the original and displayed labels together. If that scan fails or finds a secret,
the question and dashboard link still go out without choices. A held-back question never includes
buttons.
Long or similar labels appear in full in a numbered list with matching “Answer 1”, “Answer 2”
buttons. Option details stay in the dashboard.

Set the Interactivity Request URL to the same webhook as Event Subscriptions. Send a single
`button` action in a `block_actions` form. Its `action_id` is `answer:<ask UUID>:<option index>`
(zero-based decimal, 0 to 99, no leading zeros). Its `value` is the exact option label shown
in the installer's dashboard. A moved or renamed option requires a fresh choice.

The workspace, app, channel and Slack user must match the current install. The message timestamp
must be at least as recent as that install. The installer still needs administrator access and
access to the project. A successful press returns an empty 200 and saves the same answer as the
dashboard. The usual tick handles it. The webhook asks Slack to replace the question and buttons
with the person who answered and their exact choice in plain text. A refused or duplicate press
also returns an empty 200, but only the person who pressed sees a prompt to check the dashboard.

Neither acknowledgment waits for Slack. The webhook posts once to a signed
`https://hooks.slack.com/actions/…` URL, without following redirects. Delivery times out after
two seconds. A failed update leaves the answer saved. Malformed actions and missing or untrusted
response URLs get no follow-up.

## The stored install

`slack_installs` holds one row per workspace: the person who installed it, the workspace, the
app, the bot user, the granted scopes, the channel to post in (empty until
the person picks one) and the bot token. A second install of the same workspace replaces the row. It
keeps the channel only for the same person: another person's install starts without one.

Each install replaces the link between the dashboard account and Slack's `authed_user.id`.
If Slack returns no usable person ID, the workspace stays connected without a link. Older
installs can still post. Use Add to Slack again to link one. Disconnecting removes the link.
The account export includes this ID. Issuemill never stores a Slack user token.

The token is encrypted with AES-GCM under `SLACK_TOKEN_KEY`, with `slack_installs:<team id>` as
context, so a ciphertext copied onto another row does not open. No answer and no log line carries
the token. Deleting the person deletes their installs. A person's
[data export](data-export.md) lists the installs they made, without the token.

## Create the Slack app once

1. On [api.slack.com/apps](https://api.slack.com/apps), create an app "from scratch" in any
   workspace you own.
2. **OAuth & Permissions**: add the redirect URL `https://<DOMAIN>/api/slack/oauth`, and the bot
   token scopes `chat:write` and `channels:read`. Leave **token rotation off**: the API stores one
   bot token and has no refresh.
3. **Event Subscriptions**: turn them on with the request URL
   `https://<DOMAIN>/api/webhooks/slack` (Slack checks it at once, so the API must be running with
   the variables below), and subscribe to the bot events `app_uninstalled` and `tokens_revoked`.
4. **Manage Distribution**: turn on public distribution if workspaces other than your own will
   install it.
5. Put the four variables in the production env and deploy:

| Variable               | Where it comes from                              |
| ---------------------- | ------------------------------------------------ |
| `SLACK_CLIENT_ID`      | "Basic Information", App Credentials             |
| `SLACK_CLIENT_SECRET`  | "Basic Information", App Credentials             |
| `SLACK_SIGNING_SECRET` | "Basic Information", App Credentials             |
| `SLACK_TOKEN_KEY`      | `openssl rand -hex 32` (64 hex characters)       |

Leaving all four empty turns the app off. The API logs one line at startup. For signed-in
users, `GET /api/slack` returns `enabled: false` and the other routes answer 404.

If only some variables are set or the key is not 64 hex characters, the API stops at startup
and names the variable. It also stops if Slack is enabled with `ENV=dev` because the web app
uses HTTP and Slack requires an HTTPS redirect. Changing `SLACK_TOKEN_KEY` makes every stored
token unreadable. Each workspace must then install the app again.
