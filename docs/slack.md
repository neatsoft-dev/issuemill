# Slack app

A Slack workspace installs Issuemill's Slack app, so that later steps can post to a channel there
([#290](https://github.com/spy4x/issuemill/issues/290)). This page covers what exists now: the
install on the server, the stored install and its removal. Connecting from the dashboard
([#1107](https://github.com/spy4x/issuemill/issues/1107)), posting
([#1108](https://github.com/spy4x/issuemill/issues/1108)) and answers from Slack
([#1109](https://github.com/spy4x/issuemill/issues/1109)) come next.

## What it does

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
  (`auth.revoke`), then deletes the install whatever Slack answered.
- `POST /api/webhooks/slack`: Slack's events. Every call must carry a valid Slack signature
  (checked over the body, at most 1 MiB, with a timestamp at most 5 minutes off). A larger body
  answers 413, and one that sends nothing for ten seconds answers 408. `app_uninstalled` deletes the
  workspace's install; `tokens_revoked` deletes it when its bot is among the revoked. Other events
  are answered and dropped.

The app asks for two scopes: `chat:write` to post and `channels:read` to list channels.

## The stored install

`slack_installs` holds one row per workspace: the person who installed it, the workspace, the
app, the bot user, the granted scopes, the channel to post in (empty until
[#1107](https://github.com/spy4x/issuemill/issues/1107)) and the bot token. A second install of
the same workspace replaces the row.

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

All four empty turn the app off: the routes answer 404 (401 without a session) and the API logs
one line at start. Some set but not all, or a key that is not 64 hex characters, stops the API
at start with the variable's name. So does the app being on with `ENV=dev`: the web app's address
is then `http`, and the install needs an `https` one to send the browser back to. Changing
`SLACK_TOKEN_KEY` makes every stored token unreadable: each workspace then installs again.
