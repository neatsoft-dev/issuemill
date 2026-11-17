# Mirror the old engine's data

The engine mirror gives this instance a current copy of the old Ringmaster's state, so its screens
and the shadow engine work on real data. It copies one way, from the old engine's SQLite file into
Postgres, and never writes to that file.

**You need:** this instance's Postgres with its migrations applied, and read access to the old
engine's file (`~/.local/state/agent-run/runs.sqlite` on the homelab).

## What it does

One pass, every 5 minutes from a systemd timer ([homelab.md](homelab.md#the-engine-mirror)):

1. Opens the SQLite file read-only, so SQLite refuses any write.
2. Reads all 15 tables in one read transaction, so they come from one moment of the file.
3. Checks every row against its column types. One bad row fails the pass, and the error names its
   table and key.
4. In one Postgres transaction, deletes the rows whose key left SQLite, then inserts new rows and
   updates the rows that differ. An unchanged row is not rewritten.
5. Prints one JSON line per table: rows in SQLite (`source`), rows in Postgres after the pass
   (`target`), and how many were `inserted`, `updated` and `deleted`.

A failed pass exits with 1 and leaves Postgres as it was. A second pass right after a first one
reports zeros everywhere. Two passes started together run one after the other.

## What is mirrored

Each old table `<name>` becomes `engine_<name>` with the same keys, columns and constraints:
`runs`, `events`, `queue`, `projects`, `project_limits`, `limit_changes`, `budget_changes`,
`load_holds`, `waiting`, `waiting_checks`, `asks`, `issue_links`, `lessons`, `pushes` and `meta`.
`meta` carries the old engine's `import_since`, which the transcript import starts from.

The transcript tables `sessions`, `messages`, `api_calls`, `tool_calls`, `transcript_files` and
`session_prs` have the same shape in Postgres but are not mirrored: the
[transcript import](engine-import.md) writes them from Claude Code's transcripts. Nor is `pr_stats`:
the import reads it from GitHub ([engine-import.md](engine-import.md#pr-stats)). The mirror never
deletes rows from a table it does not copy, so the `pr_stats` rows it copied before stay, and the
import goes on from them.
Session ids stay `TEXT`: a lead's is `<run id>:<agent id>`, an interactive session's a bare UUID.

`events` and `load_holds` have no key in SQLite. Their rows are keyed by the SQLite rowid, in
`source_rowid`. The engine tables have no foreign keys: the old file does not enforce its own.

## Checkouts

After the pass, the mirror records which repositories have a checkout on this machine, for "Add
project" ([engine-projects.md](engine-projects.md)). The API runs in a container that cannot see
the host's code folder, so it reads this list instead.

For each entry `<root>/<name>` of `ENGINE_CODE_ROOT` (`~/sync/code` on the homelab) it keeps the
old engine's rules (`isCheckout` and `hasRemote` in spy4x/ringmaster `src/projects.ts`):

- the entry is a folder: a symbolic link or a file is skipped;
- the name matches `^[A-Za-z0-9_][\w.-]{0,99}$`, so it is never `.`, `..` or starts with `-`;
- `<root>/<name>/.git/config` has a `url` in a `[remote "…"]` section naming `spy4x/<name>`,
  over SSH (`git@github.com:`) or HTTPS (`https://github.com/`), with or without `.git`, the
  name's case included. Only that file is read: no `git` process, no GitHub call. A worktree,
  whose `.git` is a file, and a missing or unreadable config are skipped.

The names replace the rows of `engine_checkouts (name, seen_at)` in one transaction, and one JSON
line reports them: `{"msg":"engine-mirror checkouts","checkouts":7,"inserted":0,"deleted":0}`.
With `ENGINE_CODE_ROOT` unset, the line says the step was skipped and the last list stays. A root
that does not exist fails the step, keeps the last list, and makes the run exit with 1, so a wrong
path never empties the list. A failed mirror pass still records the checkouts, and the run exits
with 1 either way.

## Type mapping

| SQLite                              | Postgres                  | Rule                                                  |
| ----------------------------------- | ------------------------- | ----------------------------------------------------- |
| `TEXT` id holding a UUID            | `UUID`                    | Lowercase                                             |
| ISO 8601 `TEXT` time                | `TIMESTAMPTZ(3)`          | UTC (`Z`), at most milliseconds, a real date          |
| `TEXT` holding JSON                 | `JSONB`                   | Must parse. Key order and spaces are not kept         |
| `tool_calls.input`                  | `TEXT`                    | Must parse. Kept byte for byte, see below             |
| `INTEGER` 0 or 1                    | `BOOLEAN`                 | Any other value fails the pass                        |
| `runs.budget_usd REAL`              | `runs.budget_micros INT8` | Millionths of a dollar, exact, or the pass fails      |
| `INTEGER` (micros, offsets, tokens) | `INT8`                    | A safe integer                                        |
| Any other `INTEGER`                 | `INT4`                    | Must fit 32 bits                                      |
| `REAL`                              | `FLOAT8`                  | Finite                                                |
| `TEXT`                              | `TEXT`                    | No NUL character                                      |

The JSON columns are `runs.allow`, `runs.result`, `queue.waits_on`, `queue.merges` and
`asks.options`. `budget_changes.old` and `new` are whole dollars, integers in SQLite too.

`tool_calls.input` stays text so the views count repeated calls on the exact text, as SQLite does.
Postgres's JSON parser refuses an escaped NUL (`\u0000`) and half a surrogate pair anywhere in a
document, so an input holding one has that character replaced by U+FFFD; every other input is
kept as it is.

`node:sqlite` reads a `TEXT` value only up to its first NUL character. The 4 live tool outputs
holding one arrive cut there, so the "No NUL" rule never fires and the rest of such a value is
lost.

## The views

Migration `2026_12_16_0005_engine_transcripts.sql` rewrites every dashboard view of the old file
in Postgres, with the same names and columns, over the `engine_` tables: `v_session_kind`,
`v_sessions`, `v_session_rollup`, `v_daily_spend`, `v_tool_stats`, `v_slow_steps`, `v_stalls`,
`v_ci_waits`, `v_waste`, `v_output` and `v_goal`. Three functions give SQLite's results:

- `engine_julianday(at)`: SQLite's `julianday`, from whole milliseconds.
- `engine_round(x, digits)`: SQLite's `ROUND`, half away from zero on the exact binary value, so
  61.65 seconds rounds to 61.6 as in SQLite.
- `engine_local_day(at)`: SQLite's `date(at, 'localtime')` on the homelab, in `Asia/Ho_Chi_Minh`.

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
pass, before the old engine writes again. The [parity report](engine-parity.md) runs the same
comparison for one day's report.

Rows are compared as multisets, since ties in a view's order may come in any order. Times are
compared as instants, numbers as numbers, and `v_sessions.models` as a set, since SQLite's
`group_concat(DISTINCT)` order follows its scan. `v_session_rollup.tree_cost_usd` may differ by
one part in 10⁹: SQLite sums doubles with compensation and Postgres does not.

The views over transcripts read rows the two engines import on their own timers, so they match only
when both have read the same transcripts. To compare the six transcript tables and `pr_stats`
themselves, add `--tables`: `deno task engine:compare --tables` prints one line per table in the
same shape.

## Change notifications

A pass that inserted, updated or deleted at least one row sends a Postgres notification on the
channel `engine_change`, with the payload `{"changed": <rows>, "schema": "<schema>"}`, the schema it wrote (`current_schema()`), so a listener on a database that other schemas share, such as parallel integration tests, can tell its own notifications apart. It is sent inside the pass's
transaction, so it goes out at the commit and never after a rollback. An unchanged pass sends
nothing.

The API listens on that channel. Each notification becomes a hint on the sockets of every
operator, and an open dashboard reads the overview again
([engine-overview.md](engine-overview.md#live-updates)). A payload that is not a whole number of
at least 1 is dropped.

The [transcript import](engine-import.md) announces on the same channel, after a pass that changed
rows.

The channel is shared by everything connected to the same database, so a second instance on that
database hears the same notifications.

## Size

Measured on a copy of the homelab's file (1,026 sessions, 30,968 timed tool calls) into a local
Postgres 18:

| Run                | Wall time | Peak memory |
| ------------------ | --------- | ----------- |
| First mirror pass  | 11.5 s    | 659 MiB     |
| Unchanged pass     | 8.7 s     | 689 MiB     |
| `engine:compare`   | 8.5 s     | 240 MiB     |

The pass holds the whole snapshot in memory. Reading and writing one table at a time was tried
and peaked as high, since the largest tables dominate.

## Run it once

From a checkout with migrations applied (`deno task db:migrate`):

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  ENGINE_CODE_ROOT=$HOME/sync/code \
  deno task engine:mirror
```

| Variable                        | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `ENGINE_SQLITE_PATH`            | The old engine's file. Required: the pass stops without it.            |
| `ENGINE_CODE_ROOT`              | The folder of the checkouts. Unset, the checkouts step is skipped.     |
| `DB_HOST`, `DB_PORT`            | Where Postgres listens. They win over the values in `infra/envs/.env`. |
| `DB_USER`, `DB_PASS`, `DB_NAME` | The database login, read from `infra/envs/.env` when not set.          |

## Check parity

Each table's JSON line shows `source` equal to `target`. To compare the newest rows too, run the
same query on both sides:

```sh
sqlite3 -readonly ~/.local/state/agent-run/runs.sqlite \
  "SELECT count(*), max(started_at) FROM runs"
docker exec ringmaster-db psql -U app -d app \
  -c "SELECT count(*), max(started_at) FROM engine_runs"
```

Postgres prints the time in its own format; the instant is the same.

## Next

- [Ringmaster on the homelab](homelab.md#the-engine-mirror): install and check the timer.
- [The operator's dashboard](engine-overview.md): what the mirrored data shows.
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615).
