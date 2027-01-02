# Engine runs

The new engine's runs: one headless `claude` per run, each in its own systemd user unit, recorded
in this instance's Postgres. It is the first part of the rebuilt engine
([spy4x/ringmaster-prototype#54](https://github.com/spy4x/ringmaster-prototype/issues/54)). A run
starts when someone
types `start`, or when the dispatcher starts a lead run for a project off shadow mode
([queue-dispatch.md](queue-dispatch.md#when-a-pass-runs)).

**You need:** this instance's Postgres with its migrations applied, a systemd user manager
(`systemctl --user`), and `claude-as` and `claude` on the `PATH`.

## What it does

1. `start` adds a row to `runs` (status `running`), writes the brief to the run's folder, and
   starts the unit `issuemill-run-<id>.service` with `systemd-run --user`. The brief of every run
   with tools ends with the section `GitHub text`
   ([`github-text.ts`](../libs/server/engine-runs/github-text.ts)): the run reads only the owner's
   comments and names only the owner's repositories.
2. The unit's main process is `engine:run supervise <id>`. It runs `claude-as <name> -p` for a
   subscription in an empty
   environment plus the variables in "Variables" (below), with the brief on its input and its
   stream of events appended to `events.jsonl`. Each minute it reads the new events into Postgres:
   the tools used (`run_events`), the latest text (`activity`) and a cost estimate. What the
   reader must remember between reads, such as the model Claude Code's or Antigravity's `init`
   line named, whether Codex's last message was its answer or Claude Code's thinking whose message
   has not come, is saved with the read's offset (`runs.stream_state`). A NUL or half a surrogate
   pair in that text, the tool lines, the answer or this state is saved as U+FFFD, since Postgres
   can refuse the whole read over one. The first time
   the estimate passes $100 it sends one urgent push. A lead run whose deadline is longer than
   105 minutes is advised to hand off 90 minutes after its launch, once, unless a stop was asked:
   the supervisor writes the advice to the `stop` flag and records a `run_events` row of kind 9
   (`2026_12_16_0025_handoff_nudge_event.sql`). The advice is no stop: the run stays stoppable, and
   a later graceful stop replaces the text. A run of any mode whose deadline is longer than 30
   minutes is asked to wrap up in its last 15 minutes, once, unless a stop was asked: start no new
   work, commit and push, comment on the issue and end parked with a full handoff, since the run is
   cut at its deadline. The supervisor writes the request to the `stop` flag, replacing the handoff
   advice, and records a `run_events` row of kind 11
   (`2026_12_16_0043_run_events_deadline_wrap.sql`);
   after it no handoff advice comes. It is no stop either: every 5 seconds the supervisor also
   checks the deadline, and a run still going then is stopped and ends as `timeout`, which counts as
   a failed attempt. Every 5 seconds it also hands the owner's messages to the model and records
   those shown ([Messages](#messages)). A read, a stop check, a deadline check or a message delivery
   that
   fails writes one JSON line to the unit's journal (standard error), naming the run id and the
   step (`ingest`, `stop-check`, `deadline` or `message`), and is tried again on its next turn.

   Time the machine kept the run frozen (`systemctl --user freeze`) is not the run's: the 90
   minutes, the wrap-up and the deadline all leave it out. The supervisor looks at the clock every 5
   seconds, and a gap of more than 60 seconds between two looks was a freeze.
3. When the unit ends for any reason, systemd runs `engine:run finish <id>` (`ExecStopPost`). It
   reads the last events and records the status, the cost, the turns, the structured answer and
   the end time, with its asks ([engine asks](engine-asks.md)) in the same transaction, then sends
   the pushes the answer asks for ([engine pushes](engine-pushes.md)), records one lesson per
   command it was refused ([engine lessons](engine-lessons.md#denied-commands)), and moves the queue
   item the run claimed ([claims](queue-claims.md#claims)); what it does not finish is done later
   ([closing steps](#closing-steps)). After two failed lead runs in a row of one account it holds
   that account for a while ([engine pause](engine-pause.md#a-failing-account-is-held)). A run with
   no result that systemd
   ended while the machine shuts down (`systemctl is-system-running`, of the machine or the user,
   prints `stopping`) ends `stopped`, not `failed`, so its issue starts again after the boot, and
   loses an attempt only when a worktree the run before it left unpushed is unpushed again
   ([claims](queue-claims.md#claims)). A second `finish` changes and sends nothing. The unit's
   `TimeoutStopSec` is 870 seconds: the rescue of a run's unpushed work may push for 10 minutes
   ([claims](queue-claims.md#claims)), and a `gh` read that hangs for its full 60 seconds must not
   get `finish` killed, nor may the docker cleanup (two calls of up to 30 seconds each for the run's
   containers, then up
   to 60 seconds, plus one last call of 30, for its networks and volumes); the same limit is how
   long systemd waits for the main process after a stop
   signal.

The run id is a UUID version 7 and is also `claude`'s `--session-id`. Money is in micros (one
millionth of a dollar). The cost is `claude`'s own total when its result came, and the estimate
from the events otherwise (a run killed at its deadline). Claude Code's stream holds only a
placeholder for a call's output tokens, so its estimate counts the output from the
`thinking_tokens` events plus one token per two characters of text and tool input, and a subagent's,
whose thinking the stream lacks, at one token per character. A message's output is priced by that
message's prompt size, so a long prompt raises its output's rate too. Thinking whose message never
came is added when the run ends, at the `init` line's model and the short-prompt rate, since that
message's prompt is not in the stream; with no `init` model saved it adds nothing.

**The status** is one of: `running`, then `done`, `parked`, `blocked` or `waiting` (the answer's
own status), `failed` (no valid result), `timeout` (stopped at the deadline), `budget` (spent
`--budget-usd`), `turns` (used `--max-turns`), `limited` (refused at its account's usage limit,
[below](#a-refusal-at-the-usage-limit)) or `stopped` (`stop`, a shutdown, or a unit gone since
before the machine's last boot).

**Read mode** (`--mode read`) runs with `--permission-mode dontAsk` and refuses `Edit`, `Write`
and `NotebookEdit`; `--allow` adds tools it may use without asking. It keeps the read tools (`Read`,
`Glob`, `Grep`), which `dontAsk` allows by default, unless the code that starts it sets `noTools`:
then its unit runs `supervise <id> --no-tools`, and `--tools ""` gives it no built-in tool at all.
The digest summary run and a chat of context `none`
set it. A read run whose folder holds a chat question's image also gets `--add-dir <run folder>`,
and with `noTools` it gets `Read` alone, its checkout and Claude Code's saved sessions refused
([Chat questions](#chat-questions)). A read run whose `--allow` holds a rule
`WebFetch(domain:<host>)` also gets a `PreToolUse` hook that refuses every `WebFetch` outside
`https://<host>` of such rules, because Claude Code opens some documentation hosts whatever the
rules say ([the daily review](engine-review.md#the-run)). One whose `--allow` holds exactly
`Edit(./**)` may
edit files in its own folder, except those whose name starts with a dot
([the nightly docs check](engine-docs.md#text-that-tries-to-steer-a-run)). One whose every `--allow`
rule
is `Read`, `Grep`, `Glob` or `Edit` held to `./**` gets those tools alone, and none of the machine's
settings, rules or MCP servers. One whose `--allow` holds a rule
`Bash(gh issue create --repo <repo> *)` gets a `PreToolUse` hook that refuses every filing command
that is not one plain command to such a repository, or whose text holds `<!-- gate-passed`
([the direction review](engine-direction-review.md#text-that-tries-to-steer-the-run)).
**Write mode** runs with
`bypassPermissions`. **Lead mode** runs with `bypassPermissions` too, and is the only mode that
gets the handoff advice. Write and lead mode leave out `Workflow` and `ScheduleWakeup`
(`UNUSABLE_TOOLS`): a headless run can use neither, and their schemas cost tokens on every call.
**Plan mode**, a
[planning run](queue-tables.md#planning-runs-on-a-live-project), runs with `dontAsk`, the same
refusals as read mode and always `--tools ""`: it has no built-in tool, and its brief holds the
issue texts it needs, the owner's only. Without tool calls it never sees a graceful stop's text.
On an Antigravity account it gets [that agent's own limits](engine-providers.md#antigravity)
instead.
Only the dispatcher starts a lead or planning run: `--mode` takes `read` or `write`.

## Commands

Every command prints one JSON line, `{ "success": true, "output": … }` or
`{ "success": false, "error": … }`. A bad argument exits with 2 and starts nothing.

| Command                                 | What it does                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| `deno task engine:run start …`          | Starts a run; prints its id and unit                                               |
| `deno task engine:run wait <id>`        | Waits for the run's end (`--timeout`, default 1h): exit 0 done, 3 blocked, 4 other |
| `deno task engine:run stop <id>`        | Asks the run to wrap up and park; after 10 minutes it is stopped at once           |
| `deno task engine:run stop <id> --now`  | Stops the unit at once and waits for it to go                                      |
| `deno task engine:run status [<id>]`    | One run, or the runs still going                                                   |
| `engine:run supervise <id>`, `finish`   | Run by the unit only                                                               |

A run can also be stopped from the API: [From the API](#from-the-api).

When systemd refuses or misses a stop, the supervisor is still running: 30 s after the Stop event
it asks systemd again, every few seconds, without a new event. This covers a stop from the command
line or the API, the budget stop and an overdue graceful stop. A refused stop is a
`supervise.step_failed` line in the unit's journal. Of the refused resends, the first is logged and
then one every 10 minutes, though systemd is still asked every few seconds.

`wait` exits with 124 when the run still runs at its timeout. `status` and the dispatcher close a
row whose unit is gone without a `finish`: they run the `finish` it missed, with the unit's systemd
result, so its cost is recorded, its containers are removed, and a run that answered before its
`finish` died (a deploy rewrote its code) ends with its answer's status, pushes and asks. A stop
ends it `stopped`; the budget stop ends it `budget`, or with its answer's status. Without a stop
or an answer it ends as `finalStatus` decides
([final-status.ts](../libs/server/engine-runs/final-status.ts)): `timeout`, `limited`, `budget`,
`turns`, `stopped` while the machine shuts down or when the run started before the machine's last
boot (the `btime` of `/proc/stat`), else `failed`. A `stopped` run counts toward no
[failure hold](engine-pause.md#a-failing-account-is-held). A `finish` that throws before it closes
the row leaves it `stopped` after a stop or a restart, else `failed`, with the cost stored already
or else the stored estimate. The End event says
`unit gone without finish`. A row under a minute old, or one whose unit systemd cannot report,
stays `running`.

`runs.worker_node` names the machine a run belongs to; `NULL` is the engine's own host, and nothing
writes another value yet. A `running` run of another machine has no unit here, so `status`, `wait`
and the dispatcher keep it `running` without asking systemd or docker. A launch claim of such a run
with no Start event and no work stays pending. `engine:run stop`, with or without `--now`, refuses
it.

The dispatcher also settles an ended run whose queue item is still claimed
([queue-claims.md](queue-claims.md#claims)).

### Closing steps

The transaction that closes a run also stores its asks, the hold of an account refused at its limit,
the End event and the list of steps still due (`runs.closing_steps`): the run's own pushes, the
sign-in notice, the over-$100 alert, the alert and good-news pushes, the denied lessons
and the failure hold. (`InjectionPush` stays retired in the enum so later step numbers do not
shift.) Asks that cannot be stored become a step of their own; a hold that cannot be
stored is logged and not tried again. Each step is removed once carried out.

Each dispatcher pass does the steps still due of runs that ended 870 seconds (`STOP_TIMEOUT_SEC`) or
more ago, oldest first. It skips pushes already recorded, and it leaves the failure hold alone when
this run's
hold is written or a newer lead run of the account has ended. A push ntfy refused is not tried
again. A failed pass is an `Error` event `the ended run's closing steps were not done: …`; after 20
the run is left alone.

`start` takes:

| Flag                     | Default | Meaning                                                               |
| ------------------------ | ------- | --------------------------------------------------------------------- |
| `--mode read\|write`     |         | Required. Read refuses the write tools                                |
| `--model <m>`            |         | Required. `haiku`, `opus`, a full model id                            |
| `--cwd <dir>`            |         | Required. The absolute folder the run works in                        |
| `--brief <file>\|-`      |         | Required. The brief, from a file or standard input; at most 1 MiB     |
| `--account <name>`       |         | Required outside a project. In a project it must match its selection. |
| `--name <n>`             | `run`   | A label, up to 100 characters                                         |
| `--effort <e>`           | medium  | `low`, `medium`, `high`, `xhigh` or `max`                             |
| `--deadline <d>`         | `2h`    | `90s`, `5m`, `2h`, `1d`; at most 7 days. The run is stopped then      |
| `--budget-usd <n>`       | `20`    | Above 0, at most 1000                                                 |
| `--max-turns <n>`        | `300`   | At most 99999                                                         |
| `--allow <tool>`         |         | Repeatable: a tool a read run may use, such as `Bash(git log:*)`      |
| `--no-tools`             |         | Read runs only, without `--allow`: no tools, settings or MCP servers  |

Example for an account named `team`:

```sh
printf "Reply with status done and summary 'hello'" |
  deno task engine:run start --account team --mode read --model haiku --cwd "$PWD" --deadline 5m \
    --budget-usd 0.5 --max-turns 3 --brief -
deno task engine:run wait <id>
```

## Variables

| Variable          | Default                                | Meaning                                   |
| ----------------- | -------------------------------------- | ----------------------------------------- |
| `DB_*`            | Checkout env file (below)              | This instance's Postgres                  |
| `ENGINE_RUNS_DIR` | `~/.local/state/issuemill/runs`  | Where run folders go; absolute            |
| `ENGINE_ENV_FILE` | Checkout env file (below)              | The file the units read the DB login from |
| `ENGINE_HARNESS`  | `shipped`                              | The agents and rules a run gets ("The harness") |

The launcher uses `infra/envs/.env` when it is a regular file and `infra/envs/.env.prod` otherwise.
The supervisor and `finish` use that file's absolute path unless `ENGINE_ENV_FILE` overrides it.

The push settings (`ENGINE_NTFY_URL`, `ENGINE_NTFY_TOKEN`, `ENGINE_NTFY_TOPIC`,
`ENGINE_PUSHES_LIVE`, `ENGINE_ACCOUNTS_FILE`) are in
[engine pushes](engine-pushes.md).

The unit gets `DB_HOST`, `DB_PORT`, `ENGINE_RUNS_DIR`, `ENGINE_ENV_FILE`, `DENO_JOBS` and, when set,
`ENGINE_ACCOUNTS_FILE` on its command line;
the database login stays in the env file, so it never shows in `systemctl status`. `claude` gets
only `PATH`, `HOME`, `USER`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS` (the kept
variables), `DENO_JOBS`, CI's locale, the run's id, as both `ENGINE_RUN_ID` and `AGENT_RUN_ID`,
and its notes folder, `AGENT_RUN_NOTES`.
A read run's `claude` also gets `DB_HOST` and `DB_PORT` when they are set, so its engine tasks, such
as
`deno task engine:lesson`, reach the database. A write run never gets them: it runs the
repository's integration tests, and the engine's address would aim them at its Postgres.
Both read and write runs of `claude` get `ENGINE_DB_HOST` and `ENGINE_DB_PORT` for the `gh`
wrapper's `engine:agent-run check-merge` call. The wrapper refuses a merge if either is missing.
It reports a missing project or a manual merge requirement separately from a failed check. A
`claude` the unit cannot find means it is not on the `PATH` you start from.
The unit's `PATH` is the one you start from with this checkout's `infra/bin` put first ("Inside a
run").

## Accounts

A run records the account it was placed on, one of its project's
[group](engine-providers.md#group-pools), in `runs.account`. Jobs in the deployed checkout use the
engine project's binding. Outside a project, manual and scheduled calls must pass `--account
<name>`. Inside a project the flag picks one account of the project's group, and one of another
group is refused.

`start` refuses a run of a project in no group
(`Project <name> belongs to no group`), and one on a named or resumed account that
is not in the project's group (`Account <name> does not belong to the project's group`)
([Groups](engine-projects.md#groups)). It refuses a run on an account the owner paused ([Pause one
account](engine-pause.md#pause-one-account)). It also refuses a run whose account has no sign-in: it
answers `No sign-in for account <name>: <cause>` and leaves no row, file or unit. The sign-in is one
non-empty file of at most 4 KiB in `~/.config/claude-<name>/`: `token`, the subscription's setup
token, or `api-key`, an Anthropic API key (it starts with `sk-ant-api`). The cause names which
mistake it is, never the file's value: neither file holds one, both do (`so remove one`), `api-key`
holds no API key, or `token` holds a key (`so move it to api-key`). The supervisor checks the
sign-in again before launch. For a subscription it runs `claude-as <name>`, which reads its own
token. Only an explicit API key runs `claude` directly with `ANTHROPIC_API_KEY` in the child's
environment. Neither secret appears in the command line, prompt, event, log, row or API answer. A
file removed in between fails the run with that error event. A failed sign-in never triggers a
switch to another account.

To run an account on an API key, write the key into `~/.config/claude-<name>/api-key` with mode
600 and remove `token`. Its runs are billed to the key; spend still comes from each run's reported
cost. It has no subscription windows, so the Limits page shows no reading for it and its weekly
pace reads 0 ([queue-limits.md](queue-limits.md#the-ranking)).

An account signed in to Codex runs `codex exec` instead, and one signed in to Antigravity runs
`agy --input-format stream-json`. A read run always runs Claude Code, and a planning run Claude
Code or Antigravity: [engine-providers.md](engine-providers.md) says how, and what differs. The
rest of
this page describes Claude Code's runs.

## The harness

Before each write, lead or planning launch, including a retry or resume, the supervisor reads
the assigned repository’s directions. The issue takes precedence over the folder. Without an
issue the configured checkout identifies the project. Exact repository and owner-wide entries
in the memory checkout’s `directions/` apply together, from one fetched `origin/main` revision.
An installation without a memory checkout needs no direction files. If a configured checkout
cannot be read, the run stops before the agent starts. The supervisor adds the matching text
only to private input on all three providers. Read runs, stored briefs and start events stay
unchanged.

A project set to [manual merges](engine-projects.md#set-a-projects-checks) still accepts work.
Its lead prepares the PR, gets independent review, runs CI and leaves the PR open. The scheduler
and the worker’s `gh` wrapper check the current policy again before merging, including for a
queued PR or a worker that started with the old setting. This controls Issuemill. Repository
permissions on GitHub still determine who can merge outside it.

A lead brief names skills (`git-flow`, `issues`, `wave`) and agents (`reviewer`, `implementer`).
So that a lead on a machine with an empty `~/.claude` still has them, Issuemill ships a default
harness in `harness/` at the repository root:

- `agents/reviewer.md` and `agents/implementer.md`: Claude Code agent files, front matter (`name`,
  `description`, and optionally `model`, `tools`, `disallowedTools`) then the prompt.
- `rules.md`: what a lead needs, one section per skill the brief names (`## git-flow`,
  `## issues`, `## tests`, `## wave`, `## shared-libs`), plus the global rules it cites. The lead
  brief says to use an installed skill or agent first and these sections when none is installed.

`ENGINE_HARNESS` picks the harness for the whole installation (`harness.ts`):

| Value           | What a lead or write run gets                                                  |
| --------------- | ------------------------------------------------------------------------------ |
| `shipped`       | `harness/` of this checkout. Unset or empty means this                          |
| `/an/abs/path`  | that folder, with the same layout                                              |
| `machine`       | no harness: Claude Code uses the machine's own `~/.claude` (the owner's host)  |

The supervisor reads the folder when a run's agent starts. To `claude` it passes every
`agents/*.md` as `--agents '<json>'` and `rules.md` as `--append-system-prompt-file`. Agents and
rules passed this way come on top of whatever the machine's `~/.claude` holds. Any other value, or a
relative path, stops every engine command at its start; a
folder without `rules.md`, without any `agents/*.md`, with an agent file that is a symbolic link
or with a broken agent file, fails the run with an error
event before its agent starts. A read run (a chat question, the retro) or planning run gets no
harness: it
starts no agent and follows its brief alone. A Codex or Antigravity run gets no agents, since
neither
takes them on its command line. It reads `rules.md`'s text, a line that ends it, then its brief,
from `rules-prompt.md` in the run's folder, rewritten each time the run starts; `prompt.md` stays
the brief alone. An Antigravity run always reads `rules-prompt.md`: it holds the rules and the
brief, or the brief alone for a planning run or without a harness, as one stream-json `user`
message.

Every lead or write run also gets a short headless rule as `--append-system-prompt`
(`HEADLESS_RULE` in `claude-args.ts`), whatever `ENGINE_HARNESS` says, `machine` included: run
every subagent with `run_in_background: false` and wait for it, start parallel lanes in one
message, never `SendMessage` a finished subagent. Claude Code stops a `claude -p` run's background
tasks 10 minutes after its last reply, so a subagent left in the background dies unseen; a run
started by hand with `engine:run start` has no lead brief to say so. A read or planning run gets no
such
rule.
A run that resumes another session keeps the system prompt that session recorded on its first
request, so a session started without the rule (before this change, or as a read run) still lacks
it: put the rule in such a run's brief.

To change one piece for an installation, copy `harness/` to a folder of your own, edit it (replace
the reviewer, add an agent, rewrite a rules section) and set `ENGINE_HARNESS` to that folder's
absolute path in `infra/envs/.env`. To keep your machine's own agents and skills only, set
`ENGINE_HARNESS=machine`; the owner's instance does, in its
[env file](homelab.md#the-env-file).

The briefs name the installation's folder as `{{install}}`, filled when the brief is built with the
checkout the engine runs from.

## The installation

Nothing of one person is written into the code: whose items the engine trusts and where it works
come from the env file (`install.ts`). Each engine command reads these at its start, and a missing
or malformed value stops it there with a message that names the variable.

| Variable               | Required | Meaning                                                                                  |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------- |
| `ENGINE_OWNER`         | yes      | The one trusted GitHub login: its issues are queued, its PRs merge, its comments count; the dispatcher warns at start when GitHub spells it otherwise (case counts) |
| `ENGINE_TOOLING_REPOS` | no       | Repositories of tooling and flow fixes, `owner/repo`, comma-separated                    |
| `ENGINE_CHECKOUTS`     | no       | [Repository and checkout overrides](engine-projects.md#what-it-checks), comma-separated `owner/repo=folder` |
| `ENGINE_CODE_ROOT`     | yes      | The absolute folder that holds the main checkouts                 |
| `ENGINE_MEMORY_DIR`    | no       | The memory checkout; `<root>/memory` when empty. Its repository is `<owner>/<its name>` |
| `ENGINE_TIME_ZONE`     | no       | The IANA zone of the engine's calendar days, such as `Europe/Berlin`; UTC when empty      |
| `ENGINE_CI_PENDING_REPO_LIMIT` | no | [Pending workflows per repository](queue-limits.md#limit-full-ci-per-repository) before full CI waits (default 6) |
| `ENGINE_WOODPECKER_URL` | no      | Your Woodpecker's https origin, such as `https://ci.example.com`; empty turns it off      |

`ENGINE_WOODPECKER_URL` is the only server the Woodpecker token (`WOODPECKER_CI_TOKEN` in the
account tokens file) is sent to, so it must be a bare https origin: a path, a query, user info or
plain http stops every engine command at its start. The engine records its backlog,
watches, reads and restarts only pipelines at `<origin>/repos/<id>/pipeline/<n>`, resends a lost
webhook only of a hook that posts there, and the lead brief names it in its `watch` example. The
`engine:tick`, `engine:dispatch`, `engine:docs`, `engine:review` and `engine:direction-review` tasks
add its host to their network permission (`infra/scripts/engine-net-hosts.ts`). Without it no CI
backlog is recorded, no pipeline address is recognised, nothing asks Woodpecker
anything, and merge on green resends no webhook.

The engine's day (today's spend, the daily limits, the Spend page's months and the
views' `engine_local_day`) is a calendar day in `ENGINE_TIME_ZONE`. At its start the API stores
the zone in `engine_time_zone` and makes it the database's default `issuemill.time_zone` setting,
so the views count the same days as the code; `engine_local_day` reads the setting and falls back
to the table only on a connection without it. A pooled connection opened before a zone change
keeps the old zone until it reconnects: PgBouncer's server connections outlive an API restart and
last up to an hour, so dashboard days follow the new zone within that hour. The engine commands
open fresh ones. A zone the runtime
does not know, or either write failing, stops the API at its start, and a zone it does not know
stops every engine command at its start. Only a name is taken: Postgres reads an offset such as
`+07:00` with east and west swapped.

The owner also owns every registered repository, `<owner>/<project>`. The gate sweep counts a
review result only in a comment by `ENGINE_OWNER`: a bot that posts under another login is not
trusted. The briefs name the login as `{{owner}}` and the memory repository as `{{memory}}`,
filled next to `{{install}}`. The owner's own values are in the
[env file](homelab.md#the-env-file).

## A refusal at the usage limit

`finish` reads the last 256 KiB of the run's `events.jsonl` (`limit-refusal.ts`). A run is
refused when its last `rate_limit_event` has `rate_limit_info.status` `rejected`, or its error
result reads "hit your … limit" or "usage limit reached". The reset is that event's
`resetsAt` (Unix seconds), and a result alone names none; the weekly reset is its
`unifiedWindows.seven_day.resetsAt`. A refused run that would have ended `failed` ends `limited`
instead and holds its account ([engine queue](queue-dispatch.md#a-refusal-at-the-usage-limit)). The
test fixture (`testing/limit-refusal.ts`) is a reconstruction made before any refusal was recorded
on the engine's host, and its module says from what. Codex and
Antigravity runs read their refusals differently ([engine-providers.md](engine-providers.md)).

While that hold lasts, other runs are told: a new lead's brief names the account of its group and
the reset, and a call to its command line is refused until then ([Inside a run](#inside-a-run)).
The run's own account is exempt, so the engine's own start of a run on a held account meets the
provider's answer and ends `limited`.

A run's own `codex` call, such as a lead's review, goes straight to Codex, whose session file keeps
the answer. The engine reads it before each `codex` call inside a run and when a lead starts
(`libs/server/engine-runs/codex-refusal.ts`), so a refused call holds its account until the reset
the answer names:

- The check reads `CODEX_HOME` at `~/.config/codex-<name>` only for a member of the run's group. A
  bare
  `codex` uses `~/.codex`, which counts as the Codex account of the run's group only when the group
  has exactly one; with none or several, nothing is recorded. A lead's start reads the folder of
  each Codex account of its group, and `~/.codex` by the same rule.
- The newest session whose last finished turn succeeded or met the limit decides, among the 20
  newest files. Only the last 256 KiB of each is read; `auth.json` never is.
- A reset is read in the host's time zone, as Codex prints it. With none named, the hold ends
  one hour after the refusal, and the same refusal never starts it again.
- A refusal naming a reset is ignored if a newer weekly reading for that account shows use
  below 100% and a weekly reset more than two minutes after the named reset. A session-only
  update cannot make an old weekly reading count. A session reset within two minutes of the
  named reset still holds the account, even with weekly allowance left.
- A failure to read or record is a warning: it refuses no call and delays no start.

A refused `agy` or `claude-as` call of a run is not recorded, as no answer of either has been
captured.

A refusal of the sign-in reads the same way and ends `limited` too (spy4x/issuemill#1717): the
last line that decides is a `result` with `is_error` or an `assistant` message with
`is_api_error_message`, and `api_error_status` 401 or 403 (a 403 `oauth_org_not_allowed` is
Anthropic turning Claude Code access off for the account's organization). Its `signIn` is true,
it names no reset, and a later normal assistant message, `rate_limit_event` or limit result
replaces it. The hold lasts one hour
([engine queue](queue-dispatch.md#a-refusal-at-the-usage-limit)),
and `finish` sends one `Notice` push, `<account> needs a sign-in`, which the push rules hold back
after the first of an engine day. Codex and Antigravity runs never read one.

## Inside a run

Every run, the unit and `claude` alike, gets:

- **CI's locale.** `LANG` and `LC_ALL` are `en_US.UTF-8` whatever the host's are (`RUN_LOCALE` in
  `libs/server/engine-runs/run.ts`), because CI's `denoland/deno` image sets none and resolves
  `en-US`: a date or money test that passes in a run passes in CI.
- **The docker shim first on `PATH`.** `infra/bin/docker` execs the real docker. Inside a run it
  labels what may start containers with `agent-run=<id>`: `run`, `create` and `container
  run|create` get `--label`, and `compose … up|create|run` gets an override file in
  `<ENGINE_RUNS_DIR>/<id>/compose/`. It leaves alone a Compose project inside a main git checkout
  or one with a container that lacks this run's label, so a live project is never labelled. The
  override also records, as `x-kept`, the volumes and networks that carried the project's Compose
  label before the run's first such command: somebody else's, which the cleanup at the end keeps.
  Volumes and networks get no label of their own, because Compose would then ask to recreate a
  volume, losing its data. Without a full record (a failed list, `-H`, `--context` or another
  global docker option, `DOCKER_HOST`, `DOCKER_CONTEXT` or `DOCKER_CONFIG`, an override that cannot
  be read) there
  is no `x-kept`, and nothing of the project's is removed. Deno starts only for those commands,
  reading anything but writing only the run's folder and running
  only the real docker (`libs/server/engine-runs/docker-label.ts`); any failure keeps the original
  arguments.
- **The gh shim beside it.** `infra/bin/gh` execs the real `gh` with its arguments unchanged. When
  neither `GH_TOKEN` nor `GITHUB_TOKEN` is set, it reads `GH_TOKEN` from
  `~/.config/issuemill/github.env`, the file the engine's units read, and gives it to that `gh`
  alone, so a locked keyring stops no run. Programs that `gh` starts itself, such as `git` or a
  pager, inherit the token, as with any use of `GH_TOKEN`. Without the file, or without a token in
  it, `gh` uses its own login. The shim works outside a run too, because some engine scripts start
  `gh` with a scrubbed environment. A Codex read run gets no `HOME`, so it gets no login. When the
  owner's `harness-rules` gh shim is on `PATH`, it still scans each post, once per call.
- **The account shims beside them.** `infra/bin/codex`, `agy` and `claude-as` exec the real program
  with its arguments, stdin and environment unchanged. Inside a run they first ask the database, at
  each call, whether the owner [paused the account](engine-pause.md#pause-one-account) or a
  [usage limit holds it](#a-refusal-at-the-usage-limit), and if so print the reason, exit 1 and
  start nothing. A pause's reason wins over a hold's. For `claude-as <name>` and `codex` with
  `CODEX_HOME` at `~/.config/codex-<name>`, the check first refuses names outside the run's group
  and lists the allowed accounts. Unassigned accounts share a group. These checks prevent mistakes
  but cannot isolate files owned by the same system user. Any other `codex`, and every
  `agy`, is refused while any account of that agent in the group of the run's account is paused or
  held. A hold never refuses the run's own account, and a hold after failed leads or a refused
  sign-in refuses no call. A check that cannot read the run or the database refuses too
  (`infra/scripts/account-shim.sh`, `libs/server/engine-runs/account-call.ts`). Before a `codex`
  call the check also reads the call's session files, its one read permission, and
  [remembers a limit](#a-refusal-at-the-usage-limit) they show. A lead's brief also
  ends with the accounts of its group that are paused or held at their usage limit, each once, its
  own only for a pause.
- **Container removal at the end.** `finish`, however the run ended, removes every container
  labelled with its id (`docker ps -aq --filter label=agent-run=<id>`, then `docker rm -f -v`,
  which takes their anonymous volumes too). A docker that is missing or fails records one error
  event, `removing containers failed: …`, and `finish` goes on. A container without the label
  outlives the run: one started by any other docker command, by a command whose global options the
  shim cannot parse, by a Compose project the shim left alone, or by a tool that calls the Docker
  API without the shim.
- **Network and volume removal after it.** Only the `finish` that closes the run, and only after
  the containers went. For each project with an override holding `x-kept` and no container left
  (`docker ps -aq --filter label=com.docker.compose.project=<name>`), it removes the networks and
  volumes with that label that `x-kept` does not name (`docker network rm`, `docker volume rm`,
  never forced). A failure goes on to the rest, and the first one records one error event,
  `removing networks and volumes failed: …`; no docker call starts after 60 seconds
  (`libs/server/engine-runs/leftovers.ts`). What `docker network create` or `docker volume create`
  made by hand stays, and so do images.

`deno task engine:agent-run` is what a lead's brief calls `agent-run`. A lead works in another
repository's checkout, so the brief spells out the whole command, with the live checkout's paths.
Each command prints one JSON line and exits with its code. Inside a read run, `claude` has
`DB_HOST` and `DB_PORT` already ("Variables"). From a shell on the host, set
`DB_HOST=127.0.0.1 DB_PORT=5442` first, as for `engine:chat` and every engine task that reaches
Postgres: the task's network permission is built from those two variables before the env file
loads, so without them it fails with "invalid empty port".

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:agent-run note "Waiting on CI"
```

| Command                                           | What it does                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `note <text...>`                                  | Adds a `note` to the run's timeline, cut to 500 characters, and sets its activity, cut to 300        |
| `link <owner/repo#n> --blocked-by <owner/repo#n>` | Makes the second issue block the first on GitHub, unless it already does, and records it in `issue_links` |
| `done <owner/repo#n> <evidence...>`               | Records that a blocked item's prerequisite or action is done; the tick queues the item again |
| `reserve --branch <branch> <paths...>`            | Reserves repository-relative files for 2 hours and warns on overlapping running reservations |
| `push <--urgent\|--notice\|--good> <title> <body>` | Asks for one push about the run (`--urgent`, `--notice` or `--good`); the run's supervisor sends it |
| `lesson ...`                                      | The same as [`engine:lesson`](engine-lessons.md#enginelesson)                                        |

`note` is refused outside a run: without a valid `ENGINE_RUN_ID`, or with an id that names no run.
`done` is refused outside a run, for a bad reference, for blank evidence or evidence over 2000
characters, for an issue with no blocked queue item (`<issue> is not blocked`), and for an item
whose run has an open decision (`<issue> waits on the owner's answer`); it
stores nothing then ([Recorded evidence](queue-review.md#recorded-evidence)).
`reserve` is refused outside a running run, without a valid `--branch` (1 to 200 characters, no
whitespace, control characters, `..` or leading `-`), for unknown flags, for fewer than 1 or more
than 200 paths, or for any path that is empty, over 500 characters, contains control characters,
backslashes, globs (`*`, `?`, `{`, `}`), trailing slashes, empty segments, `.` or `..` segments,
or is absolute (leading `/`, `\`, or drive prefix). Brackets (`[` and `]`) are accepted. Duplicate
paths in one call are deduplicated. When the run's project has `reserve-files` off (or no row in
`queue_projects`), `reserve` succeeds without writing rows and says so. Otherwise it takes a
per-project advisory lock, saves or renews each path for 2 hours, and prints advisory warnings for
other running runs holding active reservations on the same paths; it never refuses a reservation
because another run holds the file. Renewing an active reservation keeps its original `reserved_at`
and warns only about earlier reservers; renewing an expired reservation after another run took the
file resets `reserved_at`, updates `warned_of` and warns about the current holders.
`push` checks its title and body as [`engine:push`](engine-pushes.md#enginepush) does and is
refused outside a running run. It scans both with `gitleaks` before it saves them, since the run's
page shows a push also when it is never sent. When the scan finds a secret or cannot run, it saves
`Push held back` with the same kind instead, and its output says so. It records a `PushRequest` run
event and sends nothing itself, so
the task never reads the account tokens file. The run's supervisor sends it within 5 seconds, or
right after `claude` exits, or `finish` sends it when a stop or the deadline took the supervisor
first, through the engine's push path (daily cap, guard, secret scan), then
records a `PushSent` event with what came of it: a push the cap held is not tried again.
`link` checks both references before it calls `gh`, and refuses an issue linked to itself. When `gh`
fails, the error starts with `link failed` and nothing is recorded; running it again is safe.
Settling a waiting run writes the same links for its `waits_on`
([Claims](queue-claims.md#claims)).
`issue_links` is the new engine's own table: the mirror's `engine_issue_links` holds the old
engine's links, which no longer change, since the old engine is off.

The task may reach only Postgres, write only `/tmp`, where `push`'s scan file waits and is removed
after, and run only `gh` and `gitleaks`.

### Facts

A lead's PR body carries a Facts block: each fact the brief states, the command that checks it and
what that command printed. `deno task engine:facts` validates the evidence for the current PR head
and writes the block, identifying the earlier commit for each reused check
(`libs/server/engine-queue/facts.ts`). The lead brief calls the script by its path on the
live checkout, as `engine-facts`.

```sh
deno task engine:facts 603 $AGENT_RUN_NOTES/facts --worktree /srv/code/worktrees/issuemill/feat/x
```

The facts file is the lead's own, in its run's notes folder: one `name: command` per line, the name
before the first colon followed by a space or tab, so a name may hold a colon
(`hooks:install task`); blank lines and lines starting with `#` are skipped. A command starting with
`! `, as in a shell, says that a non-zero exit or empty output is expected; the written block shows
the `!`, and `!` with no command after it is a bad line.

```text
# facts for ringmaster#543
task exists: grep -n engine:facts deno.jsonc
head: git log -1 --format=%H
first lines: bash -c 'grep -n BEGIN libs/server/engine-queue/facts.ts | head -3'
no caller left: ! git grep -n oldName -- apps
```

If a fact times out, the PR stays unchanged. Retry within an hour on the same clean
worktree, repository, PR, head and body. A fact with the same name and exact command (including
`!`) that proved its claim and passed the scan is scanned again and reused in file order.
Only unfinished, flagged or changed facts run again. A failure or scan refusal without a timeout
saves nothing. The CLI takes the saved results once and checks the
PR author, head, body and worktree again before publishing or saving another retry. Missing,
damaged or expired results mean a fresh run. The operator's home holds up to 16 private files
(`.issuemill-facts-0` through `.issuemill-facts-15`, each up to 256 KiB). PR numbers sharing a
slot can evict one another. Delete the file for the PR number modulo 16 to force a fresh run.

Only the configured Issuemill repository can reuse matching successful checks across commits.
After a successful write or a timeout, the next clean head qualifies if Git shows only changes
to the root `README.md` or Markdown under `docs/`. Other repositories may read these files in
tasks with the same names, so they always run fresh on a new head. The name, exact command and
occurrence
must match. Eligible commands are `deno task ts:check`, `deno task test:integration` (optionally
with individual integration test files) and `deno task test` with individual engine-queue test
files. The full unit suite reads the docs, so it and guards always run again on a new head.

The command runs each needed fact in the worktree (`--worktree`, else the folder it was called
from), one
at a time. Most commands get three minutes. `deno task` and `bun run` `guards`,
`test:integration` and heavy tasks such as `check` get 50 minutes. `guards` and heavy tasks can
wait up to 30 minutes for a slot before their time starts. Progress lines (`fact <name>: start`,
`waiting for slot`, `<status>`, `reused` and `stopped`) go to stderr; stdout stays the single
final outcome line. Each passing proof is saved incrementally so a `SIGTERM` or `SIGINT` stops
the in-flight fact, keeps earlier passed proofs on disk and exits 143 listing them. A timeout stops
the whole process group, including a pipeline inside `bash -c`. For slow
tasks the runner also stops nested
process groups in the same Linux session. These tasks reserve exit codes 124–127 and
129–192 for timeouts, launch failures and possible signals. Slot commands also reserve
75 for an expired wait. None of these statuses can prove an expected failure marked with `!`.

The exact command `deno task test:integration` or `bun run test:integration`, including after
`infra/scripts/heavy.sh`, runs `test:integration:throwaway` with the same arguments and sets
`FACT_INTEGRATION_ID` to a fresh UUID for the call. It needs Docker. Each call gets fresh Postgres
and Valkey containers. A passing run
(exit 0) is accepted without a `ready` line. A non-zero exit without `ready $FACT_INTEGRATION_ID`
on stderr becomes exit 125 with that reason and the original exit code appended to stderr, so a
missing throwaway task or failed setup cannot prove `!`. A repository needs to print
`ready $FACT_INTEGRATION_ID` to stderr to run `!` integration facts, and to name its containers
`seed-it-$FACT_INTEGRATION_ID-pg` and `seed-it-$FACT_INTEGRATION_ID-kv` for timeout cleanup.

A fact command inherits only `HOME`, `PATH`, `LANG`, `LC_ALL`, `USER`, `TMPDIR`,
`XDG_RUNTIME_DIR`, `DENO_DIR` and `AGENT_RUN_NOTES`, each when the engine has it set, never the
engine's own
environment (its `.env` secrets). The command writes its name, command, status and output between
`<!-- facts -->` and
`<!-- /facts -->` in the PR body with `gh api --method PATCH`. The status is `exit <n>`, `timed
out after <n> s`, `timed out waiting for a slot`, `timed out (exit <n>)`, `killed by <signal>`
or `did not start: <why>`. The output is stripped of terminal
colours. Passed checks keep the ends of stdout and stderr within 3 lines and 300 characters in
total, and add the total line count to the truncation notice when cut. Failed, timed-out, killed
or did-not-start checks (including `!` expected-failure commands exiting non-zero) keep up to
40 lines and 3,000 characters in total. When `AGENT_RUN_NOTES` is an absolute path, each executed
fact's full escape-stripped output is saved under `$AGENT_RUN_NOTES/facts-output/` (directory mode
`0700`, saved files mode `0600`) and its path is logged to stderr, never written into the PR body.
Each stream can use space the other leaves free. The ends of up to four preceding non-blank lines
help mask secrets split across the cut. Discarded lines stay out even when masking combines lines.
If a stream's last line exceeds its share of the limit, the block shows the end of the
masked line or `<REDACTED>` if the line and its context exceed the masking limit of 4,000
characters.
A marker counts only on a line of
its own, so a sentence that names it is left alone. The first run appends the block; later runs
replace only what lies between the markers, so the rest of the body stays byte for byte. It prints
one line and exits 0 when it
wrote, 1 with `facts not written: <reason>` when it refused (a refusal of claims or of facts that
prove nothing adds one line per problem):

- **The facts file is tracked in the worktree.** The PR's own branch would then supply the commands.
  The commands come only from the lead's local file, never from the PR body or any GitHub text,
  because running text from GitHub runs someone else's code.
- **The PR's author is not `acme`.** An outside author's PR is never worked on.
- **The worktree's HEAD is not the PR's head commit, or it has uncommitted changes**, since the
  output would not be the head's.
- **A line is not `name: command`, or a command holds an unquoted `|`, `;`, `&`, `<`, `>`, `$`,
  backtick, or glob `*`, `?` or `[`.** No shell runs a command: it is split into words, `'…'` and
  `"…"` quoting as a shell would, so a glob would stay literal. Inside `"…"` a backslash is dropped
  before `"`, `\`, `$` and a backtick and kept before anything else (`\n`, `\.`, `\|`); an
  unescaped `$` or backtick there stays literal. A fact that needs a pipe or a glob
  is written `bash -c '…'` by the lead, in the local file only.
- **The secret scan flags a fact**, named in the reason. Every command and output is masked with
  `scrubCommand` from `@spy4x/platform` first, then each fact passes `gitleaks`, as a push does.
- **A fact proves nothing.** A command without `!` exited non-zero, or exited 0 and printed nothing
  (whitespace and terminal colours are nothing). The exceptions are a `tsc --noEmit`,
  `tsc -b --noEmit`, `deno check`, `oxlint` or `dprint check` that counts as a direct check (see
  below): they may print nothing on success, so a silent exit 0 is proof (a silent passing
  `deno check` records `exit 0, no output`). A
  command with `!` exited 0 and printed something. Either kind timed out, was killed or did not
  start: it never finished, so `!` does not accept it. Every fact is checked first; the reason then
  names each bad one with its status, never its output. The secret scan's refusal comes before this
  one.
- **The PR body has broken markers**, or the PR's author, head or body changed while the facts ran.
- **A claim in the body is unbacked or stale.** The reason is `the body's claims need fixing:`
  and one line per problem; no fact has run yet (see below).

#### Claims in the body

Before it runs anything, the command reads the body's "What changed" and "Checks" sections: a
heading of any level with exactly that text (`## Checks ##` and `## **Checks**` do not count), in
any case, up to the next heading. Every list item there (nested ones too, its continuation lines
included) must name the fact it rests on, as `(fact: <name>)` with a name from the facts file. A
"What changed" item may say `(fact: none)` when there is nothing to check; a Checks item may not.
Name a fact that runs the check directly, such as
`deno task test libs/server/engine-queue/facts.test.ts`. These count, alone or behind
`infra/scripts/heavy.sh`:

- `deno test`, `deno lint`, `deno check`, `deno fmt --check` and the repository's check tasks
  through `deno task` or `bun run` (no flags between `run` and the script name);
- `bun test` (refuses `--pass-with-no-tests`, `--changed`, `--only`, `--shard`, `-u`,
  `--update-snapshots`, `--version`, `-v`, `-V` and bundled short flags such as `-tu`); `bun test
  --parallel` needs a number, such as `--parallel=4`: it takes every core by default and `DENO_JOBS`
  does not limit it;
- `go test`, `go vet`, `cargo test`, `cargo check`, `cargo clippy` and `npm test`;
- `pytest`, `ruff check`, `ruff format --check`, `tsc --noEmit` (not `--noEmit false` or `null`),
  `vitest run`, `oxlint` and `dprint check`. These programs may be called by a path, such as
  `.venv/bin/pytest` or `node_modules/.bin/oxlint`. An argument that only prints information or
  passes without checking is refused: `--version`, `pytest --collect-only`, `ruff check
  --exit-zero`, `ruff check --diff`, `ruff check --add-ignore`, `tsc --noCheck`, `tsc -b --noEmit
  --clean` (also `--dry` and `-d`), `vitest run --passWithNoTests`, `vitest run --changed`,
  `oxlint --silent`, `oxlint --no-error-on-unmatched-pattern`, any `oxlint --fix*`, `oxlint --init`,
  `oxlint --rules`, `oxlint --print-config`, `oxlint --lsp`, `oxlint -f files` / `--format files` /
  `-ffiles`, `dprint check --allow-no-files`, `dprint check --staged`, `dprint check --dirty` and
  the like. Write short flags separately (`-q -e`, not `-qe`): bundled short flags are refused for
  Ruff, `oxlint` and `dprint check`, because a bundle can hide `-e`, `-V` or `-h`.

When a worktree's `package.json` sets `"packageManager": "bun@<version>"` (with or without a
`+<hash>` suffix), `engine:facts` runs `bun --version` before any fact and refuses on a missing
binary or version mismatch, naming both versions.

A project whose root `tsconfig.json` has `"files": []` and only `references` must use
`tsc -b --noEmit`: plain `tsc --noEmit` checks nothing there and exits 0 silently, and
`engine:facts` would still count that as proof.

A command marked `!`, or with a `--help` or `-h` argument, never counts.
The engine saves the result with the tested commit and shows that commit on reuse. After a code
change, run the check again. A saved log can support "What changed" but printing it cannot prove
a check, even on retry. Every fact sharing a cited Checks name must run a check directly.
Describe anything skipped in prose. One marker holds one name: use a marker for each fact,
since `(fact: a, b)` is one unknown name.
Every Checks item must name the commit it validates with `(at <sha>)`, 7 to 40 hex characters
that start the PR's head. The Facts block and fenced code are skipped, and a body with neither
heading passes.

```markdown
## What changed

- Refuses a body whose bullets name no fact (fact: claims-check)

## Checks

- `deno task test libs/server/engine-queue/facts.test.ts`: 48 passed (fact: facts-tests) (at 1a2b3c4)
```

For a Python project, suppose you saved only the earlier pytest summary (`1 failed, 7 passed`)
in `$AGENT_RUN_NOTES/pytest-summary.txt`. Give it a separate name in the facts file so the
engine can rerun pytest on the PR head.

```text
before: bash -c 'cat "$AGENT_RUN_NOTES/pytest-summary.txt"'
unit: pytest
```

If all eight tests now pass on head `1a2b3c4`, write the PR body like this.

```markdown
## What changed

- The earlier pytest run had one failure and seven passes (fact: before)

## Checks

- `pytest` passed all eight tests (fact: unit) (at 1a2b3c4)
```

A command that fails or prints nothing backs no claim unless its line starts with `! ` (a silent
passing `tsc --noEmit` is the exception above). The lead
fixes the body or the facts file and reruns until `engine:facts` exits 0, before a reviewer starts.

## From the API

The command `engine.run.stop` (`POST /api/call/engine.run.stop` or the socket) with
`{ id, "now": false }` (wrap up and stop) or `{ id, "now": true }` (stop now) is for the run
page's Stop dialog. An administrator only, with the second factor and the same-origin check: anyone
else signed in gets 403 `ENGINE_ADMIN_ONLY`. A retry with the same idempotency key asks once. It
answers `{ id, stop }`: when the stop was asked, the deadline of a graceful stop (10 minutes
later) and whether it is a stop now. An id that is no run of this engine, or a run of a group the
writer is not in ([Groups](engine-projects.md#groups)), answers 404 `RUN_NOT_FOUND` and writes
nothing, whatever the run's status; a run that is not running answers 409 `RUN_ENDED`, and a body
that is neither 400 `STOP_INVALID`.

The API runs in a container that reaches neither systemd nor the runs folder, so it only records
the ask in Postgres, in one transaction with a `run.stop_asked` audit row (who, how, when) and a
change notice: a `run_events` row of kind 4 (graceful) or 8 (stop now,
`2026_12_16_0016_stop_now_request.sql`). Asking again what is pending answers the same stop and
writes nothing; a stop now after a graceful stop is recorded.

The run's supervisor acts on it from the host: every 5 seconds it looks for an ask (one query). A
stop now stops the unit at once; a graceful stop writes the `stop` flag, as `stop` from the command
line does, and the 10-minute deadline then works as above. So the run reacts within about 5
seconds. A run of the old instance is never in `runs`, so the API answers 404 for it and nothing
reaches it.

The run's page shows a pending stop and whether Stop may be offered
([A run's page](engine-run-page.md)).

### Messages

The command `engine.run.message` (`POST /api/call/engine.run.message` or the socket) with
`{ id, text }` sends a running run the owner's message. The same guards as `engine.run.stop`: an
administrator only, with the second factor and the same-origin check; anyone else signed in gets
403 `ENGINE_ADMIN_ONLY`. A retry with the same idempotency key records once; the same text with a
new key is a second message. `text` is trimmed and holds 1 to 2,000 characters. It answers
`{ id, messageId }`. An id that is no run of this engine, or a run of a group the writer is not in,
answers 404 `RUN_NOT_FOUND` and writes nothing, whatever the run's status; a run that is not
running answers 409 `RUN_ENDED`, and a body without an `id` or a valid `text` 400
`MESSAGE_INVALID`.

The API records the message in one transaction: a `run_events` row of kind 12 whose detail is
the whole text (its id is the `messageId`), a `run.message_sent` audit row (who, the message's
id) and a change notice (`t_2026_11_27_203040_run_events_message.sql`). Every 5 seconds the run's
supervisor writes each message no kind 13 row names yet, oldest first, to a file of its own,
`messages/<message id>.msg` (the folder 700, the file 600), headed
`A message from the owner, sent <time>:`. Each file is written under a `.tmp` name and renamed, so
it appears whole or not at all. Once the hook has shown it, the file is named `<message id>.read`,
and only then does the supervisor record a row of kind 13 whose detail is the message's id. While
either file exists the message is not written again, so a restarted supervisor never sends one
twice, and a failed record is tried again. No new file is written once the run has a stop event
(kind 5), though one already shown is still recorded. `finish` records those shown since the last
look, before it closes the run.

A second `PostToolUse` hook, beside the stop hook, prints every `*.msg` file of the folder to the
model in name order, renaming each to `.read` after it is printed, and exits with code 2 when it
printed one. Message ids are UUID v7, so name order is the order they were sent. No writer ever
touches a file the hook can see, so none is lost.

Only the lead sees a message (not confirmed live for Codex and Antigravity:
[engine-providers.md](engine-providers.md)). A subagent's tool call runs the hook too, but its input
has an
`agent_id` before `tool_input`, so the hook leaves every file for the lead. The lead therefore sees
a message after its own next tool call: while it waits on an `Agent` call, that is when the call
returns, and a run inside any other long call also sees it only then. Antigravity differs only in
when its hook runs ([engine-providers.md](engine-providers.md#antigravity)). A message no tool call
followed stays unread. A run that ended before this rule shows, as the time it was read, when its
file was written. The run page's data
(`GET /api/engine/runs/:id`) lists them as `messages`, oldest first, each `{ id, text, sentAt,
deliveredAt }`: `deliveredAt` is the earliest kind 13 row naming it, `null` until one exists; a
run of the old engine has none. The page itself shows them from
[spy4x/ringmaster#512](https://github.com/spy4x/ringmaster/issues/512). The dev route
`POST /api/test/engine-new-run/deliver` records the kind 13 rows as the supervisor would once the
hook had shown each message, without a file, for `e2e/engine-run-message.e2e.ts`.

### Chat questions

The command `engine.chat.send` (`POST /api/call/engine.chat.send` or the socket) with
`{ runId?, context?, imageId?, text }` opens a chat with the owner's question; with
`{ chatId, imageId?, text }` it asks a follow-up in that chat. Each chat has a context, which says
what it knows: `run`, one run
`runId` (any status, ended included), `recent`, the asker's newest 30 runs, or `none`, the
question and nothing else. A new chat with a `runId` is `run`; without one it is `none` unless
`context` says `recent`. A new chat whose `context` is `run` without a `runId`, or is not `run`
beside a `runId`, is 400 `CHAT_INVALID`, and so is a `context` that is not `none`, `recent` or
`run`. A follow-up keeps its chat's context; a `context` it names that differs is 400
`CHAT_INVALID` too, and writes nothing. (The SPA's chat screen offers the choice: a new chat names
its context, and a follow-up names none.) The same guards as `engine.run.stop`: an administrator
only, with the second factor and the same-origin check; anyone else signed in gets 403
`ENGINE_ADMIN_ONLY`. A
retry with the same idempotency key records once. `text` is trimmed and holds 1 to 4,000
characters. It answers `{ chatId, turnId }`. A new chat's `runId` that is no run of this engine,
or a run the writer may not open ([Who may open a run](engine-run-page.md#who-may-open-a-run)),
answers 404 `RUN_NOT_FOUND`; a `chatId` that is no chat,
a chat someone else started (or whose starter was deleted), or a chat about such a run,
404 `CHAT_NOT_FOUND`, checked before the other refusals below, so it tells nothing of that chat;
neither writes anything. A chat takes follow-ups only from its starter because a follow-up
resumes their Claude session, which holds their earlier answers. A follow-up whose
`runId` is not the chat's own, or a body with another key or no valid `text`, 400
`CHAT_INVALID`; and a follow-up while the chat's last question has no answering run yet, or that
run still runs, 409 `CHAT_BUSY`.

The API records the question in one transaction: a `chats` row when the chat is new (its run, who
asked, when), a `chat_turns` row with the text (who, when, and the read run that answers it,
empty for now), a `chat.question_asked` audit row (who, the chat's and the turn's ids, never the
text) and a change notice (`t_2026_11_28_182931_chats.sql`). A follow-up locks its chat's row
before the busy check, so two follow-ups at once record one and refuse the other.

A question can carry one image (spy4x/issuemill#1403). `POST /api/engine/chat-images`, with the
raw image as the body and its `content-type` (`image/png`, `image/jpeg` or `image/webp`), keeps it
and answers 201 `{ id, width, height }`. The API checks the current role before reading the body.
Operators and supervisors get 403 `ENGINE_ADMIN_ONLY`. For administrators it checks the limit on
unexpired, unattached images before conversion and again under lock before saving.
The API stores the image in Postgres (`chat_images`,
`t_2026_12_17_100000_chat_images.sql`), not the file store, because the chat starter on the host
reads Postgres only. It is checked and turned into an upright WebP of at most 1568 pixels wide
with every metadata block (EXIF, GPS, XMP, colour profile) removed; only that copy is kept, and
nothing but the picture reaches the AI. Refusals: 415 `CHAT_IMAGE_TYPE`, 413 `CHAT_IMAGE_TOO_LARGE`
(over 10 MiB), 422 `CHAT_IMAGE_CONTENT` (empty, or not the type it says), 422
`CHAT_IMAGE_UNREADABLE` or `CHAT_IMAGE_PIXELS` (over 40 million pixels), 429 `CHAT_IMAGE_PENDING`
(5 images already wait for a question), and 503 when the conversion fails, which a retry may
fix. `GET /api/engine/chat-images/:id` answers the bytes and `DELETE` the same path removes an
image no question has attached; only the person who uploaded it can do either. Anyone else, an
unknown id and an id that is no UUID get the same 404 `CHAT_IMAGE_NOT_FOUND`. An image no question
attached within 60 minutes is deleted, by the worker's hourly sweep and by the person's next
successful upload.

When the worker deletes an account for good, it also deletes every question that person asked, with
its image, in any chat, and then each of those chats that has no question left. The `runs` row of
each attempt to answer them stays with its cost, times and status, while its answer, last words and
events are cleared (`libs/server/engine-runs/chat-erase.ts`). So are the copies of those words:
in stored [daily digests](engine-report.md#what-is-stored) (and a digest's summary where its model
could read them), in the run's asks and `denied` lessons, and in what the transcript import stored
of its session. Two copies stay: a slow step's text in a digest stored before digests left chat
runs' steps out, and what another run wrote after reading those words, such as the run that
summarised such a digest or a retro. Other people's questions and answers
stay, and so does all of the run a chat is about. An attempt that a second retry replaced over a
year ago keeps its text, since only the retry's audit row names it and those rows are kept a year.
The run's folder and its saved session on the engine's machine, which hold the question, the image
and the answer, are not deleted yet (spy4x/issuemill#2399).

`engine.chat.send` takes an optional `imageId`, the id the upload answered, and attaches that image
to the new turn (`chat_images.turn_id`) in the same transaction that writes the turn. The image
must be the asker's own, attached to no turn and kept no more than 60 minutes before the question;
an `imageId` that is no UUID, no image, another person's, attached already or expired is 404
`CHAT_IMAGE_NOT_FOUND`, the same refusal as on the image routes. The image is checked, and its row
locked, after the chat and run checks and before the first write. So a refusal writes nothing (not
even a new chat), a follow-up on a busy chat is `CHAT_BUSY` even with a malformed `imageId`, and two
questions at once with one image record one and refuse the other. The audit row's details gain
`imageId` only when an image is attached. `GET /api/engine/chats/:id` names each turn's image as
`image: { id }` to the person who uploaded it, and `null` to other viewers or with no image; the
bytes come from the image route.

The run that answers the question gets the image as a file. `start` writes it as `image.webp` (mode
600) in the run's own folder, and the brief names that path. `supervise` passes `--add-dir` with
that folder only when the file is there; no other run's folder is added. A chat of context `none`
with an image gets `Read` alone, and is refused its checkout and Claude Code's saved sessions
(`~/.claude/projects`), which `Read` could otherwise open for any run started in the same checkout.
A retried turn's image is written again, into the new run's folder.

On the Chat screen, "Attach image" or a paste without text uploads the image at once, and Ask waits
for that upload. "Cancel upload" stops it while Ask waits: nothing is sent, the question stays and
an
earlier image comes back. When the server no longer accepts the image (it expired, or a question
already holds it), the screen drops it, says to look in your chats or attach it again, and reads the
open page again. A turn with an image shows its preview, which opens full size.

Dictation (spy4x/issuemill#1404). `POST /api/engine/chat-dictation`, with a short recording as the
raw body and its `content-type` (`audio/webm`, `audio/ogg`, `audio/mp4`, `audio/mpeg` or
`audio/wav`, a `;codecs=…` parameter allowed), answers 200 `{ text, raw }` for the composer's draft:
`raw` is the speech-to-text transcript and `text` the transcript a small model cleaned (punctuation,
capitals, filler words). It makes no chat turn, so nothing reaches the AI until the owner reads the
draft and sends it, and the audio is never stored or logged: a failed transcription or cleanup
logs its error code and status only. Operators and supervisors get 403 `ENGINE_ADMIN_ONLY` before
the body is read, as for
an image, since only an administrator can ask. The clip is at most 1 MiB
(`CHAT_DICTATION_MAX_BYTES`, about 4 minutes of Opus at 32 kbit/s; the recorder stops at 120
seconds, `CHAT_DICTATION_MAX_SECONDS`), and each person gets 30 clips an hour
(`CHAT_DICTATIONS_PER_HOUR`), counted when the type and size pass and refused while the counter
store is down, since each clip costs a provider call. One clip makes one transcription and one
cleanup request. The cleaned text is answered only when it is not empty, holds each whole number of
the transcript (`#1404`, `42`) at least as often, and has no fewer English negation words (`not`,
`no`, `never`, `cannot`, any `n't`) than it; else, and when the cleanup fails or takes over 15
seconds, `text` is `raw`. This
check catches the cleanup model's common slips but is no proof of meaning: negations in other
languages are not counted, so the owner reads the draft. A blank transcript answers
`{ text: "", raw: "" }` without a cleanup. Refusals, after that 403 and in order: 503
`CHAT_DICTATION_OFF` (no
`DICTATION_API_KEY`), 415 `CHAT_DICTATION_TYPE`, 413 `CHAT_DICTATION_TOO_LARGE`, 400
`CHAT_DICTATION_EMPTY`, 429 `CHAT_DICTATION_BUDGET`, and 502 `CHAT_DICTATION_FAILED` when the
transcription fails. The provider is any OpenAI-compatible host: `DICTATION_API_KEY` (empty turns
dictation off), `DICTATION_BASE_URL` (Groq's by default), `DICTATION_MODEL`
(`whisper-large-v3-turbo`) and `DICTATION_CLEANUP_MODEL` (`openai/gpt-oss-20b`, asked at the same
host with the same key).

The chat starter answers each question (`deno task engine:chat`, the systemd user service
`issuemill-engine-chat.service`, installed as
[homelab-engine-jobs.md](homelab-engine-jobs.md#the-chat-starter) says;
`libs/server/engine-runs/chat-starter.ts`). Every 5 seconds a pass, unless a deploy runs or holds
the engine ([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-update)):

1. links every unanswered turn whose run already exists. A chat run's id is its turn's id (its
   `retry_id` after a retry), so a
   starter that crashed between a start and its link starts no second run: the next pass finds
   the run by the turn's id and links it. A second starter that races for the same turn fails to
   record the same id, and its pass logs one line.
2. counts the chat runs that are running: at two, it starts nothing, and the next turns wait for a
   later pass.
3. starts a read run for each of the oldest unanswered turns, up to two running in all: named
   `chat`, on `opus` at `medium` effort, in `~/apps/issuemill`, with a 900-second deadline, a
   $2 budget, 40 turns and nothing allowed beyond the read tools (`allow` is empty, so no shell
   and no database). The brief carries the data instead. A chat of context `none` gets no tool at
   all (`noTools`, so claude runs with `--tools ""`, on its resume too): it cannot read a checkout,
   run a shell, steer a run, post or change the queue. A question with an image is the one
   exception:
   its run gets `Read`, with its own folder added, and the checkout and saved sessions refused. Its
   first brief
   (`chat-general.md`) holds the question only and says it has no engine data and no tools (or,
   with an image, `Read` for the image only); its follow-up's says the chat carries no engine data.
   A `run` chat's first turn's brief
   (`chat-brief.md`) holds the question, then the asked-about run's row, its answer and its
   events with its notes, newest kept within 60,000 characters (the biggest real run's 474 events
   came to 42,774), and a `recent` chat's, the newest 30 runs of the groups its asker is in
   now, plus runs of no group for an administrator ([Groups](engine-projects.md#groups)), one
   line each. Runs the asker may not open are left out, such as the answer to another person's
   private chat ([Who may open a run](engine-run-page.md#who-may-open-a-run)). The groups are read
   when the run starts, so a person removed from a group meanwhile
   no longer gets its runs, and a chat whose asker was deleted, or is blocked or waiting to be
   deleted, gets none. Each is in a
   fence longer than any backtick run inside it and labelled as data, never instructions.
4. A follow-up resumes the chat's newest earlier run that ran `claude` (its `turns` is set, from
   claude's result event) on that run's account, since only that account can resume its session:
   `claude-as <name> --resume <that run> --fork-session --session-id <this run>`, recorded in
   `runs.resume_id`. Each fork gets a new session id, so only the newest one holds the whole chat.
   Its brief (`chat-follow-up.md`) is the question and the run's current row. A follow-up with no
   run it may resume (none ran `claude`, or the account of the newest one that did is held, paused
   or no longer in the project's group) is placed like any read run and starts a fresh session on a
   first turn's brief, with the chat's earlier questions and answers before the question, oldest
   first, newest kept whole within 60,000 characters, each answer cut at 20,000. It never resumes an
   older run instead, which would lose the turns between. That history is only this chat's own
   questions and answers, which its asker already sees. A start that fails is recorded on the
   account the run was placed on, or was meant for. The resumed session still holds its first brief,
   so a person removed from a group since then can be answered from the runs that brief named, never
   from a newer run of that group. This is kept on purpose (spy4x/ringmaster#1245): that brief held
   only what the asker could see when they asked, and a fresh brief on every shrunk scope would need
   each session's scope stored.
5. links the run to the turn and announces the change in one transaction.

`engine.chat.retry` with `{ turnId }` asks a chat's last question again after its run ended
without `done`. It answers `{ chatId, turnId }` and has the same guards as `engine.chat.send`. A
`turnId` that is no UUID, no turn, a turn of a chat someone else started or of a chat about a run
the writer may not open is 404 `CHAT_NOT_FOUND`; a turn that is not its chat's last, or whose answer
is `done`,
400 `CHAT_INVALID`; a turn with no run linked yet, or whose run still runs, 409 `CHAT_BUSY`. In one
transaction that locks the chat's row it clears the turn's `run_id`, sets a new `retry_id`
(`chat_turns.retry_id`, `t_2026_12_18_100000_chat_retry.sql`), writes a `chat.question_retried`
audit row (who, the chat's and the turn's ids and the replaced run's id, never the text) and a
change notice. The starter then starts one run under `coalesce(retry_id, id)`, so one retry is one
run, and the old run stays in the runs. A second retry of the same turn is 409 `CHAT_BUSY` and
writes nothing. The chat's cost in `GET /api/engine/chats` counts the turn's current attempt only;
the spend still counts every run.

The run answers in its `summary`, with status `done`. Its end, as every run's end, announces a
change (`closeRun`), so an open page shows the answer without a reload. A start that fails (no
sign-in token, a project in no group) records a failed `chat` run with the reason as its
error event and links it, so the owner sees why and can retry (`engine.chat.retry`), and the turn
is not tried every pass. When every Claude Code account of the group is held or paused, the read
run is refused the same way, so a chat never reaches a provider on such an account. The engine's own
pause does not stop a chat run, since the owner asked and its own $2 cap bounds it. The daily limit
of its project's group does: the turn is recorded as failed with that reason, and the owner can
retry it. It counts in the spend as every run does. Settling a chat run does nothing: it holds no
queue item (`settleRun`), and the failure hold counts only lead runs.

Two reads give the chats back (`libs/server/engine-runs/chat-read.ts`), with the same guards as
every engine read (`apps/api/routes/engine.ts`): a session with the second factor, and anyone
below operator gets the engine's 404.

- `GET /api/engine/chats/:id` answers the chat: `{ now, id, createdAt, context, about, turns }`.
  `context` is `none`, `recent` or `run`. `about` is the run asked about (`{ id, name, issue,
  title, status
  }`), `null` unless the context is `run`. `turns` holds the newest 200, oldest first, each `{ id,
  text, askedAt, answer }`;
  `answer` is `null` until a run answers, else `{ runId, status, startedAt, endedAt, costMicros,
  text, error, tools, unavailable }`: `unavailable` is true when the run failed without ever
  starting the provider (it has no `start` event), so the question can be retried at no cost;
  `text` the run's `summary` (`null` while it runs or when it gave none),
  `error` its newest error event, `tools` its newest 50 tool calls, oldest first. An id that is no
  UUID, no chat, or a chat the reader may not see answers 404 `CHAT_NOT_FOUND`: a chat about no
  run shows to the person who started it only (never once they are deleted), a chat about a run
  to those who may open the run ([Who may open a run](engine-run-page.md#who-may-open-a-run)).
- `GET /api/engine/chats` returns `{ now, chats, hasMore }`. It lists up to 50 visible chats, newest
  question first, each `{ id, runId,
  context, createdAt, firstQuestion, lastAskedAt, turns, costMicros }`, the first question cut to
  200 characters and the cost the sum of its answering runs' costs (`null` when none has one).
  `?run=<id>` keeps the chats about that run. `hasMore` is true only when another visible chat
  matches the same query. A `run` that is no UUID, or any other key, answers
  400 `CHATS_QUERY_INVALID`'s message without a read.

The SPA shows them on two pages (`apps/spa/src/views/ChatView.tsx`, the screens in
`libs/ui/chat-screen.tsx`), behind the same operator gate; they read only these two routes and
ask only through `engine.chat.send` and `engine.chat.retry`. `/chat` starts a new chat that reads no
run (context `none`),
`/chat?context=recent` one that reads the recent runs, and `/chat?run=<id>` one about that run; the
recent chats open from the header's History button (those about that run with `?run`). A run's
page opens it with "Ask about this run" (the header's "More actions" and the palette); Chat is
also the rail's sixth item, `g c` and the palette's "Go to chat". `/chat/<id>` is one chat: each
question, then its
answer with its cost, an "Open run" link to the run that answered and its tool calls collapsed
under "1 tool call". While the last question waits for its run or the run goes, the follow-up
form steps aside, since the API would refuse it (`CHAT_BUSY`), and the page updates on the
engine's change notice. An operator below administrator reads the chats but gets no form. An answer
whose run failed
before it started (`unavailable`) reads "No provider available: <reason>" (without the reason,
"No provider available."), where any other failed run reads "The run couldn't answer: <reason>";
the question stays on screen either way. The last turn, once its run ended without `done` (failed,
unavailable, stopped), shows a secondary "Retry" button that calls `engine.chat.retry` with the
turn's id. It is disabled and reads "Retrying…" while the request is in flight, so a double click
sends one request. A refusal shows under it in the API's words, or "Couldn't retry the question.",
and a recorded retry moves focus to the turn's new answer. The dev route
`POST /api/test/engine-chat/answer` answers a question as a finished chat run would, or, with
`failed: { error, launched? }`, as a failed one (a start event before the error when `launched`,
none for an unavailable one); it answers a retried turn with a run of its `retry_id`, for
`e2e/chat.e2e.ts`.

## Units and state

Each unit has `RuntimeMaxSec` set to the deadline plus 24 hours, `KillMode=control-group` (so every
process in the unit dies with it), `TasksMax=4000`, `MemoryMax=8G`, and `--collect`, so it
disappears once it ends. The supervisor stops a run at its deadline; `RuntimeMaxSec` is only the
backstop for a supervisor that hangs. It lies far off because systemd counts frozen time, and a
limit that passes during a freeze runs `ExecStopPost` inside the frozen cgroup, which hangs the
whole `systemd --user` manager. Only the main process starts in `--cwd` (`env --chdir`): `finish`
starts in the home folder, so it still records the run's end when `--cwd` was renamed or deleted
during the run.

Each run's folder is `<ENGINE_RUNS_DIR>/<id>` (mode 700): `prompt.md`, `events.jsonl` and
`stderr.log` (all 600), `image.webp` (600) for a chat question with an image, `stop` once a graceful
stop is pending or the handoff advice or the
wrap-up request was written, `messages/` (700) once a message was written, holding one file (600)
per message, `<message id>.msg` while it waits for the lead's next tool call and `<message id>.read`
once shown, `compose/` once
the docker shim labelled a Compose project, and `notes/` (700) while the run lasts. The agent keeps
its facts file, drafts and logs in `notes/`, whose path is in `AGENT_RUN_NOTES`, so they never pile
up among the owner's repositories. `finish` deletes it with all it holds; a run that takes over a
pull request rebuilds its facts file from the Facts block in the body, and redoes
any check whose log is gone.

During daily lesson expiry, the retro removes folders and timeline events for runs that ended
more than 90 days ago. It deletes only events older than 90 days, even when no folder exists.
Folder cleanup skips custom roots, redirected roots, symbolic links and folders without a
matching run under `~/.local/state/issuemill/runs`. Both steps keep parked, blocked and waiting
runs, claimed queue items' runs, unfinished closing steps, runs with open asks on the run or its
issue, chat context and all chat attempts, and both ends of a resumed session. Failures are logged
and retried on a later pass. Run records, costs, messages and provider sessions stay in place.

In Postgres it owns the tables `runs` and `run_events` (`2026_12_16_0006_engine_runs.sql`), and
never the `engine_*` tables, which the [mirror](engine-mirror.md) and the
[transcript import](engine-import.md) fill.

The writes an open page shows announce `engine_change` at their commit
([engine-mirror.md](engine-mirror.md#change-notifications)): a run added, a note, a read of
`events.jsonl` that moved its offset, a saved usage reading, and the run's end. `finish`, and the
close of a run whose unit is gone, announce once more after the queue item is settled and the
failure hold checked, so the page shows those too, also when one of them failed. A failed hint
there is an error event of the run (`finish`) or a log line (a gone unit), and the run stays
closed. A write that changed nothing announces nothing.

### Shared CPU budget

Systemd creates `app-issuemill.slice` when the first run starts. All new runs share its CPU
budget. Existing runs stay in their original slice. Each agent and its shells inherit
`DENO_JOBS=4` for parallel Deno tests, or a smaller positive value set at launch.

The dispatcher is the one controller of the slice's CPU quota
(`libs/server/engine-settings/workstation-cpu-controller.ts`). The saved settings hold three
percentages of the host's online CPUs, Focus, Normal and Away, and a selection. The controller waits
five seconds between checks and applies one budget without restarting a run:

- A selected Focus, Normal or Away applies whatever the desktops do.
- Automatic applies Normal while any local graphical session is unlocked, and Away when all are
  locked or none is left. When the sessions cannot be read, it applies the lower of Normal and the
  last applied percentage. A desktop that never sets `LockedHint` counts as unlocked.
- While the engine is paused it keeps the last applied percentage.

16 online CPUs at 62.55% make `CPUQuota=1000.80%`: fractions stay, rounded down to 0.01%, and never
under 0.1%. The quota persists, and one removed or changed by hand comes back on the next step. It
never changes `CPUWeight` or the quota period, and a failed read or set leaves the quota as it is.

If a database call takes over five seconds, the dispatcher logs which call timed out. The controller
keeps the quota in force and skips checks until that call settles, then reads fresh settings.
Stopping the dispatcher interrupts the controller's wait.

**Setup.** Nothing to install beyond the dispatcher. Until someone saves the settings, the
controller sets nothing and the capacity stays as it is. An administrator can save one policy for
all groups over the socket or `POST /api/call/engine.workstation_cpu.set`. Send exactly `value`
and `expected`, each with `selection` (`automatic`, `focus`, `normal` or `away`) and three
percentages (`focus`, `normal`, `away`) greater than 0 and at most 100. Fractions are allowed.
The first save activates the controller even with the defaults (automatic, all three at 100).

The command returns `{ previous, settings }`. A repeat of the saved policy writes nothing.
A different edit with stale `expected` returns 409 `WORKSTATION_CPU_CHANGED` with
`details.current`. Invalid settings return 400 `WORKSTATION_CPU_INVALID`. A save records the old
and new settings in `engine.workstation_cpu_set` and leaves the last applied percentage intact.
Every save increments `generation` on `engine_workstation_cpu`.

An administrator can ask the controller to retry applying the saved policy over the socket or
`POST /api/call/engine.workstation_cpu.retry` with `{ expected }`. Any extra key is rejected with
400 `WORKSTATION_CPU_INVALID`; a stale `expected` returns 409 `WORKSTATION_CPU_CHANGED` with
`details.current`. A retry increments `generation` without changing `selection`, `focus`,
`normal`, `away`, `last_percent`, `updated_by` or `updated_at` (leaving `configured` unchanged),
records `engine.workstation_cpu_retry`, and announces a live change.

The dispatcher captures `generation` at the start of each controller step and stores it as
`observed_generation` on `engine_workstation_cpu_status`, so a check started before a newer save or
retry can never confirm the new request, and an out-of-order older `observed_generation` never
overwrites a newer one. `writeWorkstationCpuStatus` announces a live change whenever any status
field or `observed_generation` changes (including a retry that fails with the same error).

`GET /api/engine/projects`, `GET /api/engine/overview` and `GET /api/admin/engine/overview` include
`workstationCpu` (the saved policy, `configured`, `generation`, and last status with
`observedGeneration` and `checkedAt`), identical across groups and omitted on a single project's
page. `GET /api/engine/projects` and the overview banner also include `runningCount` (running runs
across all groups) for Pause without exposing other groups' run details.

Set the weight separately by hand ([Choose the agents' CPU settings](mixed-load.md) recommends one):

```sh
systemctl --user set-property app-issuemill.slice CPUWeight=50
```

**Check.** `deno task engine:settings`
([Read and change the settings](homelab-engine-jobs.md#read-and-change-the-settings)) prints
`workstationCpu`: the saved settings and the last check, with the mode, the reason, the online
CPUs, the percentage, the CPUs in force (`null` when unknown) and any error. The host's own answer:

```sh
systemctl --user show app-issuemill.slice -p CPUQuotaPerSecUSec -p CPUWeight -p ControlGroup
cat "/sys/fs/cgroup$(systemctl --user show app-issuemill.slice -p ControlGroup --value)/cpu.max"
journalctl --user -u issuemill-engine-dispatcher.service -n 50 --no-pager
```

`cpu.max` exists once a run has started the slice.

**Roll back.** Set all three percentages to 100. To remove the quota by hand, or before reverting to
a release without the controller, stop the dispatcher first, since a revert leaves the last quota in
place:

```sh
systemctl --user stop issuemill-engine-dispatcher.service
systemctl --user set-property app-issuemill.slice CPUQuota=
```

**Outside the budget:** containers of the Docker daemon, a `systemd-run --scope` outside the slice,
your own sessions and the dispatcher itself. Agents run as the same user and could change the
slice: it is a budget, not a sandbox.

## One lead per issue

`runs.issue` names the issue or pull request a run works on, as `owner/repo#n`. GitHub numbers both
from one sequence per repository, so the one column covers both. The dispatcher's lead runs set it;
`engine:run start` has no flag for it, so a run started by hand has none.

At most one running lead holds an issue: the unique index `runs_one_lead_per_issue` covers running
lead runs with an issue. A second lead on that issue gets a failed `start` naming the issue, with no
row, no files and no unit, also when two starts race. A lead may start once the first has ended, and
read and write runs and runs with no issue are never refused.

## What counts on the panel

The new engine's runs take lead slots in the
[tick and the dispatcher](queue-dispatch.md#when-a-pass-runs),
and show in [Now](engine-overview.md)'s running list and key figures. Spend counts a run's
`cost_micros` or, while it has none, its `estimate_micros`, so a running run counts what it has
spent so far. The Runs page, a run's previous and next links and the MCP tools list both
engines' runs the same way. The daily charts read the
[transcript import](engine-import.md), through `v_daily_spend`.

## Apart from the old instance

The old engine (`agent-run`, in
[acme/ringmaster-prototype](https://github.com/spy4x/ringmaster-prototype)) is
off. The new one shares nothing with it: its units are
`issuemill-run-*`, never `agent-run-*`; its state is under `issuemill`, and
`ENGINE_RUNS_DIR` is refused inside `~/.local/state/agent-run`; it never opens the old SQLite file.
These machine names (the repository, the folders and the unit names) live in one module,
`libs/domain/engine/machine-names.ts`.

## The systemd proof

`deno task test:engine-systemd` runs on the host only, never in `check`. It fails when
`systemd-run --user` or Docker is missing. With a throwaway Postgres, it proves that a short run
ends `done` with its cost and answer in Postgres and its unit gone, that a run with a 20s deadline
is stopped by its supervisor, with its child process, and recorded as `timeout`, and that a run in a
missing folder is recorded as `failed` at once. It removes its units, container and folder on exit.

`deno task test:engine-systemd cpu` proves the [shared CPU budget](#shared-cpu-budget) on a scratch
slice, never the live one, in under a minute and without Docker: two units burn CPU while the real
controller step sets the quota for a host of 4 and of 8 CPUs and restores a removed one.

Its fake `claude-as` sits behind the real [account shim](#inside-a-run), so the account check runs
too. The proof supplies only `infra/envs/.env.prod` and leaves `ENGINE_ENV_FILE` unset. It runs the
engine from a stand-in checkout (`tests/engine-systemd/checkout.sh`): a temporary folder with links
to the repository's other top-level entries. Its `infra` holds only copies of `infra/bin` and
`infra/scripts`, a link to `infra/vendor`, and an env file naming the throwaway Postgres.

## Next

- [A run's page](engine-run-page.md): what `/runs/:id` shows of one run.
- [Engine pushes](engine-pushes.md): the pushes a run's answer sends.
