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
The transcript tables come in a later step ([spy4x/ringmaster#50](https://github.com/spy4x/ringmaster/issues/50)).

`events` and `load_holds` have no key in SQLite. Their rows are keyed by the SQLite rowid, in
`source_rowid`. The engine tables have no foreign keys: the old file does not enforce its own.

## Type mapping

| SQLite                              | Postgres                  | Rule                                                  |
| ----------------------------------- | ------------------------- | ----------------------------------------------------- |
| `TEXT` id holding a UUID            | `UUID`                    | Lowercase                                             |
| ISO 8601 `TEXT` time                | `TIMESTAMPTZ(3)`          | UTC (`Z`), at most milliseconds, a real date          |
| `TEXT` holding JSON                 | `JSONB`                   | Must parse. Key order and spaces are not kept         |
| `INTEGER` 0 or 1                    | `BOOLEAN`                 | Any other value fails the pass                        |
| `runs.budget_usd REAL`              | `runs.budget_micros INT8` | Millionths of a dollar, exact, or the pass fails      |
| `INTEGER` (micros, offsets, tokens) | `INT8`                    | A safe integer                                        |
| Any other `INTEGER`                 | `INT4`                    | Must fit 32 bits                                      |
| `REAL`                              | `FLOAT8`                  | Finite                                                |
| `TEXT`                              | `TEXT`                    | No NUL character                                      |

The JSON columns are `runs.allow`, `runs.result`, `queue.waits_on`, `queue.merges` and
`asks.options`. `budget_changes.old` and `new` are whole dollars, integers in SQLite too.

## Run it once

From a checkout with migrations applied (`deno task db:migrate`):

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  deno task engine:mirror
```

| Variable                        | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `ENGINE_SQLITE_PATH`            | The old engine's file. Required: the pass stops without it.            |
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
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615).
