# Compare the shadow tick with the old engine

The shadow report lists, for one UTC day, which issues the new engine's shadow tick chose and
which the old engine started, side by side.

**You need:** this instance's Postgres with its migrations applied, the mirror filling it
([engine-mirror.md](engine-mirror.md)), and the shadow tick recording decisions
([engine-queue.md](engine-queue.md)).

## Run it

From a shell on the host, set `DB_HOST=127.0.0.1 DB_PORT=5442` first: the task's network
permission is built from those two variables before the env file loads, so without them it fails
with "invalid empty port".

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:shadow-report --day 2026-11-12             # one JSON line
deno task engine:shadow-report --day 2026-11-12 --markdown  # a report to post on GitHub
```

It reads Postgres only, in one read-only snapshot, and runs no program. The day is UTC, from 00:00
to 24:00. It exits with 0, 1 when the read fails, or 2 for a missing, impossible or extra argument,
which reads nothing.

## What it compares

- **The window** runs from the day's first tick decision to its last, and the report prints it.
  The old engine's starts outside it are counted per project, never called differences. A day
  with no tick decision answers an empty report that says so.
- **The new engine's choices:** the issues with a `would_start`, `start` or `would_continue` row in the
  window, once each, with the first such row's time, rank and reason. That includes the gate
  sweep's `would_start` rows (reason `gate-sweep: …`, [engine-queue.md](engine-queue.md#one-pass)),
  so a PR the old engine merged in code without a run is **only new**.
- **The old engine's choices:** the issues of its lead runs (`engine_runs` named `tick`) started in
  the window, with the first start and the number of starts.
- **Both** holds an issue both chose in the window, whatever the order. An old start up to 10
  minutes before the new engine's first choice of the issue counts too, even before the window,
  since the mirror copies every 5 minutes. **Only new** and **only old** hold the rest.

The report leaves out the tick's red-main rows (`would_hold_merge`, `would_file_fix`, `would_alert`
and `would_release`) and its release rows (`would_hold_release` and `would_release_step`,
[engine-queue.md](engine-queue.md#one-pass)): they say nothing about whether an item would start.

## The reasons

Each issue carries two reasons, each with the time of the row it comes from.

The new engine's reason is its choice. For an issue only the old engine started, it is the tick's
latest row on the issue at or before that start: its kind, rank, reason and `waits_on`. With no
such row, it is a `stopped` row of the tick before the start that holds every project or this one.
With neither, it is `no decision row`.

The old engine's reason is its `engine_queue` entry as it stands now (source, rank, status, and
`merges pending` when its `merges` column is set), or `not in the old queue`. It adds `after a parked run` when its run of the issue before was parked.
For an issue only the new engine chose, it also says whether the old engine was already running
the issue then, the usual reason. The mirrored start events are cut to 300 characters and hold no
reason, so the report does not read them.

In the JSON, a line only the old engine started also carries `newDecision`: the row its reason
names, as data (tick, time, kind, rank, and `noSlot` when it was held for a lead slot). A line only
the new engine chose carries `oldRunningSince`, `newGateSweep`: true when the choice is a gate-sweep
start, and `oldMergedInCode`: true when the choice is a gate-sweep start and the old queue row has
pending merges or is `done`. The [parity report](engine-parity.md) reads them to
mark each difference explained or not.

## Code

`libs/server/engine-queue/shadow-report.ts` builds the comparison, and `shadow-report-cli.ts` is
its command. `engine:shadow-report` runs no program. Tests: `shadow-report.test.ts` beside the
code, and `tests/integration/engine-shadow-report.integration.test.ts` on Postgres.

## Next

- [Engine parity report](engine-parity.md): the day's verdict, built on this comparison.
- [Engine queue](engine-queue.md): how the tick makes the decisions compared here.
