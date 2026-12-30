# Engine pushes

How the new engine tells the owner that something needs him: ntfy pushes, as the old engine sends
them ([spy4x/ringmaster-prototype#56](https://github.com/spy4x/ringmaster-prototype/issues/56)).
The live instance runs with `ENGINE_PUSHES_LIVE=true` and pushes to the owner's real topic.
Every other instance,
such as a development checkout or a test, cannot push there by accident: the guard below refuses
it.

**You need:** this instance's Postgres with its migrations applied, `gitleaks` on the `PATH`, and
an ntfy server: your own in `ENGINE_NTFY_URL`, or, without it, the host's account tokens file with
`NTFY_URL`, `NTFY_TOPIC` and, when the server asks for one, `NTFY_TOKEN`.

## Settings

| Variable               | Default                    | Meaning                                                                  |
| ---------------------- | -------------------------- | ------------------------------------------------------------------------ |
| `ENGINE_NTFY_URL`      |                            | Your ntfy server, such as `https://ntfy.sh`. Empty takes the file's      |
| `ENGINE_NTFY_TOKEN`    |                            | Its access token, when it asks for one; read only with `ENGINE_NTFY_URL` |
| `ENGINE_NTFY_TOPIC`    |                            | The engine's own topic. No push without it                               |
| `ENGINE_PUSHES_LIVE`   | `false`                    | `true` on the live instance only                                         |
| `ENGINE_ACCOUNTS_FILE` | `infra/envs/.env.accounts` | Where the owner's server, token and real topic are                       |

They go in `infra/envs/.env`, which the units' commands read too. The network permission of the
tick, the dispatcher, the daily product review and the weekly direction review names the host of the
server the pushes go to:
that of `ENGINE_NTFY_URL`, or without it that of the account tokens file's `NTFY_URL`; a file that
is missing or cannot be read adds no host (`infra/scripts/engine-net-hosts.ts`). Of the account
tokens file, only the `NTFY_URL`, `NTFY_TOPIC` and `NTFY_TOKEN` lines are read. No token is
ever printed, and an invalid setting is refused by its name, never its value. The `engine:tick` and
`engine:dispatch` tasks may read `infra/envs/.env.accounts` and, when `ENGINE_ACCOUNTS_FILE` is set
in `infra/envs/.env` or in the shell (which wins), that file too
(`infra/scripts/engine-read-paths.ts`). A path with a comma or white space is refused: the task
gets no read permission for it and prints one line saying so.

**The guard.** It keeps any instance but the live one off the owner's real topic. No request is
made, and the command says why, when:

- `ENGINE_NTFY_TOPIC` is empty or not a topic name, or `ENGINE_NTFY_URL` or `ENGINE_NTFY_TOKEN` is
  set but invalid;
- without `ENGINE_NTFY_URL`: the account tokens file cannot be read, or lacks a valid `NTFY_URL` or
  `NTFY_TOPIC`, since the engine then cannot tell whether its topic is the real one;
- `ENGINE_NTFY_TOPIC` is the real topic (`NTFY_TOPIC`, in any letter case) and `ENGINE_PUSHES_LIVE`
  is not `true`.

With `ENGINE_NTFY_URL` set and no readable account tokens file, as on a fresh install, there is no
real topic to guard, so the push goes out.

To try a push by hand, pick a topic nobody else uses, subscribe to it in the ntfy app, set
`ENGINE_NTFY_TOPIC` to it, keep `ENGINE_PUSHES_LIVE=false`, and send one:
`deno task engine:push --good --title "Test" "Pushes work"` ([`engine:push`](#enginepush)).
Never set `ENGINE_PUSHES_LIVE=true` outside the live instance. The owner would get that
instance's pushes too.

## What a push goes through

1. **The daily cap.** Good news past 3 pushes an engine day (midnight to midnight in the engine's
   time zone, as the dashboard counts days) is held back and not sent. Notices for decisions and
   warnings have a separate limit. Each exact title goes out once per engine day across all runs,
   even if the body changes. A failed delivery can be retried.
2. **The guard** above.
3. **The secret scan.** The title and body are written to a private file (mode 600) in the runs
   folder and scanned with `gitleaks detect --no-git`; the file is removed after. A finding, or a
   scan that cannot run (no `gitleaks`, over 60 seconds), sends `Push held back` instead, with a
   body that says a run's final answer is on the machine (`deno task engine:run status <run id>`).
4. **The send**, with `NtfyClient` from `@spy4x/integrations`: priority urgent for an urgent push,
   default for every other kind, retried for up to 20 seconds. The client makes the title
   header-safe, so a non-ASCII character arrives as `?`
   ([spy4x/ts-libs#928](https://github.com/spy4x/ts-libs/issues/928)). A body is cut to 4096 bytes,
   where ntfy would turn it into an attachment.
5. **The record.** A push ntfy took is a row in `pushes` (`2026_12_16_0009_engine_pushes.sql`):
   when, its kind, the title sent, its run, and whether it went to the live topic. For notices,
   the row also holds a SHA-256 digest of the full original title for duplicate checks.

A push never fails the command that sends it: what went wrong is in its outcome.

For each live push except a test, the host looks up [Slack installs](slack.md) with a channel
selected by an active administrator. Both sends use the scanned text and stop at whole UTF-8
characters. ntfy cuts only the body at 4096 bytes. Slack joins the title, a newline and the
scanned body. For a decision, Slack first limits delivery and issue references to what the
installer can see on the dashboard. A missing decision or failed lookup leaves ntfy working
and sends no question to Slack. Slack cuts the resulting text to 8000 bytes, then escapes
`&`, `<` and `>` for plain text.

Delivery waits for both sends. Slack allows 3 seconds for lookup, then runs up to four posts at
once. Each slot allows 5 seconds for the request and another second to record a failure. As soon
as a slot frees up, it can take the next destination. With nine destinations and every slot busy
for all 6 seconds, the ninth starts after 12 seconds. A lookup that takes nearly 3 seconds brings
the total Slack wait to nearly 21 seconds, plus up to 60 seconds for one separate scan of
[decision labels](slack.md#answer-buttons) before posting to linked installs. That scan includes
each distinct original and displayed label once across all channels.

Either send can fail independently. Only ntfy counts toward daily limits, so retrying a notice
after ntfy fails can repeat a Slack message. Only the dispatcher adds `slack.com:443` to its
network permission when `SLACK_TOKEN_KEY` contains 64 hex characters after trimming. Without
the key the host sends only to ntfy. A failed lookup or unreadable token logs
`Slack lookup failed` to standard error. A failed post logs `Slack push failed`. Other
workspaces can still receive the push if one token or post fails.

## Run pushes

When a run closes, its answer asks for the pushes below. `finish` sends them, and a later
dispatcher pass sends those it did not ([closing steps](engine-runs.md#closing-steps)):

| Answer field | Push                                   | Priority |
| ------------ | -------------------------------------- | -------- |
| `alert`      | `<name>: alert`, with the alert's text | urgent   |
| `injection`  | `<name>: injection reported`           | urgent   |
| `good_news`  | `<name>: good news`, with the text     | default  |

The injection push names the run and how to read it on the machine, never the injected text. Each
push ends with the run's PRs, its cost and `Step in: claude --resume <id>`.

The close records the answer's decision, `needs_owner` and injection as asks, and a new
decision sends one `<project>: decision needed` push ([engine asks](engine-asks.md#the-push)).

The first time a run's cost passes $100 (the estimate while it runs, the final cost at its end),
the supervisor or `finish` sends one urgent `<name>: over $100` and adds a run event, so it is
never sent twice; the run goes on.

## engine:push

```sh
deno task engine:push --good --title "Deploy done" "seed.example.com is on v2"
printf "CI is red on main" | deno task engine:push --urgent --title "seed: alert" -
```

Choose exactly one kind. `--good` counts toward the daily good-news cap. `--notice` sends a
warning or decision once per title per engine day. `--urgent` sends an urgent alert.
The body is one argument or standard input for `-`, at most 4096 bytes. Inside a run
(`ENGINE_RUN_ID` is set) the push records its run. It prints one JSON line:
`{ "success": true, "output": "sent to
ENGINE_NTFY_TOPIC" }` (`sent to the live topic` under `ENGINE_PUSHES_LIVE=true`), or the reason it
sent nothing with exit code 1. A bad argument exits with 2 and sends nothing.

A run pushes with `agent-run push <--urgent|--notice|--good> <title> <body>` instead
([engine-runs.md](engine-runs.md)). The command scans the text and records the push. The run's
supervisor (or `finish`, when the run ended first) sends it through the same path, so the run
never reads the account tokens file.

Neither the daily report nor a red main sends a push
([engine-report.md](engine-report.md#the-push)). The dispatcher's trouble pushes, "gh failed" and
"nothing to start"
([queue-pushes.md](queue-pushes.md#trouble-pushes)), and its standstill pushes
([queue-pushes.md](queue-pushes.md#standstill-pushes)) go through this module. So do the notices of
the daily product review ([engine-review.md](engine-review.md#what-stops-it)) and the weekly
direction review ([engine-direction-review.md](engine-direction-review.md#what-the-job-does)) when a
review cannot start, and those of the nightly docs check ([engine-docs.md](engine-docs.md)) when a
pass finds something it cannot do.

`fitPush` (`libs/server/engine-pushes/fit.ts`) cuts a longer text to a push's size: whole `- `
items go from the end, and a last line names how many went and the command that shows them all.

## Push state and test pushes

Only the host can tell whether a push can go out: the API's container has no account tokens file.
So the dispatcher works it out on every poll, whether or not a pass runs, and the API reads what it
recorded.

**The state** is the one row of `engine_push_state`
(`t_2026_12_05_002100_engine_push_state.sql`): on or off, the server's host (with its port, never
the URL, which can carry `user:pass@`), the topic, whether it is the live topic, the guard's reason
when off, and `recorded_at`, the last poll that wrote it. It is the [guard](#settings) run on the
dispatcher's environment and account tokens file, exactly as a push would run it. The token is never
stored. A poll that changes what the row says sends an engine change hint; one that only renews
`recorded_at` does not.

### Test pushes

`engine.push.test` asks the engine for a test push. It takes `{}` and nothing else
(`PUSH_TEST_INVALID` otherwise), needs an administrator as [`engine.pause.set`](engine-pause.md)
does (`ENGINE_ADMIN_ONLY` below that, 401 signed out), and goes through the socket or
`POST /api/call/engine.push.test` with an idempotency key: a retry with the same key replays the
first answer. It records a row in `engine_push_tests` (a UUID v7 id, `requested_at`,
`requested_by`) and answers it. While one waits (`done_at` empty), a new ask answers the waiting
one and adds none; a partial unique index lets only one wait, so two asks at once add one row.

On its next poll the dispatcher claims every waiting row (`UPDATE … WHERE done_at IS NULL …
RETURNING`, so of two dispatchers only one gets a row), sends each one push of kind test through
the path above, and records `sent` and `detail`: `sent to ENGINE_NTFY_TOPIC`, or the guard's reason
when pushes are off. A test push is not good news, so the daily cap never holds it back. A claimed
row has `done_at` set before the send, so a crash in between leaves it with `sent` empty and never
sends it twice. A detail never shows the token nor a URL's `user:pass@`.

The same poll then sends the decision pushes still owed
([engine-asks.md](engine-asks.md#the-push)).

All of this fails open: a write or read that fails is one `dispatcher:` log line (`push state not
recorded`, `test pushes not read`, `test push <id> outcome not recorded`) and never stops the poll.

**The read.** `GET /api/engine/pushes` answers `{ state, test }`: the recorded state (`null` before
the first poll) and the latest test request with its outcome (`null` when none was asked). It is
for administrators only, its role read live (403 `ENGINE_ADMIN_ONLY` for an operator or supervisor,
404 below operator as every engine read), since the topic is enough to subscribe on a public ntfy
server. A state change, a new request and an outcome each send an engine change hint, so an open
page reads it again.

**The page.** The [Limits page](limits-page.md) shows an administrator this state in its Pushes
group, and its "Send a test push" button sends `engine.push.test` while pushes are on, with the
latest request's outcome under it.

## Next

- [Engine asks](engine-asks.md): the decisions that send a push.
- [Engine report](engine-report.md): the daily report, which pushes nothing.
