# Engine parity report

The parity report shows, for one UTC day, whether the new engine behaves like the old one: the
dashboard's data and costs, what each engine's queue chose, and the pushes each sent. The old instance is switched off
only after a clean report ([spy4x/ringmaster#59](https://github.com/spy4x/ringmaster/issues/59)).

**You need:** this instance's Postgres with its migrations applied and the mirror filling it
([engine-mirror.md](engine-mirror.md)), the shadow tick recording decisions
([engine-queue.md](engine-queue.md)), and read access to the old engine's SQLite file.

## Write the report

Run it right after a mirror pass, so the data compares the same moment on both sides:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  deno task engine:parity --day 2026-11-16 --markdown
```

Without `--markdown` it prints one JSON line, `{ "success": true, "output": <report> }` or
`{ "success": false, "error": … }`. The Markdown is meant for a GitHub comment. It writes every
`owner/repo#n` as code, so posting it adds no "mentioned" event to the issues it lists.

It reads both databases and writes to neither: SQLite is opened read-only, and Postgres is read in
read-only snapshots. It runs no program.

| Exit | When                                                              |
| ---- | ----------------------------------------------------------------- |
| 0    | The report was written, clean or not.                             |
| 1    | A read failed: a database is away, a query failed, a row is bad.  |
| 2    | `--day` is missing or not a real date, or an extra argument came. |

| Variable             | What it does                                                           |
| -------------------- | ---------------------------------------------------------------------- |
| `ENGINE_SQLITE_PATH` | The old engine's file. Required.                                       |
| `DB_HOST`, `DB_PORT` | Where Postgres listens. They win over the values in `infra/envs/.env`. |

## Data

Every dashboard view, run on the old SQLite file and on Postgres, as
[`engine:compare`](engine-mirror-views.md#compare-the-views) runs them. Each view shows its rows on each
side and how many rows only one side has, with the first 10 of them. A view whose columns differ
lists both column lists instead. The section also gives the time the snapshots were taken.

The views cover all time, not only the chosen day.

## Costs

`v_daily_spend` of that date on both sides, side by side per kind of session: sessions and dollars.
The view's day is the homelab's local day (Asia/Ho_Chi_Minh, UTC+7), so the row for `2026-11-16`
covers 17:00 UTC of the 15th to 17:00 UTC of the 16th. A kind one side lacks shows as `–`.

## Queue

The [shadow report](engine-shadow-report.md) of the same UTC day. Each issue
only one engine chose is marked **explained**, with its cause, or **unexplained**:

| Only in | Explained when                                                                           |
| ------- | ---------------------------------------------------------------------------------------- |
| old     | The new engine skipped the issue because its project had no lead slot, and no other issue of the project skipped for that reason ranked ahead of it in that tick. |
| old     | The new engine's pass before the start stopped at the overall ceiling of lead runs.      |
| new     | The old engine was already running the issue when the new engine chose it.               |

In the first two, the issue was first in line and the old engine took the free slot before the new
engine's next pass: passes come up to 10 minutes apart, and the mirror lags up to 5. The decision
read comes from the new engine's latest pass at or before the old start: the issue's row in that
pass, else that pass's stop. An older row on the issue does not count when a later pass before the
start wrote none, for example because it stopped for load. Everything else is unexplained:

- another issue of the project ranked ahead in that tick (the report names it);
- the new engine has no decision row for the issue;
- a later pass than the issue's row stopped for another reason than the ceiling, such as load (the
  report names the reason), or did not stop yet wrote no row on the issue;
- its decision in that pass was something else, such as `waiting` or a skip for another reason;
- the old engine was not running an issue only the new engine chose, which includes a gate-sweep
  `would_start` row for a PR the old engine merged in code without a run.

A day with no tick decisions proves nothing, so its queue section is never clean.

## Pushes

The ntfy pushes the old engine sent that UTC day (`engine_pushes`) against those the new engine
would have sent from the same facts, built with the new engine's own push code:

- each run that ended that day: its answer's alert, injection and good-news pushes. Good news stops
  at 3 per engine day (Asia/Ho_Chi_Minh), counted from that engine day's start, so runs that ended
  the evening before (UTC) count too;
- each `over100` event: the run's over-$100 warning;
- each `decision` ask: the `<project>: decision needed` push;
- one `Background lead digest`, which the old daily report sends at 02:00 UTC.

Pushes match by kind and title, whatever their times. The section counts each kind on both sides
and lists every push only one side has, **explained** or **unexplained** with its cause. An old
`Push held back` (the secret scan withheld its text) matches the new push of the same kind for the
same run.

| Only in | Explained when                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| either  | It is within 10 minutes of the day's start or end, and its partner lies just across that edge.                                       |
| old     | It names a run and its title is none the new engine's rules send: a run's own `agent-run push`, which `engine:push` sends after the move. |
| new     | It is good news, and the old engine had already sent 3 good-news pushes that engine day before it: the old cap counted manual pushes too. |

Everything else is unexplained. An old push from a rule the new engine does not have yet names that
rule: the pause after failed ticks, the idle-project hold (`<project>: nothing the lead can start`),
the empty queue (`Background lead: nothing to start`), `Milestone done: …`, a milestone stuck on a
blocker, and `Background lead: gh failed in …`. A held-back push with no new push of its kind for its
run stays unexplained too, since its real title is unknown.

## The verdict

Each section is **clean** or **differs**. Data is clean when no view differs. Costs are clean when
every kind matches on both sides. The queue and the pushes are clean when every difference is
explained. The report is clean only when all four are.

## Size

The data section holds every view in memory, as `engine:compare` does
([engine-mirror-views.md](engine-mirror-views.md#size)). On the homelab's data of 2026-11-17 (120,363 rows in
`v_slow_steps`), the whole report took 32 seconds and peaked at 467 MiB. The queue reads one day of
decision rows; the pushes read about 31 hours of pushes and ended runs (from the start of the
engine day before) and one day of events and asks. The report itself stays small: at most 10
differing rows per view and side, and the Markdown cuts any cell after 300 characters. That day's
JSON was 67 KB.

## Next

- [Engine queue](engine-queue.md): the shadow tick whose decisions the queue section reads.
- [Mirror the old engine's data](engine-mirror.md): the views the data section compares.
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615).
