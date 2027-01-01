# Engine lessons and the retro

How the new engine records what a run or the owner learned about the flow, and how its daily retro
reads those lessons, as the old engine's `agent-run lesson` and `agent-run retro` do
([spy4x/ringmaster-prototype#183](https://github.com/spy4x/ringmaster-prototype/issues/183)).
Lessons go to the
engine's own `lessons` table; the mirrored `engine_lessons` stays the old engine's. The morning
report ([engine-report.md](engine-report.md)) groups the open lessons of `lessons` only. "Time lost"
([engine-admin-overview.md](engine-admin-overview.md), [spend-page.md](spend-page.md)) counts the
lessons of both by when they were recorded, open or closed.

The retro starts one read-only run per engine day on its brief, through the run lifecycle
([engine-runs.md](engine-runs.md)). The dispatcher's lead runs carry the open lessons in their
brief.

**You need:** this instance's Postgres with its migrations applied.

## engine:lesson

From a shell on the host, set `DB_HOST=127.0.0.1 DB_PORT=5442` first, as for every engine task
that reaches Postgres: the task's network permission is built from those two variables before the
env file loads, so without them it fails with "invalid empty port". A read run's `claude` already
has
them; a write run's does not ([engine-runs.md](engine-runs.md), "Variables"). The same holds for
`engine:retro` below.

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:lesson --kind slow-ci --minutes 25 --tokens 4000 "CI took 25 minutes"
deno task engine:lesson --close <lesson id> "Fixed in spy4x/seed#40"
deno task engine:lesson close --kind slow-ci --reason "Filed spy4x/seed#41"
```

| Form                                                  | What it does                              |
| ----------------------------------------------------- | ----------------------------------------- |
| `--kind <k> [--minutes n] [--tokens n] <detail...>`   | Adds a lesson; prints its id              |
| `--close <id> <reason...>`                            | Closes one open lesson                    |
| `close --kind <k> --reason <text>`                    | Closes every open lesson of the kind      |

The checks are the old command's:

- The kind is a short slug: lowercase letters, digits and dashes, not starting with a dash.
- `--minutes` and `--tokens` are decimal numbers of 0 or more, such as `25` or `0.5`, written
  without an exponent, a plus sign or a zero before other digits (`05`); tokens are rounded.
  Tokens above 9007199254740991 are refused too, because the column could not hold them.
- A lesson needs a detail, and `--close` a reason: the words that are not flags.
- In `close --kind k --reason Filed #9`, the words after `close` belong to the reason.
- A flag keeps its last value. Unlike the old command, an unknown flag, or a flag with no value,
  is refused.

Inside a run (`ENGINE_RUN_ID` names a run of this engine) a new lesson records its run; any other
value records none. It prints one JSON line, `{ "success": true, "output": "<id>" }`, or
`"closed <id>"`, or `"closed <n> <kind> lessons"`. A refusal (a bad argument, no open lesson with
that id, no open lesson of that kind) exits with 2, says `refused: <why>` under `error`, and writes
nothing.

## Denied commands

When `finish` closes a run ([engine-runs.md](engine-runs.md)), each distinct command in its result
event's `permission_denials` becomes one open lesson of kind `denied`: the tool's name, then
which guard refused it and why, then its command (or its file path) on one line, as
`Bash (refused by mode: Permission to use Bash has been denied because …): ls /runs/x`. Why comes
before the command because a brief quotes each lesson cut at 300 characters, and a command can be
longer. Both are read from the run's `events.jsonl`, joined by the call's `tool_use_id`, so the
retro never needs the run folder:

- The guard is the `decision_reason_type` of the call's `system` event of subtype
  `permission_denied`, such as `mode`, `safetyCheck` or `subcommandResults`, kept only as a plain
  name of at most 40 letters, digits, `_` and `-`.
- The reason is the first sentence of the call's error result: its text up to the first period
  followed by whitespace, a newline, or the CLI's advice that starts at `IMPORTANT:`.

A lesson with only one of them reads `Bash (refused by mode): …` or `Bash (refused: …): …`, and
one with neither stays `Bash: …`. Lessons stored before this shape keep theirs.

Secrets in the command and the reason are masked as `<REDACTED>` before anything is stored, by
`scrubCommand` from `@spy4x/platform/universal/error-reporter`: URL credentials and queries,
`Authorization:` and cookie headers, `Bearer` values, JWTs, private keys, prefixed tokens (`ghp_`,
`sk-`, `AKIA` and the like), `NAME=value` with a secret-looking name, secret flags
(`--password …`) and `-u user:password`; its JSDoc lists the rest. The command keeps up to 2,000
characters after masking, a cap on size only, and the reason up to 160. Nothing else of the tool's
input is kept; the engine drops it
while it reads the result event, so it never reaches the database. A NUL or half a surrogate pair in
a lesson's text is stored as U+FFFD. A run adds at most 100 such
lessons, and repeating the step adds none. When they cannot be stored, the run still closes:
`lessonError` and an error event say why, and a later dispatcher pass records them
([closing steps](engine-runs.md#closing-steps)).

## What a brief shows

Open lessons are grouped by kind: most minutes first, then the most open, then the kind. Each line
reads:

```text
- slow-ci: 2 open, 25 min, 4000 tokens, newest 2026-11-13. Newest: "CI took 25 minutes"; "x"
```

Minutes and tokens are left out when they are 0, and the date is the newest lesson's, in UTC.
The two newest details are quoted: on one line, at most 300 characters, so a detail cannot pass for
a line of the brief. `None yet.` stands for no open lesson.

A lead run's brief (`leadBriefText`, `engine-queue/starter.ts`) carries the top 5 kinds under
`## Open lessons`, at its end, read once per dispatcher pass. Lessons have no project, so every
lead brief gets the same open lessons, as in the old engine; a failed read leaves
`Could not be read this pass.` and the run still starts. A continued run's brief carries them too.
The retro's brief carries every kind. Its template is this
repository's own `libs/server/engine-lessons/retro-brief.md`, which names only this engine's
commands, tables and units.

## engine:retro

```sh
ENGINE_BRIEFS_DIR=$PWD/libs/server/engine-lessons deno task engine:retro
```

The daily retro, in this order:

1. It first checks whether the engine day (the installation's time zone) still needs a retro, and
   otherwise prints `retro: <reason>`, expires nothing and exits with 0:
   - `one already ran at <time>`: a run named `retro`, running or ended, started in the current day,
     or started less than an hour ago (its deadline, so it may still run). One that failed or that
     its provider refused at the usage limit does not count;
   - `3 tries today failed or hit the usage limit`: this caps what a broken retro can cost.
   - `another start is under way`: a second `engine:retro` holds the lock, which lasts from this
     check to the start, so two at once start one retro.
2. It closes, with reason `expired`, every open lesson of a kind that has no lesson, open or
   closed, from the 7 days before the window's end. The window ends a day after the previous
   retro started, or now when that is earlier or no retro ran, so days the machine was off do not
   count. It then [cleans up old run folders](engine-runs.md#units-and-state) on the host.
3. It checks its stops, in this order, and the first that holds prints `retro: <reason>` and exits
   with 0, starting nothing:
   - the old engine's `runs-dashboard.service` is anything but `inactive` or `failed`, or its state
     cannot be read;
   - the engine's own pause (`engine_pause`) while it is in force, whatever its text: only the
     owner sets it, since failing leads hold their account instead
     ([engine-pause.md](engine-pause.md#a-failing-account-is-held)). A pause whose `until` has
     passed has ended, and the mirror's pause is not read;
   - the group of the account the retro runs on reached its daily limit today, with the
     retro's own earlier runs counted for that group ([Daily dollar limits](engine-budget.md)).
4. It sets up the run's read-only database role,
   [`engine_retro`](#the-retros-database-access); when it cannot, it exits with 1 and starts
   nothing. It builds the brief: `retro-brief.md` from `ENGINE_BRIEFS_DIR`, with `{{database}}` the
   read-only query command `deno task engine:retro-sql "<query>"` (below), `{{state}}` the engine's
   runs folder (`ENGINE_RUNS_DIR`; the shipped brief no longer names it, since the retro run may
   not read run folders), `{{deployed}}` a sentence naming the live engine's commit, the
   `deployed` sha in the engine update's state file (`~/.local/state/issuemill/engine-update.json`,
   or `ENGINE_UPDATE_STATE`; the start folder is a copy with no git history), or saying it is
   unknown and why when that file is missing, unreadable, not JSON, or holds no full sha, which
   never stops the retro (the sentence never names the file's path, since the retro is refused a
   read outside its start folder), and
   `{{lessonKinds}}` the kinds a run is told to use, then `## Open lessons by kind` and
   `## Commands`, which names `deno task engine:agent-run` (`note`, `push` and `lesson`),
   `deno task engine:lesson` and `deno task engine:experiment`.
5. It starts the run `retro` through the run lifecycle: mode `read`, `opus` at effort `high`, in
   `~/apps/issuemill`, with a one-hour deadline, a $10 budget and 150 turns. A read run asks
   for nothing, so its allow list (`RETRO_ALLOW` in `retro.ts`) names the commands the brief uses:
   `systemctl --user` and `journalctl --user` reads (no `git`: the start
   folder has no history), `gh` issue and pull
   request reads, exactly `gitleaks stdin --redact`, and five engine tasks: the
   three above (`engine:agent-run` with those three commands only, so never `link` or `done`),
   `deno task engine:issue` and `deno task engine:retro-sql`. It cannot write a file, so the brief
   scans an issue
   body on standard input and posts it the same way, through [`engine:issue`](#engineissue). A
   read run refuses every command that carries `--body-file` (`SECRET_READS` in `claude-args.ts`),
   so it cannot post with `gh issue create` or `comment` itself.

   When the start refuses because the account is unavailable (a usage limit, failing runs or a
   refused sign-in holds it), it prints the reason after `retro:` and exits with 0, and a later
   pass of the timer tries again. It does not switch to another account.

Unless the day needs no retro, it prints `Expired <n> lessons.`, then the stop's line or
`retro: started {"id":…,"unit":…}`.
`ENGINE_BRIEFS_DIR` is required, an absolute path; without it the retro exits with 1 before it
expires anything, on a stopped day too. Without the template, when Postgres fails, or when the
start fails for any reason but an unavailable account, it exits with 1 as well. It takes no
arguments.

The task may reach only Postgres, read files, write only the runs folder
(`~/.local/state/issuemill/runs`) and run only `systemctl`, which reads the old engine's
state, and `systemd-run`, which launches the run's unit. The run lives in that unit with its own
deadline, so the task returns at once. A timer runs it every 15 minutes from 00:05:
[install it](homelab-engine-jobs.md#the-daily-retro).

### The retro's database access

The retro run reads issue text that other people write, so a run steered by it must not be able
to write to the database or reach another one. Two parts make sure of it:

- **A role that cannot write a table.** Before each run, `engine:retro` sets up the role
  `engine_retro`
  (`ensureRetroRole` in `retro-role.ts`) in one transaction as the engine's own `DB_USER`, a
  superuser: it creates it when missing, with a login and no password, and takes back every
  wider attribute (superuser, creating databases or roles, replication, bypassing row security,
  inheriting another role's rights, a password), every setting saved for it with
  `ALTER ROLE … SET` and every role granted to it. It grants `USAGE` on the schema `public`, takes
  back every privilege the role has on a table in it, and grants `SELECT` on the tables and views
  the retro brief names (`RETRO_TABLES`, which a unit test keeps equal to the brief's names), and
  nothing else. It lists them rather than reading every table because Seed's tables hold secrets
  (`user_totp`, `auth_keys`, `sign_up_requests`): a table added later stays unreadable until it is
  listed. A view reads its tables as its owner, so the role needs no grant on what a view reads.
  For example, `v_retro_projects` shows registration, live mode, lead limits, weights and pauses
  without stop reasons or actor details. Missing limits and weights stay null. A current pause
  carries the stop row's update time. After a resume, only a retained `project.stop_set` event
  that cleared the stop supplies a time. These settings describe the present, not a past tick.
  The role setup revokes PUBLIC's `EXECUTE` on `lo_create`, `lo_creat` and `lo_from_bytea` in the
  engine's database, since a large object is stored data no table grant covers; writing to a
  large object the role does not own needs a grant it never gets. It then revokes PUBLIC's
  `CONNECT` on every other database the role could connect to (on the server: `postgres` and
  `template1`, which no role but the superuser uses), and fails when one still lets it connect.
  A non-superuser role added to the server later must therefore be granted `CONNECT` on those
  databases by name. A role belongs to the whole server, so this is no migration: test databases
  would race on creating it.
- **One fixed command.** `deno task engine:retro-sql "<query>"` takes the query as its only
  argument and runs exactly
  `docker exec -e PGOPTIONS=-c default_transaction_read_only=on ${PROJECT}-db psql -X -v
  ON_ERROR_STOP=1 -U engine_retro -d ${DB_NAME} -Atc "<query>"`,
  with no shell, passing psql's rows, errors and exit code through. Since the socket trusts every
  role, a run that could add its own `-U` or `-d`, or a backslash command such as `\c` (connect as
  another role) or `\!` (a shell in the database container), would undo the role. So the task
  exits with 2, runs nothing and says why on one line when it gets anything but one argument, an
  empty query, a backslash anywhere in it, more than 64 KiB, or a `PROJECT` or `DB_NAME` that is
  missing or not a plain name (up to 63 letters, digits and underscores, with dots and hyphens
  after the first character). It may read only those two variables and run only `docker`.

With `default_transaction_read_only` turned off, or in `BEGIN READ WRITE`, a write to a table, a
new table in `public` or a new large object still stops at the permission check. What the role
can still do: create temporary tables, which are gone when its one psql call ends; save a setting
for itself, and set its own password, since no privilege stops a role from doing either, until
the next day's setup takes them back; save default privileges for objects it creates, which
change nothing it can reach and which no setup takes back, so `DROP ROLE engine_retro` must first
run `DROP OWNED BY engine_retro`; and run any function PUBLIC may run.

The setup also saves two limits for the role, which apply when it logs in: `statement_timeout`
of 2 minutes and `temp_file_limit` of 2 GB. The slowest views the brief names took about 10
seconds (`v_goal`, `v_waste`, `v_stalls`) and the largest wrote about 380 MB of temporary files
(`v_goal`) on the live database, so both leave five times that or more. Only a superuser may set
`temp_file_limit`, so the role cannot raise it. Any role may set `statement_timeout`, so a query
string that starts with `SET statement_timeout = 0;` undoes the timeout for that call, and one
that saves the setting for the role undoes it for its later calls until the next day's setup;
the task does not filter query text. Killing the retro's `docker exec` client does not stop its
query on
the server: a query outlives the client, and the run's one-hour deadline, up to the timeout.
With the timeout undone, nothing but its end or a superuser's `pg_cancel_backend` stops it; the
temporary-file limit still holds.

The role reads how restarted red heads ended from the view `v_restarted_heads`, never from its table
`ci_red_heads` ([A red pipeline](queue-red.md#a-red-pipeline) says what is recorded). The count
per day:

```sql
SELECT (restarted_at AT TIME ZONE 'UTC')::date AS day,
  count(*) FILTER (WHERE green) AS green,
  count(*) FILTER (WHERE NOT green) AS red,
  count(*) FILTER (WHERE green IS NULL) AS unseen
FROM v_restarted_heads GROUP BY day ORDER BY day
```

## engine:issue

```sh
deno task engine:issue create -R <owner>/issuemill --title "<t>" --label <l> <<'EOF'
<!-- agent -->
...
EOF
deno task engine:issue comment <n> -R <owner>/issuemill <<'EOF'
<!-- agent -->
...
EOF
deno task engine:issue close <n> -R <owner>/issuemill <<'EOF'
<!-- agent -->
Evidence that the target was met.
EOF
```

The task writes only to the owner's `issuemill` repository: any other `-R`, the same name in
another letter case included, is a bad argument. A new issue may carry only the labels `p1-tooling`,
`p2-high`, `bug`, `enhancement`, `documentation`, `refactoring`, `ci`, `testing`, `security`,
`effort-low`, `effort-medium` and `effort-high`, or none. Another one, such as `p1-critical`,
refuses the whole create.
The body arrives on standard input, at most 65,536 bytes, its first line `<!-- agent -->`,
and never holds `<!-- gate-passed`, how a passed review's comment starts.
The task scans the title and the body together with `gitleaks` and posts the issue or comment only
when the scan finds
nothing. For `close`, the body becomes the closing comment. A finding or a
`gitleaks` that cannot run, posts nothing and exits 1 without quoting the finding. It accepts
`-R`, `--title` and `--label` for `create`, `-R` for `comment` and `close`, and nothing else: no
flag names a
file, so it cannot post a file from disk. A bad argument or body exits 2. It prints one JSON line,
`{"success":true,"output":"<gh output>"}` or the error. It reaches no network itself. It may write
only `/tmp`, where the scan's
file waits and is removed after, and run only `gh` and `gitleaks`
(`libs/server/engine-lessons/issue.ts`). Both get only a lead run's kept variables and locale, and
`gh` its `GH_TOKEN` too: no `DB_*` variable or other install secret reaches them.

## engine:experiment

```sh
deno task engine:experiment "Retro 2026-11-19, kept: #12, 0 reverts"
```

The retro logs each decision as one row of `experiments/background-lead.md` in <owner>/memory:
`- <local date time>, run <ENGINE_RUN_ID or none>: <text>`, the text folded onto one line. First
the row passes the push's secret scan (`gitleaks`, `libs/server/engine-pushes/scan.ts`) from a
private file in a folder under `TMPDIR` (or `/tmp`), removed after. A finding, or a scan that
cannot run, exits with 1 and prints `not logged: the row failed the secret scan`, without the row,
before any `git` or `gh` call and with no attempt again. One attempt fetches `origin/main` into the
memory checkout (`ENGINE_MEMORY_DIR`, or
`/srv/code/memory`), cuts a worktree from it on a new `experiment/<id>` branch in a new folder
under `TMPDIR` (or `/tmp`), appends the row, commits only that file, pushes the branch, opens its
pull request, proves it ours with dotfiles' `tools/pr-is-mine.sh` (`PR_IS_MINE_SH`, or the
owner's dotfiles copy under `HOME`) and merges it: the harness's `gh` merges only a pull request
that script passed at its head. A pull request that is refused or does not merge is closed with
its branch, and then its state is read: a merged one counts as landed, since a merge can succeed
and its call still fail. Whatever happened, the attempt ends by removing the worktree and its
folder, pruning stale worktree entries and deleting the local branch; a step of that clean-up that
fails is ignored.

The main checkout lends its objects and remote only: its files, current branch and uncommitted
changes are never touched, so the owner's work in progress neither stops the row nor travels with
it. A failed
attempt starts again from a fresh `origin/main`, 3 attempts in all. If Issuemill refuses merge
permission, the command checks the result after closing the pull request and stops without
opening another. When a pull request's state
after a failed merge or refusal is neither merged nor closed, or cannot be read, no attempt
follows, so the row cannot be doubled, and the reason says `<pull request URL> may have merged, so
it was not tried again`. A row that did not land exits
with 1 and prints `not logged: <reason>`; an empty row exits with 2 and runs nothing; a landed row
prints `logged: <pull request URL>`.

`git`, `gh` and the script run from argument lists, never a shell, and the row's text goes only
into the file: no argument holds it, so it cannot become a flag. The task may run only `git`, `gh`,
`gitleaks` and that one script, and may read and write only `TMPDIR` (or `/tmp`): the memory
checkout is touched by `git` alone.

## The table

`lessons` (`2026_12_16_0013_engine_lessons.sql`) has the columns of the mirrored
`engine_lessons`: the run, the time, the kind, the minutes, the tokens, the detail, the status and
why it was closed. The status is `open` or `closed`, and the table refuses any other. A lesson's run
is cleared when the run is deleted. Ids are UUID version 7.

## Next

- [Engine runs](engine-runs.md): the `finish` that records a run's denied commands.
- [Engine report](engine-report.md): the daily report, whose lesson kinds still come from the
  mirror.
