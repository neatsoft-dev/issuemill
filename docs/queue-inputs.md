# Engine queue

The engine's queue picks the next issue for each live project and starts its lead run. Each pass,
the
tick reads the limits, the stops and the backlog, and records what to start as decision rows
([spy4x/ringmaster-prototype#55](https://github.com/spy4x/ringmaster-prototype/issues/55)). For a
live project an item gets `start`, and the dispatcher starts its lead run after the tick commits
([When a pass runs](queue-dispatch.md#when-a-pass-runs)). The tick itself starts nothing: no
`claude`, no unit, no
run. A project is in shadow mode unless its `queue_projects` row says otherwise
([engine-projects.md](engine-projects.md#set-a-project-live)), and there its items get
`would_start` and nothing starts. The old engine is off; the rules the tick follows are ported from
it.

**You need:** this instance's Postgres with its migrations applied, the mirror filling the
`engine_*` tables ([engine-mirror.md](engine-mirror.md)), `gh` signed in on the `PATH`, and
`gitleaks` on the `PATH`, which scans each answer the pass posts on GitHub.

From a shell on the host, set `DB_HOST=127.0.0.1 DB_PORT=5442` first, for `engine:tick` and
`engine:dispatch` alike: the task's network permission is built from those two variables before
the env file loads, so without them it fails with "invalid empty port". The dispatcher's unit sets
both. The dispatcher's permission also names the host of `ENGINE_NTFY_URL`, which the task reads
from the env file itself ([engine pushes](engine-pushes.md#settings)).

```sh
export DB_HOST=127.0.0.1 DB_PORT=5442
deno task engine:tick
```

It prints one JSON line, `{ "success": true, "output": { "tickId", "decisions", "queue", "waiting"
} }` or
`{ "success": false, "error": … }`, and exits with 0, 1 on a failure, or 2 when given an argument.

## What it reads

The tick writes only this instance's tables, never the mirror's or GitHub.

| Source               | What the tick takes from it                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The mirror           | The old engine's settings (paused, overall ceiling, CPU limit, each repository's planner order and planning input), projects and lead limits, runs, events, the issues its queue claimed, its queue rows' handoffs, merges and merge flags, its red mains, and the issues with unfinished releases. |
| Own settings         | On a pass with a live project: the pause, group limits, lead limits, priorities, account holds, ceiling and CPU limit in the table below.                                                |
| GitHub, through `gh` | Focus repositories' milestones and the open issues `ENGINE_OWNER` opened in them (at most 1,000 each), the same issues of the tooling repositories in `ENGINE_TOOLING_REPOS` ([the installation](engine-runs.md#the-installation)), blockers, who changed a waiting item's issue, stale claims (a claimed issue's comments and the pull requests that reference it), the same comments and the open pull requests that close an issue about to start as new work, the checks of pull requests a handoff names, the merged pull requests that reference an issue about to start, and every 10 minutes "Waiting on you" and the owner's open PRs, up to the 1,000 GitHub search lists, with their comments (the gate sweep). |
| This instance's `runs` | The new engine's running runs, which take lead slots as the old engine's do, and today's spend: each run's cost or, without one, its estimate, added to the old engine's. For a live project also its ended runs and finishing marks (table below). |

A missing mirror row means the old engine's default. "Waiting on you" covers every registered
repository ([engine-waiting.md](engine-waiting.md)).

A pass with no live project (every `queue_projects` row in shadow mode) obeys
the old engine's settings, so its decisions stay comparable. A pass with at least one live project
decides on the new engine's own settings for the whole pass, because the mirror's copies stop
changing once the old engine is off (`own-settings.ts`):

| Setting         | What a pass with a live project reads                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Pause           | `engine_pause` ([engine-pause.md](engine-pause.md)): a row means paused, unless its `until` is at or before the pass's clock. The mirrored pause is ignored, by the stops, the gate sweep and the dispatcher. |
| Group limits    | `group_daily_limits` ([engine-budget.md](engine-budget.md#a-groups-daily-limit)). The old engine's budget is never read: no engine-wide budget stops a pass. |
| Lead limits     | `v_lead_limits` ([engine-projects.md](engine-projects.md#set-the-lead-limit)), in the tick and the dispatcher.                                 |
| Focus           | Registered live projects and shadow projects with a positive cap, in priority order. |
| Priorities      | [Project priorities](queue-limits.md#set-the-priorities) give the order, the weights and the longest wait. |
| Account holds   | `engine_accounts`, `engine_account_pauses` and `engine_account_holds`: an account with no sign-in, one the owner paused ([engine-pause.md](engine-pause.md#pause-one-account)), one its provider refused at the usage limit or the sign-in whose hold has not ended ([A refusal at the usage limit](queue-dispatch.md#a-refusal-at-the-usage-limit)), or one whose last two lead runs failed whose hold has not ended ([engine-pause.md](engine-pause.md#a-failing-account-is-held)), holds only the projects on that account, and those only while no other account of their group can take a run ([group pools](engine-providers.md#group-pools)). No usage percentage holds anything; the ranking reads each account's weekly percent and reset from `engine_usage` only to break near ties ([The ranking](queue-limits.md#the-ranking), [Accounts](queue-dispatch.md#accounts)). |
| Overall ceiling | `engine_ceiling` ([engine-projects.md](engine-projects.md#set-the-lead-ceiling)), 0 meaning none, in the tick and the dispatcher. The default is 0. |
| CPU limit       | `engine_load_limits` ([Set the CPU limit](queue-limits.md#set-the-cpu-limit)), or the default. |
| Project stops   | `project_stops` ([engine-projects.md](engine-projects.md#stop-a-project)): a manual stop blocks starts, continuations and planning until cleared. When a [group is deleted](engine-projects.md#groups), the same holds for each project until the group is restored or an administrator moves the project to an active group. In both cases, runs in progress finish, merges and queued releases wait, and releases whose tags were already pushed continue. The old engine has no such stop, so a pass with no live project reads none. |
| Ended runs      | A live project's issue's last ended runs from `runs` only, never `engine_runs`; another project's from the mirror. |


### A live project owns its queue

The old engine is off, so its queue rows never change again. The first pass after a project goes
live carries that project's old holds into `queue_items` once (`carry-over.ts`) and records the
time in `queue_projects.holds_carried_at`, so no later pass carries them again. A `waiting` row
becomes `waiting` on the same `waits_on`, `blocked` and `done` rows become their new statuses,
and the reason starts `carried from the old queue`. Only a row the new queue does not own yet takes
a hold: a queued or dropped row that names no run and holds no handoff, merges or failed attempts,
and, if queued, no reason (a wake's note, a settled watch or a run's end, such as `stopped`), or
none, which the hold creates from the old row's title, source and rank. A row the gate sweep
adopted with its PR's merge keeps it.

The pass decides on the carried rows at once and writes them in its save step. A row another process
changed or made first is left as that process wrote it, with a `kept` line, and its project is not
recorded, so the next pass carries it again; so is a project whose `queue_projects` row changed
during the pass.

A carried row leaves like the new queue's own row of its status:

- A carried `waiting` row is woken by the new queue's own wakes and requeue check. For the pass
  that carries it, its stamp is the old row's last write, so that pass's requeue check compares
  the times the old queue compared. The row is saved with the pass time, so when that first pass
  ends before its requeue check (a pause, a full lead ceiling, or no project with a lead limit),
  an issue that changed before the carry no longer wakes it; a later change to the issue, or what
  it waits on settling, still does. This can only happen once per project, on the pass that
  carries it.
- A carried `blocked` row names no run, so only the owner releases it: Now's "Needs you" lists it
  like any blocked item, and its **Mark done** queues it again ([Marked
  done](queue-review.md#marked-done)). No
  wake, closed blocker or timer moves it.

From then on the pass reads nothing of a live project's old queue (`withoutLiveOldQueue`): no old
hold, claim, `merges`, watch, `merge_after`, `merge_stopped`, or unfinished release of its
issues, and no mirrored red main of its repositories, whose red main is the dispatcher's
([live-red-main.ts](../libs/server/engine-queue/live-red-main.ts)). Step 7 never skips its items as
merging, watching or `the old queue holds it …` (only as releasing, for releases it waits on:
[merges that landed](queue-releases.md#merges-that-landed)); the plan's settled issues and
`milestoneFirst`
read the new queue only; and its condition wakes read only the new queue's `waits_on` and watches.
The old rows' handoffs stay: they are text an old lead left for the next run, not a hold, and the
carry does not copy them. A project in shadow mode reads the old queue as before.

What bad input does:

- A planner order that is no list of `owner/repo#n` fails the tick.
- A planning input that is no `{ at, refs }` with a readable time and a list of `owner/repo#n`
  counts as missing, so the repository is planned again.
- Every GitHub answer is checked against its expected shape, and every call has a deadline.

### Renamed repositories

A project is keyed by its repository's GitHub id, which a rename keeps, not by its name. GitHub
answers under a renamed repository's new name, so without this one issue could sit in the queue
twice, once under each name, and a blocker under the new name looked like another project's work.
`aliases.ts` holds the rule:

- On each pass that builds the queue, the tick reads every registered project's repository id and
  current name (`gh api repos/<repo>`), once per repository and process, so a long-running
  dispatcher sees a later rename after its next restart. It stores the id in
  `queue_projects.repo_id` while the project's row has none, and the verified current name in
  `queue_projects.repo_name`, even when another project is registered under that name. A failed
  read keeps the stored name unless another registered name with the stored id answers. An answer
  with another id stores nothing. If a former name in `projects_added`
  shares an id with an earlier queue project in the order below, the tick remembers that name
  in a new shadow row. Adding the current name would give that row the live project's PRs in
  the gate sweep. A failed read appears in the pass's output. Stored ids still link the
  registered names even when GitHub cannot read either one.
- Every name a registered project is known under is an alias of its registered repository: the
  current name GitHub gives, unless a registered project has that name as its own repository, and
  any other registered project with the same id. When two registered projects share an id, the
  one off shadow mode owns it, else the first by name, as in the gate sweep.
- Refs come under the registered name before they reach the queue: planned items, what GitHub
  shows blocking an item, the issues its text needs first, and the refs the unblock walk follows.
  A blocker under the new name is then in the item's own repository and waits its turn.
- Rows left under an alias are moved. A row whose registered name already has a row is deleted,
  and the other row keeps its state; otherwise the row is renamed, with its project. Aliased refs
  in a row's `waits_on`, such as those a lead's result or a parked handoff wrote, are rewritten. A
  claimed row waits until its run ends. Each change is one line; once every ref is under its
  registered name, the step changes nothing.
- Recorded links (`issue_links`) under an alias are moved too, in the same pass. Each pair and kind
  ends as one link under its registered names, with the state, title and time of the newest one,
  and a link from an issue to itself is deleted. An open link waits until the pass has read its
  target's state. A link another process changed during the pass waits for a later pass. A pass
  that read no state at all, or built no queue, moves none.
- The ids, the names and the moved rows are written in the pass's save step, at its end; until
  then the pass works with the rows under their registered names.
- `engine:settings` refuses a per-project set on a shadow name of a live project's repository
  ([Read and change the settings](homelab-engine-jobs.md#read-and-change-the-settings)).

The queue's issue searches (`gh issue list --search`) also use the current name, since GitHub's
search answers an empty list for an old one, with no error: the
[red-main step](queue-main.md#a-red-main-of-a-live-project)'s open and closed fix issues, the
search for an owner's
note already filed and the step search of the [close-out](queue-merge.md#merge-on-green). Their
answers keep the
registered name, and the step search finds bodies that name the issue under either name.

The recovery sweep also compares `queue_items.merges`, `closingIssuesReferences`, and open `asks`
under the registered name, so conflicting or behind PRs of a renamed repository retry on their
closing issue and open questions match under either name.

The daily report and the merge log also show the current name; queue rows, scheduling and stored
facts keep the registered one. The [daily report](engine-report.md#what-the-report-says) reads each
registered repository's id and current name (`readCurrentNames`), and keeps the registered name when
that read and those of the same repository's other registered names all fail, when the answer's id
is not the stored one (another repository took the old name), or when the current name is registered
under a different or unknown id. The merge log adds `(now <owner/repo>#<n>)` (below).
