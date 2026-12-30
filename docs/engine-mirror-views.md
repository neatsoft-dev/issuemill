# Compare the mirror's views with the old engine

Check that the mirrored data reads the same in Postgres as in the old engine's SQLite file: how
each column type maps, how the dashboard views are rebuilt, and how to compare them side by side.

**You need:** this instance's Postgres with its migrations applied and a mirror pass just run
([Mirror the old engine's data](engine-mirror.md)), and read access to the old engine's file
(`~/.local/state/agent-run/runs.sqlite` on the host).

## Type mapping

Every mirrored row is checked against these rules; one bad row fails the pass.

| SQLite                              | Postgres                  | Rule                                             |
| ----------------------------------- | ------------------------- | ------------------------------------------------ |
| `TEXT` id holding a UUID            | `UUID`                    | Lowercase                                        |
| ISO 8601 `TEXT` time                | `TIMESTAMPTZ(3)`          | UTC (`Z`), at most milliseconds, a real date     |
| `TEXT` holding JSON                 | `JSONB`                   | Must parse. Key order and spaces are not kept    |
| `tool_calls.input`                  | `TEXT`                    | Must parse. Kept byte for byte, see below        |
| `INTEGER` 0 or 1                    | `BOOLEAN`                 | Any other value fails the pass                   |
| `runs.budget_usd REAL`              | `runs.budget_micros INT8` | Millionths of a dollar, exact, or the pass fails |
| `INTEGER` (micros, offsets, tokens) | `INT8`                    | A safe integer                                   |
| Any other `INTEGER`                 | `INT4`                    | Must fit 32 bits                                 |
| `REAL`                              | `FLOAT8`                  | Finite                                           |
| `TEXT`                              | `TEXT`                    | No NUL character                                 |

The JSON columns are `runs.allow`, `runs.result`, `queue.waits_on`, `queue.merges`,
`queue.watches`, `load_holds.let_through`, `asks.options`, `releases.recipe` and `releases.bump`.
`budget_changes.old` and `new` are whole dollars, integers in SQLite too.

`tool_calls.input` stays text so the views count repeated calls on the exact text, as SQLite does.
Postgres's JSON parser refuses an escaped NUL (`\u0000`) and half a surrogate pair anywhere in a
document, so an input holding one has that character replaced by U+FFFD; every other input is
kept as it is.

`node:sqlite` reads a `TEXT` value only up to its first NUL character. The 4 live tool outputs
holding one arrive cut there, so the "No NUL" rule never fires and the rest of such a value is
lost.

## The views

Migration `2026_12_16_0005_engine_transcripts.sql` rewrites every dashboard view of the old file
in Postgres, with the same names and columns, over the `engine_` tables:

```text
v_session_kind  v_sessions  v_session_rollup  v_daily_spend  v_tool_stats  v_slow_steps
v_stalls  v_ci_waits  v_waste  v_output  v_goal
```

Migration `2026_12_16_0019_engine_red_main.sql` adds `v_red_main` (merges whose commit failed CI
on the default branch) and takes the old engine's later `v_goal`, which counts reverts from merged
PR titles and adds `red_main`. Both read `engine_pr_stats.title` and `main_ci`, which the import
fills from GitHub ([engine-import.md](engine-import.md#main-ci)), and the mirror from the old file
for older PRs ([engine-mirror.md](engine-mirror.md#what-is-mirrored)).

Migration `2026_12_16_0022_engine_outcomes_causes.sql` adds `runs_done`, `runs_handed`,
`runs_parked`, `runs_waiting` and `runs_blocked` to `v_goal`: how each day's top-level lead runs
ended. A run is handed when it parked with a non-empty `merge` list in its result; any other run
counts under its status, and a status outside these five counts in none.

Migration `2026_12_16_0048_goal_own_tables.sql` makes `v_session_kind` and `v_goal` read both
engines, since the old one stopped on 2026-11-19
([spy4x/ringmaster#265](https://github.com/spy4x/ringmaster/issues/265)):

- A session whose id is a new-engine run (`runs`) is `headless`, so `v_sessions` and `v_goal`'s
  review rounds count it. `v_output`'s spend splits by both engines' runs too, since
  `t_2026_12_26_135900_output_new_engine.sql` (below).
- `merged_issues` adds each issue a new-engine run finished in a live project: a `queue_items`
  row with a `last_run_status`, done, or dropped as closed while it still holds a parked run's
  merges (the tick merged them and GitHub closed the issue) or after its last run ended done
  (migration `t_2026_12_06_211134_goal_merged_done_closed.sql`). A row carried over from the old
  queue has no `last_run_status` and does not count. An issue in both queues counts once.
- `cost_usd` adds each new-engine run's `cost_micros`, or its `estimate_micros` until the cost is
  known, and the run outcomes add the new engine's lead runs. A run in both tables counts once, as
  the mirror's row.

Migration `t_2026_11_28_012156_goal_new_engine_prs.sql` counts the new engine's pull requests
([spy4x/ringmaster#445](https://github.com/spy4x/ringmaster/issues/445)):

- `v_own_prs` lists every PR the new engine names, as a lower-case URL with the issue it worked
  on: a run's `result.prs`, its `result.merge` and a queue item's `merges` (`owner/repo#n`).
- A merged PR in `v_output`, and so `v_goal`'s `merged_prs` and `changed_lines`, is `headless`
  when the session that opened it is a run of either engine (a run in both tables once) or when
  the new engine names it, and `interactive` when only an interactive session opened it. A PR
  neither opened by a session nor named by the new engine is not counted.
- A new-engine issue in `merged_issues` lands on the day the last merged PR its runs or queue
  item name merged, and on the day its row was last updated when they name none. An issue of the
  mirrored queue stays on its row's day.
- `v_goal`'s `red_main` counts red periods, not red merges. Per repository, in merge order, only
  a settled `main_ci` counts (`success`, `failure`, `error`); a red one after a `success`, or the
  first settled merge, starts a period on its day. `canceled`, `none`, `pending` and an empty
  result neither start nor end one. `v_red_main` still lists every red merge, as the old file
  does.

With rows of the new engine, these views and the ones that read them no longer match the old
file, so `engine:compare` reports them as different. `v_goal`'s `red_main` differs on the old
engine's rows too, by design, so `engine:compare` leaves that column out
(`libs/server/engine-mirror/compare.ts`, `BY_DESIGN`).

Migration `t_2026_11_30_105902_retro_views_rename.sql` follows the repository rename of 2026-11-28
([homelab-engine-jobs.md](homelab-engine-jobs.md#the-repository-rename),
[spy4x/ringmaster#533](https://github.com/spy4x/ringmaster/issues/533)). `engine_pr_stats` keeps
each row under the name it was checked under, so a new view, `v_pr_stats`, gives it under today's
names:

- `spy4x/ringmaster-next` is `spy4x/ringmaster`.
- `spy4x/ringmaster` checked before 2026-11-28 00:00 UTC is `spy4x/ringmaster-prototype`; checked
  later, it stays `spy4x/ringmaster`. The prototype's last row was checked on 2026-11-19, the first
  of the renamed repository on 2026-11-28 18:40 UTC.
- Any other repository keeps its name.
- One PR under both names is one row, as its latest check has it, and every URL is rebuilt as
  `https://github.com/<repository>/pull/<number>`.

`v_red_main` and `v_goal`'s `red_main` read `v_pr_stats`, so this repository has one row a day and
one run of red merges across the rename. A new-engine issue in `merged_issues` finds its PRs in
`v_pr_stats` by repository and number, a `spy4x/ringmaster-next` URL read as `spy4x/ringmaster`, so
`spy4x/ringmaster#n` is this repository's PR, never the prototype's. `v_output` and `v_goal`'s
`reverts` still read `engine_pr_stats`.

The old file names these repositories as it checked them, so `engine:compare` leaves
`v_red_main`'s rows of `spy4x/ringmaster`, `spy4x/ringmaster-next` and `spy4x/ringmaster-prototype`
out on both sides (`ROWS_BY_DESIGN`) and compares every other repository's. `--tables` still
compares `pr_stats` row by row.

Migration `t_2026_12_04_221358_goal_merged_view.sql` adds `v_goal_merged` (`day`,
`merged_issues`), the per-day count of merged issues `v_goal` had, and `v_goal` reads it
([spy4x/ringmaster#875](https://github.com/spy4x/ringmaster/issues/875)). It finds each
new-engine issue's merged PRs in one join instead of a subquery per queue item, which took 11.8
seconds on this instance's rows. Every column, type and row of `v_goal` stays as it was. The
overview's key figures no longer compute the whole of `v_goal`. `engine:compare` does not compare
it, since the old file has no such view.

Migration `t_2026_12_06_211134_goal_merged_done_closed.sql` also counts a row dropped as closed
whose last run ended done
([spy4x/ringmaster#474](https://github.com/spy4x/ringmaster/issues/474)). A lead run that ends
done while GitHub still shows its issue open requeues the item, and the next tick drops it as
closed; before, such a row counted only with merges on it. Columns and types stay as they were.

Migration `t_2026_12_25_221635_goal_merged_issues.sql` adds `v_goal_merged_issues` (`issue`,
`day`), one row per merged issue, and `v_goal_merged` counts its rows, so `v_goal_merged` and
`v_goal` keep every column, type and row
([spy4x/issuemill#2284](https://github.com/spy4x/issuemill/issues/2284)). The overview's key
figures read these rows, overall and per group, so both count the same issues on the same engine
days.

Migration `t_2026_12_26_090458_goal_merged_issues_at.sql` adds the column `at` to
`v_goal_merged_issues`, the instant `day` comes from, for the daily report's window
([spy4x/issuemill#2286](https://github.com/spy4x/issuemill/issues/2286)). The rows, `issue`, `day`
and `v_goal_merged` stay as they were.

Migration `t_2026_12_26_135900_output_new_engine.sql` makes `v_output` count the new engine in
spend and finished issues, with the same columns and types
([spy4x/issuemill#2383](https://github.com/spy4x/issuemill/issues/2383)):

- A call is `headless` when its session, or the session it is a subagent of, is a run of either
  engine (`engine_runs` or `runs`, a run in both once).
- A merged PR counts once by its merge commit (without one, its repository in any letter case) and
  its number, as Limits counts it, so one stored under a repository's old and new name adds its
  lines once. It is `headless` when any of those rows is.
- `features_done`, `steps_done` and `dependencies_done` count the rows of
  `v_goal_merged_issues`, so the merged issues of both queues. A feature is one that no issue
  waits on: no issue of either queue that is not dropped is `blocked_by` it. A step has a
  `step_of` link, and a dependency is a held issue that is not a step. Only the old engine
  recorded `step_of` links (`engine_issue_links`), so a later step the new engine finishes counts
  as a dependency or a feature unless the old engine recorded its link.

Migration `t_2026_12_27_145000_output_provider_cost.sql` adds Codex and Antigravity to
`v_output`'s headless cost and cost per merged PR. Each run counts once on its local start day,
at its recorded cost (including zero) or its estimate while the cost is unknown. Calls under
those runs are ignored. Neither provider reports a first-call cost, so neither contributes to
`start_cost_usd`, which counts the first call of each top-level session.

Claude, mirrored and interactive sessions still count calls on the day of each call.
`v_goal` counts whole runs on their start day and excludes interactive work. Its cost can differ
from headless `v_output` when calls cross midnight, are missing or differ from a run's estimate.

Migration `t_2026_12_30_100650_run_reporting.sql` adds `v_run_reports`. It reads each run once,
preferring the live row to `retained_runs`. The session, output and goal views use it.
`v_run_prs` keeps the repository and number available after expiry, so a later merge can still
credit the issue and the account. A parked run's nonempty merge list counts as a handoff even
when it names no valid PR.

To preserve a completed run, lock it and call `retain_run_report(id)` before deleting it in the
same transaction. The function copies only reporting fields and validated PR associations.
It skips active runs. The migration schedules no cleanup and deletes no runs.

Three functions give SQLite's results:

- `engine_julianday(at)`: SQLite's `julianday`, from whole milliseconds.
- `engine_round(x, digits)`: SQLite's `ROUND`, half away from zero on the exact binary value, so
  61.65 seconds rounds to 61.6 as in SQLite.
- `engine_local_day(at)`: SQLite's `date(at, 'localtime')` on the host, in the engine's zone:
  `ENGINE_TIME_ZONE`, which the API makes the database's default `issuemill.time_zone` setting
  and stores in `engine_time_zone` at its start. The setting wins; the table is read only on a
  connection without it, and UTC without either.

The migration's header lists the other differences it covers: `LIKE` ignores case, `NULL` sorts
first, and text ties sort by bytes.

## Compare the views

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  deno task engine:compare
```

It runs every view on both sides, SQLite in one read transaction and Postgres in one read-only
snapshot, and prints one JSON line per view: rows in each (`sqlite`, `postgres`) and the rows only
one side has (`onlySqlite`, `onlyPostgres`). A view whose columns differ on the two sides gets
`columns: { sqlite, postgres }` instead, its rows are not compared, and the comparison goes on with
the next view. It exits with 1 when any view differs or a query fails. Run it right after a mirror
pass, before the old engine writes again.

Rows are compared as multisets, since ties in a view's order may come in any order. Times are
compared as instants, numbers as numbers, and `v_sessions.models` as a set, since SQLite's
`group_concat(DISTINCT)` order follows its scan. `v_session_rollup.tree_cost_usd` may differ by
one part in 10⁹: SQLite sums doubles with compensation and Postgres does not.

The views over transcripts read rows the two engines import on their own timers, so they match only
when both have read the same transcripts. To compare the six transcript tables and `pr_stats`
themselves, add `--tables`: `deno task engine:compare --tables` prints one line per table in the
same shape.

## Size

Measured on a copy of the host's file (1,026 sessions, 30,968 timed tool calls) into a local
Postgres 18:

| Run               | Wall time | Peak memory |
| ----------------- | --------- | ----------- |
| First mirror pass | 11.5 s    | 659 MiB     |
| Unchanged pass    | 8.7 s     | 689 MiB     |
| `engine:compare`  | 8.5 s     | 240 MiB     |

The pass holds the whole snapshot in memory. Reading and writing one table at a time was tried
and peaked as high, since the largest tables dominate.

## Next

- [Mirror the old engine's data](engine-mirror.md): run a mirror pass first.
