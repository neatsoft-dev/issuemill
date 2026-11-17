# Engine queue

The new engine's queue and its tick, in shadow mode
([spy4x/ringmaster#55](https://github.com/spy4x/ringmaster/issues/55)). Each tick works out what
the old engine's tick would start now and records it as decision rows. It starts nothing: no
`claude`, no unit, no run. `engine:shadow-report` compares its decisions with what the old engine
did ([below](#compare-with-the-old-engine)); the handover that lets it start runs is
spy4x/ringmaster#60.

**You need:** this instance's Postgres with its migrations applied, the mirror filling the
`engine_*` tables ([engine-mirror.md](engine-mirror.md)), and `gh` signed in on the `PATH`.

```sh
deno task engine:tick
```

It prints one JSON line, `{ "success": true, "output": { "tickId", "decisions", "queue", "waiting" } }` or
`{ "success": false, "error": … }`, and exits with 0, 1 on a failure, or 2 when given an argument.

## What it reads

- **From the mirror, read only:** `engine_meta` (`paused`, `daily_budget_usd`, `max_leads`,
  `usage_cache`, each `planner_order:<repo>` and each `planner_input:<repo>`), `engine_projects`
  with `engine_project_limits`, `engine_runs` for today's spend, the runs still running and the
  parked ones, `engine_events` for continuations and refusals, and `engine_queue` for the issues
  the old engine's queue claimed. A missing row means the old engine's default. A lead limit set
  in this instance (`project_lead_limits`, [engine-projects.md](engine-projects.md#set-the-lead-limit))
  is not read: until the handover the tick obeys the old engine's limits, so its decisions stay
  comparable with the old engine's. The handover switches the tick and the dispatcher to
  `v_lead_limits`. A daily budget set here (`daily_budget`,
  [engine-overview.md](engine-overview.md#set-the-daily-budget)) is not read either, for the same
  reason; the handover switches the tick's budget stop to it too. A planner order
  that is no list of `owner/repo#n` fails the tick. A planning input that is no
  `{ at, refs }` with a readable time and a list of `owner/repo#n` counts as missing, so the
  repository is planned again.
- **The usage cache only.** The tick never runs `claude -p /usage`. A cache that is missing,
  unreadable or older than 15 minutes counts as unreadable, which stops nothing, as in the old
  engine.
- **GitHub through `gh`:** the open issues and milestones of each focus repository, the open
  issues of `spy4x/dotfiles` and `spy4x/ringmaster` for tooling fixes, and, for each item the pass
  reaches, its issue, what blocks it, its parent and the issues it needs first. Where a focus
  repository has `in-progress` issues, its open pull requests and each such issue's timeline, to
  find stale claims; for each waiting item, whether the issues it waits on are still open. Every
  answer is checked against its expected shape, and every call has a deadline. At most every 10
  minutes, every registered repository's open issues and pull requests for "Waiting on you"
  ([engine-waiting.md](engine-waiting.md)). The tick never writes to GitHub.

## One pass

First, outside the pass's transaction and before the stops, **what waits on the owner**: GitHub's
"Waiting on you" read, at most every 10 minutes, mirrored into asks, and the run decisions whose
item moved on closed ([engine-waiting.md](engine-waiting.md#the-tick-step)). It never fails the
pass; what it did is the output's `waiting`.

The rest runs in one transaction; another tick running at the same time makes this one answer
`another tick runs` and write nothing.

1. **The stops**, in the old engine's order: paused, today's spend at the budget, the overall
   ceiling reached, session usage at 90% or weekly at 95%, the 1-minute load average above the
   CPU count. The first that holds is one `stopped` row, and the pass ends. The load is this
   machine's, read from `/proc/loadavg`; where that file cannot be read, the load stops nothing,
   as in the old engine.
2. **Parked runs**, oldest first: top-level lead runs that ended `parked` with a handoff, that the
   old engine's queue did not claim, not yet continued and refused fewer than twice. A full
   ceiling ends the pass with a `stopped` row. A run the old engine would refuse (a model it does
   not know, another writing run in its folder, another run on its issue, an issue not by
   `spy4x`) or whose project has no lead slot is `skipped`; else `would_continue`, which takes a
   slot. A continuation is never exclusive and never an unblock item. A ceiling that the
   continuations filled ends the pass here.
3. **No project with a lead limit above 0** is a `stopped` row, and the pass ends.
4. **The queue**, planned again from GitHub only when the old engine would plan again: no item
   is queued, there is no plan yet, the list of focus repositories changed, a focus repository's
   current milestone or its set of open issues changed, the set of `p1-critical`, `p1-tooling`
   and `p2-high` tooling candidates changed, or the plan is 7 days old. Otherwise the queue keeps
   its order: an issue raised from `p4-low` to `p3-medium` waits for the next plan. Before that,
   each waiting item whose issue changed on GitHub after its row, or one of whose blockers is
   closed, is queued again. An `in-progress` issue is no candidate unless its claim is stale (no
   new label and no commit on a pull request that works on it for 24 hours, and no running run
   works on it) or the old engine's queue claimed it. The plan is
   the old engine's (`p1-critical`, `p1-tooling`, `p2-high` tooling fixes, the due-first
   milestone, else the backlog, in the planning run's order). New issues are queued, items the
   plan no longer holds are dropped, waiting items stay waiting. Every tick, planned or not, what
   a waiting focus item waits on in another repository is queued first as an unblock item (source
   `unblock:<item>`, rank 0), outside its project's lead limit, and the `exclusive` label is
   copied onto the items.
5. **Planning runs**: each focus repository with two candidates or more, whose last planning input
   is missing, 7 days old, or lacks one of them, and with no planning run of its project running.
   No lead slot is `skipped`; else `would_plan`, which takes a slot.
6. **Each queued item by rank** gets one row:
   - `skipped`: no lead slot (its project's limit, or an exclusive item holds the project), `gh`
     could not read what blocks it, it names more than 50 issues it needs first, or another run
     works on it;
   - `dropped`: `gh` could not read it, it is closed, or it is no longer a candidate;
   - `waiting`: it is blocked by open issues (GitHub's "blocked by" and its "Needs first" and
     blocker lines), listed in `waits_on`;
   - `stopped`: its project is off shadow mode, see below;
   - `would_start`: it takes a slot in its project and under the ceiling, as a started run would.
     An item whose `in-progress` claim is stale says so in its reason; an unblock item outside the
     focus checks its own claim.

   A full ceiling ends the pass with a `stopped` row. A pass that would start nothing ends with
   one too.

The planning runs and continuations are decisions only: the old engine starts both, and records
its own `refused` and `continued` events. The old engine's `AGENT_RUN_PLAN=off` is not ported,
since this repository has no environment setting for the tick.

Not here yet: answers, leases, merges and holds (spy4x/ringmaster#56 and later).

## When a pass runs

The dispatcher, `deno task engine:dispatch`, runs passes on the homelab, the way the old
dashboard's dispatcher runs the old tick ([homelab.md](homelab.md#the-engine-dispatcher)). Every
15 seconds it reads the mirror: the running lead and planning runs, the mirrored project limits
(not those set here, as the tick), and the
`paused` and `max_leads` settings. A slot is free when the engine is not paused, the overall
ceiling is not full, and some registered project runs fewer lead slots than its limit, counted as
the tick counts them. With a free slot, a pass runs on the first read, at once after a settings
change, 10 seconds after a lead run ends, and every 5 minutes while the slot stays free. With no
free slot, a pass still runs every 10 minutes, so what waits on the owner stays fresh. The mirror
copies the old engine every 5 minutes, so a pass can come that much after the old engine's.

Each pass is one shadow tick in the dispatcher's own process, on its Postgres pool, and logs the
tick's JSON on one line prefixed `dispatcher:`. The task holds `engine:tick`'s permissions, so it
may run `gh` and nothing else. SIGTERM or SIGINT stops it after the current pass.

## Compare with the old engine

```sh
deno task engine:shadow-report --day 2026-11-12             # one JSON line
deno task engine:shadow-report --day 2026-11-12 --markdown  # a report to post on GitHub
```

It reads Postgres only, in one read-only snapshot, and runs no program. The day is UTC, from
00:00 to 24:00. It exits with 0, 1 when the read fails, or 2 for a missing, impossible or extra
argument, which reads nothing.

- **The window** runs from the day's first tick decision to its last, and the report prints it.
  The old engine's starts outside it are counted per project, never called differences. A day
  with no tick decision answers an empty report that says so.
- **The new engine's choices:** the issues with a `would_start` or `would_continue` row in the
  window, once each, with the first such row's time, rank and reason.
- **The old engine's choices:** the issues of its lead runs (`engine_runs` named `tick`) started in
  the window, with the first start and the number of starts.
- **Both** holds an issue both chose in the window, whatever the order. An old start up to 10
  minutes before the new engine's first choice of the issue counts too, even before the window,
  since the mirror copies every 5 minutes. **Only new** and **only old** hold the rest.

Each issue carries two reasons. The new engine's is its choice; for an issue only the old engine
started, its latest row on the issue at or before that start (its kind, rank, reason and
`waits_on`), else a `stopped` row of the tick before the start that holds every project or this
one, else `no decision row`; with the time of that row. The old engine's is its `engine_queue`
entry as it stands now (source, rank, status) or `not in the old queue`, plus `after a parked run`
when its run of the issue before was parked. For an issue only the new engine chose, it also says
whether the old engine was already running the issue then, the usual reason. The mirrored start
events are cut to 300 characters and hold no reason, so the report does not read them.

In the JSON, a line only the old engine started also carries `newDecision`, the row its reason
names as data (tick, time, kind, rank, and `noSlot` when it was held for a lead slot), and a line
only the new engine chose carries `oldRunningSince`. The [parity report](engine-parity.md) reads
them to mark each difference explained or not.

## Tables

| Table            | What it holds                                                                      |
| ---------------- | ---------------------------------------------------------------------------------- |
| `queue_items`    | One row per issue: rank, status (1 queued, 2 waiting, 3 dropped), reason, blockers |
| `tick_decisions` | One row per decision (kind 1–7), all rows of a tick sharing `tick_id`              |
| `queue_projects` | Per project, `shadow`; a project without a row is in shadow mode                   |
| `queue_plan`     | One row: the last plan's hashes and time, which decide when to plan again          |

A project set to `shadow = false` still starts nothing: its items get `stopped` with the reason
"live starts arrive with the handover (spy4x/ringmaster#60)".

## Code

`libs/server/engine-queue/`: `mirror.ts` reads the inputs, `stops.ts` the stops, `github.ts` the
`gh` port, `plan.ts` and `build.ts` the queue, `refs.ts` the blockers in issue text, `stale.ts`
the stale claims, `room.ts` the lead slots, `parked.ts` the continuations, `planners.ts` the
planning runs, `tick.ts` the pass, `store.ts` the tables, `cli.ts` the command, `dispatcher.ts`
when a pass runs, and `shadow-report.ts` with `shadow-report-cli.ts` the comparison and its
command. The tick takes no runner; `engine:tick` and `engine:dispatch` may run `gh` and nothing
else (`--allow-run=gh`), and `engine:shadow-report` runs nothing. Tests: the unit tests beside the
code, and `tests/integration/engine-queue.integration.test.ts`,
`tests/integration/engine-dispatcher.integration.test.ts` and
`tests/integration/engine-shadow-report.integration.test.ts` on Postgres.
