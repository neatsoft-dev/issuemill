## Limit full CI per repository

`ENGINE_CI_PENDING_REPO_LIMIT` limits the starts of full CI. It defaults to 6 when
unset or blank; a value that is not a whole number of 0 or more stops the engine, naming the
variable. The merge sweep reads Woodpecker's `queue/info` once on demand and counts the pending and
waiting-on-dependencies workflows per `repo` label, skipping entries without one. A PR counts as
its required `ci/woodpecker/` checks, at least one (GitHub Actions checks never use that server). It
proceeds when its workflows fit within the limit on top of the repository's queued and
already-admitted ones, or when the repository has none queued; otherwise the sweep leaves that
repository's `[WIP]` titles and missing-check body edits for the next sweep. Set 0 to start one PR
only when the repository has no workflows queued. If the read fails, the sweep counts from zero.

## Set the CPU limit

The command `engine.load_limits.set` sets the CPU pressure above which a pass starts no new work:

```json
{ "value": { "pressure": 60 }, "expected": { "pressure": 40 } }
```

`pressure` is a CPU pressure in percent, a whole number from 0 to 100, where 0 turns the limit off.
`expected` holds the limit the page showed. Who may send it, the idempotency key and the same-origin
check are as for the lead limit ([engine-projects.md](engine-projects.md#set-the-lead-limit)). The
answers, in order:

| Answer | Code                  | When                                                                                         |
| ------ | --------------------- | -------------------------------------------------------------------------------------------- |
| 400    | `LOAD_LIMITS_INVALID` | The payload is not exactly `{ value, expected }`, each with the key `pressure` and no other, `value` in the range above and `expected` a whole number from 0. |
| 409    | `LOAD_LIMITS_CHANGED` | The limit now is neither `expected` nor `value`; `details.current` holds it.                 |
| 200    |                       | `{ limits, previous }`: the limit now and the one before.                                    |

The first set sends the current limit from `engine_load_limits`, or the default, as `expected`.
A `value` equal to the limit now writes nothing, whatever
`expected` says, so a retry of a change that landed answers 200 again. Undo is the same command
with `value` and `expected` swapped. A change writes the `engine_load_limits` row (the limit, who
set it and when), an `audit_events` row of kind `engine.load_limits_set` with `{ old, new }` in
`details`, and an engine change notification. Two sets at once take one lock, so the second
answers 409, or 200 unchanged.

On the owner's 16-thread host the limit is 60
([#1903](https://github.com/spy4x/issuemill/issues/1903)). On 2026-12-23 one small unit test file
took 0.9 seconds there at a pressure of 13%, 2.2 seconds at 50% and 3.7 seconds at 81% (one run
each). The earlier limit of 95 held nothing on 2026-12-22, when the pressure passed 60 for 258
minutes and 95 for only 4.

Only a pass with a live project reads the row; with no project live, the tick keeps the mirrored
limit, like every other setting. The set never writes the mirrored `engine_meta` nor the old
engine's file. The Limits page shows and sets it ([limits-page.md](limits-page.md)); the
command also goes over the socket or `POST /api/call/engine.load_limits.set`.

## Set the priorities

The command `engine.priorities.set` sets the engine's own project priorities, all at once, as the
old engine's Priorities page does. The SPA's [Priorities page](priorities-page.md) sends it with
every part the owner can edit there:

```json
{
  "value": {
    "order": ["seed", "shop"],
    "weights": { "seed": 3, "shop": 1 },
    "waitHours": 6
  },
  "expected": {
    "order": ["shop", "seed"],
    "weights": { "seed": 1, "shop": 1 },
    "waitHours": 6
  }
}
```

`value.order` lists each editable project once, in order. A project belongs to one of
the writer's groups, or to no group (an administrator sees those): the registered ones (mirrored or
added here) and those known only from runs, the queue or a lead limit; `weights` gives each of them
a whole number from 0 to 10 and names no other; `waitHours`, the longest wait, is whole hours from 0
to 48, 0 for off. `expected` holds the priorities the page showed. Who may send it, the idempotency
key and the same-origin check are as for the lead limit
([engine-projects.md](engine-projects.md#set-the-lead-limit)).

After a rename, only the [name that controls automation](engine-projects.md#set-a-project-live)
appears in the order and weights. A list containing an earlier name is invalid. Its old priority
row stays untouched.

The writer sees and sets only their groups' projects (spy4x/issuemill#1232). Every other project
keeps its place in the order and its weight: the writer's projects fill the places
theirs held, in `value.order`'s order. No answer names another group's project, and a `value`
naming one is `PRIORITIES_INVALID` like any other that breaks a rule. The longest wait is
host-wide, like the pause and the limits, so any administrator sets it. Someone who
sees every group, and the host's command line, set the whole list. The answers, in order:

| Answer | Code                 | When                                                                                          |
| ------ | -------------------- | --------------------------------------------------------------------------------------------- |
| 400    | `PRIORITIES_INVALID` | The payload is not exactly `{ value, expected }`, each with the three keys and no other, or `value` breaks a rule above. |
| 409    | `PRIORITIES_CHANGED` | The writer's part of the priorities now is neither `expected` nor `value`; `details.current` holds it. |
| 200    |                      | `{ priorities, previous }`: the writer's part of the priorities now and before.               |

The priorities now are the ones set here once the `engine_priority_policy` row exists: the order by
`project_priorities.position`, a project without a row after them in the known order, each weight (1
without a row), and the policy's wait. The known order is the registered projects in registration
order, then every other project Projects lists, in that page's order (most runs first, then by
name). Saving gives such a project its `project_priorities` row like any other. Since it has no
repository, the queue leaves it out of the focus until it is registered. Before the first set the
priorities follow the known order, with weight 1 unless imported and a six-hour wait. The first set
sends those as `expected`. A `value` equal to the priorities now writes nothing, whatever `expected`
says. A change writes the policy row and every ordered project's row in one transaction, plus an
`audit_events` row of kind `engine.priorities_set` with `{ old, new }` in `details`, and an engine
change notification. Two sets at once take one lock.

The import of the old engine's priorities never overwrites what is saved. Once the policy row
exists, a replay of the settings migration keeps every saved weight, position and the
policy, and brings in no project the old engine added since. Before the first policy row, a replay
keeps every row already here, a weight edited here included, and adds only projects without one.
Only a pass with a live project reads them, for the order of its focus and the
ranking below; with no project live, the tick keeps the mirrored ones and the rank order,
with tooling behind its project's milestone (step 7 above).
The [Priorities page](priorities-page.md) sets the weights and the wait, preserving the saved
tie order. The socket and `POST /api/call/engine.priorities.set` can also set that order.

### The ranking

A pass with a live project gives weighted projects first choice of lead slots. Within the focus
it tries their parked runs, plans and queued items before any of those for weight 0. A blocked
or stopped project leaves room for spare work. For example, a dependency in a weight 0 project
can run when the weighted issue that needs it cannot. If the two-start cap holds back weighted
work, spare plans, handoffs and continuations wait too. Merges that need no lead take no slot.
When every weight is 0, the whole queue competes for the available slots.

In each group, items queued to unblock another one go first by rank until one takes a new
start (`libs/server/engine-queue/rank.ts`). The next new start goes to the highest ranked other
project in that group that can use it. One weighted project can take both starts.
Within each project, unblock items precede ordinary work in rank order, with tooling behind its
milestone. Without unblock items the ranking decides every pick. Each slot taken adds one running
run and one run hour to that project's standing for the rest of the pass. Finishing work takes a
slot without spending a new start. A skipped, dropped or waiting item counts nothing. A project
ranks, highest first:

1. **Longest wait**: it has weight above 0, no lead or planning run running, and none started in
   the last `waitHours` hours (or never); the oldest last start first. A wait of 0 turns it off.
2. **Weight above 0**, by fewest run hours per weight. Projects whose run hours per weight fall in
   the same band of 0.5 (`SHARE_BAND`) go first by the weekly pace of the account that would run a
   write.
   This is the percent per hour it must use to spend its remaining quota before the reset when
   behind an even
   pace through the week, else 0 (`weeklyPace`, `libs/domain/engine/pace.ts`). The exact share comes
   next.
3. **Weight 0**, by the order, after weighted projects.

The order breaks every tie. A project with no priorities (one the Projects page does not list)
competes
with weight 1, after every listed one. Run hours are each lead or planning run's overlap with the
last 24
hours, a running run counting up to now, read in the tick's start reads from both engines' runs
(`engine_runs` and `runs`, a run in both counting once); the last start and the runs running
come from the same rows (`libs/server/engine-queue/standings.ts`). The pace comes from the
`engine_usage` row, in the same snapshot, of the account the project's next lead would start on
([group pools](engine-providers.md#group-pools)). The pace is 0
if no account is eligible, its row is missing or its reset has passed or is more than a week ahead.

### Cap Issuemill's own work

When one more start would put Issuemill strictly above a quarter of the last 24 hours' starts
(`4 * (own + 1) > total + 1`), its new work is ordered behind every other project, including
weight 0. The rolling 24-hour count includes lead and planning starts from both `engine_runs` and
`runs` (deduplicated by `id`), matched by the issue's repository (`spy4x/issuemill` or
`spy4x/ringmaster`, case-insensitively) regardless of the `project` column, or by project name for
planning runs with no issue (`libs/server/engine-queue/own-cap.ts`, `standings.ts`).

If no other project has work that can start on the pass, Issuemill's deferred plans and queued
items may still start in the remaining room. When another project fills the overall lead ceiling
(`max_leads`) or the two-start pass cap first, held Issuemill items record both counts in
`queue_items.skip_reason` (for example, `Issuemill has had 9 of the last 32 starts, over a quarter;
other projects go first`).

The cap does not hold back `p1-critical` issues (including red-main fixes), `p1-tooling` issues
while any project group has an open standstill of three hours or more (`engine_standstills`), or
finishing work (handoffs, merge continuations, parked runs). Runs started under these exceptions
still count toward both `own` and `total`.
