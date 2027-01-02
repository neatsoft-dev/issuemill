# MCP server

The API runs a read-only [MCP](https://modelcontextprotocol.io) server over the engine mirror
([engine-mirror.md](engine-mirror.md)) and the new engine's runs
([engine-runs.md](engine-runs.md)), so an MCP client such as Claude Desktop can ask about
Issuemill's data: runs, the queue, what waits on you, and spend. It answers the same as the old
dashboard for the same rows.

A client gets in with a personal API token, or over OAuth: the person approves it on a page of the
app ([Connect an app](#connect-an-app)).

**You need:** an account with the operator role or above
([operator-access.md](operator-access.md)). Approving an app also needs a password on it.

## Quick start with a token

1. In the app, open **Profile → API tokens and apps** and press **New token**. Pick
   the group to read: the tools answer only that one ([Who gets in](#who-gets-in)), and an
   [approved app](#connect-an-app) reads all your groups. Either access will do. Copy the token; it
   is shown once.
2. Start a session and list the tools:

```sh
export API_TOKEN="<your-token>"
MCP="https://app.example.com/api/mcp"
curl -s "$MCP" -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
curl -s "$MCP" -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
```

3. Call one:

```sh
curl -s "$MCP" -H "Authorization: Bearer $API_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"spend","arguments":{}}}'
```

The answer's `result.content[0].text` is the tool's JSON.

## Claude Desktop

Claude Desktop's remote connectors cannot send an `Authorization` header, so it reaches the server
through [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), a local bridge that adds the
header. It needs Node.js for `npx`.

1. Make a personal API token as in the quick start.
2. Open **Settings → Developer → Edit Config** in Claude Desktop, which opens
   `claude_desktop_config.json`, and add:

```json
{
  "mcpServers": {
    "issuemill": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://app.issuemill.com/api/mcp",
        "--header",
        "Authorization:${ISSUEMILL_AUTH}"
      ],
      "env": {
        "ISSUEMILL_AUTH": "Bearer <your-token>"
      }
    }
  }
}
```

3. Restart Claude Desktop, then ask "What needs me?" or "What did Issuemill spend today?". The
   answers match the old dashboard (runs.antonshubin.com).

The header goes in `env` and the argument has no space after the colon, because Claude Desktop on
Windows splits arguments at spaces. The token sits in this file in plain text: keep the file
private, and revoke the token in **Profile → API tokens and apps** when the device is lost.

The host's hosts have no sign-in in front of the API, so this works from any network
([homelab.md](homelab.md#how-a-person-reaches-it)). A 401 answer means a wrong, revoked
or expired token; 403, an account below operator ([Who gets in](#who-gets-in)).

## Connect an app

An app that speaks OAuth connects without a token. It opens a page of Issuemill where you check
which app asks, type your password (and your one-time code, if you use one) and choose **Approve
access**. The app can then call the five tools below for 90 days. It reads every group you are in,
groups you join later included, and changes nothing. While you are an administrator it also reads
the projects that belong to no group, and the page says so. What it reads goes to the company
behind it.

End it at any time: revoke its row in **Profile → API tokens and apps**. A password change ends it
too. When your role drops below operator the app is refused at once, and works again if the role
comes back.

The app introduces itself in one of two ways:

- **With a Client ID and a Client secret** that you create for it. Gemini connects this way.
- **With a metadata document** it publishes on a host the server trusts. The one trusted host is
  `claude.ai` (`apps/api/index.ts`), so claude.ai and Claude Code need only the server's address,
  `https://app.issuemill.com/api/mcp`.

There is no public registration endpoint.

### Connect Gemini

Nobody has tried these steps in Gemini yet; a stand-in client that connects the same way passes
them in `e2e/connect-app.e2e.ts`. Keep Gemini's dialog open in its own tab: you copy one value from
it and three into it.

1. In Gemini, open **Connect to an MCP server**. Copy the redirect address it shows, which starts
   with `https://oauth-redirect.googleusercontent.com/r/`. If it shows none, see
   [below](#gemini-shows-no-redirect-address).
2. In Issuemill, open **Profile → API tokens and apps** and press **Connect an app**. The page is
   `/apps/new`.
3. Under "Create credentials", type a name such as `Gemini`, paste the redirect address exactly,
   type your password and press **Create credentials**.
4. Copy the server address, `https://app.issuemill.com/api/mcp`, the Client ID and the Client secret
   into Gemini's dialog. Issuemill shows the secret only this once.
5. Connect in Gemini. A new tab opens Issuemill. Sign in if it asks, and check that the page is
   titled "Connect Gemini to Issuemill?" and sends you back to
   `oauth-redirect.googleusercontent.com`. Type your password, and your one-time code if you use
   one, then press **Approve access**.
6. Go back to the first Gemini tab and press **Connect** there. Then ask "What needs me in
   Issuemill?".

Gemini now has a row under **Profile → API tokens and apps**, with the badge "App". Its credentials
are listed below, under "App credentials". Revoking the row, or changing your password, disconnects
Gemini and keeps the credentials, so you can approve it again. Deleting the credentials disconnects
it too. A lost Client secret cannot be shown again: delete the credentials and create new ones.

#### Gemini shows no redirect address

The address is different for each connector, so it cannot be guessed. Let Gemini's own request name
it:

1. Follow the steps above with `https://oauth-redirect.googleusercontent.com/r/placeholder` as the
   redirect address, up to connecting in Gemini. Issuemill then answers "The redirect address
   doesn't match", and approves nothing.
2. In that tab's address bar, find `redirect_uri=` and copy its value, up to the next `&`. Write
   `:` for each `%3A` and `/` for each `%2F`. Go on only if it starts with
   `https://oauth-redirect.googleusercontent.com/r/`.
3. Press **Open app credentials**, delete the first credentials and create new ones with that
   address. Paste the new Client ID and secret into Gemini and connect again.

Any other app that asks for a Client ID and a Client secret connects by the same steps, with its own
redirect address.

How approvals and credentials are kept: [Approved apps](token-api.md#approved-apps).

## Tools

| Tool        | Arguments                                                        | Answers                                                                                     |
| ----------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `list_runs` | `project`, `status`, `since`, `until` (ISO times), `limit` 1–100 | Runs newest first, 20 by default, each with its cost as `costMicros`, millionths of a dollar; `since` and `until` bound the start, `until` excluded     |
| `get_run`   | `id`                                                             | One run, its timeline events and its result: `summary`, `needsOwner`, `decision` and `prs`  |
| `queue`     | `project`, `limit` 1–200                                         | Counts by status, the open `total` and the first 50 open items by default, blocked first by rank |
| `needs_me`  | `project`                                                        | Open asks and the blocked items no open ask of their run covers, oldest first, without the ones answered on Now ([engine-asks.md](engine-asks.md#answers-to-needs-you)); also expired sign-ins as `signIns` and groups held by their daily limit as `heldGroups` |
| `spend`     | `since`, `until` (`YYYY-MM-DD`, at most 366 days)                | Cost by day and by project, and today's total, as `micros`, `totalMicros` and `today.micros`, millionths of a dollar |

Every argument is optional but `get_run`'s `id`. A day is local midnight to local midnight in
the engine's zone (`ENGINE_TIME_ZONE`, which `spend` answers as `zone`); `spend` covers today when
given no day, and `until` defaults to today. A run's project is the one the engine records when the
run starts: the repository name of its issue, such as `shop`; for a run without an issue, the
repository folder it worked in under `/srv/code` (a worktree counts as its repository), `workspace`
for `/srv/code` itself, and `other` outside it. `list_runs` filters and `spend` groups by that
project; `queue` filters by the repository name of each item's issue.

`list_runs`, `get_run` and `spend` cover both engines' runs. A run of the new engine has no parent,
costs its estimate until it has a cost, and `get_run` shows its timeline from `run_events`, named
as on its run page. `get_run` answers at most the oldest 200 events, each detail cut to 20,000
characters and all of them together to 200,000, counted before other groups' issues are replaced.

`queue` and `needs_me` read through Now's queries ([engine-overview.md](engine-overview.md)), so
they answer by the same rules as the Now page. For `queue`, `limit` caps only `open`. The status
counts cover every match, and `total` counts all matching blocked, waiting, claimed and queued
items. An item's PRs and the issues it waits on keep at most 50 entries each, as on Now.
Each item also carries `blockers`, its open "blocked by" issues with their titles, as the
project page's Relations section reads them ([engine-project-page.md](engine-project-page.md)),
and `source`, why the planner queued it: `p1`, `p1-tooling`, `tooling`, `milestone:<title>`,
`backlog`, `unblock:<issue>` or `unfinished`
([engine-queue.md](engine-queue.md)).
In `needs_me`, only a decision carries options; any other ask, a GitHub question included, has
none and asks for text, as on Now.

`needs_me` also answers the two holds Now counts, which stop new runs. `signIns` lists each account
held because its sign-in expired, when a run without an issue found it, with that run's `id` and
`name` (`get_run` reads it). You see one only when you see both the account and the run. The hold
ends after an hour and the next run tries again, so it returns until someone signs in; a later
successful run on the account also removes it. `heldGroups` lists each of your groups held by its
daily limit, until the next day or a higher limit, with `limitUsd` in whole dollars and
`todayMicros`, today's spend. A limit of 0 is not listed, as on Now. With `project`, both keep only
the account and group that project runs on, so a project of no group gets two empty lists.

## Who gets in

Every request needs `Authorization: Bearer <token>`, a personal API token or the access token of an
approved app; a session cookie is ignored.

| Request                                                              | Answer                                              |
| -------------------------------------------------------------------- | --------------------------------------------------- |
| No token, a malformed, revoked or expired one, or a blocked account  | 401 `TOKEN_INVALID`; `WWW-Authenticate` names the address where an OAuth client finds the approval page |
| A live token, or an approved app, of an account below operator       | 403 `TOKEN_SCOPE`                                   |
| Too many requests without a live token from one address, or calls with one token | 429, as the [token API](token-api.md)'s limits; each call in a batch counts as one unit, and an over-budget batch returns 429 before running |
| Unknown tool, or arguments a tool refuses                            | JSON-RPC error `-32602` with the reason             |
| A body over 64 KiB                                                   | 413                                                 |
| A batch: a JSON array of calls in one body | An array with one answer per call, but a lone answer for a batch of one; over 100 calls, 400 with JSON-RPC error `-32600` (1 unit). Each call in a batch of up to 100 counts against the token's rate limit |
| A tool that fails for any other reason (including a database read past 10 s) | JSON-RPC error `-32603` with a generic message; the cause goes to the server log only |

A revoked, expired or below-operator token is audited as the token API's refusals are. The server
is stateless: no session id, and every answer is JSON, never a stream.

The tools answer only what the token's owner sees now, by their live role and group memberships
([Groups](engine-projects.md#groups)). A personal token answers only the projects of the group it
was made for, an administrator's too, and [stops working](token-api.md#when-a-token-stops-working)
when its owner leaves that group or the group is deleted. An approved app answers the projects of
all its person's groups, and those of no group (a deleted group's included) for an administrator, as
Projects shows them. `list_runs` and `get_run` take a run's group as the Runs page does, its
project's, else, for a project of no group, its account's, so whoever reads a group also gets a new
run of a project of no group on that group's accounts. `queue`, `needs_me` and `spend` take the
project's group, as Now and Spend do, so only an administrator's approved app gets that run's
project there; `queue`'s counts and total and `spend`'s totals count only the projects shown.
Another group's run answers `get_run` with `{ "run": null }`, as a missing id does, and a `project`
naming another group's project answers an empty result, never an error. `get_run` answers the same
for a run the owner may not open on its page, such as another person's private chat's
([Who may open a run](engine-run-page.md#who-may-open-a-run)), and to a personal token for any
chat's run, because a chat can tell of its starter's other groups. `list_runs` still lists it.

The rows `list_runs`, `get_run`, `queue` and `needs_me` show can still mention an issue of a project
you do not see. Such a reference reads `another group's issue`, and a link, list entry or queue
source that only points at it is dropped or left empty, as on Now
([Who sees what](engine-overview.md#who-sees-what)). A run's own issue and project stay, and a queue
item's `prs` keep only GitHub pull request addresses in repositories you see.

## Next

- [API reference](token-api.md): personal tokens and their limits.
- [Mirror the old engine's data](engine-mirror.md): where the old engine's rows come from.
