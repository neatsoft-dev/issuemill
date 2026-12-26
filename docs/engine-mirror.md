# Mirror the old engine's data

The engine mirror gives this instance a current copy of the old Issuemill's state, so its screens
and the shadow tick work on real data. The old engine starts no more leads, but its `agent-run`
command still records lessons, pushes and a few runs from sessions outside this engine, so the copy
still gains rows. It copies one way, from the old engine's SQLite file into
Postgres, and never writes to that file.

**You need:** this instance's Postgres with its migrations applied, and read access to the old
engine's file, which `ENGINE_SQLITE_PATH` in the installation's env file names
(`~/.local/state/agent-run/runs.sqlite` on the owner's host).

## What it does

One pass, every 5 minutes from a systemd timer ([homelab-engine-data.md](homelab-engine-data.md#the-engine-mirror)):

1. Opens the SQLite file read-only, so SQLite refuses any write.
2. Reads all 18 tables and `pr_stats` in one read transaction, so they come from one moment of
   the file.
3. Checks every row against its column types. One bad row fails the pass, and the error names its
   table and key.
4. In one Postgres transaction, deletes the rows whose key left SQLite, then inserts new rows and
   updates the rows that differ. An unchanged row is neither rewritten nor locked. In the same
   transaction it fills the empty PR fields from `pr_stats` (below).
5. Prints one JSON line per table: rows in SQLite (`source`), rows in Postgres after the pass
   (`target`), and how many were `inserted`, `updated` and `deleted`. The `pr_stats` line
   counts the rows filled in `updated`; its `inserted` and `deleted` are always 0.

A failed pass exits with 1 and leaves Postgres as it was. A second pass right after a first one
reports zeros everywhere. Two passes started together run one after the other.

## What is mirrored

Each old table `<name>` becomes `engine_<name>`, with the same keys, columns and constraints.
These 18 tables are mirrored:

```text
runs  events  queue  projects  project_limits  project_priorities  limit_changes  budget_changes
load_holds  waiting  waiting_checks  asks  issue_links  lessons  pushes  red_mains  releases  meta
```

`meta` carries the old engine's `import_since`, which the transcript import starts from.

The transcript tables have the same shape in Postgres but are not mirrored: the
[transcript import](engine-import.md) writes them from Claude Code's transcripts. They are:

```text
sessions  messages  api_calls  tool_calls  transcript_files  session_prs
```

Nor is `pr_stats` mirrored: the import reads it from GitHub
([engine-import.md](engine-import.md#pr-stats)) and owns the rows of `engine_pr_stats`. The
mirror copied them before the old engine added `title`, `merge_commit` and `main_ci`, and the
import reads GitHub only for the PRs it sees now, so each pass fills those three fields of older
PRs from the old file, matched by `url`
([spy4x/ringmaster-prototype#412](https://github.com/spy4x/ringmaster-prototype/issues/412)):

- an empty (NULL) field takes the old file's value;
- a `pending` `main_ci` takes the old file's state when that is set and not `pending`, since
  the import stops reading a merge after 3 days;
- any other value stays: the import's answer from GitHub wins;
- no row is inserted or deleted, and a URL on one side only is skipped. Only rows that change are
  written, so a second pass fills nothing.
Session ids stay `TEXT`: a lead's is `<run id>:<agent id>`, an interactive session's a bare UUID.

`events` and `load_holds` have no key in SQLite. Their rows are keyed by the SQLite rowid, in
`source_rowid`. The engine tables have no foreign keys: the old file does not enforce its own.

## Checkouts

After the pass, the mirror records which repositories have a checkout on this machine, for "Add
project" ([engine-projects.md](engine-projects.md)). The API runs in a container that cannot see
the host's code folder, so it reads this list instead.

The mirror checks each folder directly under `ENGINE_CODE_ROOT` against its configured repository
([`ENGINE_CHECKOUTS`](engine-projects.md#what-it-checks)). It records the repository name even when
the folder has a different name.

- the entry is a folder: a symbolic link or a file is skipped;
- the name matches `^[A-Za-z0-9_][\w.-]{0,99}$`, so it is never `.`, `..` or starts with `-`;
- `<root>/<folder>/.git/config` has a `url` in a `[remote "…"]` section naming `<owner>/<name>`,
  over SSH (`git@github.com:`) or HTTPS (`https://github.com/`), with or without `.git`, the
  name's case included. Only that file is read: no `git` process, no GitHub call. A worktree,
  whose `.git` is a file, and a missing or unreadable config are skipped.

The names replace the rows of `engine_checkouts (name, seen_at)` in one transaction: a name already
there keeps its row unwritten, so `seen_at` is when it was first recorded. One JSON line reports
them: `{"msg":"engine-mirror checkouts","checkouts":7,"inserted":0,"deleted":0}`.
With `ENGINE_CODE_ROOT` unset, the line says the step was skipped and the last list stays. A root
that does not exist fails the step, keeps the last list, and makes the run exit with 1, so a wrong
path never empties the list. A failed mirror pass still records the checkouts, and the run exits
with 1 either way.

## Change notifications

A pass that inserted, updated or deleted at least one row sends a Postgres notification on the
channel `engine_change`, with the payload `{"changed": <rows>, "schema": "<schema>"}`, the schema it wrote (`current_schema()`), so a listener on a database that other schemas share, such as parallel integration tests, can tell its own notifications apart. It is sent inside the pass's
transaction, so it goes out at the commit and never after a rollback. An unchanged pass sends
nothing.

The API discards the pages it keeps in memory as soon as it hears a notification on that channel.
It batches notifications for one second, then sends one hint to every operator's sockets. An open
dashboard reads the overview again
([engine-overview.md](engine-overview.md#live-updates)). A payload that is not a whole number of
at least 1 is dropped.

The [transcript import](engine-import.md) announces on the same channel, after a pass that changed
rows, and so do a run's writes ([engine-runs.md](engine-runs.md#units-and-state)), a tick pass that
took the lock, a red main's claim, fix-issue link and removal, and every release save that changed
a row ([engine-queue.md](engine-queue.md#what-a-pass-writes)), and the tick's
[waiting read](engine-waiting.md#the-tick-step) after a call that changed rows.

The channel is shared by everything connected to the same database, so a second instance on that
database hears the same notifications.

## Run it once

From a checkout with migrations applied (`deno task db:migrate`):

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  ENGINE_CODE_ROOT=/srv/code \
  deno task engine:mirror
```

| Variable                        | What it does                                                           |
| ------------------------------- | ---------------------------------------------------------------------- |
| `ENGINE_SQLITE_PATH`            | The old engine's file; the mirror unit reads it from the env file and sets no default. Empty, or no file there (an installation with no old engine): the copy is skipped with an `engine-mirror skipped` line, and the checkouts are still recorded. |
| `ENGINE_CODE_ROOT`              | The folder of the checkouts. Unset, the checkouts step is skipped.     |
| `DB_HOST`, `DB_PORT`            | Where Postgres listens. They win over the [env file](development.md#env-files)'s. |
| `DB_USER`, `DB_PASS`, `DB_NAME` | The database login, read from the [env file](development.md#env-files) when not set.          |

## Check parity

Each table's JSON line shows `source` equal to `target`, except `pr_stats`, whose rows the
import owns. To compare the newest rows too, run the
same query on both sides:

```sh
sqlite3 -readonly ~/.local/state/agent-run/runs.sqlite \
  "SELECT count(*), max(started_at) FROM runs"
docker exec ringmaster-db psql -U app -d app \
  -c "SELECT count(*), max(started_at) FROM engine_runs"
```

Postgres prints the time in its own format; the instant is the same.

To compare the dashboard views and the type rules too, see
[Compare the mirror's views with the old engine](engine-mirror-views.md).

## Next

- [Fill the engine's data on the host](homelab-engine-data.md#the-engine-mirror): install and
  check the timer.
- [Compare the mirror's views with the old engine](engine-mirror-views.md): types, views and
  `engine:compare`.
- [The operator's dashboard](engine-overview.md): what the mirrored data shows.
