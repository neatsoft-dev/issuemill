# Import Claude Code transcripts

The transcript import reads Claude Code's session transcripts into this instance's Postgres, so the
dashboard's spend, sessions and tool calls come from the new engine. It replaces the old engine's
`agent-import.ts` row for row: it only reads the transcripts, then asks GitHub for the state of the
PRs they link and the engine's runs name ([PR stats](#pr-stats)), and for the CI of their merge
commits ([Main CI](#main-ci)).

**You need:** this instance's Postgres with its migrations applied, reached directly rather than
through PgBouncer, read access to `~/.claude/projects`, and `gh` signed in to GitHub.

## What it does

One pass, every 10 minutes from a systemd timer
([homelab-engine-data.md](homelab-engine-data.md#the-transcript-import)):

1. Takes a session-level advisory lock, so two passes run one after the other.
2. Reads `import_since` from `engine_meta`, or stores the current time there when it is missing.
   The [mirror](engine-mirror.md) copies the old engine's value, so both engines start from the
   same moment.
3. Lists every transcript, in name order: `<project>/<session>.jsonl` is a main session, and
   `<project>/<session>/subagents/agent-<id>.jsonl` is subagent `<session>:<id>`, described by
   `agent-<id>.meta.json` next to it.
4. Skips a file last modified before `import_since`, and a file whose modification time equals the
   stored one. Reads the rest from the byte offset stored in `engine_transcript_files`, in chunks of
   8 MiB that end at a newline. A stored offset past the file's size starts the file over.
5. Writes each chunk in its own transaction, the file's new offset included. The modification time
   is stored only once the file is read to its end, so a pass stopped between two chunks leaves the
   rest for the next one. An unfinished last line waits for the next pass.
6. Links each subagent to the session whose tool call spawned it, else to its main session.
   The same transaction records the completion time in `engine_import_completion`, even on an
   idle pass. This timestamp alone never adds to `changed` or sends a notification.
7. Reads up to 50 linked or run-named PRs from GitHub into `engine_pr_stats`, each open one at most
   once an hour ([PR stats](#pr-stats)), then the
   CI state of up to 50 recent merges ([Main CI](#main-ci)), still under the lock.
8. Announces on `engine_change` when it changed rows, as the mirror does
   ([engine-mirror.md](engine-mirror.md#change-notifications)).
9. Prints one JSON line:
   `{"msg":"engine-import","files":…,"lines":…,"changed":…,"prs":…,"mainCi":…}`, where `prs`
   counts the PRs whose fields came from GitHub and `mainCi` the merges whose CI state did.

A failed transcript pass exits with 1 and preserves the previous completion time. The chunks it
wrote stay, and the next pass goes on from them. A later GitHub failure leaves the new time intact.
On upgrade, the migration starts with the latest session end (or start for an unfinished session).
Without any session timestamps the table stays empty until the first successful pass.

## What it stores

| Table                     | One row per            | When the key exists                                                                                      |
| ------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `engine_sessions`         | session or subagent    | Meta fields and title take the new value, place fields keep the first, the start and end widen           |
| `engine_messages`         | user or assistant line | Kept as it is                                                                                            |
| `engine_api_calls`        | `message.id`           | Tokens and cost take the latest line's                                                                   |
| `engine_tool_calls`       | `tool_use` block       | Kept; a `tool_result` sets its end, error, output (cut to 16 KiB) and `duration_ms`                      |
| `engine_session_prs`      | `pr-link` line         | Kept as it is                                                                                            |
| `engine_transcript_files` | transcript file        | Offset and modification time take the new value                                                          |
| `engine_pr_stats`         | linked or run-named PR | `checked_at` takes the new time; the fields read from GitHub take its values, or keep theirs when it failed |

Triggers on `engine_api_calls` keep `engine_api_call_bins`, each session's calls and cost per 15
minutes, equal to the calls through every write. The overview's daily and project spend sum them.
Transactions that write calls queue on one lock. The bins drift only when a write fires no
triggers: with triggers disabled, or with `session_replication_role = replica`. To recount them:

```sh
docker exec ringmaster-db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT engine_api_call_bins_rebuild()"'
```

A fork or a resume copies earlier lines into its new transcript with their `sessionId` field
unchanged. A message, API call or tool call from such a copied line belongs to the session the line
names, as in the old engine, whose incremental import always read the original first: the original
transcript's own line takes the row over whatever file was read first, and a copy is stored under
its file's session only when no row has the key yet, so it owns the row when the original
transcript is gone. A subagent's lines carry their main session's id and still belong to the
subagent. A `pr-link` row is keyed by its session too, so a copied link adds a row for the fork, as
the old engine did.

Values go through the mirror's column types
([engine-mirror-views.md](engine-mirror-views.md#type-mapping)),
and text is stored as SQLite would read it back: cut at its first NUL, with half a surrogate pair
replaced by U+FFFD. So an imported row equals the row the old engine stored. `cost_micros` comes
from the one price table, `libs/server/engine-runs/cost.ts`; a model it does not list leaves the
cost empty. `duration_ms` is computed with the migration's `engine_julianday` and `engine_round`,
which give SQLite's result to the millisecond.

## Message expiry

No job expires messages yet. The future 90-day cleanup chooses eligible run IDs and calls
`expireMessages` first in its READ COMMITTED transaction. It takes the import lock until commit.
A pass already running finishes first. A rollback restores the messages and removes the markers.

`engine_expired_transcripts` records each supplied ID once, even before its first import.
Expiry removes the root and subagent messages whose owning session has that `transcript_session`.
`engine_expired_messages` keeps only the message UUID, session ID and time. Both stall reports
read live and expired times through `engine_message_times`.

An import skips messages from an expired transcript, lines naming one as their source and any
previously removed UUID, even in a copy without a source ID. A fork that already owned a copy
because the original was missing keeps it until the fork expires. Calls, costs, tools, links,
session metadata and file offsets still follow the usual import rules.

## Untrusted input

A transcript line may be anything. The import skips what it cannot store and never fails on it:

- a line that is not a JSON object, or an entry whose `message` is not one;
- an entry without a time, or with a time that is not ISO 8601 UTC with at most milliseconds;
- an API call whose token counts are not whole numbers from 0 to 2⁵³ (the message stays);
- a PR number outside Postgres's `INT4` (the link stays, without a number);
- a meta file that is missing, larger than 64 KiB, not JSON, or has a field of the wrong type (the
  subagent stays, without meta).

The old engine crashed on the first case and stored the others. The costliest input is one long
line. A line longer than a chunk doubles the read until it is whole, so memory grows to about 11
times the line: measured, a 64 MiB line took 0.8 GB and 3.4 s, and a 200 MiB line 2.1 GB and 6.6 s.
A 300 MiB line crashed the process, and every later pass would crash on it again. The longest line
in the host's transcripts since 2026-11-06 is 3 MB. A last line with no newline is read whole
again on every pass until it ends.

## PR stats

While GitHub's requests or points [run low](queue-dispatch.md#when-githubs-requests-run-out), a pass
skips this step and the main CI one, and asks GitHub nothing.

After the transcripts, the pass reads the state, merge time, size, title and merge commit of
those PRs with
`gh pr view <number> --repo <repo> --json state,mergedAt,additions,deletions,title,mergeCommit`,
as the old engine did (`libs/server/engine-import/pr-stats.ts`):

- It reads up to 50 PRs that are not MERGED or CLOSED in `engine_pr_stats`. Those two states are
  final, so a merged PR is never asked about again.
- The PRs are those the transcripts link (`engine_session_prs`) and those the new engine's runs
  name (`v_run_prs`: `result.prs` and `result.merge`, as `https://github.com/owner/repo/pull/n` or
  `owner/repo#n`). A PR only a run names is read when such a run ended in the last 14 days, or when
  it has a stored row that is not final, so an open PR is still followed after that. A PR only
  running runs name, with no stored row, waits until one ends.
- A PR is read once a pass, whatever letter case or source names it: its stored row keeps its URL,
  else the first session link's URL is used, else one built from the run's text. It counts as
  linked at the session link's time, or without one at the first run's end.
- A PR read before, open or left without a state by a failed read, is read again only when its
  `checked_at` is an hour old or older. The old engine read every open PR on each pass, so PRs
  left open cost a `gh` call every 10 minutes forever.
- Never-read PRs go first, then the least recently read, then the PR linked earliest, then by URL
  compared byte for byte. That is the old engine's SQLite order.
- A link without a repository or number is never read. A repository that does not look like
  `owner/name`, which keeps a value such as `--web` from reaching `gh` as a flag, and a number below
  1 are recorded as checked without calling `gh`.
- A `gh` failure, a call that takes over 30 seconds, output that is not the JSON above (a missing
  `title` or `mergeCommit` included), or a value the column refuses (a merge time that is no ISO
  8601 UTC time, a size above 2,147,483,647) only moves the PR's `checked_at`, and it keeps the
  values it had. So the PR is tried again an hour later. An empty `mergedAt` is stored as no merge
  time; a `mergeCommit` of `null` keeps the stored one.
- A row counts as changed, and so wakes the dashboard, only when its state, merge time, size, title
  or merge commit changed. A PR read again with the same answer only moves `checked_at`.

The step never fails the pass. When it stops early, as on a database error, the PRs it stored
stay; the pass prints `{"msg":"engine-import PR stats skipped","error":…}` on standard error and
exits with 0. 50 hanging calls cost 25 minutes, past the unit's 10-minute limit, so systemd stops
the pass; the PRs stored before stay, and the next pass reads the rest.

The task may run `gh` and no other program (`--allow-run=gh`). The unit's `PATH` holds
`/usr/bin/gh`, which signs in as the user who runs the timer, as for the old engine's
`agent-import.service`. Until the old engine stops, both read up to 50 PRs and 50 commit rollups
every 10 minutes: at most 600 `gh pr view` calls and 600 `gh api graphql` rollup calls an hour
against GitHub's GraphQL limit (more for commits with over 100 checks), 5,000 points an hour for a
signed-in user. `gh` prints what GitHub returns: a `state` or `title` of any length is stored as
text, costing its size in memory and the row.

## Main CI

Then the pass reads whether each recent merge broke the default branch: the GraphQL
`statusCheckRollup` of its merge commit, which includes both commit statuses and GitHub Actions
check runs, with `gh api graphql` (`libs/server/engine-import/main-ci.ts`). It fills
`engine_pr_stats.main_ci`, whose red merges `v_red_main` lists and whose red periods `v_goal`'s
`red_main` counts ([engine-mirror-views.md](engine-mirror-views.md#the-views)).

- It reads up to 50 MERGED rows with a merge commit, merged in the 3 days before the pass, whose
  `main_ci` is empty or `pending`: earliest merge first, then by URL compared byte for byte.
- It paginates `contexts(first: 100, after: $after)` up to 10 pages (1,000 checks) per commit,
  matching `libs/server/engine-queue/github.ts`. A commit with more than 10 pages, or one that
  reports `hasNextPage` without an `endCursor`, leaves the row as it was.
- Only the checks that decide the merge count:
  - A `StatusContext` whose context starts with `ci/woodpecker/` but not `ci/woodpecker/push/`
    (Woodpecker's cron, pr, tag, manual and deployment pipelines, such as the nightly browser run)
    is dropped. Any other CI status, and a status without a context, counts.
  - A `CheckRun` with a `checkSuite.workflowRun` counts only when its event is `push` (dropping
    `schedule`, `pull_request`, `pull_request_target`, `pull_request_review`, `merge_group`,
    `workflow_dispatch`, `release`, `create`, `deployment` and any other non-push event). A
    non-Actions `CheckRun` without a `workflowRun` still counts.
- Per counted check:
  - `StatusContext`: `success` stays `success`; `pending` and `expected` become `pending`;
    `failure` and `error` become `canceled` when the description is `Pipeline was canceled` or
    `Pipeline was skipped` (any case, spaces trimmed), else stay `failure`/`error`.
  - `CheckRun`: `QUEUED`, `IN_PROGRESS`, `WAITING`, `PENDING` and `REQUESTED` become `pending`.
    When `COMPLETED`, `SUCCESS` and `NEUTRAL` become `success`; `FAILURE`, `TIMED_OUT`,
    `STARTUP_FAILURE` and `ACTION_REQUIRED` become `failure`; `CANCELLED` and `STALE` become
    `canceled`; `SKIPPED` becomes `skipped`. Any other status or conclusion is unknown.
- With no contexts returned (including `statusCheckRollup: null`), a `null`, `pending` or
  `expected` rollup state stays `pending` for 2 hours after the merge, then becomes `none`;
  `failure`, `error` and `success` are stored lowercase. With contexts returned but none counted,
  it also becomes `pending` for 2 hours, then `none`.
- Otherwise, any unknown counted check leaves the row as it was. Known checks combine by
  precedence: `failure`, then `error`, then `pending`, then `canceled`, then `success`. When every
  counted check is `skipped`, the result is `canceled` (so `SUCCESS` beside `SKIPPED` is `success`,
  and `CANCELLED` beside `SUCCESS` is `canceled`).
- Every state but `pending` is final and never read again; nor is a merge older than 3 days.
  Older merges, and a `pending` the import left, take the old file's state through the
  [mirror](engine-mirror.md#what-is-mirrored) until the old engine stops.
- A `gh` failure, a call over 30 seconds, output that is not that JSON, a missing repository or
  commit object, an unknown state, a repository that does not look like `owner/name`, or a merge
  commit that is not 40 lowercase hex characters leaves the row as it was. Such a row is read
  again on each pass until it is 3 days old.
- A row counts as changed only when its `main_ci` changed.

Like the PR stats, the step never fails the pass and runs even when the PR stats stopped early.
When it stops early itself, the pass prints `{"msg":"engine-import main CI skipped","error":…}` on
standard error and exits with 0. The old engine also ran `recheckRedMainCi` once, to turn red rows
stored before its `canceled` rule into `canceled`; this import has no such step. The red rows it
stored before it dropped Woodpecker's other pipelines and knew `Pipeline was skipped` are
reclassified once by hand
([spy4x/ringmaster#458](https://github.com/spy4x/ringmaster/issues/458)).

## Run it once

From a checkout with migrations applied (`deno task db:migrate`):

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:import
```

| Variable                        | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `CLAUDE_PROJECTS_DIR`           | The transcripts. `~/.claude/projects` when not set.                    |
| `DB_HOST`, `DB_PORT`            | Where Postgres listens. They win over the [env file](development.md#env-files)'s. |
| `DB_USER`, `DB_PASS`, `DB_NAME` | The database login, read from the [env file](development.md#env-files) when not set.          |

## Parity

Two integration tests compare with what the old engine stored, from fixtures in
`libs/server/engine-import/testing/`. After a fixture change, `old-rows-gen.ts` or
`old-pr-stats-gen.ts` writes the old rows again; each header has the command.

| Test (`tests/integration/`)           | What it compares                                                                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `engine-import.integration.test.ts`   | Two passes over synthetic transcripts (`fixture.ts`) against the old engine's six tables (`old-rows.ts`)                            |
| `engine-pr-stats.integration.test.ts` | Eight passes of the PR stats and main CI refreshes over linked PRs and `gh` answers (`pr-fixture.ts`) against the old refreshes' rows, calls and counts (`old-pr-stats.ts`) |

To compare against the old engine on real transcripts, import the same copy on both sides with the
same `import_since`, then:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 ENGINE_SQLITE_PATH=<the old engine's file> \
  deno task engine:compare --tables
```

It prints one line per table with the rows only one side has, and exits with 1 when any differ.
`engine_pr_stats` differs even then: each engine stores the time it read a PR in `checked_at`, so
only the other fields of its final rows can match.

## Next

- [Fill the engine's data on the host](homelab-engine-data.md#the-transcript-import): install and
  check the timer.
- [Mirror the old engine's data](engine-mirror.md): the tables the old engine still owns.
- [The operator's dashboard](engine-overview.md): what the imported data shows.
