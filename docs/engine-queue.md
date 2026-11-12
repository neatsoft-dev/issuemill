# Engine queue

The new engine's queue and its tick, in shadow mode
([spy4x/ringmaster#55](https://github.com/spy4x/ringmaster/issues/55)). Each tick works out what
the old engine's tick would start now and records it as decision rows. It starts nothing: no
`claude`, no unit, no run. Comparing its decisions with what the old engine did is
spy4x/ringmaster#175; the handover that lets it start runs is spy4x/ringmaster#60.

**You need:** this instance's Postgres with its migrations applied, the mirror filling the
`engine_*` tables ([engine-mirror.md](engine-mirror.md)), and `gh` signed in on the `PATH`.

```sh
deno task engine:tick
```

It prints one JSON line, `{ "success": true, "output": { "tickId", "decisions", "queue" } }` or
`{ "success": false, "error": … }`, and exits with 0, 1 on a failure, or 2 when given an argument.

## What it reads

- **From the mirror, read only:** `engine_meta` (`paused`, `daily_budget_usd`, `max_leads`,
  `usage_cache` and each `planner_order:<repo>`), `engine_projects` with `engine_project_limits`,
  and `engine_runs` for today's spend and the runs still running. A missing row means the old
  engine's default. A planner order that is no list of `owner/repo#n` fails the tick.
- **The usage cache only.** The tick never runs `claude -p /usage`. A cache that is missing,
  unreadable or older than 15 minutes counts as unreadable, which stops nothing, as in the old
  engine.
- **GitHub through `gh`:** the open issues and milestones of each focus repository, the open
  issues of `spy4x/dotfiles` and `spy4x/ringmaster` for tooling fixes, and, for each item the pass
  reaches, its issue, what blocks it, its parent and the issues it needs first. Every answer is
  checked against its expected shape. The tick never writes to GitHub.

## One pass

All in one transaction; another tick running at the same time makes this one answer
`another tick runs` and write nothing.

1. **The stops**, in the old engine's order: paused, today's spend at the budget, the overall
   ceiling reached, session usage at 90% or weekly at 95%, the 1-minute load average above the
   CPU count, no project with a lead limit above 0. The first that holds is one `stopped` row,
   and the pass ends. The load is this machine's, read from `/proc/loadavg`; where that file
   cannot be read, the load stops nothing, as in the old engine.
2. **The queue**, planned again from GitHub only when the old engine would plan again: no item
   is queued, there is no plan yet, the list of focus repositories changed, a focus repository's
   current milestone or its set of open issues changed, the set of `p1-critical`, `p1-tooling`
   and `p2-high` tooling candidates changed, or the plan is 7 days old. Otherwise the queue keeps
   its order: an issue raised from `p4-low` to `p3-medium` waits for the next plan. The plan is
   the old engine's (`p1-critical`, `p1-tooling`, `p2-high` tooling fixes, the due-first
   milestone, else the backlog, in the planning run's order). New issues are queued, items the
   plan no longer holds are dropped, waiting items stay waiting. Every tick, planned or not, what
   a waiting focus item waits on in another repository is queued first as an unblock item (source
   `unblock:<item>`, rank 0), outside its project's lead limit, and the `exclusive` label is
   copied onto the items.
3. **Each queued item by rank** gets one row:
   - `skipped`: no lead slot (its project's limit, or an exclusive item holds the project), `gh`
     could not read what blocks it, it names more than 50 issues it needs first, or another run
     works on it;
   - `dropped`: `gh` could not read it, it is closed, or it is no longer a candidate;
   - `waiting`: it is blocked by open issues (GitHub's "blocked by" and its "Needs first" and
     blocker lines), listed in `waits_on`;
   - `stopped`: its project is off shadow mode, see below;
   - `would_start`: it takes a slot in its project and under the ceiling, as a started run would.

   A full ceiling ends the pass with a `stopped` row. A pass that would start nothing ends with
   one too.

Not here yet: the planning run, continuing parked runs, stale claims, requeueing waiting items
and the dispatcher (spy4x/ringmaster#174); waiting checks, answers, leases, merges and holds
(spy4x/ringmaster#56 and later).

## Tables

| Table            | What it holds                                                                      |
| ---------------- | ---------------------------------------------------------------------------------- |
| `queue_items`    | One row per issue: rank, status (1 queued, 2 waiting, 3 dropped), reason, blockers |
| `tick_decisions` | One row per decision, all rows of a tick sharing `tick_id`                         |
| `queue_projects` | Per project, `shadow`; a project without a row is in shadow mode                   |
| `queue_plan`     | One row: the last plan's hashes and time, which decide when to plan again          |

A project set to `shadow = false` still starts nothing: its items get `stopped` with the reason
"live starts arrive with the handover (spy4x/ringmaster#60)".

## Code

`libs/server/engine-queue/`: `mirror.ts` reads the inputs, `stops.ts` the stops, `github.ts` the
`gh` port, `plan.ts` and `build.ts` the queue, `refs.ts` the blockers in issue text, `tick.ts` the
pass, `store.ts` the tables and `cli.ts` the command. The tick takes no runner; `engine:tick` may
run `gh` and nothing else (`--allow-run=gh`). Tests: the unit tests beside the code, and
`tests/integration/engine-queue.integration.test.ts` on Postgres.
