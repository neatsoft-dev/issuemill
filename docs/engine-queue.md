# Engine queue

The engine's queue picks the next issue for each live project and starts its lead run. Each pass, the
tick reads the limits, the stops and the backlog, and records what to start as decision rows
([spy4x/ringmaster-prototype#55](https://github.com/spy4x/ringmaster-prototype/issues/55)). For a
live project an item gets `start`, and the dispatcher starts its lead run after the tick commits
([When a pass runs](#when-a-pass-runs)). The tick itself starts nothing: no `claude`, no unit, no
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

It prints one JSON line, `{ "success": true, "output": { "tickId", "decisions", "queue", "waiting" } }` or
`{ "success": false, "error": … }`, and exits with 0, 1 on a failure, or 2 when given an argument.

## What it reads

The tick writes only this instance's tables, never the mirror's or GitHub.

| Source               | What the tick takes from it                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The mirror           | The old engine's settings (paused, overall ceiling, load limits, each repository's planner order and planning input), projects and lead limits, runs, events, the issues its queue claimed, its queue rows' handoffs, merges and merge flags, its red mains, and its releases (never their recipes). |
| Own settings         | On a pass with a live project: the pause, group limits, lead limits, focus, priorities, account holds, ceiling and load limits in the table below.                                                |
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
| Focus           | The registered projects whose limit in `v_lead_limits` is above 0, in the priorities' order. |
| Priorities      | [Project priorities](#set-the-priorities) give the order and "Focus today". Only registered projects have a repository and can enter the focus. |
| Account holds   | `engine_accounts`, `engine_account_pauses` and `engine_account_holds`: an account with no sign-in, one the owner paused ([engine-pause.md](engine-pause.md#pause-one-account)), one its provider refused at the usage limit or the sign-in whose hold has not ended ([A refusal at the usage limit](#a-refusal-at-the-usage-limit)), or one whose last two lead runs failed whose hold has not ended ([engine-pause.md](engine-pause.md#a-failing-account-is-held)), holds only the projects on that account. A [group pool](engine-providers.md#group-pools) can cover a quota hold or a pause. No usage percentage holds anything; the ranking reads each account's weekly percent and reset from `engine_usage` only to break near ties ([The ranking](#the-ranking), [Accounts](#accounts)). |
| Overall ceiling | `engine_ceiling` ([engine-projects.md](engine-projects.md#set-the-lead-ceiling)), 0 meaning none, in the tick and the dispatcher. The default is 0. |
| Load limits     | `engine_load_limits` ([Set the load limits](#set-the-load-limits)), all five at once, or the defaults. |
| Project stops   | `project_stops` ([engine-projects.md](engine-projects.md#stop-a-project)): a stopped project starts, continues and plans nothing, merge on green holds its PRs and its releases are held. A project whose [group is deleted](engine-projects.md#groups) stops the same way, except that a release already queued still merges its version PR and publishes. The old engine has no such stop, so a pass with no live project reads none. |
| Idle holds      | A live project's from `project_idle_holds` only ([Idle holds](#idle-holds)); another project's from the mirror's `idle_hold:<project>`. |
| Empty parks     | A live project's issue's last ended runs from `runs` only, never `engine_runs`; another project's from the mirror.                         |
| Finishing runs  | The old engine's running runs marked `finishing` in `engine_events`, plus the own running runs with `runs.finishing` set.                     |

### A live project owns its queue

The old engine is off, so its queue rows never change again. The first pass after a project goes
live carries that project's old holds into `queue_items` once (`carry-over.ts`) and records the
time in `queue_projects.holds_carried_at`, so no later pass carries them again. A `waiting` row
becomes `waiting` on the same `waits_on`, `blocked` and `done` rows become their new statuses,
and the reason starts `carried from the old queue`. Only a row the new queue does not own yet takes
a hold: a queued or dropped row that names no run and holds no handoff, merges or failed attempts,
and, if queued, no reason (a wake's note, a settled watch or a run's end, such as `stopped`), or
none, which the hold creates from the old row's title, source and rank. A row the gate sweep adopted with its PR's merge keeps it.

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
  like any blocked item, and its **Mark done** queues it again ([Marked done](#marked-done)). No
  wake, closed blocker or timer moves it.

From then on the pass reads nothing of a live project's old queue (`withoutLiveOldQueue`): no old
hold, claim, `merges`, watch, `merge_after`, `merge_stopped`, release or `unblock:` chain of its
issues, and no mirrored red main of its repositories, whose red main is the dispatcher's
([live-red-main.ts](../libs/server/engine-queue/live-red-main.ts)). Step 7 never skips its items as
merging, watching or `the old queue holds it …` (only as releasing, for releases it waits on:
[merges that landed](#merges-that-landed)); the plan's settled issues and `milestoneFirst`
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
  current name (`gh api repos/<repo>`), once per repository and process. It stores the id in
  `queue_projects.repo_id` while the project's row has none. A read that fails is a line in the
  pass's output, and that project has no alias until a later pass reads it.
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
- The ids and the moved rows are written in the pass's save step, at its end; until then the pass
  works with the rows under their registered names.
- `engine:settings` refuses a per-project set on a shadow name of a live project's repository
  ([Read and change the settings](homelab-engine-jobs.md#read-and-change-the-settings)).

The queue's issue searches (`gh issue list --search`) also use the current name, since GitHub's
search answers an empty list for an old one, with no error: the
[red-main step](#a-red-main-of-a-live-project)'s open and closed fix issues, the search for an owner's
note already filed and the step search of the [close-out](#merge-on-green). Their answers keep the
registered name, and the step search finds bodies that name the issue under either name.

The daily report and the merge log also show the current name; queue rows, scheduling and stored
facts keep the registered one. The [daily report](engine-report.md#what-the-report-says) reads each
registered repository's id and current name (`readCurrentNames`), and keeps the registered name when
that read and those of the same repository's other registered names all fail, when the answer's id
is not the stored one (another repository took the old name), or when the current name is registered
under a different or unknown id. The merge log adds `(now <owner/repo>#<n>)` (below).

## One pass

First, before the pass takes its lock and before the stops, **what waits on the owner**: GitHub's
"Waiting on you" read, at most every 10 minutes, mirrored into asks, and the run decisions whose
item moved on closed ([engine-waiting.md](engine-waiting.md#the-tick-step)). It never fails the
pass; what it did is the output's `waiting`.

Then, also before the lock, **the gate sweep** reads GitHub, as the old engine's
`adoptGatePassed` does, at most every 10 minutes and never while the pass is paused (by the own
pause with a live project, else by the old engine's). It stores the sweep's time first, so an
overlapping tick reads nothing, then lists every open PR the owner opened in an owner repository
(`gh search prs`, at most 1,000, GitHub search's maximum) and reads each one (`gh pr
view`). A PR is found when the owner opened it and the owner's newest `<!-- agent -->` comment
with a `<!-- gate-passed <commit> -->` marker names its head commit, with no newer agent comment
saying the gate failed; comments by other accounts and the owner's unmarked ones do not count.
The sweep lists a title containing `[Batch]` as open but leaves it to the
[batch process](#reviewed-batches). Only the dispatcher’s saved plans can merge automatically.
Its item is its one closing issue in its own repository, else the PR itself. GitHub lists a renamed
repository's PRs under its new name, while the engine keeps the old one (`queue_projects`, queue
items, red mains), so when a listed repository is not registered, the sweep looks up the current
name of each registered project listed under no PR (`gh api repos/<repo> --jq .full_name`), and a
PR of a repository a project was renamed to is found under the project's name, its item too, and
keeps the new name as `listedAs`. When two registered projects were renamed to the same repository,
the PR is found under the one off shadow mode, else the first by name, so merge on green merges it
and does not only say what it would do. GitHub answers later reads under the old name, and `gh pr merge`
finds the PR through it, but it lists closing issues and other PRs' closing issues under the new
name, and a run stored its PR under the name `gh pr create` printed: merge on green maps each such
ref to the old name (`underRepo` in `refs.ts`) before comparing it, as the queue build does with
"blocked by" lists. A failed search, a failed
lookup, or a failed read of one PR, is a line of the output's `queue` (an unread PR is also named to
the [batch step](#reviewed-batches)); the other PRs are still
read, and the sweep never fails the pass.

If the pass fails or the dispatcher stops before the tick commits, the tick releases its own
sweep time so the next pass can read the PRs again. It also releases its time when the pass
finds a pause that stops the merges. A sweep that could not list the PRs keeps its ten-minute
wait after a failed pass or a pause. A tick that skipped the sweep or whose time a
newer sweep replaced leaves that sweep's ten-minute interval intact.

Then, still before the lock, the owner's answers are posted on their issues
([below](#answers-posted-on-github)), and `needs-decision` comes off the issues of answered
decisions ([below](#answered-decisions)) and of items a run recorded as done
([below](#recorded-evidence)).

The rest runs under the tick's lock, a Postgres session lock; another tick running at the same time
makes this one answer `another tick runs` and write nothing. The lock is a session's, not a
transaction's, so the pass holds no transaction while it reads GitHub, Woodpecker, JSR or the load:

1. **Reopened designs.** A refused design whose issue was closed is reopened
   ([below](#design-approval)).
2. **Start writes**, one short transaction: expired claims are queued again and the owner's answers
   and recorded evidence are applied. They stay when the pass fails later, so an answer is applied
   once and never lost with the pass. [Answered review questions](#answered-review-questions) are
   applied here too.
3. **Start reads**, one read-only `REPEATABLE READ` transaction, so everything the pass decides on
   comes from one moment, and a mirror pass is seen whole or not at all.
4. **GitHub, CI and the load** are read and the pass decides, all in memory.
5. **The save step**, one short `READ COMMITTED` transaction. When it fails, or a stop comes before
   it, none of the pass's decisions stay, and the next pass makes them again.

If the lock's session dies mid-pass, a second tick could overlap; the version checks below still
protect the rows.

Another process can change or delete a row between the start reads and the save step: a lead run
that ends settles its row (`settle.ts`) and links its blockers, and a planning run that ends
re-ranks the queue. The pass then drops only its own write of that row, leaves the row as the other
process wrote it, keeps everything else it decided, and the next pass reads the row again. Every
write of a queue row in the save step checks the row's version, its `updated_at`: it writes the row
only when that is still what the pass read, or the pass's own start time, which every earlier write
of the same pass stamps. Every writer of a queue row moves its `updated_at`, the alias rename and
the rescue's lease extension included, so the check sees each change, with two exceptions. The
reason a reopened design gets (`reopenRefused`, `design-approval.ts`) keeps `updated_at`, so that a
blocked row keeps its `blocked_at`, the key the owner's answer joins on
([Marked done](#marked-done)); it runs under the lock and before the pass reads a row, so no pass
overlaps it. The skip reasons of the save step keep
it too, and are checked the same way: a row changed during the pass keeps its last reason, and every
other row gets its new one. The pass never inserts again a row another process deleted, and an item
new to the pass loses to a row another process made for the same issue. The pass changes a carried
row and a landing (after a merge, a release or a watch) in memory, decides on them, and writes them
in the save step, which writes, in this order: the gate, red main and release records, the
repository ids, the carried holds, the alias moves, the landed merges with their releases, the
landed releases, the landed watches, the changed queue rows, the blocker links and the plan's
hashes. A pass that stops early (a pause, a full lead ceiling) still writes its carry and landings.
What the pass logs:

- an alias row it renames or deletes: `kept <alias> as it changed during the pass`. The row is left
  out of the rest of the pass, and the next pass tries again.

- a queue row it saves, carries, lands after a merge or a release, or clears of a settled watch:
  the line `kept <item> as it changed during the pass`, once. A merge it did not land records no
  release. The pass's `skipped`, `waiting` or `dropped` decision about that row is not recorded
  either. A row whose carry or landing was refused starts nothing: the pass drops its `start`, its
  standby entry and its lead slot. A start of a row only the final save refused is still recorded,
  as the start's own claim checks the row again.
- a `carried <item> from the old queue: …` or `landed: …` line only for what the save step wrote.
- a blocker link: `kept the links to <blocker> as one changed during the pass`, or
  `kept the link <item> → <blocker> as it changed during the pass`. The pass writes a link only
  while its `at` is still the one it read at its start, and adds one only if none is there.
- a red main's record in `tick_red_mains`: `kept the red main of <repo> as it changed during the
  pass`. The pass writes or deletes it only over the pipeline and fix issue it read, and changes its
  history only then. A record already deleted stays deleted; the pass says so only when it meant to
  write it, not to delete it.
- a lock it could not release, after its connection dropped:
  `could not release the tick's lock: <error>`. A pass that failed loses this line.

Any other database error still fails the whole pass, which starts nothing.

1. **The gate-passed PRs**, before the stops, as the old engine adopts them at any limit. A PR
   head adopted before is left alone. One whose item a running run works on is `skipped`
   (`gate-sweep left <pr>: a run holds <item>`) and not recorded, so the next sweep tries it again. Any other is
   a `would_start` row at rank 0 whose reason starts with `gate-sweep:`, recorded in
   `gate_adoptions`. These rows take no lead slot and change no queue item. The dispatcher merges
   the PR of a live project ([merge on green](#merge-on-green)); the old engine merges the others
   in code once their checks pass.

   **The red mains** come next, also before the stops, because the old engine's `mergeReady` runs
   before them too. This step covers the repositories in shadow mode only: a live project's red
   main is the dispatcher's ([a red main of a live project](#a-red-main-of-a-live-project)), so
   its mirrored row is ignored and its `tick_red_mains` row is never rewritten or deleted here.
   While the pass is paused (by the own pause with a live project, else by the old engine's) this
   step does nothing at all: no row, and `tick_red_mains` stays as it is. Otherwise it compares the
   mirrored `engine_red_mains` with `tick_red_mains`. A repository with no recorded row, another
   pipeline, or a recorded fix issue the mirror no longer shows opens a new streak: one
   `would_file_fix` and one `would_alert` row, whatever the mirror's `issue` and `alerted` say,
   because the mirror usually first shows a streak after the old tick already filed and alerted. A
   fix issue appearing on a recorded streak is stored with no row. The row's `since`, when the
   streak began, moves only with a new pipeline: a new fix issue on the same pipeline keeps it, as
   main stayed red. A recorded repository the mirror no longer shows went green: its row is deleted
   and one `would_release` row records when the streak ended, and with it the hold. Then each
   `queued` or `waiting` item of the old queue with pending merges gets one `would_hold_merge` row
   when a PR of it is in a red repository, unless the item is that repository's fix issue. The row
   is extra: the item keeps its own decision below. Merges that are no list, and entries without a
   string `pr`, count as no PR.

   **The releases** come right after, under the same condition: while the pass is paused there
   is no row and `tick_release_steps` stays as it is. Each stage of a mirrored release that
   `tick_release_steps` does not hold yet is one `would_release_step` row. The mirror can lag, so a
   release seen further along `queued`, `bump-pr`, `checks`, `tag-build`, `publish`, `done` than its
   furthest recorded stage records the skipped stages too, in order. `joined`, `failed` and
   `resolved` are recorded as themselves, and so is any stage of a release that joined another or
   left that path, because it never walked the stages between. A stage the tick does not know is
   ignored. Then each held `queued` release gets one `would_hold_release` row on every pass, oldest
   first. A repository with a `failed` release or one at `bump-pr`, `checks`, `tag-build` or
   `publish` holds all its queued releases. In a free repository the oldest queued release takes the
   turn and the younger ones wait behind it. That oldest one is itself held for up to 30 minutes
   after it was recorded when it has no version, its old queue row has an `unblock:` source, and
   another row with that source in the same repository is `queued` or `claimed` with no release yet.
2. **The stops**, in the old engine's order: paused, the overall ceiling
   reached. No dollar amount stops a whole pass. The first that holds is one `stopped` row, and the pass ends; a ceiling stop still looks for [standby items](#standby-items), writing nothing. No usage
   percentage stops a pass or holds a project. An account with no sign-in, a pause or a refusal still
   running holds only its projects, whose items record `its account is held: …`
   ([Accounts](#accounts)). A group whose projects spent its daily
   limit today holds only its projects, which record `its group is held: …`
   ([A group's daily limit](engine-budget.md#a-groups-daily-limit)).

   **The load hold** comes next and does not end the pass. It holds when the host's CPU pressure
   (`some avg60` in `/proc/pressure/cpu`, Docker's CI jobs included) is above `cpu_pressure_percent`
   (default 40), or when Woodpecker's live pending workflows are above `ci_pending_limit`
   (default 4). Live leaves out the workflows of superseded pipelines: a pull request whose head
   moved on or that is no longer open, or a default branch that moved on. The tick reads
   Woodpecker's queue (`/api/queue/info`), one page of the 50 newest pipelines of each repository
   with a pending workflow, and the default branch and open pull requests of those repositories in
   one GitHub GraphQL call. A workflow whose pipeline is not on that page, a tag or another branch,
   and every workflow of a repository whose read failed still count, so a failed read gives the
   whole backlog, as before. A limit of 0 turns its signal off, and an unset or invalid limit reads as its default. A pass
   with a live project reads every load limit, the lower ones and the cap too, from
   `engine_load_limits` once a row is there ([Set the load limits](#set-the-load-limits)). Pressure
   is read first; Woodpecker is asked only when pressure did not hold. A signal that cannot be read
   never holds. A held pass starts no planning run and skips every queued item as `held: <why>`,
   except repairs and finishing runs, which start as in any other pass, with no cap of their own:
   - parked continuations;
   - items with a handoff or a merge to finish (`merge_after` or `merge_stopped`) that are `queued`,
     or `waiting` and queued again by `requeueWaiting` in the same pass;
   - the queued fix issue of a red main (`tick_red_mains`);
   - merge on green's lead runs on a red, conflicting or stuck pull request, which start after the
     tick (`leadRoom`, `merge-green.ts`).

   They are what lets the queue empty, so holding them kept the machine busy for longer
   ([spy4x/issuemill#2585](https://github.com/spy4x/issuemill/issues/2585)). Every other start check
   still applies to them: the ceiling, the project's lead limit, account and group holds. Settings
   still store `load_finish_cap`, the cap finishing runs once had; it has no effect. The pass
   ends with one `stopped` row that says why and how many it let through, unless a full ceiling or
   step 4 ends it first. Each held pass adds a row to `tick_load_holds`.

   **The focus** is the first project with a lead limit above 0, by position, plus every registered
   project whose `focus_until` is later than now, lead limit or not. A pass with no live project
   takes the position and `focus_until` from the mirror (`engine_projects.position`,
   `engine_project_priorities.focus_until`); a pass with a live project takes both from the
   priorities in force ([Set the priorities](#set-the-priorities)). An item belongs to it when its
   issue is in a focus repository, it is an unblock item whose root is, or a queued or waiting focus
   row reaches it through `waits_on`, however many rows lie between.

   `engine:tick` and `engine:dispatch` read the CPU pressure through `/usr/bin/cat`, with a 2-second
   deadline, so they need no extra read permission. A read that fails counts as unreadable.
3. **The focus's parked runs**, oldest first: top-level lead runs that ended `parked` with a
   handoff, that the old engine's queue did not claim, not yet continued and refused fewer than
   twice, plus the new engine's own continuations that parked again. A run whose chain holds two
   continuations already stays parked with a `skipped` row. A full ceiling ends the pass with a
   `stopped` row. A run whose project has no lead slot is `skipped` before anything is read from
   GitHub. A run the old engine would refuse (a
   model it does not know, another writing run in its folder, another run on its issue, an issue
   not by `ENGINE_OWNER`) is `skipped`; else `would_continue`, which
   takes a slot. On a live project the issue's state is read first, and a run that may go gets
   `continue` instead ("Parked runs on a live project" below). A continuation is never exclusive
   and never an unblock item. A ceiling that the
   continuations filled ends the pass here. The parked runs outside the focus wait for the end of
   step 7, so when slots run short they go to the focus's continuations, then to finishing
   queue items, the focus's first, and last to continuations outside the focus.
4. **No project with a lead limit above 0** continues the parked runs outside the focus, then is
   a `stopped` row, and the pass ends.
5. **The queue**, planned again from GitHub only when a focus project is drained, there is no plan
   yet, the list of focus repositories changed, a focus repository's current milestone or the set
   of the owner's open issues in it changed, the set of `p1-critical`, `p1-tooling` and `p2-high`
   tooling candidates changed, or the plan is 7 days old. A project is drained when no queued item
   is in its own repository and its plan would add one: a candidate with no row or a dropped one.
   The line reads `planned N item(s): no queued item in <owner>/<repo>, …`. Another project's queued
   item does not count, so one busy project never leaves another waiting (the old engine looked at
   the whole queue). Otherwise the queue keeps its order: an issue whose `needs-decision` label is
   removed waits for the next plan. Before that,
   a live project's items whose stored merges landed leave merging ([Merges that
   landed](#merges-that-landed)). Next, the pass reads the state (and an issue's labels) of every issue a waiting item waits on, then of the other
   issue of each open `related` link in `issue_links` (the one recorded longest ago first), in one
   GraphQL call per 100 issues (one call after another, the blockers first by the lowest ranks; a
   call that fails adds one line and its issues count as open until a later tick) and records it
   in `issue_links`, for each recorded link to that issue of either kind and for each waiting
   item's own, so the report and the run page read it with no GitHub
   call of their own. A link that already says the same is not written, except that an open
   `related` one takes the pass's time once its own is 10 minutes old, which keeps the oldest-first
   turns going. Then each waiting or blocked item whose own issue is closed is dropped as `closed`, with
   what it waited on and its handoff: the owner's open issues of its repository were just read
   (fewer than 1,000, so the list is whole) and do not hold it, no parked run stored merges for
   it, and GitHub, asked for that one issue, answers it closed or gone. An issue moved to another repository is
   missing from the old list but still open through GitHub's redirect, so its item stays `waiting`
   (`kept <issue>: its issue is open elsewhere (moved)`); a failed read keeps it until the next
   tick. Without
   this a closed issue's item that waited on an open one stayed `waiting` for good. Then each
   waiting item whose issue
   the owner changed on
   GitHub after its row, every one of whose blockers that call found closed, one of whose JSR
   refs is met, or whose start date arrived (see [Condition wakes](#condition-wakes)) is
   queued again. The owner's changes are an edit of the body or title, a label added or removed, a
   removed "blocked by" link, and a comment or an edit of a comment. Nobody else's change counts,
   nor does a mention or a cross-reference. While an item waits on a JSR version that is not
   published, a comment alone does not queue it, and his other changes do. The issue's `updatedAt`
   is the cheap first check: only when it is later than the row's last write does GitHub get one
   more GraphQL call for that issue (`owner-change.ts`), which reads the newest 100 comments and,
   apart from them, the newest 100 of the other events. The answer is reused for up to an hour
   while `updatedAt` stays the same. A failed read counts as no change, is a line of the pass's
   output, and the next tick reads again. An item held on its manual children (reason `its open children are all manual:
   …`, step 7) is queued again instead once any one child that call found is closed or no longer
   `manual`; a child it did not find counts as unchanged. A blocker GitHub cannot find counts as open. An open pull request last updated over 7
   days ago counts as closed once: only for a row last written before the pull request went
   stale (its last update plus 7 days). A row written after that, such as by a run that looked at
   the stale pull request and chose to wait again, keeps waiting until the owner changes its issue or
   the blocker closes, is finished or is updated again. An open blocker counts as finished
   when its own queue row is dropped and a PR the newest ended run on it (in `runs` or
   `engine_runs`) named in `prs` merged (`finished-blockers.ts`): a library issue can stay open on
   the waiting issue's own work. Only such blockers cost a `gh pr view`, and a failed read counts
   as not merged. When the call fails, the pass logs one line, records nothing and queues no item
   again for its blockers. Then a row whose reason is the queue's own `blocked by <refs>`, and
   whose still open refs are all pull requests that would no longer hold it because of such a
   loop, is queued again (`queued <issue> again: <refs> closes an issue that waits on it`); a
   `p1-tooling` row whose pull requests no run works on is queued the same way
   (`queued <issue> again: no run is working on <refs>`); a
   wait a run declared stays. A new plan never moves a queued item with
   a merge to finish to `waiting`, and does not drop one with `merge_after` or with merges a parked
   run stored that it no longer lists;
   `merge_stopped` alone does not keep an unplanned item. An `in-progress` issue is no candidate unless its claim is stale (no
   new label, no commit on an open pull request of its repository that works on it, and no commit
   on an open pull request the repository's owner opened that references it from any repository
   (a commit dated in the future does not count), for 24 hours; no claim comment by the repository's owner, with "working on it" or a
   session or run id, for 48 hours; and no running run works on it), the old engine's queue claimed it, or its item in the new queue names a run. The plan is
   the old engine's (`p1-critical`, `p1-tooling`, `p2-high` tooling fixes, the due-first
   milestone, else the backlog, in the planning run's order; the backlog's `p4-low` and then
   `p5-someday` issues stay behind the rest whatever that order says). A tooling repository's issues
   join only the plan of the first focus repository on the same account, so they rank in
   that plan and a planning run, which signs in as its project's account, never reads or orders
   another account's issues. A repository's account is that of the project whose repository it
   is; repositories with none (the shadow plan, which reads no accounts) count as one account.
   With no focus repository on its account, a repository's issues are planned nowhere.
   A lead run signs in as its issue's own repository's account whichever plan holds the issue
   (`libs/server/engine-runs/lifecycle.ts`). A `p1-tooling` issue of the planned
   milestone keeps its place but takes the source `milestone:<title>`. The plan moves past a
   milestone whose open issues are all settled: waiting or claimed in this queue, claimed in the
   old one or worked on by a running run, or `blocked` or `done` in the old queue. New issues are queued,
   items the plan no longer holds are dropped (an item that continues an
   [unfinished pull request](#unfinished-pull-requests) stays, and so does one its repository's list
   does not hold while that list is full at 1,000 and so may be cut), waiting items stay waiting.
   Then each planned item
   GitHub shows "blocked by" an open issue waits on it, whatever its project's room. The replan
   reads up to 50 issues per GraphQL query, including each repository's current name. A lone
   issue or a missing, failed or incomplete answer gets an individual REST read, 8 at once.
   An unreadable list leaves its item queued. The check before starting still reads the list
   afresh. GitHub lists a renamed repository's blockers under its new name. When a blocker's
   repository is not the item's, the REST read looks up the current name (`gh api repos/<repo> --jq
   .full_name`, at most once per repository and process) and names each blocker listed under it
   with the item's repository, so a blocker in the same repository waits its turn and is never
   queued again under the new name. A failed lookup counts as a list `gh` cannot read. A blocker
   under the new name of any other registered project's repository comes under that project's
   name ([Renamed repositories](#renamed-repositories)). Then
   each condition wake queues its issue. Every tick, planned or not, what
   a waiting focus item waits on in another repository is queued first as an unblock item (source
   `unblock:<item>`, rank 0), outside its project's lead limit, unless its project is not
   registered (no run can start for it, so a queued unblock row it has is dropped as `no longer a
   candidate`). A blocker in the item's own repository is left to the plan, except one whose
   `in-progress` claim is stale: a row dropped while its claim was live comes back only at the next
   replan, up to 7 days later, so it is queued as an unblock item too
   ([spy4x/issuemill#1651](https://github.com/spy4x/issuemill/issues/1651)). The `exclusive`
   label is copied onto the items; one a full list does not hold keeps what it had. An exclusive
   item that waits after a run holds its project, but not what it waits on, directly or through
   queued and waiting items of any project, unless it is running now. A queued exclusive item that
   never started then does not hold that blocker either
   ([spy4x/issuemill#2227](https://github.com/spy4x/issuemill/issues/2227)).

   **The lower limits** are read next, unless the load hold holds the pass. They are
   `cpu_pressure_other_percent` and `ci_pending_other_limit`, in the same formats as the upper
   limits. 0 turns a signal off, and an unset or invalid one reads as half its upper limit, rounded
   up (40 gives 20, 4 gives 2, 1 gives 1). The signals are compared the way the load hold compares
   them, and each is read at most once per pass. Over a lower limit, only focus repositories get a
   planning run, and step 7 starts only focus items, repairs and items with a handoff or a merge to
   finish. No row goes to `tick_load_holds` then.
6. **Planning runs**: each focus repository with two candidates or more, whose last planning input
   is missing, 7 days old, or at least 12 hours old and lacking one of them, and with no planning
   run of its project running. Till then code ranks a new candidate, as the old tick does
   ([spy4x/ringmaster-prototype#414](https://github.com/spy4x/ringmaster-prototype/issues/414)). A project its idle
   hold holds (see step 7) is passed over without a row, as the old tick does
   ([spy4x/ringmaster-prototype#413](https://github.com/spy4x/ringmaster-prototype/issues/413)). No lead slot is
   `skipped`; else `would_plan`, or `plan` on a live project, which takes a slot.
7. **Each item already `waiting`** in the shadow queue gets one `skipped` row before the walk below:
   `it waits in the new queue on <its waits_on>`, or, when its `waits_on` is empty,
   `it waits in the new queue until its issue changes or for 24 hours: it names nothing it waits
   on`, since `requeueWaiting` then queues it again after the owner changes its issue or 24 hours after
   its row's last write (reason `it named nothing it waits on for 24 hours`). An item on a wait
   cycle, where following the issues each waiting item waits on leads back to it, adds the
   shortest one: `; a wait cycle holds it: a → b → a`, so a lead or the owner breaks it. A lead
   run that ends
   `waiting` with no wait leaves the same in the row's `reason`, before the run's summary. It
   takes no slot and counts in no total, so the pass ends as it would without the row. A live
   project's is no row, but its `queue_items.skip_reason` ([what a pass writes](#what-a-pass-writes)).
   **Each queued item**, the focus's first and each group by rank (on a pass with a live project,
   in the order of [the ranking](#the-ranking)), then gets one row. Inside a project, each
   `p1-tooling` or `tooling` item ranked before the project's last queued `milestone:` item is tried
   right after it (`milestone-first.ts`), so startable milestone items take the project's free lead
   slots first and tooling items fill what is left. Unblock items and the focus still go first. A
   tooling item keeps its rank's place when it has a handoff or a merge to finish (a watch that
   passed included), or when the project's queued, claimed, waiting or blocked milestone work needs
   it first through any chain of waits. An exclusive tooling item still holds its project while
   queued, wherever it is tried:
   - `skipped`, checked before everything else and any GitHub read: its project has no row in
     `queue_projects`, `engine_projects` or `projects_added` (reason
     `its project <name> is not registered`), so no run can start for it and it takes no slot, a
     handoff or a merge to finish included;
   - `skipped`, checked next, before the load hold, any slot or the ceiling: the old tick merges
     its PR in code when the checks pass (its old queue row has `merges` set and is `queued`, or
     `waiting` and queued again by the old `requeueWaiting` in the same pass, read for a project in
     shadow mode only), or its new queue row has `merges`, so it takes no slot;
   - `skipped`, next, before the load hold, any slot or the ceiling: the tick watches its
     pipeline (the old row's watch in a project in shadow mode, the new row's in a live one) and no
     watch settled in this pass (reason `the tick watches its pipeline until it settles`);
   - `skipped`, next, before any slot or the ceiling, in a project in shadow mode
     ([A live project owns its queue](#a-live-project-owns-its-queue)): its old queue row is `done`, `blocked` or
     `waiting`, which the reason names (`the old queue holds it done`), so it takes no slot. The
     old tick starts only `queued` items, but first queues a `waiting` one again when its issue
     changed after the row's `updated_at`, an issue in its `waits_on` is closed, a JSR version in it
     or a newer one is published, a pipelines hold in it is met or a start date in it arrived. This
     pass does not skip an item it finds so, but of the changes to its issue it counts only the
     owner's, by the rules of step 5
     ([spy4x/ringmaster-prototype#394](https://github.com/spy4x/ringmaster-prototype/issues/394));
   - `skipped`, checked next, while a signal is over its lower limit: the item is outside the focus,
     has no handoff or merge to finish and is not a red main's fix (reason
     `held for the focus: <why>`);
   - `skipped`, checked next, on a pass with a live project: its project is stopped
     (`project_stops`, [engine-projects.md](engine-projects.md#stop-a-project); reason
     `its project is stopped: <reason>`; a deleted group's project reads the same way, the reason
     `group <name> was deleted` unless the owner stopped it by hand);
   - `skipped`, checked next, before the lead slot (`holds.ts`,
     [spy4x/ringmaster-prototype#405](https://github.com/spy4x/ringmaster-prototype/issues/405)): its project's idle
     hold (`engine_meta` key `idle_hold:<project>`; for a live project `project_idle_holds`, see
     [Idle holds](#idle-holds)) has not ended (reason
     `its project is held until <ISO time>`, or `until unpaused`); else its last ended runs (up to
     6, any name or mode, newest first; for a live project's issue the own `runs` only) parked
     with nothing done: no PR it did not list before (a PR the
     issue's previous ended run listed too counts as nothing), and no valid merge or pipeline
     watch in the answer. `n` such parks in
     a row hold it 1 hour, doubled for each further one, at most 24 hours, after the newest ended
     (reason `parked with nothing done, held until <ISO time>`). The times are UTC, where the old
     journal shows the host's local time;
   - `skipped`, checked next: no lead slot (its project's limit, which never holds back an item
     with `merge_after` or a watch that passed, or an exclusive item holds the project);
   - `skipped`, checked next: the pass already started 2 new items (`START_CAP`), and this one has
     no handoff or merge to finish (reason `held: at most 2 new start(s) per pass`). This holds on
     every pass, whatever the CPU pressure or the CI backlog, because pressure is an average that
     lags the starts, so a pass cannot see the load it adds itself. A red main's fix counts as new
     when it has no handoff or merge to finish.
     Planning runs, continued parked runs, repair runs and [standby](#standby-items) starts do not
     count;
   - `skipped`: its body names more than 5 distinct `Needs pipelines:` lines (each costs up to 11
     Woodpecker requests per tick), Woodpecker could not read one of them (reason `Woodpecker could
     not read <entry>`), `gh` could not read it, what blocks it, an issue it needs first (reason `gh
     could not read <ref>`), its parent when it names such an issue (reason `gh could not read its
     parent`) or the pull requests it names, or it names more than 50 issues it needs first;
   - `dropped`: it is closed, or it is no longer a candidate;
   - `waiting`, checked first: a `Not before: 2026-11-23` line in its body (after an optional
     quote, list marker, unchecked task box `- [ ]` or bold mark; the latest real date of several)
     names a day that has not arrived in UTC. Only a line GitHub shows counts: one in a checked
     task box, fenced code, an HTML comment (an unclosed `<!--` hides the rest of the body) or
     indented code (4 spaces or a tab, after a blank line or at the body's start) sets nothing.
     Its reason and `waits_on` are `not before 2026-11-23`, and the date wakes it at 00:00 UTC
     ([Condition wakes](#condition-wakes));
   - `waiting`, checked before the blockers: a `Needs pipelines:` line in its body is unmet
     (`Needs pipelines: 20 green pull_request_metadata in spy4x/seed after 2231`, after an
     optional quote, list marker or bold mark, outside fenced code; a lowercase event, a count of
     1 to 200). Its reason and `waits_on` list the unmet pipelines holds, and a met hold wakes it
     ([Condition wakes](#condition-wakes)). A run that ends `waiting` stores only issues and JSR
     refs, so the check reads the body again when the item comes back;
   - `waiting`: it is blocked by open issues (GitHub's "blocked by" and its "Needs first" and
     blocker lines), listed in `waits_on`. "Needs first:" counts only at a line's start or after a
     full stop, `!` or `?`, so a sentence that quotes it names no blocker. It also waits on each
     pull request its body or the owner's comments name anywhere (`#n`, `owner/repo#n` or a pull
     request URL, outside fenced code; the first 20 refs are read in one GraphQL call, none when
     no ref is named) that is open, by the owner, updated in the last 7 days and does not close
     the item's issue (that one is a claim). Its reason is `blocked by <refs>`, and the pull
     request merging or closing wakes it like a closed blocker; so does the pull request staying
     open with no update for over 7 days (reason `<refs> untouched for over 7 days`), so an
     abandoned one never holds the item for good. `gh` failing that read skips the
     item (reason `gh could not read the pull requests it names`). Such a pull request does not
     hold the item when an issue it closes is blocked by the item on GitHub, so that each would wait
     on the other, and two more things are true: the item's texts declare no wait on it, and name
     none of the files it changes, by path or file name, fenced code included. A test file (its
     name has a `.test.` or `.spec.` part before the extension, or ends `_test`) does not count when
     named only in an Evidence section: a `<details>` block at a line's start whose first content is
     `<summary>Evidence</summary>`, up to the first `</details>`, or a `#` heading `Evidence` up to
     the next heading of its level or higher, or the end. An unclosed block is none. The owner can
     also call the two apart, with no text edited: a line `Independent of #n` (or `owner/repo#n` or
     a pull request URL, several joined by commas or "and") with only full stops, `*`, `_` or spaces
     after it, in the body or an owner's comment, outside fenced code, after at most a quote mark, a
     list marker and bold, releases the item
     whatever files it names, and also when the pull request's files are not all known. It never
     overrides a declared wait. When only the files keep the items waiting on each other and nothing
     else holds the item, its reason is `blocked by <refs>; <refs> also waits on this issue, but may
     change the same files: comment "Independent of <refs>" to start it`. A declared wait is a
     blocker line or "Needs first:" paragraph, or the pull request (`#n` or URL) after one of these
     words on its line, outside fenced code: "blocked by", "blocked on", "wait on", "waits on",
     "waiting on", "needs", "start after", "land after", "merge after", "base", "based on",
     "stacked", "on top of", "build on", "builds on", "built on", "depends on", "branch from" or
     "branched from" (each "after" word with or without a final "s"). "needs to", "blocked by it"
     and "blocked by this" (unless "PR" or "pull request" follows) are none of these. When the words
     end their line (only punctuation, or "PR" or "pull request", follows) or a colon ends it, every
     ref in the next block, up to its blank line, counts too. So do the refs between "after",
     "once" or "until" and "lands", "merges", "is merged", "has merged" or "has landed" on one line
     ("after #8 lands"; a list may use the plural, as in "after PRs #7 and #8 merge"), when only
     refs, commas, "and", "PR(s)" or "pull request(s)" stand between the two. A pull request with
     over 100 changed
     files (unless the owner calls the item independent of it), or a closed issue whose blockers
     `gh` cannot read, holds as before (`pull-cycles.ts`). An item labelled `p1-tooling` is held by
     fewer: a pull request its texts declare no wait on holds it only while a run works on that
     pull request or on an issue it closes, and then by the rules above. An item with
     a merge to finish skips this check, the two above and the next one: its gate passed with those
     issues open;
   - `waiting`, after the blockers and only when nothing above holds it: it is an umbrella whose
     open children all carry `manual`, which only the owner works, so a lead would merge nothing
     (`manual-children.ts`). Its children are its GitHub sub-issues (one REST read, up to 100)
     and the issues its body's task list names: a `- [ ]` or `- [x]` line (or `*`) whose text
     starts with `#n` or `owner/repo#n`, outside code; a ref mid-sentence names no child. The
     task list refs the sub-issues did not answer, without the item and its parent, are read in
     one GraphQL call with their labels, none when none is left; at most 100 children count, and
     one GitHub cannot find is no child. At least one open child, all of them `manual`, makes it
     wait: its reason is `its open children are all manual: <refs>`, with the refs in
     `waits_on`. Any one of them closing or losing `manual` wakes it (see step 5). A failed read
     of either source starts the item as before: the hold only saves a lead's start-up;
   - `skipped`, for a run after a merge: `main` of the issue's repository, or of a repository of
     the merged PRs in the handoff's last `## After the merge` section, is not green or cannot be
     read (["Merges that landed"](#merges-that-landed)), so it takes no slot. Each repository's
     `main` is read at most once per pass;
   - `skipped`, after the blockers: a pull request its handoff names (`owner/repo#n` or a GitHub
     URL) still has checks running (reason `checks still running on <urls>`), so it takes no slot
     and no place under the load hold's cap. A `gh` error or unreadable output counts as not
     running;
   - `skipped`: another run works on it (reason `another run works on <its reference>`): under the
     same reference in any letter case, or one of the two is a pull request that closes the other,
     or both close one issue (`overlap.ts`). GitHub is read only while another run has an issue; a
     failed read skips the item (`gh could not read what <ref> closes`) until the next pass;
   - `skipped`, for new work on a live project (no handoff, no merge to finish): an agent removed
     `manual` or `needs-decision` and the owner has not commented since (reason ``an agent removed
     `manual` on <time>; held until the owner comments``, `owner-held.ts`). The owner and agents
     share the account `ENGINE_OWNER`, so the newest removal of either label counts as an agent's when a
     `ENGINE_OWNER` comment starting `<!-- agent -->` came within 10 minutes of it; the owner's click
     leaves no such comment and frees the issue at once. A later `ENGINE_OWNER` comment without the
     marker frees it too, and so does the owner's answer from the panel, which the engine posts
     behind `<!-- agent -->` with `<!-- owner-answer <id> -->` before it removes
     `needs-decision`: it counts as his comment when it comes after the removal or within 10
     minutes of it. One GraphQL call reads the newest 100 label removals and comments; a
     failed read holds nothing and is a line of the output's `queue`
     ([spy4x/ringmaster#606](https://github.com/spy4x/ringmaster/issues/606));
   - `skipped`, for new work on a live project only, when someone already works on it without an
     `in-progress` label (`covered.ts`): an open pull request by the repository's owner, in any
     letter case, that GitHub links as closing it and that was updated in the last 7 days, as for a
     named pull request (reason `an open PR closes it: <refs>`, five named and `and <n> more`; one
     untouched for longer holds nothing), or else the owner's claim comment (the stale check's
     words: "working on it", "session id", "run id") younger than 2 hours (reason `another session
     claimed it at <time>; held until <time + 2 hours>`, naming the newest). A pull request
     created, or a claim written, while one of the issue's ended runs ran, from its start to its
     end, is the engine's own and holds nothing, so a run that failed after it claimed the issue
     and opened its pull request does not block its own retry. A claim with an unreadable date
     holds nothing; a pull request with an unreadable creation date still holds, for at most the 7
     days. The claim activity call of the stale check reads both; a
     failed read holds nothing and is a line of the output's `queue`
     ([spy4x/issuemill#1336](https://github.com/spy4x/issuemill/issues/1336));
   - `start` when its project is off shadow mode, else `would_start` (its project is registered, by
     the first check): either takes a slot in its project and under the ceiling, as a started run
     would. An item whose `in-progress` claim is stale says so in its reason; an unblock item outside the
     focus, or an item that continues an unfinished pull request, checks its own claim. The reason of an item a condition woke starts with `woken: ` and
     names the condition. A `start` of new work (no handoff, no merge to finish) reads the issue's
     newest 100 cross-references first, in one GraphQL call (`referenced.ts`): when a merged pull
     request the owner opened in one of his own project repositories references it, the reason ends `; a merged PR references it: <owner/repo#n, …>`
     (at most 5 named), and the lead brief tells the run to verify the issue and close it before
     any implementation, because a fix PR without a `Closes #n` line leaves its issue open
     ([spy4x/ringmaster#606](https://github.com/spy4x/ringmaster/issues/606)). Open and
     closed-unmerged pull requests do not count. A failed read adds no note, so the item starts
     as before, and is a line of the output's `queue`. A `would_start` reads nothing.

   A full ceiling ends the pass with a `stopped` row; the walk goes on only to find
   [standby items](#standby-items), writing nothing. Otherwise the parked runs outside the focus
   continue, as step 3 decides them. A pass that would start no queued item then ends with a
   `stopped` row too, `<n> queued item(s) held for the focus: <why>` when the lower limits kept
   items back; a gate-sweep row does not count as a start.

### What a pass writes

The pass writes its decisions to `tick_decisions` in one INSERT, all at the pass's start, except a
live project's `skipped` decisions: about 99% of every pass and read by nothing, they are no row.
A planning refusal stays a row, read to write each refusal once
([below](#planning-runs-on-a-live-project)), and so does every skipped decision of a shadow
project, so its decisions can be read back. The pass's output still lists every decision,
and the dispatcher reads them all ([Trouble pushes](#trouble-pushes)).

A live project's skip is kept as `queue_items.skip_reason`, set in the same transaction by one
UPDATE per pass: an item's first `skipped` decision gives its reason; a queued or waiting item the
pass has no decision on, because a pass-wide `stopped` decision, such as the full lead ceiling or
a pause, ended the walk first, gets that stop's reason; any other item gets `NULL`. Only a row
whose value changes is written, and never its `updated_at`. A row another writer changed during
the pass keeps its last reason, and if the UPDATE meets such a change every reason stays as the
last pass left it, for the next pass to write. A pass refused by the tick lock and a dry pass write
nothing, so the last pass's reasons stay. The project page's queue shows the reason of a queued or
waiting item.

Each pass also adds one row to `tick_passes`: its `started_at` (before its GitHub reads), its
`duration_ms` up to that write, its decisions counted by kind (`counts`, keyed by the
`tick_decisions` kind: `{"2": 760, "14": 1}`), skipped ones included, and `stop`: the reason of its
`stopped` row, else its stop or load hold, `NULL` when it ran to the end. `ci_pending` is the CI
backlog the pass read for its load hold (Woodpecker's pending workflows less the superseded ones),
and `ci_pending_by_repo` the split of that same read by repository, `{"owner/repo": n}`, with
repositories left at none omitted. Both are `NULL` when the pass did not read the backlog (a stop,
a limit of 0, a pressure hold, no Woodpecker) or the read failed, and the split is `NULL` too when
the queue answer had no list of pending workflows; an empty list is `{}`. The pass makes no extra
call for them, and the split can sum to less than the total: the list can be shorter than
Woodpecker's count. Then it deletes the rows
of `tick_decisions` and `tick_passes` older than 30 days. A held pass also prunes
`tick_load_holds` on that schedule. A dry run rolls back all writes. A pass that took the lock
announces `engine_change` when its save step commits ([engine-mirror.md](engine-mirror.md#change-notifications)),
so an open page shows its decisions. Start writes that changed something announce at their own
commit too, even when the pass then fails or stops. A dry run and a pass that did not get the lock announce nothing
themselves. The [waiting read](engine-waiting.md#the-tick-step) runs before the lock and sends its
own hint when it changed rows, whether or not the pass then gets the lock.

The same 30 days, measured from the pass start, apply to inactive queue history.

- `queue_items` keeps every row. The tick and dispatcher skip done and dropped rows last updated
  more than 30 days ago. If the issue becomes eligible again, the tick reuses its row with a
  fresh run state. Recent done rows still prevent another start.
- `gate_adoptions` and `ci_red_heads` lose older rows only for PRs absent from a complete gate
  sweep. A skipped sweep, failed search or repository lookup, or a search at GitHub's limit
  defers cleanup. An open red-CI action keeps its item's PR history until the action closes.
- `tick_parked_events` loses older events except those of parked runs, running continuations
  and their ancestors. Those events suppress repeat starts and count refusals and continuations.
- `issue_links` has no age cutoff. An open issue can still depend on an old link.

### Condition wakes

The old tick wakes a parked item on six conditions: an issue it waits on closed, its own issue
changed, a JSR version it waits on is published, its start date arrived, Woodpecker lists the green
pipelines its pipelines hold asks for, or the pipelines it watches settled. The first two come from
`gh` (`requeueReason` in `build.ts`). Just before the queue is built, the pass reads the other four
(`wakes.ts`), from the old queue's rows, and for a live project from the new queue's. A pass that
stops earlier reads none of them. Each distinct JSR ref, pipelines hold
and pipeline URL is read once, and a read that fails counts as not published, not met or
unreadable. A start date needs no read.

A wait on a JSR version is met by that version when it is published and not yanked, else by the
lowest newer stable version that is, since a release given up ships in a later one. Where this
section says a ref is published, it means met so. The reason names the newer version, and the
release check and the pin bump below use it.

A pipelines hold is a `waits_on` entry `pipelines <owner/repo> <event> <count> after <number>`,
which the claim check writes from an issue's `Needs pipelines:` line (step 7). It is met when
Woodpecker lists `<count>` pipelines of that event with status `success`, numbered above
`<number>`. The read looks the repository up, then reads pages of 50 pipelines, newest first, and
stops at the count, at an empty page or at a page that reaches the baseline; after 10 pages with
neither it counts as met, as the old tick does.

| Condition                                                       | What the pass does                                                                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A JSR ref in `waits_on` is published and not yanked             | Queues the waiting item at its old rank                                               |
| The same, while the ref's release in `engine_releases` or `queue_releases` is open | Nothing: the item waits until the release finishes, and wakes on the pass after `done` |
| A `not before <date>` in `waits_on` is today or earlier in UTC, and every JSR ref in `waits_on` is published with its release finished | Queues the waiting item at its old rank; while one is not, the date wakes nothing, so no run starts that cannot finish |
| A pipelines hold in `waits_on` is met                           | Queues the waiting item at its old rank                                               |
| A pipelines hold is unmet, or Woodpecker cannot read it         | Nothing: the item keeps waiting                                                       |
| Every watched pipeline ended `success`, or the list is empty    | Queues the item at rank 0 as a merge run, outside its project's lead limit            |
| A watched pipeline is `blocked`, `declined` or ended otherwise  | Queues the item at rank 0 as a lead run on why it stopped, inside the project's limit |
| A watched `push` pipeline ended `killed` or `skipped`, and a newer `push` pipeline of the same ref is on the newest page of 50 | Follows the newest such pipeline's status, as the rows above say; without one, or when the page cannot be read, the watched pipeline stopped, with the reason `<pipeline> was skipped` for a skipped one |
| A watched pipeline is created, pending, running or unreadable   | Keeps watching, and stops the watch once it is more than 3 hours old                  |
| `watches` is not a list of pipeline watches                     | Wakes nothing and logs `pipeline watch of <issue> failed`                             |

The pass reads the watches a parked run stored on a queued row of the new queue too (`settle.ts`),
in place of the mirrored row's. When they settle, the save step clears the row's watches and
writes the wake onto it, as the old tick does: a pass names the `after` steps in the reason
(`<pipeline> passed; now: <after>`) and adds a `## Pipeline passed` section to the handoff, and a
stop gives the failure as the reason and adds `## Pipeline watch stopped`. The next lead run's
brief carries both. A row that holds both merges and watches is merged first: its watches are
neither read nor settled until the tick has cleared its merges. A new plan that no longer lists an
item keeps it queued while its watches are not cleared. The 3-hour clock keeps running while the
engine is paused: a pipeline still running after 3 hours is stuck either way, and a stopped watch
only queues a lead run, which the pause holds.

### Pin bump

Before a JSR wake queues its item again, the pass bumps the app's pins on the issue's open pull
request (`pin-bump.ts`, `bumpWakes` in `wakes.ts`), as the old tick does
([spy4x/ringmaster-prototype#425](https://github.com/spy4x/ringmaster-prototype/issues/425)). It reads the one open
pull request by `ENGINE_OWNER`, from the repository itself, that closes the issue, and takes its head
branch from that data; `main`, `master`, or a name with a character outside a short safe set or
one `git` would read as an option or a range, stops the bump before any git command, and the name
never enters the reason, not even in `git`'s own error output. In a detached worktree of the main checkout
`/srv/code/<repo>`, in a fresh folder under `~/.local/state/issuemill/pins` that it
removes (a killed dispatcher's goes at the next start, [Worktree sweep](#worktree-sweep)), it moves every exact pin of the awaited package below the version that met the wait in
each tracked `deno.json` and `deno.jsonc`: `jsr:` imports, subpath pins and `npm:@jsr/` copies alike. A range
stays as written, a package pinned above that version anywhere is left out, and no pin is
ever lowered.
Before it writes anything it stops where `deno install` could leave the worktree, by the check a
[conflicting PR](#a-conflicting-pr) gets against the pull request's base branch, and here even the
base's own link at `node_modules` or `vendor` beside a tracked manifest stops it. An unsafe base
name stops it before any git command too, and only `main` or `master` may show in the reason.
It runs `deno install` until `deno.lock` stops changing (at most 6 times), then
`deno install --frozen` must pass, and it commits nothing while an older pin of a moved package
survives. Then it commits once and pushes to the branch, never forced, with the repository's hooks.

What happened becomes the requeued item's reason, which the next lead brief shows: the commit it
pushed, the packages it left because the branch pins them higher, or the step that stopped it. A
stopped bump still wakes the item. The reason also names the JSR versions the item still waits for,
since the wake clears its `waits_on`. A project in shadow mode only records the bump it would make;
`engine:tick` bumps nothing and says the lead must. The bump runs under the pass's lock, so
a slow `deno install` or pre-push hook holds the pass, with no transaction open; each step has its
own deadline. The push runs under `timeout`, whose 15-minute deadline kills the whole process group,
the pre-push hook and its children included, and the bump answers at that deadline even if something
outlives it. Each `deno install` runs under `timeout` the same way, with a 10-minute deadline.

A merge run skips the blockers, "Needs first" and named pull request reads, and is still dropped
when its issue is closed or no candidate. The overall ceiling, an exclusive item and "runs alone"
still hold it back.

The dispatcher does not watch these conditions: it keeps polling, so a wake can reach the new engine
one pass after the old tick acts on it.

In shadow mode, the planning runs and continuations are decisions only: the old engine starts both, and records
its own `refused` and `continued` events. The old engine's `AGENT_RUN_PLAN=off` is not ported,
since this repository has no environment setting for the tick.

Merges in code are a decision only: an item the old tick merges is skipped
([spy4x/ringmaster-prototype#377](https://github.com/spy4x/ringmaster-prototype/issues/377)), and the old engine still
merges. In the tick the gate sweep is a decision only too; the dispatcher does the merging
([merge on green](#merge-on-green)). A red main of a shadow repository is a decision only: the
tick files no fix issue, sends no alert and calls neither GitHub nor Woodpecker for it. It reads
the mirror, so unlike the old tick it holds while the mirrored row exists even when Woodpecker
cannot be read. A live project's red main is not: the dispatcher reads it from GitHub, files its
fix issue and sends no push ([a red main of a live project](#a-red-main-of-a-live-project)). Releases are a
decision only too: the tick publishes, tags and pushes nothing and calls neither GitHub, JSR nor
Woodpecker for them. The old tick resolves a failed release by reading GitHub and JSR; the shadow
tick reads the mirror, so a failed release holds its repository until the mirror shows `resolved`.
An item with an unfinished release is skipped like one the old tick merges, and takes no lead slot.
The mirrored idle hold is read, never set: the old engine sets it after an idle streak. A live
project's hold is set here ([Idle holds](#idle-holds)). A shadow repository gets no claims, merges
or releases from the new engine; a live project gets its claims and merges from [claims](#claims)
and [merge on green](#merge-on-green), and its releases from [merges that landed](#merges-that-landed).

## When a pass runs

The dispatcher, `deno task engine:dispatch`, runs passes on the host, the way the old
dashboard's dispatcher runs the old tick
([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-dispatcher)). Every 15 seconds it
reads the running lead and planning runs of both engines (the mirror's `engine_runs` and this
instance's `runs`), the project limits and the pause (the own ones with a live project, else the
mirror's), each group's daily limit and the mirrored `max_leads` setting. A slot is free when
the engine is not paused, the overall ceiling is not full, and some registered project runs fewer
lead slots than its limit, counted as the tick counts them. With a free slot, a pass runs on the first read, at once after a settings
change, 10 seconds after a lead run ends, and every 5 minutes while the slot stays free. With no
free slot, a pass still runs every 10 minutes, so what waits on the owner stays fresh. The mirror
copies the old engine every 5 minutes, so a pass can come that much after the old engine's. A
failed read is one `dispatcher: signals not read: <category>` line, logged once until a read succeeds
again (`dispatcher: signals readable again`) or the category changes.

When the dispatcher loop or its pass catches an error, the line it logs names the operation and one
of a fixed set of categories (`failureCategory` in `libs/server/engine-queue/failure.ts`), never the
error's own text, which can hold private input. A message this codebase wrote for the log
(`DiagnosticError`), such as `the dispatcher is stopping: …`, is printed as it is. Lines that other
modules log to the same journal are not covered. A failed `gh` call names its cause: `GitHub: rate
limited`, `timed out`, `not signed in`, `not found or no access`, `access refused`, `server error`,
`not reached`, or `call failed` when `gh` printed nothing known. To find the cause behind
`unexpected error` or `GitHub: call failed`, run the operation again by hand.

When no tick has committed for an hour, the dispatcher sends one urgent push
([trouble pushes](#trouble-pushes)).

A pass ends once its starts are done. What it leaves, [merge on green](#merge-on-green), the
release steps and the pushes, runs on the dispatcher's merge chain, so the next pass and its tick
can start while the last pass's merges run (spy4x/issuemill#1075). One chain runs at a time. A
chain that is due while another runs waits for it, and a newer pass's chain replaces a waiting
pass's chain, which never runs (`dispatcher: a waiting merge chain is dropped for a newer pass's`),
since the newer tick read fresher candidates. A replaced chain whose tick searched for gate-passed
PRs releases that sweep time, so the next pass searches again. A chain that fails is one
`dispatcher: merge chain failed: <category>` line, and the next one still runs.
On a stop, no chain starts (`dispatcher:
stopping, no merge chain starts`), a waiting one never runs, and the dispatcher exits once the chain
in hand finishes. Merges that throw are one `dispatcher: merge step failed: <category>` line, and
the release steps and the pushes still run. When the check before the release steps throws, those
steps wait for the next pass and the pushes still run.

The dispatcher also merges as soon as main passes. Every 15 seconds, unless the engine is paused, it
reads from the local Woodpecker the newest push pipeline on `main` of each live project that has
merge on green on and no stop. On the second poll that sees the same newest pipeline passed (the
wait gives Woodpecker time to post the status to GitHub), it runs a merge step for that repository
alone: it reads that repository's gate-passed PRs and merges them by the rules below, with no tick,
no release steps and no pushes, and starts no lead run (`dispatcher: main's check passed in <repo>,
merge step for it`). A step in which GitHub failed is tried again on the next polls, 3 tries in all,
then the next pass takes over. One in which GitHub refused a merge is not, so a PR's refusal counts
once. After a restart the dispatcher has seen nothing, so a pipeline that passed earlier starts one
step too, and a check that finished meanwhile is not lost. A step runs on the same merge chain, so
two merge parts never run at once: it waits for the chain in hand and runs before a waiting pass's
chain, and neither replaces the other. A read that fails or finds no pipeline is tried again at the
next poll. Two limits remain: a step can wait for the chain in hand, about a minute, longer with
release steps, and a PR that turns green after main passed waits for the next pass.

### Standby items

A pass also answers up to 2 standby items (`STANDBY_MAX`, `tick.ts`): queued items of a live
project that only a full ceiling or their project's lead limit held back, each as the `start`
decision it would have got. A standby start happens between passes, only when a run ends and frees
its slot, so it does not count towards a pass's cap of new starts. An item is checked for standby
as if its slot were free: an exclusive item, a project in shadow mode or with a lead limit of 0, a
pause, the load hold (repairs and finishing items still pass), a closed or blocked
issue, another run on it, and every other reason the walk skips an item for still leave it out. The
walk checks at most 4 items for standby (`STANDBY_TRIES`), so it adds at most that many items'
GitHub reads to a pass.
Projects share those 4: after 2 tries in one project that kept nothing (`STANDBY_PROJECT_TRIES`), the
walk checks no more of its items and goes on to the next project. A kept item uses up a try, but does
not count towards those 2. A
full ceiling no longer ends the walk at once: it writes its `stopped` row as before, then the walk
goes on only to find standby items, skipping a shadow project's item before any read. A pass the
ceiling stops before its walk looks for them, unless the focus is empty, among the queue rows it
already read, with no queue build, landing, wake or planning run; what it does
not read (wakes, stale claims, renamed repositories) leaves an item out rather than in. Finding
standby items only reads: every pass writes the same decision rows and queue rows as before, and
a pass the ceiling stops records no load hold.

Each tick replaces the dispatcher's standby list, even when the new list is empty. Polling continues
during a pass. When a lead's rest ends with a free slot, the dispatcher tries the standby items in
order before starting a pass. If a pass is still running, it queues one follow-up pass.

Each standby item passes the start guard and must still be queued, with no stored merge or watch on
its row: a run that parked with one leaves it for the next pass, which lands the merge and its
release or settles the watch before anything starts the item again. Tick, standby and merge starts
share one lock from the fresh check of the pause, ceiling, project limits and running runs through
the launch. The conditional queue claim still lets only one starter take the item.

A standby item is older than the tick that found it, so its fresh check also reads what the tick
applied to its own starts: it refuses, silently, while the project's account is held, paused or
without a sign-in (only a quota hold or a pause can move to another account of its pool), while its group is at its daily limit or
deleted, while the project's idle hold is in force or any load hold (CPU pressure, CI backlog)
holds, and when the limits or a load signal cannot be read
(`starter: room unreadable: <category>`). A tick's own start is not checked again: the tick let a repair or
finishing item through a hold, and a standby item waits for the next tick instead. A launch
holds the lock for at most 5 minutes (`LAUNCH_DEADLINE_MS`): past it, one line
`starter: the launch of <issue> ran past 5 minutes, so the next start goes on` is logged and the next
start goes on; the slow launch is not cancelled. A continuation is never exclusive here, as in the
tick.

Before each read, the dispatcher records the accounts whose token file is non-empty in
`engine_accounts`; a failed recording is one `dispatcher: accounts not recorded: <category>` line, and the
read below still runs. Then, for each Claude account a live project runs on with no reading younger
than 6 minutes (a run's or its own), it pings that account through its command
([Accounts](#accounts)), all such accounts at once:
`<command> -p "Reply with OK." --model haiku --output-format stream-json --verbose
--no-session-persistence --max-turns 1`, killed after 60 seconds. It takes the last
`rate_limit_event` of the ping's stream, the event a run reports, with the run's parser: the
weekly window, and the session window when the event has one. An event with no weekly window is a
failed read. Its child gets only the variables a run keeps (`PATH`, `HOME`, `USER`,
`XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`), so an `ANTHROPIC_API_KEY` in the dispatcher's
environment never reaches it; an account without a command gets its own sign-in too, from its
files, as a run does (`usageRun` in `engine-dispatch.ts`). Per account, after a success it waits 6
minutes; after a failed read or write it tries again 1 minute later, up to 3 times; when those 3
retries fail too, it waits 6 minutes once, then the retries start again, until a success resets
the count. A failed read or write keeps that account's stored reading, never skips the poll or
another account's read, and is one `dispatcher: usage not refreshed: <account>: <reason>` line
(several failed accounts share the line, split by `; `), where the reason is one of these:

- `<command> timed out after 60 s`: the ping was killed.
- `<command> failed with exit code <n>`: it exited non-zero, or never started, with no weekly window
  in its stream (a weekly window counts whatever the exit code, since at the weekly limit the CLI
  may exit 1 with the reading printed).
- `<command> printed no weekly usage`: it exited 0 with no `rate_limit_event` holding a weekly
  window, so the stream's shape changed and the parser needs a look.
- `no sign-in: <cause>`: the account has no command and no sign-in file the run could use.
- `<category>`: a start or a database write threw ([the categories](#when-a-pass-runs)).

Then it records whether pushes are on and sends the test pushes the API recorded
([push state and test pushes](engine-pushes.md#push-state-and-test-pushes)); a failure there is a
`dispatcher:` line too and never skips the poll.

### Dry run

`deno task engine:tick --dry-run` prints what a pass would decide now, and why, keeping nothing:
`{ "dryRun": true, "decisions": [...], "queue": [...] }`. It is the tick's own pass (`dryTick` in
`tick.ts`), so it runs the same decision code as a real one. Its start writes roll back once it has
read the rows, and it has no save step, so no decision, queue row, claim or change notice stays, and
its GitHub port passes only the methods on its read list and refuses every other, a write added
later too, except the methods every object inherits, such as `toString` (`readOnlyGitHub` in
`read-only.ts`): a pass that would write fails with `a dry run writes
nothing to GitHub: <method>` instead. It takes no tick lock, so it prints the plan while a real
tick runs; beside that pass it waits for a row the pass's start writes hold, and fails with a
serialization error if they commit a change to it, while the real pass only waits for its
rollback. It skips the steps that run before the start writes (the "Waiting on you" read, the gate
sweep, the owner's answers and notes, the reopened designs) and the pin bump, so what those would
add shows only on the next real pass.

### Accounts

Each live project's account is held on its own, and the other accounts' projects go on. No
sign-in on the host holds any account's projects (`its account is held: No sign-in for account
…`). So does the owner's pause of the account ([engine-pause.md](engine-pause.md#pause-one-account)),
and a limit refusal whose hold has not ended ([below](#a-refusal-at-the-usage-limit)). When several
apply, the item records the first in that order.
Usage percentages hold nothing, whatever they read or however old the reading is: each group's
daily limit decides what runs, and a refusal holds the account its provider refused.

Every account's token file belongs to the engine's user, so any run can read any account's token,
not only its own. Separating them is not done.

#### A refusal at the usage limit

When an agent's provider (Anthropic, OpenAI or Google) refuses a run at its account's usage limit,
the run ends `limited`
([engine runs](engine-runs.md#a-refusal-at-the-usage-limit)). Only that account is held: no run
of it starts before the reset the refusal named; a named reset already past when the run settles
holds nothing. With no reset readable, the window that is not full tells which one refused: when
the account's last reading shows the weekly window under 100% and a session reset ahead
(`engine_usage.session_resets_at`), the hold lasts until that session reset, whatever the
session's own percent. Otherwise, with the weekly window at 100%, no reading or no session reset
ahead, it lasts until the next weekly reset (the reading's `engine_usage.weekly_resets_at`, else
the one the run's earlier events named), else one hour. It never lasts longer than a week
(`libs/domain/engine/limit-hold.ts`). The hold is one row per account in
`engine_account_holds`, replaced by the next refusal, which never shortens a hold still running (only
a refilled Codex allowance lifts one early, below).
The item the run claimed goes back to `queued` with no attempt counted, and the run counts toward
no failure hold. Two failed lead runs in a row hold their account in the same table, with its
`failures_wait_ms` set ([engine-pause.md](engine-pause.md#a-failing-account-is-held)); a refusal
that ends later turns such a hold into its own. The Limits page shows the hold, which of the two it
is and its end under the account.

A Codex hold can also be lifted early, since OpenAI may give the weekly allowance back before the
reset the hold waits for (spy4x/ringmaster#2461). On its poll, after the usage pings, the
dispatcher reads the plan limits of one held Codex account through the `account/rateLimits/read`
request of `codex app-server`, which starts no thread and no turn and so costs no allowance. It
reads only a usage-limit hold that ends more than an hour after it was set, of an account the owner
has not paused: never a failure or a sign-in hold. Each account is read at most once in 10 minutes,
and one account a poll. The hold is lifted only when the answer says ordinary use is allowed (a
missing answer keeps the hold), its main limit has a weekly window that resets more than 2 minutes
after the hold's end, and nothing in it says otherwise: no window full, without a future reset or
ending with the hold, and no limit or spend control reached (`holdRefilled` in
`libs/domain/engine/limit-hold.ts`). A hold that waits for the five-hour window also ends when the
answer allows use and no longer lists that window. The hold is removed
only if it is still the one read before the request, and the reading is then stored as the account's
usage. It logs `dispatcher: <account>: Codex refilled its allowance; its hold until <time> is
lifted`. A failed read keeps the hold and logs `dispatcher: Codex hold not rechecked: <account>:
<reason>`. `codex` is started through `timeout`, which ends it after 20 seconds, or 25 when it
ignores the first signal.

A refusal of the sign-in (HTTP 401 or 403, spy4x/issuemill#1717) holds its account the same way,
with `engine_account_holds.sign_in` set and an end of one hour from the refusal, whatever the
resets: a run refused again after the hour fails at its first request and costs nothing, so the
engine retries hourly until the owner signs in again. The tick and a read or plan run say
`<account> needs a sign-in: its provider refused access; it waits until <time>`, and Limits and
All groups say "Its provider refused the sign-in. Sign in again; its projects wait until <time>."
`sign_in` follows the same rule as `failures_wait_ms`: a hold that ends later replaces the row's
kind, an earlier one keeps it, and a failure hold clears it. The queue item's reason, for either
refusal, is `refused by its provider (usage limit or sign-in), no attempt spent`.

Every account's usage comes from its runs. Claude Code writes a `rate_limit_event` line to each
run's stream, with the five-hour (`five_hour`) and seven-day (`seven_day`) windows of the account
the run signs in as: each window's utilization (a fraction, 1 being the limit) and its reset time
in unix seconds. Reading the stream (`stream.ts`), the run stores the last such line of each read
as its account's row of `engine_usage`, in the same transaction as the rest of the read
(`saveIngest`): `session` and `weekly` in whole percent, `session_resets_at` and `weekly_resets_at`,
and `read_at`, the read's time. The event may leave a window out; then the stored window stays
while its reset time is still ahead, and reads 0 with no reset time after. The event carries no
time, so an older reading read late cannot overwrite a newer one: a reading whose window resets
before the stored one, or at the same time with a lower percent, leaves the row as it is.

Every Claude account of a live project also has a fallback ([When a pass runs](#when-a-pass-runs)):
a one-turn ping that reports the same event, written the same way. For subscriptions it uses `claude-as <name>`.
A stored command must match that launcher and account exactly. Extra arguments, another name or
another executable stop the ping. Clear an obsolete setting with
`deno task engine:settings set command off --account <name>`. Only an explicit API key uses
`claude` with `ANTHROPIC_API_KEY`. `claude -p /usage` cannot
be the read: an account's `claude-as <profile> --setup` token lacks the `user:profile` scope that
command needs, and it prints only the cost summary. The ping runs in `/` with `--safe-mode` and
`--setting-sources ""`, so Claude Code loads no project file, skill, MCP server or user setting
(about 1.3 s and 19,000 tokens, against 4.3 s and 39,000 in the repo); never `--bare`, which
ignores OAuth tokens. An account with no reading, or one older than 15 minutes, shows on the Limits page as
having no recent usage report. The readings are
information for the Limits page, they tell a refusal with no reset which window refused
([above](#a-refusal-at-the-usage-limit)), and their weekly percent and reset set an account's
weekly pace in [the ranking](#the-ranking).

Each pass is one tick in the dispatcher's own process, on its Postgres pool, and logs the tick's
JSON on one line prefixed `dispatcher:`. Right after the tick has committed, before merge on green
([Merge on green](#merge-on-green)), the starter (`starter.ts`) starts one lead run per `start` row, in order, through the
[run lifecycle](engine-runs.md):

- **The old engine must be stopped.** A pass with a `start` row runs
  `systemctl --user is-active runs-dashboard.service` once. Only the output `inactive` or `failed`
  allows a start. Anything else, no output, or a command that cannot run refuses every start of the
  pass, with one `starter: refused` line in the log. A pass without a `start` row checks nothing.
- **No deploy may run.** Then the pass reads the deploy marker and the deploy hold every deploy
  writes ([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-update)). A marker younger
  than 135 minutes, a hold of any age, or either one that cannot be read, refuses every start the
  same way. With no hold, a missing, older or invalid marker allows them, and an invalid one is
  logged.
- **Each run** is named `lead <issue>`, in lead mode on `opus` at `medium` effort, in
  `/srv/code`, with a deadline of 3 hours, a budget of $100 and at most 99999 turns. It records
  its issue in `runs.issue`, and a second lead on an issue a lead runs on is refused
  ([engine-runs.md](engine-runs.md#one-lead-per-issue)): its start answers a failure.
- **Its cause** goes to `runs.cause` when it is a follow-up run, for the
  [report](engine-report.md): `merge` when it finishes a merge whose watch passed with steps
  after it, `merge-stopped` when that watch stopped, `handoff` for an item with a handoff and for
  a `continue` row, and none for a fresh item or a planning run (`follow-up.ts`). Merge on green's
  lead runs record `red-ci` and `conflict`.
- **Its brief** is `lead-brief.md`, the old engine's lead brief
  ([engine-lead-brief.md](engine-lead-brief.md)), then `## Your issue` with the issue,
  title, source and where an earlier run left it, read from the item's `queue_items` row. Each value
  is cut to one line of at most 500 characters. Then `- Why now:` with the tick's reason for the
  start, `- Merge run:` when the merge it waited on went green (it also allows a deploy only when
  the newest push pipeline of `main` in the deployed repository is green on the commit deployed, or
  that `main` has no push pipeline), `- Load:` with the CPU pressure and the CI backlog of the
  pass, the tick's own reads, so a pass reads each signal at most once (a signal that cannot be
  read is left out), and
  `- Claim: stale` when its claim is stale; the tick sets the last two from flags on the decision,
  not from its reason's text. A handoff the last run stored follows under
  `## The last run's handoff`, its lines kept as written, and `## Open lessons` ends the brief
  ([engine-lessons.md](engine-lessons.md#what-a-brief-shows)). A run continued from a parked one
  gets the load and the open lessons too; a lead run merge on green starts has no `Why now`, since
  its item's reason says why.
- **A failure stays in its pass.** A failed start or a row that is gone is one log line, and the
  next `start` row still goes on.

Before its tick, a pass closes the `runs` rows left running by a unit that died before `finish`. A
failure there is one log line and the pass goes on.

### Merge on green

After its starts, a pass's merge chain ([When a pass runs](#when-a-pass-runs)) merges the
gate-passed PRs its sweep found, without a lead run (`merge-green.ts`). The merges walk every open
PR of every live project and can take ten minutes, while a merge never frees a slot the tick
already decided on, so the decided runs start first, and the next pass, which may start more, does
not wait for them either (spy4x/ringmaster#1255). The merges use only the lead room the tick left
after reserving its own starts, so a lead run merge on green starts takes no slot a decided start
needs; each merge that wants a lead run counts the runs running at that moment, read again, since
a later pass may have started some, and an unreadable read holds the run. Only the dispatcher does this: `engine:tick` merges nothing, and no GitHub write
happens inside the tick's transactions. The tick hands over a PR only when the pass is not paused,
no running run holds its item, and the pass did not just decide to start a run on that item.
Only PRs of active projects enter merge review.

Each project has its own merge switch (`queue_projects.merge_on_green`), off on a new project, so
its first green PRs wait for the person to look. While it is off, a green, gate-passed PR that
would merge stays open, with the line `<repo>#<n> held: merging on green is off for this project`.
Everything before the merge still happens: `[WIP]` is dropped, a stale Woodpecker status is
reposted, a red pipeline is restarted, a lead run is started for a red or stuck PR, and main is merged into a conflicting one. A release's
bump PR is held too, until a person merges it ([The release's merge and tag](#the-releases-merge-and-tag)). The
switch is set with `engine:settings set merge-on-green on --project <name>` or the `merging` key
of `engine.project.checks` ([Set a project's checks](engine-projects.md#set-a-projects-checks)).
The migration `t_2026_12_03_220223_queue_projects_merge_on_green.sql` turned it on for every
project that existed then, so they merge as before.

A project stop ([Stop a project](engine-projects.md#stop-a-project)) holds every PR of the
project without reading it: no fresh read, no read of main, nothing written. Each stopped project
logs one line, `merge-green: held <n> PR(s) of <project>: its project is stopped: <reason>`, and
the first pass after the stop is cleared reads its PRs again. A project whose group is deleted is
held the same way, its reason `group <name> was deleted`, until the group is restored or the project
moves to a live one. A group at its daily limit holds no PR: its finished work still merges.

The old engine must be stopped, as for a start: one `systemctl --user is-active
runs-dashboard.service` per pass with a live PR, and anything but `inactive` or `failed` refuses
every live PR of the pass with one `merge-green: refused` line; so does a fresh deploy marker or a
deploy hold, as for a start. The pass requests snapshots of the candidate PRs no live lead run holds, across
repositories, in GraphQL batches of 20, up to eight at once. A head whose first lead run ended goes
on without a free lead-run slot when its snapshot is green (every check passed, the required ones
included, and no conflict), and a fresh read decides the merge; any other waits for a slot with no
read of its own. After a push to main GitHub often answers `UNKNOWN` at first, so
the pass asks again about those PRs alone, at most twice and starting no further read 7 seconds
after it began. A failed batch or an error on one PR leaves the other results usable, and a failed
re-read keeps the first answer. The pass rechecks lead ownership before using a snapshot. A fresh
read can drop a wip check, and a GitHub Actions run with a cancelled check when the head has a newer
Actions run, so a head red only on those is read fresh. A red head that awaits diagnosis is held
from its snapshot while its head and failed check addresses stay the same and every check is
finished, for up to an hour after the diagnosis, because a failed read can look like one. A new
commit, a rerun or that hour passing diagnoses it again. The diagnoses are kept in
`red_diagnoses`, so a restart of the dispatcher does not. A head whose red checks a fresh read can
all drop is never held this way, nor held from its snapshot as red while it waits for a merge of
main. A diagnosed head that now conflicts takes the conflict path.
A mergeable PR still waiting on checks at the gated head
can hold without separate reads of the PR and main. Its pending clock runs as usual and
Woodpecker checks its live pipelines for redundant work. Once the title loses `[WIP]`, cleanup
cancels pending or running `pull_request` and `pull_request_metadata` pipelines on earlier commits.
This frees slots when a push leaves the previous title edit's full run queued. The list and a
fresh pipeline read must agree on the commit and identify this PR by its `refs/pull/<n>/head`
or `refs/pull/<n>/merge` ref. On the current head, cleanup cancels wip-only runs and cancels
duplicate full runs only if the kept run can still replace every full check.

For a head held from the batch the pass does not wait for its cleanup before it inspects the next
PR. Up to 4 such cleanups run at once over all lanes, each on its own PR's pipelines, and the pass
waits for all of them before it ends. A cleanup after an individual read finishes before anything
else happens to that PR.

The batch can also hold green heads blocked by main and red heads whose failed steps all
failed on main. The pass reads main’s failed steps once per deciding commit.

A failed wip check on the head blocks individual merges, batch selection and the combined PR.
It may be the only run that compared migration names with main. With a full CI status present
(`ci/woodpecker/pr/ci`, `ci-browser`, or a single `ci/woodpecker/pr/woodpecker`), the
dispatcher ignores a wip error only when Woodpecker confirms a canceled wip run on this head
without failed steps or a timeout, including one canceled before it started. The local batch
command cannot verify cancellations and holds those heads.

The dispatcher remembers the head of each PR waiting for a merge of main. A conflict or a
previously diagnosed red head can wait without another individual read when another PR has
the repository’s turn. A new head loses the reservation. Green heads marked `BEHIND` wait
until after the ordinary merges. Once the repository uses its turn, the remaining behind
PRs wait for the next pass without individual reads.

An incomplete read, a changed head or
a clock old enough for recovery sends the PR through the usual fresh read. Every merge still
checks the PR and each issue's closure state afresh. Within a pass, PRs in the
same repository share successful reads of the default branch and the open PR list. A successful
merge clears both reads for that repository before close-out. Closing a PR whose changes already
landed removes only that PR from the shared list. For PRs linked to issues, the pass reads
open PRs in pages of 100, up to 1,000. Each page must agree on the total and contain distinct
PRs. A failed or incomplete read, including a PR by `ENGINE_OWNER` with more than 100 closing
issues, holds the merge. The closing issues of anyone else's PR (another user, a bot, a deleted
account) are ignored, so they hold nothing. The next candidate retries the read. A PR that fixes
its repository's red main reads no open PRs, so none of these holds applies to it.

After a merge, a fresh read of main can hold all remaining green snapshots in that repository
without reading each PR again. A red-main repair still gets its own decision. Once the pass merged
a PR of a repository, the first later `UNKNOWN` answer leaves the other PRs waiting to merge unread
until the shared wait, and the first `BEHIND` answer after that wait leaves the rest for the base
merge unread. Every merge still has its own fresh read right before it.

Each lane first settles every PR that its snapshot or a lead record decides, then handles the others
one by one, while the next two PRs' reads are already in flight. The dispatcher normally stops
reading new candidates after 30 seconds and starting individual actions after 40 seconds; past 40
seconds it still logs the PRs a push hold or the used base merge covers, which cost no read. It
finishes each action and its close-out. The limits count up to ten seconds of snapshot preparation
so a slow GitHub response still leaves time to act. The log includes the full elapsed time, a line
with the batch reads and each lane's time, PR count and single PR reads, and how many PRs are left
for another pass, split into those not inspected and those waiting for a turn. The dispatcher puts
those unchanged heads ahead of new arrivals next time. A restart rebuilds this order from the live
queue and checks any saved batch sources first.

The first row that applies decides. Each repository's PRs run as one lane, in rank order, and up
to 8 lanes run at once, so a slow merge in one repository does not hold up another's; inside a
lane the steps below run one after another, so a repository never has two GitHub writes at once;
only the pipeline cleanups of batch-held heads overlap them. A stop
logs one line with the PRs left across all lanes. In a lane each admitted PR is read before the
lane merges any, because a merge makes GitHub call the repository's other PRs `UNKNOWN` for
minutes. The first read can come from the batch. Only a fresh individual read can authorize a
merge, including a merge of main into the branch.
When GitHub's GraphQL API calls a PR `UNKNOWN`, the read asks the REST API too, which often
knows sooner: `true` counts as `MERGEABLE`, `false` as `CONFLICTING`, and anything else keeps
`UNKNOWN`:

| Fresh read                                                                     | Result                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------- |
| The PR cannot be read                                                          | Failure line, the next PR goes on            |
| Its author is not `ENGINE_OWNER`, or it is not `OPEN`                                 | Held                                         |
| Its head differs from the head the sweep found                                 | Held                                         |
| The newest gate marker names another commit, or a newer comment says it failed | Held                                         |
| It is a draft                                                                  | Held                                         |
| No row above or a plain hold decides it, and its base or the default branch cannot be read | Failure line, not merged |
| It targets another branch than the default one, so its gate read a diff on that branch | Held: no merge, base merge, restart or `[WIP]` drop |
| Its base changed after the newest gate marker naming its head (an edit, or GitHub retargeting it) | One lead run per head reviews it again; it goes on once a newer marker names the head |
| GitHub calls it `CONFLICTING`                                                  | Main merged in, below                        |
| GitHub calls it anything else but `MERGEABLE`, also after a second read of an `UNKNOWN` one, made after the other PRs settle and one 5 s wait that all such PRs of its repository share | Held |
| Its title starts with `[WIP]`                                                  | `[WIP]` dropped, merged by a later sweep     |
| Every check finished and one failed, with at least one check other than `*/wip` | A red pipeline, below |
| No checks, and the project allows merging without CI                           | Goes on to the rows below                    |
| No checks, only `*/wip` checks, or any check not green | Held; a stale Woodpecker status is reposted, and a head with only `*/wip` checks gets a pipeline triggered, below. With any check not green, a required check the head can never report [merges main in](#required-checks) |
| A required check of the project is missing or not green                        | Held, naming it, or [main merged in](#required-checks) when it can never report |
| The newest commit of main with finished checks is red; `error` or `CANCELLED` alone under a newer commit, or failed checks that all passed on a newer one, are passed over, [below](#a-red-main-of-a-live-project) | Held, naming the fix issue, unless the item is that main's fix issue or the PR closes it among several |
| Main cannot be read (also when one of the commits read of it has over 1,000 checks, which are read 100 at a time), or none of those commits has finished checks | Held |
| One of its issues is closed as not planned or as a duplicate, or is gone      | Held, naming the issue                       |
| One of its open issues is labelled `manual`, also for a PR that fixes its repository's red main. `needs-decision` on the issue does not hold yet: an answered issue can keep it ([#1965](https://github.com/spy4x/issuemill/issues/1965)) | Held, naming the issue |
| It has a linked issue and the open PR list or an owner PR's closing issues are incomplete; never a PR that fixes its repository's red main | Held until the list is complete |
| Another open PR by `ENGINE_OWNER` closes one of its issues; never a PR that fixes its repository's red main | Held, naming that PR |
| One of its issues, or its repository's open PRs, cannot be read                | Held                                         |
| `mergeStateStatus` is `BEHIND`                                                 | Main merged in after merges if the repository still has its turn |
| It adds a migration and main gained another since it left main                 | Main merged in after merges if the repository still has its turn |
| Anything else                                                                  | Squash-merged, branch deleted                |

A check is a GitHub check run (GitHub Actions, CircleCI's GitHub App) or a commit status
(Woodpecker, CircleCI's OAuth integration); merge on green reads both from
`statusCheckRollup`, and a check run counts only once it is `COMPLETED`. A green check concludes
`SUCCESS`, `NEUTRAL` or `SKIPPED`. A GitHub Actions run with a `CANCELLED` check counts for
nothing, its green checks too, once a newer run of the same workflow (a greater run id) replaces
it. The newer run replaces it when it still has an unfinished check, which holds the PR by itself,
or when each job the older run did not skip has its own job in the newer run, which skipped no job
of that name and ran at least as many. A matrix job cancelled before it expanded keeps `${{ … }}`
in its name. When the newer run does not list that name, a job it ran with the same text before and
after the expressions stands for it, unless no text comes before them, the older run lists that job
too, or the job also matches another such name of the older run. A job under such a name that
failed or waits for approval was not cancelled, so only a job of its own name stands for it. A run
that was itself replaced replaces nothing. The newer runs' checks then decide, also for merging a
release's bump PR.

By default, when `ci/woodpecker/push/ci` appears on any commit read of main, the dispatcher
merges at most one PR per pass or merge step ([When a pass runs](#when-a-pass-runs)) for that
repository. It refreshes main before merging and waits
for that push check to pass on main's newest commit. It reads the branch tip on its own before
each merge and holds while the history and the tip differ. The PR's recorded base commit is not
used, since GitHub leaves it behind main. Only a reviewed
fix for red main may merge on a failed push. The dispatcher remembers the tips of main its last 20
merges per repository used until it restarts, so a stale green result on any of them cannot
release another merge.

For the seven-day trial ending 3 January 2027, `engine:settings set merge-all on --project <name>`
lets each ready PR merge while newer pushes run, if the last finished main push passed. A red
main still admits only its fix. The dispatcher works through the list it took at the start
of the pass unless stopped. A slow inspection can exceed the usual 30-second read and 40-second
action limits without leaving ready PRs waiting. The dispatcher finishes existing batch plans but
starts no new ones.
Use `off` to restore one merge per green push. This leaves the required checks and
stopped projects alone.

The dispatcher compares the PR's paths with changes on main since its oldest full Woodpecker
check was queued, including both names of a renamed file. A shared path other than Markdown
or a comparison at GitHub's 300-file limit sends the PR through the existing base update and
fresh checks. An unreadable check or a tip that moved during the comparison holds the PR.
The main watch cancels older pending or running push builds only after matching the newest push
to GitHub's main tip. It leaves deployments, other workflows and unknown steps alone.

The pull requests merge in this order. The fix of a red main goes first. Next comes the change the
last batch [left out](#reviewed-batches), or one that must merge on its own, while it has its turn.
Then comes the pull request whose review passed first, counted from its first gate marker: a marker
posted later does not cost it that place.
A [reviewed batch](#reviewed-batches) is not held for the push check: it merges once its own
combined checks pass and main's newest finished result is green.
PR checks continue independently.
Other projects still use the newest finished result while newer checks run.

A head that lacks main's newest commits but does not conflict merges as it
is, without another CI run, when the repository allows it (`mergeStateStatus` is not `BEHIND`):
the owner chose merge speed over the rare case of two green PRs that break main together, which the
fix-first rule on a red main then handles. When a repository requires branches to be up to date
(`mergeStateStatus` is `BEHIND`, or `gh pr merge` fails as out of date), or a head can
[never report a required check](#required-checks), merge on green merges
`origin/<base>` into the PR's branch after its repository's merges and moves its gate marker instead.
It does the same for a PR that adds a migration while the base branch gained another since the
branch left it: the PR's checks never applied the two together, and a migration that sorts before
one already applied breaks main. Only `.sql` files directly in a `migrations` folder count. The rule
goes by the branch point, so two migrations already in the right order also cost one more CI run.
When the base branch or the file trees cannot be read, or GitHub cuts a tree short, the PR is held.
Each pass attempts at most one base merge per repository, including conflicts, failures in
untouched files and `audit` reds. Even a failed attempt uses that repository's turn. The update
(the merge, the push and what follows) runs off the pass, so the pass does not wait for the network: it logs
`merging origin/<base> into its branch off the pass`, and the update logs its own last line when it
ends. A repository with an update in flight gets no other until it ends, and its PRs wait. Each
pass logs `merge-green: pass took <s> s over <n> PR(s)`, with `, <k> branch update(s) still running`
when updates run on. A stop waits for the updates in flight. The dispatcher remembers
waiting PRs in arrival order within each repository until it restarts. If merging main into such
a PR stops, the engine starts a stuck lead run once per head. It reads the fix issue from
its own `tick_red_mains` row
([below](#a-red-main-of-a-live-project)). A PR counts as the fix when its own item is the fix issue,
when it closes the fix issue among several issues of its repository, or when the fix issue's stored
merge entries name it, since one PR can fix both its own issue and the
red main, or when the fix issue waits on it (`waits_on`). A run that found an existing PR fixing
main ends Waiting on that PR, and holding the PR for the red main would deadlock. The merge
passes `--match-head-commit`, so GitHub refuses it when a push
lands after the read. Every outcome is one `merge-green:` log line, and a failed title edit or merge
is tried again by the next sweep.

A merge is logged as `merge-green: <owner/repo>#<n> merged at <head>` under the registered name. When
the sweep found the PR under a renamed repository's new name, the line ends with
` (now <owner/repo>#<n>)`. To summarize merges, count one per `merged at` line, group by the first
name, which is the same in old and new records, and label each group with its newest `now` name. A
group with no `now` line keeps its first name.

A PR's issues are those it closes on GitHub in its own repository, plus the issue it was built for
(below) when it lives there too; a closing issue in another repository counts for nothing here.
They are read only for a PR every row above lets through, so a red or conflicting PR still goes to
its handling. An issue closed as completed holds nothing: the engine never closes a PR unmerged,
and its work may still be wanted. Another author's open PR holds nothing either, since it never
merges here.

Right after a merge, the close-out (`close-out.ts`) takes each of the PR's issues: it removes
`in-progress` when the issue has it, and posts one `<!-- agent -->` comment naming the merged PR,
unless a comment already starts with those two lines, so a second pass posts nothing. Then, in the
main checkout `/srv/code/<repository>`, it removes the worktree that has the PR's branch checked
out, but only when it is not the main checkout, its HEAD is the merged head and no file in it keeps
it, by the same rule as the daily sweep ([Worktree sweep](#worktree-sweep)); then it deletes the
local branch when its tip is the merged head, and runs
`git worktree prune`, also when the worktree's removal failed. Anything else is kept, with a line
saying why, and a failed call is a line that stops nothing else. A missing main checkout is one line. The close-out does not fast-forward
the main checkout or run an `after-merge` task.

Right after the close-out, the pass may close the issue the PR was built for (`narrowed.ts`). An issue
narrowed to its first step has later steps that are issues of their own, whose bodies start with
`Step of <ref>` or `Step 2 of <ref>`. A `<ref>` here, and in the PR's body below, may use the
repository's current name or the registered one. Its first step's PR closes no issue on GitHub, so
the issue stays open after the merge. The issue the PR was built for is the queue item whose stored `merge`
entries name the PR; a PR no item names closes nothing. That issue is closed as completed, with an
`<!-- agent -->` comment naming the PR, when all of these hold:

- the PR is in the issue's own repository: a library PR only prepares the work;
- the issue is open;
- an issue by `ENGINE_OWNER` in that repository, open or closed, has a `Step of` line naming it, outside
  fenced code (GitHub's search for the reference in bodies only filters);
- the merged PR's body names it on a line, such as `Narrows #5 to its first step.`;
- no line of the PR's body that names it says `Ref`, `Refs`, `Part of`, `Partly`, `Partially` or a
  negated close (`not close`, `doesn't close`, `won't close`). A PR that says `Part of #5` keeps #5
  open.

No other issue the body names is ever closed, so `Unblocks #5` or `Follow-up to #5` closes nothing.
A failed read keeps the issue open, and a failed read or close is a line. A closed issue is never
read again, so a second pass posts no second comment.

#### Reviewed batches

On each gate sweep, up to eight repositories progress independently. In a live project with
merge on green, named required checks and merge commits enabled, the dispatcher reads up to
eight green PRs for one batch before merging them individually or updating their branches.
Each still needs its own current gate. The usual issue, duplicate, lead, main and stop checks
apply. A conflicting source or one changing CI definitions stays out of the batch. Unrelated
conflicts wait for the batch decision before starting a branch update.

The planner adds changes smallest first, so the combined diff stays within the readers' limit of
100,000 UTF-16 code units. A change that would pass it stays individual. So does a PR that changes a
component or stylesheet (`.tsx`, `.jsx`, `.vue`, `.css`, `.scss`) outside tests and docs: the design
reader refuses nearly all of them, so it merges on its own and no reader is paid for it. After the batch merges,
or its code review rejects it, one change it left out goes first: the next batch waits up to two
hours, or until that change lands, moves or is held, also by `manual` on its issue. A change left
out because a review could not judge it counts too. With no cooldown and no such turn, a ready change
that must merge on its own gets the same turn.

The dispatcher saves the pinned base, sources and combined head in `queue_batches`.
One PostgreSQL advisory lock per repository keeps overlapping dispatchers from acting twice.
Each sweep advances the design review, then the code review, or checks the combined PR's CI.
The code reader starts only after the design reader passed: the design reader refuses most batches,
and a code review of a refused batch is paid for and not used.
A pass whose sweep could not list the PRs, or whose merges a pause stops, leaves the saved batch
as it is. A saved batch of a stopped project, or of one whose group is deleted, is not resumed
until the stop is cleared or the group is live again. A failed read of one of its sources also
leaves it as it is, holding its sources, until a later sweep reads it or the batch's two hours end.
Both readers prefer Claude. When the configured Claude reviewer is out of quota, each
can use an eligible Codex account in the same [group pool](engine-providers.md#group-pools).
Only these two tool-free readers can switch. A full queue defers the next reader. If no
account is eligible, the dispatcher logs that reason and falls back to individual merges
with the same 30-minute batch cooldown as a failed review.
Both readers first request 80 lines of context around each change at the pinned base and head.
If only the size exceeds the limit, they try 12 lines. If that still exceeds the limit, or either
read fails or returns unsupported data, they use the planner's complete default diff.
Neither reader starts if the selected evidence fails its secret scan.
The code reader reports a concrete defect as a completed review with a `CODE REJECT` summary.
Missing evidence still prevents a pass.

Instead of a verdict, either reader can ask once for files outside the diff, with a `NEED FILES`
summary naming the PR, the path and what the file would settle. The dispatcher reads each path from
the combined head's commit, never from the working copy, and starts that reader a second time with
the files in its brief. The second run's name ends in ` files`, and its answer decides. A request
counts only without an alert, an owner request, an injection report or refused tool calls. The files
pass the same secret scan as the diff, have their own limit of 100,000 UTF-16 code units and must be
text. When one cannot be read or sent, or a reader asks again, the PRs on that request are left out
like any other the reader could not judge.

The reviews must confirm the combined diff is safe and changes nothing visible. A reader's
observations do not hold the batch. An alert, an owner request, an injection report or refused tool
calls do. The dispatcher log names the reviewer, the reason or the number of observations and the
run's page, and never the reviewer's words.

A reader that cannot pass names every PR that keeps it from passing: the code reader those with
missing evidence, the design reader those with a visible change. Those exact heads stay out of
later batches and merge on their own, through the individual gates, until their head changes.
No cooldown follows, but one of them that is ready and not held by the owner goes first: the next
batch waits up to two hours, or until it lands, moves or is held. With none, the rest of the batch
is planned again on the next pass at the latest. A warning
does not change this, except that a warned request for files fails the review. The readers run one
at a time, so the PRs the design reader names are left out before any code reader starts. Each pass
reads the design run again before the code run. An answer with no verdict that names no PR, or one
outside the batch, counts as a failed review, so the changes go on one by one.

Publication takes a turn under the same CI queue limit as other PRs. A slow push keeps its
repository lock while the pass continues. Later passes skip that repository until publication
finishes, and shutdown waits for the result to be saved. The dispatcher rechecks the sources and
base before publication and again before a merge commit on the reviewed head. It closes out each
original PR, even after a restart.

A completed code rejection holds the affected source heads in `queue_batches` before any
individual merge or branch update. The reader names each PR and a file it changed. A rejection with
an alert, an owner request, an injection report or refused tool calls holds those heads without
starting a repair. If the dispatcher cannot verify every attribution against the pinned commits, it holds the whole set
without starting a repair. A hold follows the exact head even if the branch later rolls back.
The dispatcher hands a repair lead only the local review ID. The lead must verify the finding
independently and keep reviewer output private. Project, account, capacity, owner, gate and CI
checks still apply. Each rejected head shares the ordinary two lead attempts. A changed head
needs its own fresh gate and checks and can join a new batch with fresh reviews and combined CI.
The rejection gives a change the plan left out the same turn as a merge does: it goes first, and
the next batch waits for it up to two hours, so repaired changes cannot take every batch ahead of
it. Individual merges and repair leads carry on meanwhile. With no change left out and none ready
that must merge on its own, the next batch can start at once.

`manual` on a source's open issue leaves that source out of the batch, and put there before the
combined merge, it stops that merge. `needs-decision` on the issue does neither yet
([#1965](https://github.com/spy4x/issuemill/issues/1965)).

The owner can put `manual` or `needs-decision` on the combined PR. While it is open, that holds
both the batch and individual merges, even past expiry or when no source PR appears in a sweep.
Once the label is gone, the dispatcher checks whether the batch landed, expired or can still
proceed. A label holds only an open PR: a merged one is closed out and a closed one releases the
batch. A merge that leaves the batch's head off `main`, such as a squash merge, is not confirmed
and counts as an operational failure, unless the merge request may already have landed.

A reader outage with no PR named, an unsupported or stale plan, or two hours without landing
releases eligible PRs for individual merges. Three operational failures do the same. After any of
these, the dispatcher waits 30 minutes before trying another batch in that repository. If the merge
request may have landed, the dispatcher keeps the saved sources through status outages until it can
confirm the outcome and finish close-out.

If the PR and branch of a rejected batch, or of one given up after three operational failures,
cannot be retired, or a landed batch's branch cannot be removed, the dispatcher tries again every
30 minutes, also with no source left and after a stop or pause ends. Meanwhile other PRs merge.

When no reader named a PR, a combined review is remembered as failed if a reader answered without a
pass, or used up its time, turns or budget. It is not repeated for the same PR heads, even when the
base has moved; a changed head or a different set of PRs is reviewed. Any other failure is an
outage, for example no eligible account or a reader that hit its quota, was stopped or crashed. The
same heads are then reviewed again after the cooldown.

A manual batch still follows the steps below.

1. [Stop the project](engine-projects.md#stop-a-project) with a reason such as `reviewed batch`.
   Let any in-flight pass and runs finish. Turning off merge on green alone still allows branch
   updates. Keep other writers off these branches until the batch lands.
2. From an Issuemill checkout with `ENGINE_OWNER`, `ENGINE_CODE_ROOT` and any `ENGINE_CHECKOUTS`
   mappings exported, pass the project, **all** required check names separated by commas and the
   selected PR numbers in merge order. Use a trusted full GitHub checkout with an SSH or HTTPS
   origin, Git 2.38 or newer, and a signed-in `gh`. Save the JSON manifest privately.

   ```sh
   deno task engine:batch shop 'ci,browser' 12 15 18
   ```

   The command reads the live owner PRs against main. Each needs a gate on its exact head, a
   clean or behind state and successful checks. It skips drafts, WIP, forks, uncertain reads,
   GitHub and Woodpecker CI changes and conflicts. List stacked PRs parent first. A source
   containing another open PR's head waits until the batch includes that PR, even for a fork.
   A shared head is held, as is a source whose base changed after its gate or cannot be read.
   Check `held` before proceeding. No included PR means
   exit 1 and no branch. Each local merge has the previous tip and the source commit as parents.
   No source branch, index or working file changes. The command never pushes or edits a PR.
3. In a separate worktree of the printed `branch`, independently review the entire diff from
   `base` to `head`, including interactions and security. Verify the parents against `included`.
   Push that exact branch through the usual hooks. Open a PR to main titled `[WIP] [Batch] …`
   with the manifest and review evidence. Record its own gate on the exact batch head, remove
   only `[WIP]` and wait for full PR CI. Keep `[Batch]` in the title. The dispatcher's fresh
   merge decision also holds any branch under `batch/`, even if the title changes.
4. Immediately before landing, compare `git ls-remote origin refs/heads/main` with `base` and
   re-read every included PR with `gh pr view <number> -R <repo> --json
   state,author,isCrossRepository,isDraft,title,baseRefName,headRefOid,comments,statusCheckRollup`.
   Require each source still open, eligible, reviewed and green at its recorded SHA. Recheck all
   open heads, including forks, against `git rev-list <base>..<head>` for any new overlap. Verify main
   is green, the batch gate and full checks are current, and run the normal ownership check in
   the batch worktree. If any read fails or any head or main moved, stop and rebuild for a fresh
   review and CI. GitHub pins only the batch head at merge time.
5. Use `gh pr merge <batch-number> --repo <repo> --merge --match-head-commit <head>`. A squash
   or rebase would lose ancestry. Verify main contains every included SHA and GitHub marked the
   included PRs merged. Leave held PRs open. Clear only the stop you set, after landing or
   abandoning the batch, so individual dispatch resumes.

#### Required checks

Each project lists the checks its PRs need green, by name, in `queue_projects.required_checks`,
and says in `merge_without_ci` whether a head with no checks may merge. Both are set from the
settings CLI or `engine.project.checks` ([engine-projects.md](engine-projects.md#set-a-projects-checks)).
Every check on the head must be green, listed or not, except those of a replaced Actions run
(above); the list adds that each named check exists,
so a check that never started does not slip through. The `ringmaster` project lists
`ci/woodpecker/pr/ci` and `ci/woodpecker/pr/ci-browser`, set by the migration that added the
columns, on an installation that registers it; a later migration (`t_2026_12_15_230001`,
spy4x/issuemill#873) drops that row where no registry names `ringmaster`, so a fresh database has
no project row. A later migration (`t_2026_12_14_204056`, spy4x/issuemill#799) gives the owner's other
live projects the checks their Woodpecker CI reports: `ci/woodpecker/pr/ci` and
`ci/woodpecker/pr/ci-browser`, or `ci/woodpecker/pr/woodpecker` where the workflow file is
`woodpecker.yml` or the repository has a one-file `.woodpecker.yml` config. It skips a row that
already lists a check or allows merging without CI. Every other project starts with an empty list
and merging without CI off.

| Head's checks | Required list | Without CI | Result                                                          |
| ------------- | ------------- | ---------- | --------------------------------------------------------------- |
| None          | Not empty     | Any        | Held as a lost webhook, below                                   |
| None          | Empty         | Off        | Held: "no CI reports to GitHub for this project; set its …"     |
| None          | Empty         | On         | Merges                                                          |
| Some          | Any           | Any        | Held until all are green and every listed one is there by name  |

The second row's hold redelivers no webhook, starts no clock and no lead run: only the owner can
fix it, by listing the checks or allowing merges without CI.

A check's name is what GitHub shows on the PR's Checks tab and in `gh pr checks <n>`; list it
exactly:

- **GitHub Actions**: the job's name (`name:` of the job, or its key), such as `test` or
  `build (ubuntu-latest, 20)` for a matrix job.
- **CircleCI**: with the GitHub App, the job's name, such as `build`; with the older OAuth
  integration, the status context `ci/circleci: build`.
- **Woodpecker**: the status context `ci/woodpecker/pr/<workflow>`, one per workflow file, such
  as `ci/woodpecker/pr/ci`.

GitHub's branch protection (or a ruleset) that requires the same checks is the recommended second
guard: it makes GitHub itself refuse a merge the engine should not make, by any hand.

A head cut before a GitHub Actions workflow file reached the base branch can never report its check.
Merge on green merges the base branch in, as for a `BEHIND` head, when all of these hold: the head
has checks other than its wip check, one of them from Woodpecker where the project requires a
Woodpecker check (the other heads recover [as below](#a-head-with-no-checks)); a required check has
no run at all on the head; main is green, or the PR is the fix for the red main; no branch update of
the repository is taken or running; the checks have held the head for 10 minutes, so a job that
waits on others can appear; and `.github/workflows` on the base branch's tip has a file that the
merge base of the two lacks (`workflowsGained`). An issue that holds the PR, or a project with
merging off, still stops it. The comment on the PR names the check and the file. When the workflow
files cannot be read, the head stays held with a note. A job added to an existing workflow file, or
a new file of another CI such as `.woodpecker/`, is not detected: such a head waits for
[the stuck lead run](#a-stuck-pr).

#### A head with no checks

A gate-passed head with no checks at all, on a project that lists required checks, most likely lost
its `pull_request` webhook. The same recovery applies when the project requires a `ci/woodpecker/`
check and only unrelated checks have appeared, even a skipped or pending one. Red checks still
take precedence, and any Woodpecker check, including wip, rules out a lost webhook.

From ten minutes after the owner's gate comment on that head until
the trigger at 15 minutes (below), merge on green asks GitHub to redeliver it (`redeliverPull`, `github.ts`, ported from the old engine's
`redeliver` in `src/merge-ready.ts`): among the webhooks of the PR's own repository that post to
the installation's Woodpecker (`ENGINE_WOODPECKER_URL`), it takes the newest failed delivery of an `opened`, `synchronize` or
`reopened` event whose payload names the PR at that head, reading at most 10 payloads, and
redelivers that one. A hook's URL, which holds the Woodpecker token, never leaves `gh`: the hook
list prints only ids and a payload read only the PR number and head, and no error text of these
calls is kept.

Each head is redelivered once: its `ci_red_heads` row (act 6) is written before the call, so no
later sweep sends a second one, even when GitHub refused it. Only a pass that found no matching
delivery, or could not read the hooks or their deliveries, gives the row back, so a later sweep
looks again. The PR stays held either way, and its line says what happened.

Often there is nothing to redeliver: Woodpecker answered the webhook but made no pipeline. So 15
minutes after the gate comment (`TRIGGER_AFTER_MS`, `merge-green.ts`) the engine triggers a
pipeline itself instead of redelivering, and spends no lead run on it. Woodpecker has no API call
that starts a pull request pipeline for a head, so merge on green edits the PR's body
(`triggerPipeline`, `github.ts`): it keeps one hidden line, `<!-- ci-trigger <head> -->`, replacing
an earlier head's, and removes the line when it already names this head, since GitHub sends its
`edited` webhook only when the body changes. On this repository the edit runs
[`ready.yml`](woodpecker-ci-setup.md), a request for full checks. The dispatcher restarts
the head's WIP push if no full checks exist, or the request itself if the push is missing.
The request alone never counts as a full check. Each head is triggered once: its
`ci_red_heads` row (act 10) is written before the edit, and an edit that fails gives the row back,
so a later sweep tries again. A trigger gives the pending clock (act 7, below) back. A queued
Woodpecker pipeline posts its pending statuses at once, so a head still missing its pipeline 15
minutes after its trigger (`TRIGGER_GRACE_MS`) had no pipeline started: the stuck lead run starts
then, not 2 hours later.

#### A head with only its wip check

A PR whose title lost `[WIP]` while its wip pipeline still ran sometimes gets no pipeline at all:
Woodpecker answers the title edit but starts nothing (spy4x/issuemill#1323), so only its
`ci/woodpecker/pr/wip` check ever shows. Once checks have held a live head for that reason for 10
minutes on the pending clock below (`WIP_TRIGGER_AFTER_MS`, `merge-green.ts`), merge on green
triggers a pipeline by the same body edit as a head with no checks (`triggerPipeline`), once per
head (act 10), before it looks for a stale status. A trigger gives the pending clock back and ends
that sweep. A head still showing only its wip check 15 minutes after its trigger
(`TRIGGER_GRACE_MS`) had no pipeline started, and the stuck lead run starts then, not 2 hours
after the trigger. A head triggered less than 15 minutes ago, or one whose edit failed, goes on to
the stale-status and stuck checks as before, and a failed edit is tried again by a later sweep.

#### A stale pending Woodpecker status

Woodpecker sometimes finishes a pipeline but leaves its status on GitHub at pending. Once checks
have held a live head for 10 minutes (`STALE_STATUS_AFTER_MS`, the pending clock below), each
`ci/woodpecker/…` status still pending whose link names a pipeline on the installation's
Woodpecker is checked against that pipeline, read once per sweep. When the workflow named by the
context's last segment finished, merge on green posts the status again (`postStatus`) with the same
context and link and the state Woodpecker would have posted: `success` for `success`, `failure` for
`failure` or `declined`, `error` for `killed`, `error` or `canceled`. Any other workflow state, a
pipeline that cannot be read or a missing workflow posts nothing. The PR stays held that sweep, its
line names each repost, and it starts no stuck lead run; the next sweep merges it or takes it down
the red path below. A post GitHub refuses is named on the line and changes nothing else.

The same read tells a queued pipeline from a running one. When nothing was reposted and the
workflow named by a pending status is `pending` in Woodpecker (queued, not started), or the
pipeline has no workflow of that name and is itself `pending`, the PR is held with the note
`its pipeline <id>/<n> is queued in Woodpecker, so it waits without a lead run`, and the pending
clock below is given back, so its 2 hours count from when the pipeline runs. The workflow decides
first because a pipeline can be `running` while one of its workflows still waits for an agent. A
queued wait has no time limit: a lead run cannot move a Woodpecker backlog. A running, blocked or
unreadable pipeline keeps the clock.

The same read also tells a long CI run from a stuck one, once the clock is over 2 hours. The PR
keeps waiting, with the note `its pipeline <id>/<n> still runs in Woodpecker, so it waits without a
lead run`, only when every check on the head that is not green is a pending Woodpecker status that
still moves: its pipeline ran the PR's head, the pipeline and the status's workflow are `running`,
and the pipeline started at most 2 hours ago or one of its steps ended in `success` or `failure`
within the last 30 minutes (`STEP_PROGRESS_MS`). The clock is not given back, so the first sweep
that finds it no longer moving treats the PR as stuck. Any doubt does too: an unread pipeline, a
required check that has not reported, or a head with only its wip check.

#### A stuck PR

A live gate-passed head that its checks hold for over 2 hours, counted from the first sweep that saw
them hold it (act 7, given back by a restart, by a triggered pipeline and by a sweep that found
its pipeline queued in Woodpecker), unless a sweep reposted a stale Woodpecker status or every
non-green check still moves (both above), or whose merge GitHub refused 12 times (act 8 counts
them), or that still has no checks or only its wip check 15 minutes after its triggered pipeline
(`TRIGGER_GRACE_MS`, above), or whose [merge of the base branch](#required-checks) stopped, gets
one lead run on its item with the reason in its brief, as a red
head's lead run starts: with the same room, once per head (act 9), and a lead run that did not
start gives the row back. The
merge error in that reason is labelled untrusted text, JSON-quoted and cut, as a red head's test
names are. A merge that fails for another reason than a refusal or an out-of-date branch may have
happened with its answer lost, so the PR is read once: merged at that head, the pass goes on as
after any merge. Only a refusal about the PR counts: `gh`'s "not mergeable", a required check or review,
a rule violation, or a head or base that moved. Any other failed merge, such as no sign-in, a
network error or a 5xx, is about `gh` or GitHub, which no lead run can fix: it holds the PR on one
line a sweep and counts nothing. The same fault fails the tick's own `gh` reads, which the trouble
push already reports.

A head that got that run and is still `BEHIND` is not left for good. While the run may be live the
head is held. Once the run ended, or never began, the next pass that may update the repository tries
the base merge again, but only when the base branch's tip moved since the merge last stopped
(`ci_red_heads` act 14 records the tip). A merge that stops again holds the head and starts no
second run.

#### A red pipeline

A gate-passed PR whose checks all finished with one failed is judged by where its red checks ran
(`ci-flake.ts`, ported from the old engine's `src/ci-flake.ts`):

- **Every red check is a GitHub Actions job** (its link is `github.com/<repo>/actions/runs/<id>`):
  the failed jobs of each run are re-run once per head, with `gh run rerun <id> --failed`, no log
  read. A head red again after that, or a rerun GitHub refused, gets a lead run.
- **Every red check is a pipeline on the engine's own Woodpecker** (`ENGINE_WOODPECKER_URL`; without it none is): the
  table below.
- **Anything else**, CircleCI or a mix of CIs: a lead run, since the engine cannot restart it.

Before any of that, a PR whose every failed Woodpecker step (`<workflow>/<step>`) also failed on
the deciding red commit of main is held with `held: its failed steps … also failed on main at
<commit>; fix issue <issue>` (`no fix issue yet` when there is none): a restart or a lead run cannot
help until the fix lands on main. Main never runs the `wip` workflow, so a failed `wip` step also
counts when main failed a step of the same name in any workflow, but only beside a failed step of
another workflow: a PR whose only failed steps are `wip` ones is compared as written. The fix PR
itself, a main or PR pipeline that cannot be read or has no failed step, any non-Woodpecker check
and any step main did not fail take the rules below. The comparison is by step, not by test, so a
PR's own failure in the same step waits too, and the next sweep after main turns green judges it as
usual.

A lead run's reason names the failed checks' links, so it reads their logs first: up to five plain
`https` links of at most 300 characters each, or GitHub's checks tab when no link is plain, since
a link comes from GitHub and a lead run reads it. For a Woodpecker
pipeline, its failed steps are read, service containers left out:

| What the pipelines show                                                              | Result                                 |
| ------------------------------------------------------------------------------------ | -------------------------------------- |
| A pipeline unread                                                                    | Held up to 3 consecutive passes, then a lead run |
| A pipeline ended `killed` or `canceled` that ran its repository's whole time limit   | A lead run, no log read, no restart    |
| A pipeline Woodpecker ended `killed` or `canceled`, no step in it `failure`/`error`  | Canceled, no log read                  |
| Every red pipeline was canceled, and another full run is active                      | Wait for the active run                |
| Every red pipeline was canceled, with no active run or previous restart              | The canceled pipelines restarted       |
| Every red pipeline was canceled, and this head was restarted before                  | Held, as checks that did not finish    |
| Canceled pipelines beside failed ones                                                | Only the failed ones judged            |
| Any other pipeline with no failed step listed                                        | A lead run                             |
| A failed step killed out of memory (exit 137, error `received oom kill`)             | A passing fault, judged first          |
| Every other step's name has `secrets`, `gitleaks`, `lint`, `fmt`, `format`, `type`   | A lead run, no log read                |
| A step with no id, a log unread, or a log with no passing fault (`audit`: below)     | A lead run, naming its failing tests   |
| A clock miss in a test file the PR changes, or PR files unread or 100 and more       | A lead run                             |
| An axe-analyze timeout, a UI file or its spec changed, or PR files unread or 100+    | A lead run                             |
| Every failing check timed out loading the page, in any file                          | The pipelines restarted, once per head |
| A hung check the PR may own, among those                                             | A lead run                             |
| A test run cut off by the runner's time limit, no failed test in its log             | The pipelines restarted, once per head |
| A test run cut off by the runner's time limit, a failed test anywhere in its log     | A lead run                             |
| Failing tests in known files, one changed by the PR, or PR files unread or 100+      | A lead run                             |
| Failing tests in untouched files only, main green, default base, first for the PR    | Main merged in, no restart             |
| Only `audit` steps red, no lockfile changed, main green with `audit` passed (below)  | Main merged in, no restart             |
| Only `audit` steps red with no passing fault, when main is not merged in             | A lead run, no restart                 |
| Every log ends on a passing fault, and this head was not restarted                   | The pipelines restarted                |
| Every log ends on a passing fault, and this head was restarted before                | A lead run                             |

A step Woodpecker killed out of memory is a passing fault read from the pipeline, not its log: exit
code 137 and an error containing `received oom kill`. Any other passing fault comes from the log:
a dropped connection (also a JVM's uncaught `Connection reset` and a JSR package manifest that
failed to load), a failed name lookup (DNS), a timeout, a registry error or
a Lighthouse performance score, in the last 50 lines of the log; a failed test, a type error, a
refused connection or a wrong package checksum anywhere in the log is a real failure and wins,
but for the kinds of failed test below. An
uncaught `TimeoutError` whose stack frames all lie inside Deno (`ext:`), as when a smoke or e2e
step's server misses its boot deadline under load, is a timeout too; one frame of the project's
own code makes it a real failure. The
test runner's own line `Timed out after <n>s: deno …` in those last 50 lines is a timeout as well,
but only when no line of the whole log, however old, shows a failed test, step or test file, or a
real failure; with one, it goes to a lead run, whatever else the last lines show. One
kind of failed test is a passing fault too, a clock miss: every failing test in Deno's `ERRORS`
block missed a time bound (`Expected 1910.45 to be lower than 1000`, a bound of 100 or more or a
fraction) or read a countdown one second late (`retryAfter: "59"` for `"60"`, a multiple of 60 or
a line naming a time), and Deno's summary counts no other failure, such as a test file that
failed to load. It is restarted only when the PR changes none of those tests' files, read with
`gh pr view --json files`. A browser test whose axe-core check runs past Playwright's test timeout
on a loaded CI host is a timeout too, an axe-analyze timeout: every failing test in Playwright's
list of failures has a `Test timeout of …ms exceeded` line and a stack frame
`at AxeBuilder.analyze (`, and the log shows no other real failure. It is restarted only when the
PR changes no UI file (a path ending in `.tsx`, `.jsx`, `.css`, `.html`, `.svg`, `.vue` or
`.svelte`, which could make the page itself too slow to check) and none of those tests' spec files;
a pipeline with a clock miss and an axe-analyze timeout reads the PR's files once.

Two more kinds of failed test are restarted once per head, read from the failing checks a log
accounts for: preact-components' harness lines `  FAIL <check> — <message>` (every `FAIL ` line
counts, the message may be missing), Deno's `ERRORS` sections (as many as its summary's failures, so a test file that failed
to load makes it a real failure) and Playwright's list of failures (a section for each test its
`N failed` summary names, matched by spec file and title, since one title can repeat in two specs).
Any other real failure in the log, such as a type error or a refused connection, rules both out.
A load timeout is one whose every failing check timed out reaching the browser on a loaded host,
`Runtime.evaluate did not answer within …ms`, `page.goto: Timeout …ms exceeded` or
`timed out waiting for Page.loadEventFired`. It is restarted whatever file it hits, without reading
the PR's files. A locator or `waitForFunction` timeout may be the page's own bug, so it is none.

A hung check, a harness line whose message is only `no result after …ms`, is one spec past its time
limit, most often an axe-core scan on a loaded host. It counts with the load timeouts, but the PR
must leave it alone. The log names no spec file, so the engine reads, at the PR's head, each changed
file under an `e2e/` folder, each `*.spec.ts(x)` and `*.e2e.ts(x)` and each UI file (the endings
above). A lead run takes it when one of them holds the first word of a hung check's title, such as
`PageHero`, when a title starts with no word, when a file cannot be read (a deleted one), when more
than 20 such files changed, or when the PR's files are unread or 100 and more. A red main with a
hung check is never skipped as load.

A failure outside the PR is one whose every
failing test lies in a test file of the repository: a harness check names no file, and a location
with a scheme (`ext:cli/40_test.js`, a failing Deno test step) is no file. It is restarted only
when the PR's files, read once with the clock and axe cases, change none of those files (a log's
path and a changed path match when one ends the other on a `/`, so a `deno test` run in a
subfolder, which prints `a.test.ts`, matches a changed `sub/a.test.ts`); else a
lead run whose reason names the changed one. A head red again after that restart gets a lead run,
which decides whether the test is flaky. A step that lost its container is not recognised: no
such log was found to match. A canceled pipeline is no failure of the code: a person, an agent, a
newer push or the CI server itself (as when its agent dies) stopped it. Woodpecker 3.21 ends a
pipeline that hits its time limit the same way as a
cancel: `killed`, its running step `killed` with error `Canceled`. So the engine reads the
repository's time limit too, and a pipeline that ran at least that long counts as timed out: a lead
run takes it, since a restart would use another full CI slot. When every red pipeline of a head
was canceled, the engine waits for any active full run on that head to replace the errors.
Any red Woodpecker head waits the same way, since two full pipelines of one head post one status
context and the red one can hide one that still runs. A full run is a pipeline with any workflow
but `wip`; cleanup, which cancels pipelines, counts only `ci` and `ci-browser`. A running full
workflow counts toward the two-hour wait. If one is queued and none is running, the engine clears
the pending clock even when the pipeline says `running`.
Without an active full run, the canceled pipelines restart once per head (act 1, written first), and
the pending clock is given back; a restart Woodpecker refuses is named on the line (act 3). A head
canceled again after that restart, or whose restart was refused, waits like one whose checks are still running, and after 2 hours
a stuck lead run takes it. `ci_red_heads` holds one row per
PR, head and act (and the item it was claimed for, #1498), so a head is restarted once and gets one lead run, two after one that ended: the
row is written before the restart or rerun, and one the CI refuses is not tried again; its own
row (act 3) tells the next lead run the restart was refused. A lead run that surely did not start
gives its row back. One whose run ended, with any status (a run at the usage limit ends failed at
once), and whose head did not move, gives it back once, which its own row (act 4) records, so a
head gets two repair runs at most. A head still red after the second gets one diagnosis.
A lead row older than 5 minutes with no run row since it (the dispatcher stopped before the run
began) holds nothing: it is taken again, and that does not use the one retake.
The restart's row (act 1) also records the first end of the head's checks after it: `ended_at`, and
`green` true or false. Both stay null when the engine saw no end: the head was canceled again or got
a new push, or a red one was only held (the same steps failed on main, or the engine paused itself).
The view `v_restarted_heads` shows these rows, without the refused restarts, to the
[retro](engine-lessons.md#the-retros-database-access).
The dispatcher checks for these and for stalled PRs without a passed gate every three hours.
The same sweep first [rechecks the owner's visible requests](engine-asks.md#the-sweeps-recheck); a
failure there is logged and the repairs still run.
It reads the current PR before claiming work, skips forks, drafts, batches, other authors and
owner holds, and shares the repair claims with merge on green. Diagnosis includes both recent
run outcomes and the check logs to inspect. It never grants approval or records an owner answer.
It also skips a PR while an open issue it closes, in any repository, or one it was built for, is
labelled `manual` or `needs-decision`, is another author's, or cannot be read. A closed one does
not hold, except the PR's one closing issue in its own repository, which holds closed too. Such a
skip takes no claim.
A changed head has its own limit. All the usual review and merge checks still apply.
A queued PR whose head still conflicts, or is still `BEHIND`, after its conflict or stuck lead run
ended or never began gets one more run for that head from this sweep.
It skips a PR with no changed files, no checks and no failed review, because CI may skip
an empty change, leaving nothing to repair. When the files cannot be read, it does not skip.

A red-CI, conflict, recovery or diagnosis run waits while an issue on its issue's GitHub
blocked-by list is open, and starts on a later pass or sweep once the last one closes. A list that
cannot be read holds it too. A held head takes no claim and writes no row, so it keeps its second
repair run. This covers the sweep's failed jobs that name an issue; one the queue claimed goes back
to the queue, which checks blockers itself. The stuck lead run does not wait: its PR passed the
gate and only waits to merge, and a merge never waits for blockers.

No repair run of the merge sweep, the stuck lead run included, starts while an open issue its PR
closes, or the open issue it was built for, is labelled `manual`, or while the labels of one cannot
be read. It takes no claim either, so a later pass or sweep starts it once the label is gone.
`needs-decision` on such an issue does not hold it by this rule
([#1965](https://github.com/spy4x/issuemill/issues/1965)).

The same sweep diagnoses recent failed jobs outside that repair path, including failed jobs
without an issue when the checkout identifies a live project. It uses the project's checkout
and account. It looks back seven days and excludes later attempts, jobs waiting on the owner,
ordinary queue retries, batch readers and the diagnoses themselves. The `recovery_claims` table reserves
the sweep and each diagnosis across restarts. An unavailable slot leaves the job for a later sweep.

A one-time PR or job claim and a parked continuation carry the intended run's id in
`pending_run_id` until the launcher reports success. A definite failure releases only that
reservation. If the start throws or the dispatcher stops, the next dispatcher pass or recovery
sweep checks the pending ids. A launcher holds a Postgres session lock on its id until it
returns, even past the five-minute room deadline. The check skips locked ids. After taking the
lock it reads `runs` again, confirms a matching run even if it ended, and releases a reservation
only if its run is absent. Older claims, permanent refusals and the sweep itself have no pending
id and stay untouched.

The lead run starts outside the queue (`startUnqueued`, `starter.ts`), with the reason in its
brief, but only where a queue start could: the tick hands merge on green what its pass left of the
room (`leadRoom`, `merge-green.ts`). A stop (paused, the ceiling) or
no focus holds every one; the load hold and the lower limits hold none, since a repair is not new
work; the project's stop
([engine-projects.md](engine-projects.md#stop-a-project)), its idle hold (`project_idle_holds`;
the old `agent-run stop --project` holds only a project that is not live) and the item's empty-park
hold hold it; the ceiling and the project
limits count the queue's starts of the pass and each red lead run before it; a running run that
works on the item holds it. A held head writes no row, so a later sweep tries again. The old
queue's hold does not apply, since a live project has none. Test names and step names in that reason are
JSON-quoted, cut, and have every `<!--` broken up, since they come from the build. The Woodpecker
token from the accounts file goes only into the `Authorization` header to the installation's
Woodpecker (`ENGINE_WOODPECKER_URL`).

### Unfinished pull requests

A run that dies leaves its branch and its pull request, and its issue may have left the queue. So
the same three-hour sweep first queues the issue of each of the owner's open unfinished pull
requests in a live project whose newest commit is at least 24 hours old (`queueUnfinished` in
`unfinished.ts`). A pull request is unfinished when its title starts with `[WIP]`, or when all of
these hold:

- it conflicts with its base branch;
- its comments can be read, hold no passed gate marker for its head, and the newest
  [review verdict](engine-waiting.md) is not a failed review;
- at least one check succeeded, and none is still running or asks for an action.

The sweep's repairs take a failed review and a head with no green check, so those are left to them.

The item gets rank 0, the source `unfinished` and a handoff that names the pull request, its branch
and its head, and tells the next run to continue there. When the pull request conflicts and no
passed gate names its head, the handoff also tells the run to merge the base branch into it and run
the reviewer gate again before any merge. A replan keeps the item though the plan does not list its
issue, and it stays `unfinished`, inside its project's lead limit, when a focus item waits on it.
Queueing needs no free slot, and the start checks room like any other item with a handoff.

It leaves the pull request alone when:

- it comes from a fork, is a batch, closes no issue or several (one in another repository counts),
  has a label that waits on the owner, or its labels or newest commit date cannot be read;
- a running run works on it or on its issue, or either has an open ask;
- the queue has its issue claimed, blocked, done, first already with a handoff, or waiting on
  anything but this pull request;
- the issue's queue row is not dropped and stores merges or pipeline watches, which finish it;
- a queue row that is not dropped is under the pull request's own number, or under another
  name of the repository (its current GitHub name, or another project registered for it);
- the check before starting refuses the issue: a `Not before:` date, an open blocker, a label that
  waits on the owner, a live claim;
- an agent removed a label that waits on the owner from the issue.

`recovery_claims` keeps `wip:<pull request>@<head>`, written with the queue row in one transaction,
so each head queues its issue once and a new head may queue it again after another idle day. A pull
request that cannot be read is a line in the log, and the rest go on.

### Worktree sweep

The close-out above cleans only after the engine's own merge. A PR that a lead merges or that is
closed, and a run that parks or is abandoned, leave their worktree behind, so once a day, before a
pass, the dispatcher sweeps them (`sweepWorktrees` in `close-out.ts`). It atomically records the
completion time in `~/.local/state/issuemill/pins/worktree-sweep.json`. A restart skips the sweep
until 24 hours after completion. Missing, unreadable, invalid or future timestamps make it due
immediately. A stopped sweep or a failure to read the runs or repository list leaves it due.
Individual repository errors are logged and the sweep continues. If saving fails, the dispatcher
remembers completion until it restarts.

It covers every registered project's repository and the tooling ones.
In each main checkout `/srv/code/<repository>` it takes every linked worktree and removes it only
when all of these hold:

- it lies under `/srv/code/worktrees/<repository>/`, where engine runs make worktrees;
- no running run names it, by its working folder or its own tool calls, read as under
  [Claims](#claims), relative names included; when any running run's log cannot be read, or the
  runs cannot be read at all, nothing is removed that day;
- its branch has a PR from this repository (a fork's PR of the same branch name counts for nothing)
  that is merged or closed, and none that is open;
- no file in it keeps it, by the rule below;
- its HEAD is that PR's last head or has no commit missing from `origin`.

One rule (`dirtyWhy`) decides which files keep a worktree, here and in the close-out after a merge.
An uncommitted or untracked file keeps it, and so does a `git status` that cannot be read. A
git-ignored file, such as a raw recording or a hand-made `.env`, keeps it too, and the line names up
to three of them. An ignored path does not count when one of these holds:

- a build, an install, a test or a lint run makes it again: it is, or lies in, a folder named
  `node_modules`, `_fresh`, `dist`, `.venv`, `__pycache__`, `.deno`, `.cache`, `.pytest_cache`,
  `.ruff_cache`, `test-results`, `playwright-report`, `.jscpd-report` or `.lighthouseci`, a folder
  whose name ends in `.egg-info`, or the folder `e2e/report` or `e2e/results`. A file or a link with
  such a name counts, and so does a `report` or `results` folder anywhere else;
- the main checkout has the same at the same path, byte for byte: a file for a file, a folder for a
  folder, and not one that a link in the main checkout leads to inside the worktree;
- it is a file whose encrypted copy, the same path with `.age` added, is tracked as a file in the
  worktree's commit, so it was decrypted from that copy. The two are not compared: an edit to the
  decrypted file that nobody encrypted again is lost with the worktree. This limit is known and
  accepted.

More than 50 ignored paths that no run makes again keep the worktree without any being compared,
and the line says there are too many to compare.

It removes the worktree with `git worktree remove`, never `--force`, so git itself refuses one with
changes. That deletes the worktree's ignored files too, which is why the rule above looks at them.
Then it deletes the local branch with `git update-ref -d` and the HEAD it checked as the
old value, so a branch that moved meanwhile stays; then it runs `git worktree prune`. Everything
else is kept, with one `sweep:` log line saying why. A worktree with no PR whose last commit is 14
days old or more is kept too, and the daily report lists it under "Obstacles" (`idleWorktrees`,
docs/engine-report.md).

Apart from the daily sweep, each start of the dispatcher clears the scratch folders a killed one
left in `~/.local/state/issuemill/pins`, where its git work in code runs
(`scratch-leftovers.ts`). It takes only a folder named as that code names one, holding nothing but
`tree` and `lock`, whose lock no live process holds, and removes git's record of its worktree too.
A folder it cannot remove is a `dispatcher:` log line and stays for the next start.

### Merges that landed

A run that parks with `merge` entries leaves them on its row (`queue_items.merges`), and step 7
skips the item as merging while they are there. Each pass that reaches step 5 reads them first
(`landed.ts`), and the walk of the same pass decides on the result; the row and its releases are
written in the pass's save step ([One pass](#one-pass)). Only a
queued row of a live project with stored merges and no running run on its item is read: in one
batched GraphQL query, each entry's state (`OPEN`, `MERGED` or `CLOSED`), head and its date; the
recipe `.ringmaster/release.json` of each repository a `release` entry names (once per repository,
from its default branch: `gh api repos/<repo>/contents/<path>` with the raw media type; a 404 is no
recipe), and the issue's state only for the last two rows. The first row that applies decides:

| What the tick reads                                                         | The item                                                       |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| A PR, a recipe or the issue cannot be read                                  | Stays merging, one `landed:` line; the next pass reads again   |
| A PR was closed unmerged                                                    | Queued first: `its PR <refs> was closed unmerged`, plus `; steps of its merges are left` when an entry has `after` or `release` |
| A PR is still open, and every open one cannot merge on green (below)        | Queued first: `its PR <refs> cannot merge on green`            |
| A PR is still open, any other case                                          | Stays merging                                                  |
| All merged, an entry has `after` without `release`, or a `release` whose recipe is missing or invalid | Queued first: `its PRs merged; steps after the merge are left` |
| All merged, every entry with `after` or `release` is a release with a valid recipe | Queued first: `its PRs merged; the tick cuts its release`, one `queue_releases` row per release |
| All merged, nothing after, the issue closed/gone                            | `done`: `its PRs merged: <refs>`                               |
| All merged, nothing after, the issue open                                   | Queued first: `its PRs merged, but the issue is still open`    |

An open PR cannot merge on green in two cases. Either its head was committed more than 2 hours ago,
no passed gate by the owner names that head (a PR by another author never merges), and no running
run has the PR as its issue. Or the tick never merges in its project, which is not live (that is,
unregistered or in shadow mode) or stopped. Gate views are read for every open PR in the owner's
repositories whose item may be stuck, 20 PRs per query; one that cannot be read keeps the item
merging with one `landed:` line. An item whose own project is stopped stays merging, and an unread
repository identity never makes a PR count as unregistered.

The handoff says what to do with each PR. A PR by another author, or in someone else's repository,
is never merged: the lead ends `blocked`. The owner's PR in a stopped project stays unmerged while
the stop holds: the lead ends `blocked`. In a project that is not live the lead merges it
itself, after reviewing a head with no passed gate, or one newer than the gate the handoff names,
and commenting the marker.

An item queued because its PRs cannot merge on green, or because one was closed unmerged while an
entry has `after` or `release`, starts even when its issue is closed, as a merged PR may have closed
it with steps left, and a new plan does not drop it. Its blockers, its start date and the PRs its
issue names, its own among them, do not hold it. Project limits still do. A closed-unmerged item
with no steps is not kept that way: a closed issue or a new plan drops it.

A recipe is valid when it is JSON of at most 65,536 characters that the old engine's schema
accepts (`recipe.ts`: `bump`, `checks`, `tag` and `jsr`, unknown keys refused). A recorded release
is a `queue_releases` row with `stage = 'queued'`, the item as `issue`, the entry's `level`, its
`after` and the recipe as read; `source` is the merged PR and unique, so recording it twice keeps
one row. The item also lists the releases it waits on, each with its own `after`, in
`queue_items.releases`: an item naming a PR another item recorded waits on that row, and its step
is read from its own list, never from the row. While such a release of a live project's item is not
`done`, `failed` or `resolved`, step 7 skips the item as `the tick finishes its release` and a new
plan does not drop it, its issue closed or not.
The dispatcher then opens the release's bump PR ("The release's bump PR" below; a release whose
fix the latest published version already holds settles `done` there with none), merges it and
pushes its tag ("The release's merge and tag"), then follows the tag's build and JSR to `done`
and comments on the issue ("The release's build and publish"). Once every release the item waits on
has ended (`done`, `failed` or `resolved`), the tick settles the item or hands it to a lead, as that
section's last table says.

Each result clears the stored merges, and a queued one takes rank 0 and adds a section to the
handoff (a recorded release adds none): which PRs closed, merged or stay open, after every entry's
`after` and `release` for a closed one (do each once its PR has merged, a closed PR's only if its
changes landed through another PR, and keep an open PR's step in its entry when parking with `merge`
again); for PRs that cannot merge on green, the entries' steps, why each PR cannot and what to do; `## After the
merge`, with each PR's `after` and, for its `release`, `cut a <level> release of <repo> by its
recipe .ringmaster/release.json` or `... by hand (the tick cannot: <why>)`; or the PRs that merged
while the issue stays open. The start carries the reason, which the row keeps until a run settles it. A run after the
merge, and the run a stopped release hands to a lead ([a stopped release](#a-stopped-release)),
counts as `merge_after`: no project limit holds it, and neither its closed issue nor a new plan
drops it. The lead brief asks a run to put in `after` only what the close-out above does
not do, because each step there starts a run after the merge.

Such a run may deploy, so it starts only when the newest commit of `main` allows it
(`close-out-main.ts`), both in the issue's repository and in each repository of the merged PRs in
the handoff's last `## After the merge` section; an older green commit never does. Its checks of
pushed code count: all but Woodpecker's cron, tag, manual and deployment ones. The item is
`skipped`, keeping its row and its place, with a reason starting `its steps after the merge wait:`
and naming the repository, while one of those checks failed, was canceled or is unfinished, or while
the newest commit has none and an older one of the 20 read has one. So a commit pushed without CI
(`[skip ci]`) holds it until the next push that runs CI. A repository with no such check in those
commits is not held, and a failed read holds the item until the next pass
(`main of <repo> could not be read: …`). A run that a passed watch wakes is not held: the
`- Merge run:` line of its brief covers its deploy.

### The release's bump PR

Each pass of the dispatcher, after the merges and outside the tick, because the bump
and its push take minutes, opens the bump PR of a recorded release (`release-bump.ts`, ported from
the old engine's `openBump`). With a live project, it and the merge and tag below first read the
pause and then the start guard ([when a pass runs](#when-a-pass-runs)). While the engine's own pause holds
([engine-pause.md](engine-pause.md)), or the old engine may run, or a fresh deploy marker or a deploy hold is there,
both wait, with one line `dispatcher: release steps wait: <why>`, and touch no row. Of the `queued`
rows whose issue's
project is live, the oldest of each repository opens, by `created_at` and then `id`, unless a
release of that repository is in `bump-pr`, `checks`, `tag-build` or `publish`; repositories go
one after another, in name order. A `failed` row of the repository holds it too, until it is
resolved ([a stopped release](#a-stopped-release)). Each part is saved as soon as it is done,
every save only while the row is still `queued`, so a rerun never repeats it.
A row with a saved version goes before an older one without. A
[project stop](engine-projects.md#stop-a-project) holds the bump and the pull request.

A session may have opened the version's bump PR itself. An open PR into `main` by `ENGINE_OWNER`,
from the repository's own branch other than `release/v<version>`, titled `chore: release <version>`
with or without `[WIP] `, is followed: the oldest one becomes the row's `pr` at its head,
`stage = 'bump-pr'`, `release of <repo> <version>: follows <pr>`, and no second PR opens. It is
looked up before the bump (no `head` yet) and again right before a PR opens:

| The row                                              | What the pass does                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| No `version`                                         | Reads `latest` of the recipe's first `jsr` package from `https://jsr.io/<name>/meta.json`, adds the level and saves it; unreadable → `release of <repo> waits: …`, a wait |
| No `version`, the tag of `latest` contains the fix   | Before saving a version, reads the merge commit of `source` (`gh pr view`) and asks GitHub whether the recipe's `tag` of `latest` contains it (`gh api repos/<repo>/compare/<tag>...<commit>`: `identical` or `behind`). If so: `stage = 'done'`, `version = latest`, `error` cleared, `attempts = 0`, `since` now, and `release of <repo>: <source> already shipped in <latest>, settled done without a bump`; no bump, push or PR. A source with no merge commit or a tag GitHub does not have opens the bump as before, since a later pass would read the same; a read that fails is a wait |
| No `head`, a PR to follow                            | Follows it: no bump, push or PR                                                           |
| No `head`, no `release/v<version>` on origin         | In a scratch worktree at `origin/main`: the recipe's `bump` with `{version}` filled (argv, under `timeout 600s`), `git add -A`, a commit `chore: release <version>`, a push that is never forced; saves the commit as `head` |
| No `head`, the branch's tip is `chore: release <version>` | With a merged pull request at that tip, adopts it as `head`. With pull requests at that tip and every one closed, the release was abandoned: deletes the branch (a push leased on that tip) and bumps afresh, as with no branch. Else (no pull request, or an open one) adopts it only when it is exactly the version bump: the recipe's `bump`, run at the tip's merge base with `main`, makes the same git tree. Nothing is pushed. Another tree fails the release, review marker or not: `release/v<version> exists on origin with changes the bump does not make` |
| No `head`, the branch holds another commit           | Fails: the tick never overwrites a branch it did not push                                 |
| A `head`, an open or merged PR on the branch at that head | Adopts it. A closed one is never adopted |
| A `head`, no open or merged PR on the branch at it, a PR to follow | Follows it, and opens none                                     |
| A `head`, only closed PRs on the branch at it, none to follow | Fails: `<pr> was closed unmerged`                                                  |
| A `head`, neither of those                           | Opens one into `main`, titled `chore: release <version>`; its body ends with a "Dependency floors" line: the `npm:`/`jsr:` entries of `deno.jsonc` and `*/deno.json` that differ between the highest earlier release tag on origin and the branch (majors first, at most 50), `none`, or `could not be read (<why>)`, which never stops the bump. An adopted PR reads nothing |
| A PR list cannot be read                             | One line; the row keeps its `head`, if any, for the next pass, a wait                     |
| The PR adopted or opened                             | `stage = 'bump-pr'`, `pr`, `bump = {"pr", "head"}`, `error` cleared, `attempts = 0`, `since` now |

A stop at any other step (the bump fails, runs out of time or changes no file, the push or the PR's
creation fails) is a retry, and a malformed saved version fails at once, as "How a release stops"
below says. A queued row's wait clock (`since`) starts at its first wait; the `version` and `head`
saves clear it, so each part gets its own 2 hours.

The level added is the row's own, or the highest level of another `queued` row of the repository
whose fix `latest` does not contain (asked as in the tag row above): the bump is cut from `main`,
so that fix ships too, even when a project stop holds its row. A row already in `latest` raises
nothing, and one GitHub cannot read is a wait. A saved version with no `head` is computed again when another queued row's level is higher
than the one it stands for, and saved only when it changed, so an unchanged one keeps the wait
clock; with a `head` it stays. A breaking change merged after the bump commit still ships in that
release.

### How a release stops

Every step of a release (the bump above, the merge and tag, the build and publish below) ends a
pass that does not move its row in one of three ways (`release-stop.ts`). Each failure logs
`release of <repo> failed at <stage>: <why>`, and every error is saved as `the <stage> step stopped:
<why>`, at most 300 characters. Every save that moves a row to a new stage, `failed` included, sets
`attempts = 0` and `since` to now.

| The stop                                                          | What the pass does                                                                                                          |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A retry: a failed fetch, bump, push, PR creation or merge          | Saves `error` and `attempts + 1`, logs `release of <repo> stopped at <stage> (attempt <n> of 3): <why>`; the third fails the release |
| Final: no retry fixes it (a red or failed check, a closed PR, a moved head, a tag at another commit, malformed saved data) | `stage = 'failed'` at once                                          |
| A wait: GitHub, JSR or Woodpecker has not answered or settled yet | One line or none, row untouched; the first wait of a row with no `since` starts the clock                                   |
| A wait past its stage's limit                                     | Fails, its error ending `after <limit>`: 2 hours at `queued`, `bump-pr` (24 hours while a check of its PR runs, GitHub gives no settled answer about the PR, or the PR is a followed one) and `checks`, 3 hours at `tag-build` (24 hours while its found pipeline is created, pending, running or unreadable), 30 minutes at `publish` |

The dispatcher's idle pass runs every 5 minutes and passes run on events too, so a retry runs
within minutes and three retries take about a quarter of an hour.

Every release save that changed a row, in any stage, announces `engine_change` right after its
write ([engine-mirror.md](engine-mirror.md#change-notifications)). A save on a row that left the
stage it read changes nothing and announces nothing.

### The release's merge and tag

In the same pass, before the bumps, the dispatcher moves each release of a live project on from
`bump-pr` and then from `checks` (`release-tag.ts`, ported from the old engine's `mergeBump` and
`checkAndTag`), so one pass can merge a bump PR and tag it. It waits out the old engine or a deploy
as the bump does. A [project stop](engine-projects.md#stop-a-project) holds the merge and the tag
push. Every save is guarded by the row still
being in the stage it was read in. The bump PR is read with
`gh pr view --json state,headRefOid,headRefName,baseRefName,author,title,isDraft,mergeable,statusCheckRollup,mergeCommit,comments`
and its checks as merge on green reads them, under the merge switch and required checks of the released
repository's own project, never those of the project whose issue asked; the tick's own PR needs no
gate comment, since it is at the head the tick pushed, and main's state does not
hold it, since the recipe's checks
run on the merged commit. An open bump PR GraphQL calls `UNKNOWN` takes the REST read's `mergeable`, as
merge on green's read does; a merged or closed one asks no REST read.

A followed PR (its branch is not `release/v<version>`) differs from the table in five ways. Its
head may move: it is merged, or adopted, at the head just read. As a draft or `[WIP]` it waits.
Every wait is up to 24 hours. A title that is no longer `chore: release <version>`, with or without
`[WIP] `, or a target other than `main` fails it, open or merged. An open one, after every other
check, is merged only when the [review marker](#merge-on-green) names its head, or its tree is
exactly the version bump: the recipe's `bump`, run at the head's merge base with `main`, makes the
same git tree; the head itself is never checked out. A head with neither waits, `… waits: <pr>
changes more than the version bump and has no review marker on <head>`, so it fails after 24 hours;
the same head is not compared again until the dispatcher restarts. A comparison that fails is a
retry. After a comparison the stop and the PR are read again: a stop holds it, and a PR that changed
state, head, title, target or draft, or cannot be read, waits. A merged one is adopted, its code
being on `main` already.

| `bump-pr`, the PR                                     | What the pass does                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| Cannot be read                                        | `release of <repo> <version>: could not read <pr>`, a wait of up to 24 hours       |
| `MERGED` at the saved head with a merge commit        | Adopts it: a crash after the merge. `merge_commit` saved, `stage = 'checks'`, no merge |
| `MERGED` with no merge commit yet                     | One line, a wait of up to 24 hours                                                |
| `CLOSED`, or its head is not the saved `head`         | Fails                                                                             |
| Open, and that project's merging on green is off      | `… : <pr> held: merging on green is off for this project`, no merge and no wait: the row stays as it is until a person merges the PR, which the pass then adopts |
| By someone other than `ENGINE_OWNER`, a draft, or `[WIP]`    | Fails                                                                             |
| Not `MERGEABLE`                                       | `… waits: GitHub says <pr> is <state>`, a wait: 24 hours for `UNKNOWN`, else 2     |
| Every check finished and one failed                   | Fails, naming the red checks                                                      |
| Checks running, none, or a required one not green     | `… waits: <why>`, a wait: 24 hours while a check runs, else 2                      |
| Green                                                 | `gh pr merge --squash --delete-branch --match-head-commit <head>` (refused → a retry), then a second read for the squash commit: `merge_commit` saved, `stage = 'checks'`, `error` cleared; unreadable → one line, and the next pass adopts it |

| `checks`, the tag `recipe.tag` on origin              | What the pass does                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `git ls-remote --tags origin` fails                   | `… could not read its tags on origin`, a wait                                     |
| The checks started 3 times and did not finish, no tag at `merge_commit` | Fails: `the checks did not finish 3 times`, no check run            |
| At `merge_commit`                                     | Adopts it: a crash after the push. No check, no push                              |
| At another commit                                     | Fails                                                                             |
| Absent                                                | In a scratch worktree at `merge_commit`, which must be on origin's main (else it fails): `error` set to `the checks step stopped: started at <ISO time> and did not finish` and `attempts + 1`, so a pass killed during the checks (the dispatcher's `WatchdogSec=30min`) leaves a trace and counts one attempt, then each recipe check with `{version}` and `{privateNames}` (`/srv/code/memory/private-names.txt`) filled (argv, under `timeout 600s`), then `git tag -f <tag> <merge_commit>` and a push of `refs/tags/<tag>` that is never forced |
| Pushed or adopted                                     | `tag`, `stage = 'tag-build'`, `since` now, `error` cleared, `attempts = 0`        |

A check that fails or runs out of time and a malformed saved commit, version or tag fail the
release at once. A failed fetch, scratch tree, tag or push after the checks started is a retry that
the start has already counted, so one run of the checks counts once. A `tag-build` row goes on in
the next section.

### The release's build and publish

In the same pass, after the merge and tag and before the bumps, the dispatcher moves each release
of a live project on from `tag-build` and then from `publish` (`release-publish.ts`, ported from
the old engine's `watchTagBuild`, `confirmPublish` and `announce`), so the tags of earlier passes
are watched while the next bump waits behind them. It waits out the old engine or a deploy as the
bump does. Every save is guarded by the row still being in the stage it was read in. Woodpecker
and JSR are read as the wakes read them (`wakes.ts`): the token goes only to
`ENGINE_WOODPECKER_URL`, none is sent without it, and each answer has a deadline and is cut at 4 MiB.

| `tag-build`, the row                               | What the pass does                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No `pipeline`                                      | Looks the repository up (`repos/lookup/<owner>/<repo>`) and lists its 50 newest tag pipelines; the one whose `ref` is `refs/tags/<tag>` is saved as `pipeline = <ENGINE_WOODPECKER_URL>/repos/<id>/pipeline/<n>` and judged in the same pass |
| Not listed, the lookup fails or no token           | `… Woodpecker lists no pipeline of <tag> yet`, a wait                                   |
| The pipeline is `success`                          | `stage = 'publish'`, `since` now, `error` cleared, `attempts = 0`                      |
| `created`, `pending` or `running`                  | No line, a wait of up to 24 hours: a long CI queue can hold a tag pipeline pending for hours before it starts |
| Unreadable                                         | `… could not read <pipeline>`, a wait of up to 24 hours, like a queued pipeline          |
| `blocked` or `declined`                            | A wait: `error` saved once as `<pipeline> is <status>: approving the pipeline is the owner's action`, said once |
| Ended any other way (`failure`, `killed`, `error`) | Fails: `<pipeline> ended <status>`. A tag pipeline is never restarted: a release build may have published part |

| `publish`, JSR                                       | What the pass does                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Some package of `recipe.jsr` not at `version`        | `… JSR does not show <names> at <version> yet`, a wait, no comment                   |
| Every package at `version`, not yanked               | One comment on the issue, `<!-- agent -->` then `Released <repo> <version> in code: <bump PR URL>, tag <tag>.`, then `stage = 'done'`, `error` cleared |
| The issue already has a comment with that exact text | No second comment: a crash between the comment and the save. Then `done`             |
| The comment fails, or the issue cannot be read       | One line, no comment, and still `done`: the item is settled from the stage           |

A malformed saved version fails the release at `publish`. A row is read again on every pass, so a
blocked pipeline the owner approves within 3 hours moves on once it passes; a build that never
ends fails after 24 hours, and a version JSR never shows after 30 minutes.

### A stopped release

A `failed` row holds its repository's next release until it is resolved. Each pass of the
dispatcher, first among the release steps and behind the same pause and start guard, reads the
`failed` rows of live projects, oldest first, and resolves one (`stage = 'resolved'`, guarded by
`stage = 'failed'`) with the line `the failed release of <repo> no longer holds it: <why>`:

| The failed row                                              | What the pass does                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| No `pr`: it failed before its bump PR existed               | Abandoned: its branch is deleted (below), then resolved         |
| Its bump PR is `CLOSED`, unmerged                           | Abandoned: its branch is deleted (below), then resolved         |
| Every package of `recipe.jsr` shows at `version` on JSR     | Resolved; no branch is deleted                                  |
| Every package of `recipe.jsr` has a newer `latest` on JSR   | Resolved: `a newer version than <version> is on JSR`; no branch is deleted |
| The PR cannot be read, or the branch cannot be deleted      | Stays `failed`, `the failed release of <repo> stays: <why>`      |
| Otherwise, or JSR cannot be read                            | Stays `failed`, no line                                         |

An abandoned release with a saved `version` and `head` has `release/v<version>` deleted on origin
before the row is saved, only while the branch is at `head`: an absent or moved branch is left, and
the push is leased on `head` and runs the repository's hook.

So the way out of a stopped release is to finish it by hand until its version is on JSR, to
publish a newer version of every package by hand, or to close its bump PR unmerged while it is
open. The lead the tick hands the item to (below) is told which of these its PR still allows.

A release that a [project stop](engine-projects.md#stop-a-project) holds has not failed, and its
wait limit does not run meanwhile.

After resolving, the pass reports each `failed` row, of any project, whose repository has `queued`
releases of live projects waiting 4 hours or more, counted from the later of the queued row's
making and the failure: `releases of <repo> are held: <n> queued behind its failed release of
<version>, waiting since <time>; <way out>`. A dispatcher process reports a failed row once.

The tick then settles the item the releases were cut for (`landReleases` in `landed.ts`), right
after the merges land and before the merge runs are counted, for live projects only: an item queued
with `its PRs merged; the tick cuts its release` whose every release listed in
`queue_items.releases` has ended (`done`, `failed` or `resolved`), each with the item's own `after`
from that list. A release an earlier landing settled is not in it. An item whose releases the pass
records is not settled in that pass, even when their rows already ended, and takes no lead slot. The
update clears the list and is written in the pass's save step, only while the item is still queued
with that reason.

| The item's releases                                   | The item                                                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| All `done`, one with `after`                          | Queued first: `its PRs merged; steps after the merge are left`, a merge run, with a `## Release done` section: `- The tick released <repo> <version> in code (<bump PR URL>, tag <tag>); now: <after>` per release (`nothing after it` for one without), or `- <repo> <version> already shipped this change, so the tick released nothing; …` for one settled with no bump PR |
| All `done`, no `after`, the issue closed or gone      | `done`: `its release <repo> <version> is out`                                            |
| All `done`, no `after`, the issue open                | Queued first: `its PRs merged, but the issue is still open`, with `## Release done, issue open`, which lists each release's `done` line when one was settled with no bump PR |
| All `done`, the issue state cannot be read            | Untouched, one `landed: <issue> stays releasing: …` line                                 |
| All ended, a `failed` one's PR state cannot be read   | Untouched, one `landed: <issue> stays releasing: …` line                                 |
| All ended, one `failed` or `resolved`                 | Queued first: `its release stopped; a lead finishes it`, a merge run, with a `## Release in code stopped` section: the way out, then `- <repo> (<stage>): <error>. State: version <v or not chosen>, branch <release/v… or none>, bump PR <URL or none>, tag <tag or not made>, after it: <after or nothing>.` per stopped release and the `done` line per done one. A `failed` release's line ends with the way out its PR allows (open: close it unmerged; merged: a newer version by hand); the section says the tick opens no other release of that repository only while such a PR is open or merged |
| One not ended among them                              | Untouched                                                                                |

A merge run counts like the one after `its PRs merged; steps after the merge are left`: no project
limit holds it, and neither its closed issue nor a new plan drops it.

An item waiting on the version (`jsr:@scope/name@x.y.z` in `waits_on`), or on an older one that
was never published, wakes on the pass after
`done`, not before: until then its own `queue_releases` row holds the package back ([condition
wakes](#condition-wakes)).

### A red main of a live project

A claim, a fix-issue link or a removal of a `tick_red_mains` row that changed a row announces
`engine_change` ([engine-mirror.md](engine-mirror.md#change-notifications)); a claim that finds
the row there announces nothing.

`red_main_streaks` keeps the history: one row per streak, with its start, its end, its first red
pipeline and its fix issue. A streak with no end is open, and a repository has at most one. A
streak opens and ends in the same transaction as the `tick_red_mains` change, for live and shadow
repositories alike; a new pipeline on a repository still red stays the same streak.

Each pass of the dispatcher, before the tick, reads main of every live
project's repository from GitHub (`live-red-main.ts`, ported from the old engine's
`src/red-main.ts`), so the tick and the merges of that pass see a fresh row. Nothing runs while
the own pause is set, not even a GitHub read.

Each failed check is followed by name along main, its statuses and check runs alike: the newest
result of that name decides. `SUCCESS` or `NEUTRAL` passed. Failed is still failing at that commit.
A `SKIPPED` or unfinished check says nothing, and so does an `error` or `CANCELLED` one below the
newest commit of main, so the next older result decides. A name both red and green on one commit is
red. A result on a commit older than the one a remembered check failed at never replaces it, so a
rerun still pending or canceled keeps the check failed. So a failed nightly
(cron) run stays failed under any number of newer merges, whose push checks never carry its name,
until a check of that name passes. The row keeps the failed names, their commits and links in
`tick_red_mains.failed`, since only 20 commits are read: a name with no result among them stays as
remembered. When the commit of no failed check is among those read and the fix issue is closed or
gone, the row is deleted and nothing is filed, the way out for a check that was renamed or removed.
When a check the row did not remember fails while the fix issue is open, a comment on that issue
names it, and it is remembered once the comment is posted; with the issue's state unread it waits
for the next pass. Without a failed
check, main is read by the rule merge on green holds by: the newest commit of main with finished
checks decides. What holds merges is that rule alone. The commits of main are the first-parent chain among GitHub's 20 newest commits: the commits a merge
commit brought in are left out, but they count towards the 20, so merging a long PR leaves fewer
to read. Check runs of `pull_request`, `pull_request_target` and `pull_request_review` workflows
are left out too; a commit that had any reads by the checks left. Woodpecker posts the status `error`
for a pipeline a newer push canceled or skipped and `failure` for one that failed, while GitHub
rolls both up as `FAILURE`; GitHub Actions concludes such a run `CANCELLED`. So a commit with a
newer one whose checks are only `error` or `CANCELLED`, green or unfinished (a cron pipeline
still running) is passed over, by merge on green too: main stays what the next older finished
commit says. On the newest commit the same checks, a pipeline that failed to start, are red. A red
commit is also passed over when a newer commit, finished or not, has a green check of the same name
for every one of its failed checks: a cron pipeline on that newer commit can run 30+ minutes after
its push pipeline already passed the failed check, and main would stay red for a fix already in.
A red commit that lists no failed check is never passed over this way. For
a live project nothing reads `engine_red_mains`.

| Main                                              | Row in `tick_red_mains`                     | Result                                                                                                           |
| ------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Red                                               | None                                        | Row claimed with the failed checks, fix issue adopted or filed, no push                                          |
| Red, only on load                                 | None, CI backlog over its limit             | Nothing, one line; read again next pass                                                                          |
| Red, spec being fixed                             | None, or no fix issue                       | The owner's open issue naming the failing tests adopted                                                          |
| Red, spec just fixed                              | None, or no fix issue                       | Row claimed, no issue filed, one line                                                                            |
| Red                                               | Fix issue open                              | A comment for a newly failed check; the remembered checks updated, when they changed                             |
| Red, pipeline just triaged                        | None, no fix issue, or its fix issue closed | The owner's `Red main:` issue closed in the last 24 h naming the same pipeline recorded, nothing filed, one line |
| Red                                               | No fix issue, or its fix issue closed       | Fix issue adopted or filed                                                                                       |
| Red, no failed commit among those read            | Fix issue closed or gone                    | Row deleted, nothing filed, one line                                                                             |
| Red                                               | Its fix issue's state cannot be read        | Nothing filed this pass                                                                                          |
| Green                                             | Fix issue open, or its state unread         | Fix issue titled `Red main:` closed with a comment, then the row deleted                                         |
| Green                                             | Adopted issue without that title            | Issue left open, one line; row deleted                                                                           |
| Green                                             | Title unread, or closing failed             | Row kept, one line; the next pass tries again                                                                    |
| Green                                             | No fix issue, or it is closed or gone       | Row deleted                                                                                                      |
| Green                                             | None                                        | Nothing                                                                                                          |
| Unreadable, or unfinished with nothing remembered | Any                                         | Nothing, one line                                                                                                |

The row is written first, so a crash after it files no second issue: an open issue the owner
opened whose title starts with `Red main:` is adopted before one is filed. A filed one has the
labels `bug` and `p1-critical`, created first when the repository lacks one, and names the failed
check's link (the pipeline in the failed `ci/woodpecker/push/*` status when there is one, else the first
failed check with a plain `https` link), the first red commit of the failed checks' run and the
failed checks. No push goes
out: the fix issue is the engine's own work, and a push that needs nothing from the owner teaches
him to ignore the ones that do. A fix issue that cannot be filed keeps the
row without one, and the next pass tries again. Once every failed check has passed, the fix issue is
closed before the row goes, so a failed close or a crash between the two leaves the row, and the next
pass closes the issue or finds it closed or gone. Only an issue whose title starts with `Red main:`
is closed; another one the step adopted for naming the failing tests stays open. The kept row holds
no merge: merge on green reads main itself, so a row kept for a nightly check lets every PR through
while the newest finished commit is green. Every outcome is logged as a `red-main:` line.

Two kinds of red main have nothing for a lead run to fix, so they file no issue. The logs are read
only when used, at most once a pass: for the load check of a new streak with the backlog over its
limit, and to file a fix issue when no open `Red main:` issue and no covering closed one was found.
Each distinct Woodpecker pipeline of the failed checks is read:
each failed step but the service containers, and each step's log, judged as merge on green judges
a red PR (`classifyLog` in `ci-flake.ts`). Without the dispatcher's Woodpecker, for a failed check
with no Woodpecker pipeline link, or when a pipeline or any failed step's log cannot be read, both skips stay off and the red main
files as the table's first row says.

- **Only CI load.** A red main with no row yet, while the CI backlog (`ci-pending`) is over the
  load hold's `ci` limit (4 without a row in `engine_load_limits`; 0 turns the skip off), whose
  every failed step ended on a step timeout, a missed Lighthouse score, a missed clock bound or a
  browser that did not answer (a load timeout),
  claims no row, files nothing and sends no push. It logs one line naming the faults, the backlog
  and the limit, and the next pass reads it again. An unread backlog files. A row already there
  is never undone, and no row means merge on green does not hold merges for it.
- **A spec already being fixed.** When no open `Red main:` issue is adopted and every failed step's
  log names at least one failing test and fewer than 10 (a log reading keeps only 10 names, so a
  step naming 10 may have failed more), at most 10 in all, the step reads the owner's newest 100
  open issues and requests one extra to detect a longer list. If all 101 miss, it searches the
  owner's open issue titles and bodies for the longest part of the first failing test's name that
  has no `"`, `\` or control character. GitHub filters by author before both limits so outsiders
  cannot fill either list. A name with no such part of at most 200 characters holding a letter or
  digit, a failed search, or more than 100 hits none of which read names every test counts as a
  miss, with a log line. After a miss it checks the newest 50 merged PRs. The owner's newest open
  issue whose title or body holds every failing test's name, exactly and case-sensitive, is adopted
  as the fix issue;
  else the owner's PR that holds them all, merged in the last 24 hours as a commit of main newer
  than the red one, keeps the row claimed with no fix issue and no push, and each pass checks
  again until the 24 hours are over or that commit's own checks decide main. The red pipeline
  ran with every older commit in, so the PR that broke a test, whose body may name it, never
  counts. An
  issue or PR by anyone else never counts, so nobody else can silence the filer. A list that
  cannot be read files, with one line.

A red main whose pipeline a fix issue closed lately is not filed again. Such an issue covers the
red main when the owner opened it, its title starts with `Red main:`, it closed in the last 24 hours
and its body has the line `- Pipeline: <the red pipeline's address>` (the line `- Newest red commit:
<sha>` when no check named a link), compared as a whole line, so `.../pipeline/2797/1` never matches
`.../pipeline/27971/1`. When no open `Red main:` issue is adopted, the step first reads by number
the fix issues in `red_main_streaks`, of the open streak and of the streaks that ended in the last
24 hours, newest streak first, and takes the first that covers. A read by number works under a
repository's old name. When none covers, it searches the owner's 30 newest closed issues whose title
matches `Red main:` (`gh issue list --state closed`, under the repository's current name, sorted by
creation) and takes the covering one with the highest number. The covering issue is the row's issue,
nothing is filed and the step logs one line; the next pass finds it again for as long as it closed
less than 24 hours ago. This covers a fix just merged, which closed its issue while main stays red
until the fix's own pipeline passes, and a main whose deciding commit falls back to an old red
pipeline while a cron pipeline on the new head still runs, after the green main closed the fix issue
and deleted the row. A newer failed pipeline, on any commit, files a new issue. A streak's issue that
cannot be read logs one line, and the next streak's issue is tried; streaks that cannot be read log
one line, and the search decides. A search that cannot be read logs one line and covers nothing, so
the check for a spec already being fixed decides whether one is filed. The closed issue gets no
comment.

### Seed syncs

An app built on Seed, the template its repository started as, records in `.seed/commit` the last
Seed commit it took. The further it falls behind, the more its catch-up costs, so the dispatcher
files a sync issue early. At most once an hour, before a pass, it takes each live project's
repository whose owner is the installation's (another owner's, such as a client's, is never read),
reads `.seed/commit` on its default branch and asks GitHub how many commits `spy4x/seed` has past
it (`libs/server/engine-queue/seed-sync.ts`). A repository without the file is not built on Seed.
The hour is kept in memory, so a restart checks again. While the engine's own pause is set, nothing
is read and the hour is not used up.

At 50 commits behind or more, the step lists the owner's open issues of the repository, without the
search API, whose index lags. A list that fails, or holds 1000 issues and so may be cut, files
nothing. An issue of the owner's is a sync issue when its body has `<!-- seed-sync -->` alone on a
line (a quote inside a sentence does not count), its title starts with `Seed sync:`, or its title
reads as people write one (`chore(seed): sync Seed to <commit>`, `sync Seed past …`, `take Seed
through <commit>`, `Take Seed's changes up to …`, in any letter case, with or without `chore:` or
`chore(seed):` before them).

- **None open:** it files `Seed sync: <n> commits behind`, labelled `enhancement` and `p1-tooling`.
- **The engine's own is open**, its title exactly in that form: once the count passes a higher
  multiple of 50 than the title's, the title gets the new count. The body is never written, so a
  lead may narrow it. Of several, only the newest is renamed.
- **Any other sync issue is open:** it is left alone and nothing is filed. With none of the engine's
  own open, the log names the newest of them.

A count or a list that cannot be read, or a write GitHub refuses, is a log line, and the next
repository is still checked. The [daily report](engine-report.md#what-the-report-says) shows each
app's count.

### Library upgrades

A feature that finds halfway through that it needs a big library upgrade loses hours, so the
dispatcher files the upgrade as its own issue. At most once an hour, before a pass, it reads each
live project's repository whose owner is the installation's, with the pause and the hour as in Seed
syncs (`libs/server/engine-queue/library-upgrade.ts`).

A repository with a release recipe, `.ringmaster/release.json`, is a library. Its newest version is
what JSR has for the first package of the recipe, and its upgrade notes are the `## x.y.z` sections
of `CHANGELOG.md` with a `### Upgrade` heading. Every other repository is an app of it when an entry
of `imports` in its root `deno.json` or `deno.jsonc` has a package of the recipe as its key and pins
that package at an exact version. The lowest such pin counts; a key under another name and a range
do not. The upgrade's target is the higher of the newest version's new major (`19.0.0`) and the
newest noted version above the pin, up to the newest on JSR. With neither, nothing is filed.

An issue of the owner's is this library's upgrade when its body has
`<!-- library-upgrade <owner/repo> -->` alone on a line, or its title starts with
`Library upgrade: <name>` or reads `build(deps): take <name>` (also `chore(deps)`, `bump` and a `!`
before the colon), in any letter case.

- **None open:** it files `Library upgrade: <name> <target>`, labelled `enhancement` and
  `p1-tooling`, unless an issue of that title at the target or past it was closed as not planned
  or as a duplicate.
- **The engine's own is open**, its title exactly in that form: a higher target renames the newest.
  The body is never written.
- **Any other upgrade issue of the library is open:** it is left alone and nothing is filed.

A recipe, a version, a manifest or a list that cannot be read, or a write GitHub refuses, is a log
line, and the next library or app is still checked.

### Trouble pushes

Near the end of each pass, before the milestone and standstill pushes, the dispatcher reads the
tick's decisions and its load hold for four kinds of trouble (`trouble-pushes.ts`); the first two
are ported from the old engine's `pushGhFailures` and `dryPush`. Only live projects count, because
the old engine still sends its two pushes for the projects in shadow mode; with no live project
nothing is sent, and the `ci_stuck` mark below is cleared, so an old episode never decides the next
one.

- **gh failed:** each decision whose reason starts with `gh could not read` names a read site, the
  reason with its refs written as "an issue" (`gh could not read an issue`, `gh could not read what
  blocks an issue`, `gh could not read what an issue closes`). Each site gets one urgent push a
  local engine day, naming the items it failed on. The gate sweep's failed reads are only lines of
  the pass and name no project, so they send nothing.
- **Nothing to start:** live items are held (`skipped` or `waiting`), none of a live project
  starts, continues or plans, no lead or planning run of a live project is running, and the pass
  ended only for that (`no queued item`, or `<n> queued item(s) skipped, none started`; a pause,
  the ceiling or a load hold sends nothing). One push of kind ask names the three most frequent
  reasons with their counts. It is sent once; a pass that starts a run of a live project clears it.
  A pass whose every decided start of a live project failed neither sends nor clears it: the
  [standstill push](#standstill-pushes) covers starts that keep failing.
  An item skipped because its project is held (`its project is held …`) does not count as held:
  the idle hold sent its own push, and a `stop --project` hold is the owner's.
- **CI backlog stuck:** the CI backlog (`ci-pending`) has held the pass for an hour and its count
  has not fallen below the lowest it reached in that hour. One urgent push names the count, the
  limit and since when it stopped falling. A lower count restarts the hour; a pass that read the
  load and is not held ends the episode. A pass that read no backlog leaves it as it is: one a
  pause or the ceiling stopped, a tick that failed or was skipped, and one the CPU pressure holds.
  A Woodpecker read that fails reads as not held and so ends the episode, an accepted rare case:
  the next held pass starts a new hour. One push
  per episode: `ci_stuck` keeps the episode (its lowest count, when it got there, and whether the
  push went out), so a restart sends no second one. This push is new: the old engine has none.
- **Stale merge hand-off:** a queued or waiting row of a live project with at least one pull
  request in `merges` has kept the same hand-off (PRs and heads) for two days. One push of kind ask
  names the issue, its pull requests, since when it has waited and how many whole days. Its mark,
  `stale_handoff:<issue>`, holds `{ fingerprint, since, pushed }`, so unrelated
  `queue_items.updated_at` changes (such as replans) neither reset the two-day clock nor send a
  second push, while a new hand-off on the same issue starts a fresh episode.

Each push's mark (`gh_failed:<site>` holding the day's start, `dry_pushed` holding when it went
out, `ci_stuck` marked pushed, `stale_handoff:<issue>` holding its episode) is written to
`tick_push_marks` only once the push was sent, except that a stale hand-off's episode is saved with
`pushed: false` before two days elapse (or when a brand-new stale push fails) so later replans do
not reset its clock. Each push logs one `trouble-push:` line; an error of the pusher or the store is
one line and the pass goes on.

A failed tick has no decisions, so none of these can tell that every pass fails. The dispatcher's
loop sends that push itself (`tick-outage.ts`): one urgent push, `Engine: no pass works`, with the
last cause, once no tick has committed for an hour and ticks, passes or signal reads have kept
failing for 10 minutes. A skipped tick and a stop count as neither. The mark `no_tick` holds when it
went out, so a restart sends no second one; a tick that commits ends the outage. A push that did not
go out is tried again, at most every 5 minutes. Its lines start with `tick-outage:`.

### Milestone pushes

Right after the trouble pushes, the dispatcher reads the focus repositories the tick read this pass
and its queue rows for three pushes (`milestone-pushes.ts`): two milestone pushes, ported from the
old engine's `pushStuckMilestones` and `milestoneNews`, and one for a wait cycle. Only live
projects count; a pass that read no focus (paused, the ceiling, no focus) sends none.

- **Stuck:** every open issue the owner opened in an open milestone is `waiting`, and every end of
  their `waitsOn` chains (walked through waiting rows, each ref once, so a cycle ends) is a row the queue cannot
  take: dropped, or no row at all. A JSR version, a start date or a pipelines hold is no end, as
  each wakes its waiter; a queued, claimed, blocked or done end keeps the milestone moving. One
  urgent push per blocker names it, why the queue cannot take it (its status and reason, or `not in
  the queue`) and the issues waiting on it. The old engine named a blocker's skip reason from
  `queueBlockers`' lines first; the new `queueBlockers` writes no such line. Its mark,
  `stuck_pushed:<repo>:<milestone>:<blocker>`, is never cleared, so each blocker is pushed once.
- **Wait cycle:** waiting items that wait on each other (`a → b → a`, or one on itself), in a
  milestone or not, send one urgent push naming the path, as no run can start for them until a wait
  is removed. It is the shortest cycle through each waiting item, counted once from whichever
  member and in any letter case. At least one member must be in a live project. An item that also
  waits on a JSR version, a start date or a pipelines hold is in no cycle, as that wakes it. Its
  mark, `wait_cycle_pushed:<members>`, is never cleared, so each cycle is pushed once.
- **Done:** an open milestone with no open issue and at least one closed one sends one good push,
  `Milestone done: <title>`. Its mark, `milestone_done:<repo>:<title>`, is cleared by a pass that
  sees an open issue in it again, so a reopened milestone that finishes again pushes again. An
  empty new milestone sends nothing. GitHub lists open milestones only, so a milestone closed
  before a pass saw it with no open issue sends nothing.

Each mark holds when its push went out and is written to `tick_push_marks` only once the push was
sent. Each push logs one `milestone-push:` line; an error of the pusher or the store is one line,
and the other pushes and the pass go on.

### Standstill pushes

After the milestone pushes, the dispatcher looks at each group with a live project
(`standstill.ts`). A group stands still when it has queued work, its daily limit has room (a limit
of 0 has none), and no lead or planning run of its projects runs, in either run table. Each such stretch is a row of
`engine_standstills`, from the first pass that saw it until a pass that does not, or one that sees
a lead run of the group started since; a group has one open stretch at most.

A start the pass decided counts only when it happened. The starter answers each one that did not: a
refused guard or brief, a lost claim or a row that is gone, no room, or a start that failed or
threw. When every start decided for a group failed so, the group stands still. A failed start
leaves a `runs` row of status failed with no `End` event, which is no run.

The stretch's cause is, when every decided start of the group failed, the reason of the first one,
all such reasons counting as one cause; else the pass's stop (a pause, the ceiling, a load hold
such as CPU pressure), else the reason the tick gave most often for the group's queued items. Causes are compared with
their numbers left out, so "2 of 3 lead runs" and "3 of 3 lead runs" are one; a new cause is a new
row of `engine_standstill_causes`, so the stretch keeps each cause in order with when it began.

Once a stretch is three hours old, one push of kind ask, `<group>: nothing started for <n> h`,
names its cause and since when, in the engine's time zone. Each cause is pushed once a stretch:
a new cause sends one, a cause that comes back sends none. When main of one of the group's live
projects is red, the push adds how its fix issue stands: running, queued, held with the queue's
reason, or not filed yet. A push is recorded only once it was sent, so a failed one is tried again
next pass. Each change logs one `standstill:` line; an error is one line and the pass goes on. Now
shows the same stretch while it is open ([engine-overview.md](engine-overview.md#now)); the daily
digest lists its window's stretches of three hours or more
([engine-report.md](engine-report.md#what-the-report-says)).

### Claims

One issue gets one lead run, also across a crash. The starter makes the run's id, then claims the
item with one conditional update: `status` 4, `run_id` and `lease_until`, 3 hours 15 minutes ahead
(the run's deadline plus 15 minutes). Only a queued row can be claimed, so of two starters one wins,
and the loser starts nothing. The queue walk never decides a claimed item, and no later plan, wake
or blocker queues it again. The gate sweep can still record a `would_start` row for a claimed issue
whose pull request passed its gate; that row starts nothing and changes no queue item.

| What happens after the claim      | The item                                                       |
| --------------------------------- | -------------------------------------------------------------- |
| The run starts                    | Stays claimed                                                  |
| The start answers a failure       | Queued again at once, so the next pass can start it            |
| The start throws                  | Stays claimed, because the unit may be running                 |
| The dispatcher dies before a unit | Stays claimed until the lease passes, then one failed attempt  |
| The lease passes, the run runs    | Stays claimed                                                  |
| The lease passes, the run is over | Settled late, else one failed attempt (`lease expired`), below |
| The run ends                      | Moves as the next table says                                   |

Every tick expires claims first, right after its lock and also while paused, and logs one
`lease expired: <issue>` line per item. A claim whose run has no row in `runs` counts as not
running.

A run can end while its item stays claimed, because `finish` failed or was killed before the item
moved. Each dispatcher pass, also while paused, settles such a run from its stored answer before the
tick (`settle-ended.ts`), once it ended 870 seconds (`STOP_TIMEOUT_SEC`) ago; until then its claim
does not expire. A failed try is an `Error` event `the ended run's item was not settled: …` on the
run. The claim still expires when its lease passes, and after 20 failed tries the run is not tried
again. A failed start and an expired lease both keep the item's `run_id`, so a lead's
`in-progress` label still on the issue stays this item's own claim and the next pass does not drop
the item and its handoff. The next claim replaces the `run_id`.

A failed attempt adds 1 to `attempts`. The item is queued again, or blocked at the second one, so
an item that keeps failing stops starting. Recovery queues an item blocked with `no answer` once
more, and "Needs you" leaves it out until then; when that run also ends without an answer, the reason
counts the failed runs and "Needs you" shows the item. An expired lease keeps the stored handoff. A dropped
item loses it, so an item queued again later starts without it. That holds on all four paths: a
new plan, the pass's own check, a dropped blocker queued again, and a dropped item a wake queues
again.

When a run ends, `finish` or the sweep that closes a dead unit moves the item it claimed
(`settle.ts`). H is the answer's `handoff`, S its `summary`, and "stored" the handoff already on the
row; a blank text counts as none. The previous end is the status of the newest lead run on the
same issue, in any letter case, that started before this run and is not running, parked, stopped or
refused at the usage limit, read from `runs`; none counts as not `done`. A park, a stop or a refusal
in between does not hide a done run, so done, parked, done on an open issue counts a failed attempt,
and a run settled late never reads a run that started after it.

| The run ended                                    | Status                | Reason                                         | Handoff           |
| ------------------------------------------------ | --------------------- | ---------------------------------------------- | ----------------- |
| `done`, issue closed                             | done                  | S                                              | cleared           |
| `done`, issue open or unreadable, the previous end not `done` | queued   | S                                              | H, S or stored    |
| `done`, issue open or unreadable, the previous end `done`     | failed attempt | `done twice, issue still open: <S or no answer>` | H, S or stored |
| `parked`                                         | queued at rank 0      | S                                              | H or stored       |
| `parked` with no valid `merge`, `watch` or `waits_on`, a worktree unpushed again | failed attempt, at rank 0 while queued | `unpushed commits in <paths>: S` | H or stored |
| `stopped`, a worktree unpushed again             | failed attempt        | `unpushed commits in <paths>: stopped`         | H or stored       |
| `blocked`                                        | blocked               | the decision's question, `needs_owner` or S    | H or stored       |
| `waiting`                                        | waiting               | S                                              | H or stored       |
| `stopped`                                        | queued                | `stopped`                                      | H or stored       |
| `limited`                                        | queued, no attempt    | `refused by its provider (usage limit or sign-in), no attempt spent` | H or stored |
| `failed`, `timeout`, `budget`, `turns`           | failed attempt        | `<status>: <S or no answer>`; with no S from the third attempt on, `<status>: <n> runs failed, the last with no answer` | H or stored; with no S and no H, plus a line to inspect the run's events |
| `done` on a design the owner has not approved, stored `failed` ([Design approval](#design-approval)) | failed attempt | `design not approved: <why>` | H or stored, plus the section that tells the next run to revise the design |

Every end that leaves the issue open (all of them but a `done` run on a closed issue) has its
unpushed work rescued (`rescue.ts`, ported from the old engine), so the next run does not build it
again. Settling first extends the claim's lease to at least the unit's stop limit
(`TimeoutStopSec`, 870 seconds) ahead, so no tick hands the item to another run while the pushes
run. A worktree counts when it is linked to `/srv/code/<repo name>`, is on a branch other than
`main` or `master`, and the run's working folder or its own tool calls (never a tool result or a
message) name it. The calls are read by the run's provider, a path under a `worktrees` folder counts
from `worktrees/` on, so a relative name counts too, and a log in no shape the provider's reader
knows counts as one that cannot be read. A worktree is unpushed again when its path is in the list
the row's reason starts with (`unpushed commits in <paths>`, up to the first `: `) and the run before this one on the row,
its `last_run_status`, parked or stopped. A worktree another running run's working folder or tool calls name is left
alone; while such a run's log cannot be read, only this run's own working folder is pushed. A
branch is pushed only when its tip was committed at or after the run's start, and always with a
fully qualified refspec. A worktree the row's reason already names as unpushed counts whether or not
this run named it, and its push is tried again however old its tip is. The branch's pull requests of every state are asked for first (for every
branch with unpushed commits, since a stale `origin/<branch>` ref can outlive a squash merge). A
handed-over commit is one a parked run names in `merge`, or one stored in the `merges` of another
item that is neither done nor dropped. The first of these that fits decides:

- a merged pull request whose head holds the branch's HEAD says nothing;
- an open pull request of the branch at a handed-over commit that HEAD holds: not pushed, since the
  push would move the pull request past the gate and hold the merge;
- a failed check: not pushed;
- any other merged pull request: not pushed, so a deleted remote branch stays deleted;
- otherwise the branch is pushed, also when it holds a handed-over commit of another pull request,
  as a branch stacked on a reviewed one does.

The checks and the pushes share one 10-minute deadline, and while the machine shuts down nothing is
asked or pushed; a branch that holds a handed-over commit then gets the line that says so. The outcome is a `## Unpushed work` section after the handoff the end
keeps, one line per worktree, and each line is also a note event on the run. A rescue that fails
settles the item without the section. The rescue's commands, and so the branch's pre-push hook, get
only a lead run's variables, never the database login or an engine token; `gh` alone also gets
`GH_TOKEN`.

A worktree's commits stay unpushed when the push is refused or misses the deadline, when the pull
request check fails, or when another run's log cannot be read. They also stay unpushed when the
list above keeps the branch back for a handed-over commit. A row that then ends queued with no
`waits_on` starts its reason with `unpushed commits in <paths>: `. A usage-limit refusal and a
[design refusal](#design-approval) keep their exact reasons. A `waiting` run that names nothing and
nobody (no `waits_on` entry, no `needs_owner`, no `decision`) and whose issue holds no future
start date is then a failed attempt, so a push refused every time cannot start runs for ever: the
second one blocks the item. An issue that cannot be read keeps waiting, and so does every other
`waiting` run; a `blocked` item stays blocked. These rows gain only the section. A park that hands
over nothing and a stop are failed attempts for the same reason from the second one in a row that
leaves the same worktree unpushed: the third run blocks the item. The first counts nothing. The count
starts only from a row whose reason names the worktree. A park with `waits_on`, a landing or a
usage-limit refusal stores another reason, so after one of them commits older than the next run are
not tried or counted again.

A parked run also stores its `waits_on`, its valid `merge` entries and its valid `watch` entries,
and a waiting run its `waits_on`. Before a waiting run's item is updated, each issue in its `waits_on` that lies in a
`<owner>/` repository, other than the item's own, is linked on GitHub as blocking the item (no POST
when GitHub already lists it) and recorded in `issue_links`, as `engine:agent-run link` does
([engine-runs.md](engine-runs.md#inside-a-run)). A JSR version and another owner's issue are
stored but never linked. A link that fails is a note on the run, `could not link <ref> as blocking:
<error>`, and the item still settles. Linking first means the issue's own update on GitHub does not
queue the item again. A parked run links nothing. An item keeps its `run_id` on every end except one
that leaves it `done`: a waiting or blocked item holds its project by it (an exclusive one, though
a waiting one not against what it waits on), and a queued one tells the tick that the lead's
`in-progress` label on its issue is its own, so the label
is not read as a claim nobody holds ([spy4x/issuemill#1651](https://github.com/spy4x/issuemill/issues/1651)).
The update is conditional on the claim: a second call, or a run that holds
no claimed item, changes nothing. A failure to settle is an `Error` event on the run (`finish`) or a
log line (the sweep), the run stays closed, and a later pass settles the item ([Claims](#claims)).

A run's answer is written by a model, so each field is capped before it is stored: a handoff and a
reason at 65,536 characters, `waits_on` at 20 different references of at most 240 characters, and
`merge` and `watch` at 20 entries each. A `watch` entry is kept only when its address is
a pipeline on the engine's own Woodpecker server (`<ENGINE_WOODPECKER_URL>/repos/<id>/pipeline/<n>`; none without the setting),
the only host its token is sent to, and its `after` holds something; the address is rebuilt from its
id and number, and each entry starts its 3-hour clock (`pendingSince`) at the settle. The settle of a
park also records, in its transaction, a note on the run for each `watch` entry whose `after` is
missing or blank (`error: watch on <pipeline> has no after…`, at most 20), since that pipeline is
not watched; the run's page shows it. Every other end clears the watches. One handoff costs at most
20 `gh` calls per tick for its pending checks.

`deno task engine:tick` records the same decisions and never starts a run or merges a PR.

The dispatcher may run `gh`, `git`, `deno`, `timeout`, `/usr/bin/cat`, `systemctl`, `systemd-run`
and `claude`, `docker`, which removes the containers of a run whose unit ended without its `finish`,
and nothing else; `git` pushes a dead run's unpushed work ([Claims](#claims)) and a [pin bump](#pin-bump),
which `deno` refreshes the lock for and `timeout` bounds. Beyond Postgres its own code reads only
the account tokens file, the lead brief, the runs folder `~/.local/state/issuemill/runs` (a
dead run's event log) and the pins folder `~/.local/state/issuemill/pins`, writes only those
two folders, and reaches only Postgres, the ntfy server, `jsr.io` and the host of
`ENGINE_WOODPECKER_URL` (`engine-net-hosts.ts`); the commands it runs are not held
to that. `cat` reads the CPU pressure file. `ENGINE_RUNS_DIR` does not widen that grant, so a dispatcher with another
runs folder fails its starts. The Woodpecker token goes only to `ENGINE_WOODPECKER_URL`. SIGTERM or
SIGINT ends the pass before its next phase: the phase in hand finishes, and a stopped tick keeps
nothing it decided.

### Answers posted on GitHub

Every pass, before the answered decisions below and the tick's lock, posts each live
answer to Now's "Needs you" (`ask_answers`, [engine-asks.md](engine-asks.md#answers-to-needs-you))
once as a comment on its issue (`answer-comments.ts`), oldest first, so the issue keeps the owner's
choice. The issue is the ask's, from this instance's `asks` or else the mirrored `engine_asks`, or
a blocked item's own. A note on an ask with no issue is filed as an issue instead
([Notes filed as issues](#notes-filed-as-issues)); any other answer to such an ask stays unmarked.
The comment is the old engine's, with a marker:

```markdown
<!-- agent -->

The owner answered this question on the run dashboard.

> Ship v2?

Answer:

> Picked "Ship".

<!-- owner-answer <answer id> -->
```

Mark done says "The owner marked this done" and `Note:`; the question is left out for a blocked
item, and the label and quote when there is no note. Each answer takes one short transaction that
locks its row while it is live and not yet commented, reads the issue, posts, and sets
`ask_answers.commented_at`; an Undo at that moment waits and then finds it posted. When the
issue's comments already hold the owner's marker, a pass crashed after its post: it is marked and
nothing is posted again. Unlike the old engine, the comment goes on the issue, never on a run's
pull request.

- An `outside` or `injection` ask's answer is marked without a comment, so a stranger's or an
  injected text is never quoted as the owner's words.
- An issue the owner did not open gets no comment; the answer is marked and the line is
  `left the owner's answer unposted: <issue> is not the owner's`.
- The comment goes through the secret scan of pushes (`gitleaks`) first. When the scan refuses it,
  nothing is posted, the answer stays unmarked, and the line is
  `could not post the owner's answer on <issue>: the secret scan refused it`.
- When GitHub fails, the line is `could not post the owner's answer on <issue>: <error>` (at most
  300 characters of error), the answer stays unmarked, and the next pass tries again.
- After the post, an answer to a `decision` or `question` takes `needs-decision` off the issue,
  unless another open decision or question names it in `asks` or `engine_asks` (a GitHub
  question's own mirror, source `github:question:…`, does not count). A failed removal is the line
  `could not remove needs-decision from <issue>: <error>` and is not tried again.

### Notes filed as issues

Right after the answers are posted, each live answer whose ask (in `asks`, else `engine_asks`) has
no issue, is neither `outside` nor `injection` and carries a note that is not blank is filed once as
an issue in `<owner>/<the ask's project>`, oldest first (`owner-notes.ts`), so an idea the owner
typed on Now is not lost. The title is the question's first line without Markdown marks, at most 80
characters (`The owner's note` when it is empty). The body is the old engine's: `<!-- agent -->`,
the date of the answer, the picked option and the note quoted, the question, the context when there
is one, and the marker `<!-- owner-note <answer id> -->`. The labels are `p2-high` and
`enhancement`, created first when the repository lacks one; if GitHub still refuses a label, the
note is filed without labels.

Each note takes one short transaction that locks its row while it is live and not yet commented.
It first looks for an issue of the owner's whose body holds the marker: in the repository's newest
100 issues, open or closed, because GitHub's search lags behind an issue just created, then by a
search. Only the answer's id goes into that search, never the owner's text. A found issue means a
pass crashed after its create: it is taken and nothing is filed. Otherwise the title and body go through the
secret scan, then `gh issue create`. Then `ask_answers.commented_at` is set, so Undo refuses it, as
it does a posted answer: the issue is public.

- The line is `filed the owner's note <answer id> as <issue>`, or `found …` for a found one.
- When the scan refuses it, nothing is filed, the answer stays unmarked, and the line is
  `could not file the owner's note <answer id>: the secret scan refused it`.
- When GitHub fails, the line is `could not file the owner's note <answer id>: <error>`, the answer
  stays unmarked, and the next pass tries again.

Two departures from the old engine. The issue is not queued at rank 0: the plan offers the focus
project's un-milestoned `p2-high` issues from its backlog, so it is queued like any other there,
and one in another project waits until that project is the focus. And the issue is
not written onto the ask, because `engine_asks` is a mirror the old engine overwrites; the line and
the marker link the two.

### Answered decisions

A lead that ends `blocked` on a decision leaves its item blocked, with the run's id on the row, and
the decision on Now's "Needs you". Before its lock and with no transaction open, every tick reads
the issues with a live answer (not undone) to an open decision of a run whose item is still blocked
on that run, and removes `needs-decision` from each issue that carries it, because the plan refuses
an issue with that label. When GitHub cannot show the issue or refuses the removal, the item stays
blocked, its ask stays open, the tick logs one `decision answer waits: <issue>: <error>` line, and
the next pass tries again.

Right after it expires claims and also while paused, the tick applies the answers of the issues
that are ready; an answer that arrived after that read waits for the next pass. One update sets the
item to queued at rank 0, clears its reason, `waits_on` and lease, keeps `attempts` and `run_id`,
and appends this section to its handoff:

```markdown
## The owner's decision

Question:

> Ship v2?

Answer:

> Picked "Ship".
>
> The note, when there is one.
```

The kept `run_id` marks the lead's `in-progress` label, still on the issue, as this item's own
claim, so the same pass does not drop the item; the next claim replaces it.

The ask then closes with the answer stored on it, and the tick logs one `decision answered: <issue>`
line. The next lead run reads the section in its brief. A handoff stays within 65,536 characters: the
old handoff is shortened, never the section. An item that is no longer blocked on that run is left
alone and its ask stays open. Undo works only until the tick has applied the answer; after that it
is refused as undone already, and an Undo that commits while a pass runs fails that pass, so the
next one reads the undone answer.

#### A conflicting PR

Two leads work on one repository at once, so a PR whose gate passed often conflicts once the other
lead's PR merges. Merge on green then merges the base branch into it in code (`merge-main.ts`,
ported from the old engine's `mergeBase`), with a merge commit, never a rebase or a force push. It
works in a detached worktree of the main checkout `/srv/code/<repo>` at the gate's head, in a
temporary folder under `~/.local/state/issuemill/pins` that is removed on every path (a killed
dispatcher's at the next start, [Worktree sweep](#worktree-sweep)), shared with the pin bump
(`scratch-tree.ts`).

| What the merge finds                                                         | Result                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------- |
| A head branch in a fork, `main`, `master` or its base, or an unsafe name     | A lead run, before any command runs      |
| The owner's merged PR already contains all the changes                        | Closed with the landing PR named         |
| The merge applies cleanly without a verified landing                          | Pushed, with a comment moving the gate   |
| Only the root `deno.lock` conflicts: the base's lock, `deno install` settles it | Pushed, with the same comment          |
| Only listed generated files, pins and the lock conflict (below)              | Pushed, with a comment naming the files  |
| Any other file conflicts without a verified landing                           | A lead run, naming the files             |
| A listed generated file was deleted on one side                              | A lead run                               |
| A symlink, a submodule or a `lock` setting could lead `deno` outside (below) | A lead run                               |
| `deno install` or a generator changes any other file, or one of them fails   | A lead run                               |
| The lock does not settle                                                     | A lead run                               |
| The PR head already includes the base tip                                    | Held                                     |
| A step fails: the fetch, the worktree, the merge, the push or its hook       | A lead run, naming the step              |

Three kinds of conflicted file are settled in code, alone or together. Any other file among them
sends the whole PR to a lead run, before any `deno` command runs.

- The root `deno.lock`: the base's lock, then `deno install` until it settles.
- A generated file on the base branch's list: the base's side, then the list's commands write it
  again.
- A `deno.json` or `deno.jsonc` whose every conflict block differs only in exact `jsr:` or `npm:`
  versions: each pin takes the higher one, and `deno install` settles the lock. A range, another
  edit inside the block, or a side that lowered a pin below the common ancestor's (a deliberate
  revert) sends the PR to a lead run. The engine parses the manifest as each side has it: only the
  versions of values in `imports` and `scopes` may differ. A changed key, or a changed version
  anywhere else, goes to a lead run. So does a manifest whose file mode changed on either side, one
  whose conflict reaches the last line, or one with a quoted exact pin in a comment, a repeated key,
  an escape that JSON does not need, or a control character other than a tab or a newline, which
  `deno` could read differently. The PR's edits outside the blocks stay.

Before the first `deno` command of a settled conflict, a conflict in the lock alone included, the
engine makes sure no link or setting leads a write outside the scratch worktree. It compares the
merged files with the base branch: a symlink or submodule the PR added or changed stops the merge,
wherever it is, because `deno install` writes to `node_modules` and `vendor` too. One the base branch
holds unchanged is trusted, unless it is the lock or a listed path, or lies above or under one. A
root `deno.json` or `deno.jsonc` whose `lock` setting names a path, that does not parse or that
holds such a control character also stops the merge. After the commands, so does a lock or a listed
path that one of them left as a symlink or a submodule. What a listed command writes outside by its
own code is not checked.

The list is `.ringmaster/generated.json`, read from the base branch only, never from the PR:

```json
{ "files": ["llms/", "icons/provenance.lock"], "run": [["deno", "task", "llms"]] }
```

`files` holds exact paths, or folders ending in `/` with everything under them. `run` holds argv
arrays whose first word is `deno`; they run in the scratch worktree when a listed file conflicted or
a pin was settled, each for at most 10 minutes. An unknown key, an absolute path, a `.`, `..` or
empty segment, or a backslash makes the list invalid: it then counts as no list, and a stop says
why. A lock-only conflict reads no list and runs no command.

A command may change the listed files, and `deno.lock` when the engine ran `deno install` itself.
The list must name every file its commands write: any other new or changed file stops the merge, so
the reviewed part of the PR is what the gate passed, and the gate moves to the new head.

| Repository        | What it needs                                                                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| seed              | No list: only pins and the lock conflict, as it commits no generated file of this kind.                                                                                           |
| ts-libs           | No list: only `release:bump` writes `llms.txt`, so a PR never changes it.                                                                                                         |
| preact-components | A list of `llms/`, `theme/classes/` and `icons/provenance.lock` running `deno task llms`, `deno task --cwd theme generate` and `deno task --cwd icons provenance`, not yet added. `deno task --cwd theme generate` writes other files in `theme/` too, such as `component-classes.ts`, so the list must name those as well, but not `tokens.css` or `ink.css`: it rewrites only a part of each, and a listed file loses the PR's side. |
| antonshubin.com   | A list of `scripts/og-hashes.json` and `static/img/og/` running `deno task og`, not yet added.                                                                                    |

Until a repository has its list, its generated files' conflicts go to a lead run. So does a
conflict in antonshubin.com's `seed-site/deno.lock`, which is not the root lock.

For a clean merge that leaves the base tree unchanged, the engine walks back up to 50 first-parent
commits to find where the PR landed. For a conflict other than the lock alone, checked before
anything is settled, it compares every path the PR changed
since the common ancestor against the base tip, then walks back while all changes are present.
It accepts identical file contents and modes. For regular text files of up to 1 MB with unchanged
line counts and modes, it compares Git's zero-context hunks from the common ancestor. Each hunk
must replace as many lines as it removes. Every replacement in the PR must match the replacement
of the same ancestor line on main. A squash can also replace adjacent lines.

The default branch is read fresh for this check. On it, if one of the 50 most recently merged PRs
belongs to the owner and matches the landing commit and base, the engine rechecks the head and gate,
reads the head and the default branch again right before the close, and closes the redundant PR with
a comment naming the landing PR. A head that moved, or a default branch that changed, keeps the PR
open and writes nothing, and so does a default branch that cannot be read at either read. It closes
only open issues by the owner that both PRs close, then the PR, so a failed close leaves the PR
open and the next sweep tries again. If it cannot verify the
landing for another reason, the same scratch merge goes on to the usual push or conflict handling,
with no second merge. Taking the base lock alone never proves a landing.

The push is bounded, keeps the pre-push hook and is never forced; it goes onto the gate's head, so a
branch that moved since refuses it. A clean merge of main keeps the gate (the owner's decision on
spy4x/ringmaster#262): the comment, starting `<!-- agent -->`, says the engine merged
`origin/<base>` because GitHub reported a conflict, that the gate passed on the old head, and ends
with `Reviewer gate passed on <new head>.` and its gate marker, so the next sweep finds the new
head. CI runs on it, and a later sweep merges it on green. A settled conflict keeps the gate the
same way, and its comment names the conflicted files. A comment GitHub refuses is a line, and the
new head then has no gate.

A red PR gets the same merge without a conflict: when every failing test is in a known file the PR
does not change (an `untouched` fault), the newest finished commit of main is green and this head
was not restarted before, the engine merges `origin/<base>` in instead of restarting, because the
fix is likely on main and the branch lacks it. Only a PR whose base is the repository's default
branch gets it (a base that differs is held before this; a default branch that cannot be read at
this step restarts as before),
and a PR gets it once, not once per head: its `ci_red_heads` row (act 11, under the head `''`) is
written before the merge and given back when the merge adds nothing or stops, so a later untouched
red restarts and goes to a lead run. The comment says the checks failed only in files the
PR does not change while main is green, and the rest is as above. A merge that adds nothing (main
is in the head already) or stopped (a fork, a conflict, a refused push) restarts the pipelines as
before, and its line says why it stopped; a head restarted before goes to a lead run. A red main is
not touched by this: the red PR is restarted as before. A shadow PR only says it would merge.

A PR red only on `audit` gets this merge too, because a new advisory is fixed in main's lockfile and
the log names no file. Every failed step must be named `audit` with its log read, at least one log
must show no passing fault (when all end on one, such as a network fault, they restart as usual, and
the next advisory red can still merge), and the PR's changed files, read in full, must hold no
lockfile (`deno.lock`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`,
`bun.lock` or `bun.lockb`, in any folder). The newest finished commit of main must be green and have
a pipeline whose `audit` step succeeded, the default branch must be readable, no lead run may hold
the head, and the PR must not have had main merged in before. Otherwise it goes to a lead run and is
never restarted. A merge that adds nothing or stopped goes to a lead run too, and keeps its act 11
row, so no later sweep merges again while that run waits for room.

The lead run starts as a red head's does, with the same room, and its own `ci_red_heads` row (act
5) once per head: a head a lead run took is not merged again, and a lead run that did not start
gives the row back. File names are JSON-quoted, cut, and have every `<!--` broken up; the head
branch's name never reaches the reason.

### Answered review questions

The owner answers (or marks done) a "Waiting on you" question about a review finding that came back.
Before its lock, every tick checks each such live answer of a live project on GitHub
(`review-answers.ts`). The question is settled, and nothing is queued, when the pull request is no
longer open or its review failure is no longer the question asked. The answer waits, with one
`review answer waits: <pr>: <why>` line, when GitHub cannot be read or the pull request or its item
may not be worked on (another author, a fork, a batch, an issue the owner holds).

Otherwise the item is the one issue the pull request closes in its repository, else the pull request
itself. Two checks come before its `in-progress` label is touched, and the answer stays unapplied for
the next pass while either holds:

- The engine's own state, without a line: a run holds the item's row, a run works on the item or its
  pull request without a row (a repair of recovery's or of merge on green's), or the item is blocked
  on another unanswered ask. The start writes check this again in their transaction, so a run that
  started since also makes the answer wait.
- Another session's claim, with the `review answer waits` line: the item has the label and a claim
  comment under 2 hours old, by the same rule as the covered check of step 7. A claim written during
  an ended run of the engine's on the item or its pull request holds nothing, nor does a pull request
  that closes the item. A claim that cannot be read makes the answer wait too.

Otherwise a leftover label comes off, unless the item's row still names a run. In the start writes:

| The item's row                                          | What happens                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| none                                                    | queued at rank 0                                                       |
| dropped or done                                         | queued at rank 0 as new: no attempts, no run                           |
| queued                                                  | rank 0, the section appended                                           |
| waiting on something other than this pull request       | the section appended, still waiting                                    |
| waiting only on this pull request, or on stored merges  | queued at rank 0, the merges and watches cleared, the section appended |
| blocked on another unanswered ask                       | the answer waits                                                       |
| blocked otherwise                                       | queued again, as an answered decision is                               |
| claimed, or a run works on the item or its pull request | the answer waits                                                       |

The handoff section names the pull request, its branch and head, says to continue on that branch,
and quotes the finding and the answer. The pull request's text stays evidence, not instructions. The
ask then closes with the answer and the answer counts as applied, so a later pass changes nothing.

### Design approval

Any answer to a decision queues its item again, a note alone included, so the engine, not the next
run, holds the line on a design: its build issues are blocked by the design issue on GitHub, and
they start when it closes. A lead run of an issue labelled `design` **for which a design decision
was asked**, that is, when an earlier lead run of the issue recorded a `decision` ask in its own
answer, ends `done` only when the current decision has a live answer that picked its first option,
Approve, with or without a note (`design-approval.ts`). The current decision is the newest such ask
of a lead run on the issue that started before the finishing run, so an Approve on an older decision
is never read. A decision raised with `engine:ask` is not read, whatever its answer. An issue never
asked a decision is not gated, so a `design` issue that needs none works as any other.

Otherwise `finish` stores the run `failed`, not `done`, with an error event and a reason starting
`design not approved: ` and one of `the decision has no answer` (an undone answer, a Retry or a
Mark done included), `the owner asked for changes` or `the owner answered with a note, not
Approve`. It sends the reason to the settlement, which counts a failed attempt with it as the
reason and adds a section to the handoff: revise the design, post a fresh decision with Approve as
the first option, end `blocked`, and never close the issue before the owner approves. The second
refusal blocks the item. `finish` does not run the failure hold for a refused run, but the run is
stored `failed`, so the account's next failed lead run counts it as the first of two in a row.
`finish` prints the reason as `designRefused`. The state is read before `gh`, so a run of an issue
never asked, or approved, makes no `gh` call. A database error in the check, or `gh` failing to
show the labels, keeps the run `done` and records an error event.

If the run closed the issue itself, the tick reopens it. Under its lock, before it reads the queue,
it finds each queued or blocked item whose reason starts `design not approved: `, and when
`issueState` says the issue is closed, comments `<!-- agent -->` and reopens it, so its build issues
stay blocked. It then rewrites the reason to start `design not approved (reopened): `, so a later
pass asks `gh` nothing. When `gh` fails, the tick logs `design reopen waits: <issue>: <error>` and
tries again. Known gap: a build issue can start between the run closing the design issue and the
next pass reopening it.

### Marked done

Mark done on Now's "Needs you" moves the queue too. A live Mark done (not undone, not applied yet,
`ask_answers.applied_at`) targets one of two things:

- **A blocked item.** `queue_items` holds that issue blocked, and it is the same block the owner
  saw: it was blocked at that moment (`queue_items.blocked_at`, the answer's `blocked_since`), or
  the answer's `blocked_reason` (the item's own `reason` when the owner answered; none stored for an
  item without one) is the item's `reason` now, or its form after the carry-over
  (`carried from the old queue, blocked: <reason>`). A trigger keeps `blocked_at` for every writer:
  the `updated_at` of the write that blocked the item, moved only by a later write that gives it
  another reason and a new `updated_at`, and NULL while it is not blocked. The reason rule covers an
  answer that holds another time of the same block: one stored before the column, or one given on the
  old queue's row before the carry-over. An item blocked again for another reason,
  no longer blocked, or not in `queue_items` (a project in shadow mode, whose blocked items Now
  reads from the old `engine_queue`) is left alone, and the answer stays live. Now ties its row to
  the answer by the same rule. When the tick queues the item, it sets `applied_at` on every live
  answer to that block, so two answers (one carried forward, one keyed by the new time) cannot
  leave one live to release a later block.
- **A run's action** (an ask of kind `action` sourced `run:<run id>`, still open), and the item
  blocked on that run, if there is one. An item blocked on another run stays blocked.

The plan and the start check refuse an issue labelled `needs-decision`, one labelled
`needs-consumer` (a library proposal no issue waits on) unless the item is an unblock item, and
one labelled `in-progress` unless they count the label as the engine's own claim, as they do for
an item that names a run. So before its lock, with the answered decisions, the tick
removes from the issue of each item a live Mark done would queue:

- `needs-decision`, always;
- `in-progress`, when the item is a marked-done blocked item that names no run. A lead's label
  outlives its run, no run the engine knows of claims the issue, and the owner's Mark done releases
  it. With the label gone, no later pass drops the item for it, paused or not, and the next lead
  claims the issue again with the label, as for any queued item. An action's item names its run,
  and the kept `run_id` marks the lead's label as the item's own claim, as for an answered
  decision, so that label stays.

When GitHub cannot show the issue or refuses a removal, the tick logs one
`done answer waits: <issue>: <error>` line, the item stays blocked, the answer stays live, and the
next pass tries again. An action with no blocked item needs no GitHub call.

Right after the answered decisions and also while paused, the tick queues each such item again: rank
0, no reason, `waits_on` or lease, `attempts` and `run_id` kept. An action's ask closes with
`Marked done.` and the note as its answer. Either sets the answer's `applied_at` and logs one
`done applied: <issue>` line. The section added to the handoff names what was asked, the action's
question or the item's block reason, and the note, each left out when there is none:

```markdown
## The owner marked this done

What was asked:

> Needs the owner's deploy key

Note:

> Key added.
```

A Mark done of any other ask, a GitHub question or a mirrored ask, is only posted on its issue
([Answers posted on GitHub](#answers-posted-on-github)), except one to an `engine:ask` ask or a
run's injection report ([Answered session asks](#answered-session-asks)). Undo is refused once the
answer is applied, and an Undo that commits while a pass runs fails that pass, as for a decision.

### Recorded evidence

A run that finds a blocked item's prerequisite or action already done records it with
`agent-run done <owner/repo#n> <evidence...>` ([engine-runs.md](engine-runs.md)),
so the owner is not asked again for finished work. The command stores a `queue_evidence` row with
the run, the evidence (1 to 2000 characters) and the item's current `reason`. Never infer evidence
from age or an unrelated closed issue: only a run's own record counts.

A live row (`applied_at` null) matches an item when it is blocked, for the same issue in any case,
with the same `reason`. It does not match on `updated_at`, which the tick moves, so a row survives
that. An item blocked again with another reason, or no longer blocked, keeps the row unapplied and
changes nothing; an item without a row stays blocked. Two records of one block before the tick keep
the first (a unique index).

Evidence never replaces the owner's answer. While the item's run has an open decision or injection
report, `done` is refused and stores nothing, and a row recorded before the ask opened matches
nothing. It applies on a later pass, once the ask is closed and the item is still the same block.

The tick treats a matching item as a Mark done does ([Marked done](#marked-done)): it removes
`needs-decision`, and `in-progress` when the item names no run; when GitHub fails it logs
`evidence answer waits: <issue>: <error>` and the item stays blocked. Then, after Mark done and
also while paused, it queues the item again at rank 0, with `attempts` and `run_id` kept, closes
the item's run's open action asks with `Done by run <id>.` and the evidence, sets `applied_at`, and logs
`evidence applied: <issue>`. A dry pass applies nothing. The handoff gets:

```markdown
## Another run recorded this as done

Run 0193a5c0-0000-7000-8000-000000000001 recorded:

> Both servers report 19.0.

What was blocked:

> Needs the owner's deploy key

Check that it holds and take the next step; never repeat the action.
```

### Answered session asks

An ask raised by `engine:ask` (source `ask:session:<ask id>` outside a run, older rows
`ask:session`; `ask:<run id>` inside one) and a
run's injection report (source `run:<run id>`, kind `injection`) queue no run again, so the owner's
live answer to one, an option or note on a decision or Mark done on any other kind, only needs to be
settled on GitHub before the ask leaves Now. In the pass's start writes, after the answers above,
each such open ask with a live answer is closed when `ask_answers.commented_at` is set (the answer
was posted, its note filed, or it is marked without a comment), or when nothing will ever post or
file it: the ask has no issue and is `outside` or `injection`, or has a blank note. Its `answer`
holds the same text as an answered decision (`Picked "X".` and the note) or, for Mark done, `Marked
done.` and the note; a Mark done also sets the answer's `applied_at`. The pass writes one line per
ask, `session ask closed: <issue>` (`session ask closed: ask <id>` with no issue), and runs while
the engine is paused. No queue item and no GitHub issue is touched. An answer GitHub refused to take
stays open on Now until a later pass posts it. Undo is refused once the ask is closed; a second pass
changes nothing.

### Idle holds

A live project whose own lead runs keep ending with nothing started is held, as in the old engine
(`idle-hold.ts`). When a run that claimed a queue item ends `waiting` or `blocked` and its item
settles, the project's last 3 ended lead runs (any of its issues, newest first) that started after
its stored hold are read. All 3 `waiting` or `blocked` with no PR in the answer, all 3 started
within the last 6 hours, and no lead run of the project still running → the project is held 6
hours from now in `project_idle_holds`, and one push goes out:
`<project>: nothing the lead can start`, naming the 3 issues and the hold's end. Only runs started
after the stored hold count, so a run settled again, or one that ends while the hold lasts, sends
nothing; two ends at once take one lock. Resuming the engine (`engine.pause.set` to `null`, even
when it was not paused) sets every hold that still lasts to the resume time, as the old `unpause`.
The row stays: the next streak counts only runs started after it.

## Set the load limits

`ENGINE_CI_PENDING_REPO_LIMIT` sets a separate limit for starting full CI. It defaults to 6 when
unset or blank; a value that is not a whole number of 0 or more stops the engine, naming the
variable. The merge sweep reads Woodpecker's `queue/info` once on demand and counts the pending and
waiting-on-dependencies workflows per `repo` label, skipping entries without one. A PR counts as
its required `ci/woodpecker/` checks, at least one (GitHub Actions checks never use that server). It
proceeds when its workflows fit within the limit on top of the repository's queued and
already-admitted ones, or when the repository has none queued; otherwise the sweep leaves that
repository's `[WIP]` titles and missing-check body edits for the next sweep. Set 0 to start one PR
only when the repository has no workflows queued. If the read fails, the sweep counts from zero.

The command `engine.load_limits.set` sets the engine's own load-hold limits, all five at once:

```json
{
  "value": { "pressure": 60, "ci": 8, "pressureOther": 30, "ciOther": 4, "finishCap": 3 },
  "expected": { "pressure": 40, "ci": 4, "pressureOther": 20, "ciOther": 2, "finishCap": 2 }
}
```

`value` holds the new limits, in the ranges of the old engine's Limits page: `pressure` and
`pressureOther` (CPU pressure in percent) whole numbers from 0 to 100, `ci`, `ciOther` (live
pending CI workflows, as [One pass](#one-pass) counts them) and `finishCap` (finishing runs in a
held pass) whole numbers from 0 to 99. 0 turns a limit off. `expected` holds the limits the page showed. Who may send it, the idempotency key and
the same-origin check are as for the lead limit
([engine-projects.md](engine-projects.md#set-the-lead-limit)). The answers, in order:

| Answer | Code                  | When                                                                                         |
| ------ | --------------------- | -------------------------------------------------------------------------------------------- |
| 400    | `LOAD_LIMITS_INVALID` | The payload is not exactly `{ value, expected }`, each with the five keys and no other, `value` in the ranges above and `expected` whole numbers from 0. |
| 409    | `LOAD_LIMITS_CHANGED` | The limits now are neither `expected` nor `value`; `details.current` holds them.            |
| 200    |                       | `{ limits, previous }`: the limits now and the ones before.                                  |

The first set sends the current limits from `engine_load_limits`, or the defaults, as `expected`.
A `value` equal to the limits now writes nothing, whatever
`expected` says, so a retry of a change that landed answers 200 again. Undo is the same command
with `value` and `expected` swapped. A change writes the `engine_load_limits` row (the limits, who
set them and when), an `audit_events` row of kind `engine.load_limits_set` with `{ old, new }` in
`details`, and an engine change notification. Two sets at once take one lock, so the second
answers 409, or 200 unchanged.

On the owner's 16-thread host both pressure limits are 60
([#1903](https://github.com/spy4x/issuemill/issues/1903)). On 2026-12-23 one small unit test file
took 0.9 seconds there at a pressure of 13%, 2.2 seconds at 50% and 3.7 seconds at 81% (one run
each). The earlier limit of 95 held nothing on 2026-12-22, when the pressure passed 60 for 258
minutes and 95 for only 4.

Only a pass with a live project reads the row; with no project live, the tick keeps the mirrored
limits, like every other setting. The set never writes the mirrored `engine_meta` nor the old
engine's file. The Limits page shows and sets them ([limits-page.md](limits-page.md)); the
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
    "focus": ["seed"],
    "mode": "strict",
    "waitHours": 6
  },
  "expected": {
    "order": ["shop", "seed"],
    "weights": { "seed": 1, "shop": 1 },
    "focus": [],
    "mode": "share",
    "waitHours": 6
  }
}
```

`value.order` lists once, first first, every project the Projects page lists that belongs to one of
the writer's groups, or to no group (an administrator sees those): the registered ones (mirrored or
added here) and those known only from runs, the queue or a lead limit;
`weights` gives each of them a whole number from 0 to 10 and names no other; `focus` names the
projects with "Focus today" on, each once; `mode` is `share` or `strict`; `waitHours`, the longest
wait, is whole hours from 0 to 48, 0 for off. `expected` holds the priorities the page showed. Who
may send it, the idempotency key and the same-origin check are as for the lead limit
([engine-projects.md](engine-projects.md#set-the-lead-limit)).

The writer sees and sets only their groups' projects (spy4x/issuemill#1232). Every other project
keeps its place in the order, its weight and its focus: the writer's projects fill the places
theirs held, in `value.order`'s order. No answer names another group's project, and a `value`
naming one is `PRIORITIES_INVALID` like any other that breaks a rule. The mode and the longest
wait are host-wide, like the pause and the limits, so any administrator sets them. Someone who
sees every group, and the host's command line, set the whole list. The answers, in order:

| Answer | Code                 | When                                                                                          |
| ------ | -------------------- | --------------------------------------------------------------------------------------------- |
| 400    | `PRIORITIES_INVALID` | The payload is not exactly `{ value, expected }`, each with the five keys and no other, or `value` breaks a rule above. |
| 409    | `PRIORITIES_CHANGED` | The writer's part of the priorities now is neither `expected` nor `value`; `details.current` holds it. |
| 200    |                      | `{ priorities, previous }`: the writer's part of the priorities now and before.               |

The priorities now are the ones set here once the `engine_priority_policy` row exists: the order by
`project_priorities.position`, a project without a row after them in the known order, each
weight (1 without a row), the projects whose `focus_until` is later than now, and the policy's
mode and wait. The known order is the registered projects in registration order, then every other
project Projects lists, in that page's order (most runs first, then by name). Saving gives such a
project its `project_priorities` row like any other. Since it has no repository, the queue leaves
it out of the focus and "Focus today" until it is registered. Before the first set the priorities
follow the known order, with weight 1 unless imported, any unexpired focus, `share` and a six-hour
wait. The first set sends those as `expected`. Focus order does not
count when comparing. A `value` equal to the priorities now writes nothing, whatever `expected`
says. A change writes the policy row and every project's row in one transaction: a focus turned on
ends at the next engine-local midnight (in `ENGINE_TIME_ZONE`, as `engine_local_day`), one already on keeps its
end, one off is `NULL`. It also writes an `audit_events` row of kind `engine.priorities_set` with
`{ old, new }` in `details`, and an engine change notification. Two sets at once take one lock.

The import of the old engine's priorities never overwrites what is saved. Once the policy row
exists, a replay of the settings migration keeps every saved weight, position, focus and the
policy, and brings in no project the old engine added since. Before the first policy row, a replay
keeps every row already here, a weight edited here included, and adds only projects without one.
A focus date without an offset (`2026-11-20 08:00`) is read in the database session's time zone,
so in `Asia/Ho_Chi_Minh` it is 01:00 UTC; one with an offset (`2026-11-20 08:00+00`) is the same
instant everywhere. An invalid date rejects the whole migration with nothing written, including
the lead ceiling and load limits: fix or delete the old `engine_project_priorities` row, then run
the migrations again.

Only a pass with a live project reads them, for the order of its focus, "Focus today" and the
ranking below; with no project live, the tick keeps the mirrored ones and the rank order,
with tooling behind its project's milestone (step 7 above).
The [Priorities page](priorities-page.md) sets all of them: the order, "Focus today", the
weights, the mode and the wait; so do the socket and `POST /api/call/engine.priorities.set`.

### The ranking

A pass with a live project orders its queued items across projects
(`libs/server/engine-queue/rank.ts`, ported from spy4x/ringmaster `src/priorities.ts`): the focus's
items first, then the rest (step 7 above). Within each of the two, items queued to unblock another
one go first, by rank, then the others one at a time, each from the project ranked first among
those with items left, in that project's rank order with tooling behind its milestone. Only a pick
that takes a slot, as a start or as a place on standby, counts: the project then has one more run
running and one more run hour, and every later pick sees it. A skipped, dropped or waiting item
counts nothing, nor does an unblock item. A project ranks, highest first:

1. **Longest wait**: it has weight above 0, no lead or planning run running, and none started in
   the last `waitHours` hours (or never); the oldest last start first. A wait of 0 turns it off.
2. **Focus today** on, by the order.
3. **Weight above 0**: in `share` mode by fewest run hours per weight, in `strict` mode by the
   order. In `share` mode, projects whose run hours per weight fall in the same band of 0.5
   (`SHARE_BAND`) go first by their account's weekly pace: the percent per hour the account must
   use to spend its unused weekly quota before the reset, when it is behind an even pace through
   the week, else 0 (`weeklyPace`, `libs/domain/engine/pace.ts`). The exact share comes next.
4. **Weight 0**, by the order: its items come after every other project's, so one starts only when
   the walk skips every item before it. The exception, as in the old engine: a weight-0 project in
   the focus (first in the order, or "Focus today" on) still goes first, because the focus's items
   are ranked ahead of all others.

The order breaks every tie. A project with no priorities (one the Projects page does not list) competes
with weight 1, after every listed one. Run hours are each lead or planning run's overlap with the last 24
hours, a running run counting up to now, read in the tick's start reads from both engines' runs
(`engine_runs` and `runs`, a run in both counting once); the last start and the runs running
come from the same rows (`libs/server/engine-queue/standings.ts`). The pace comes from the
project's account's `engine_usage` row in the same snapshot; a project with no account, an
account with no row, or a weekly reset that has passed or is more than a week ahead reads 0.

## Tables

| Table             | What it holds                                                                          |
| ----------------- | -------------------------------------------------------------------------------------- |
| `queue_items`     | One row per issue: rank, status (1 queued, 2 waiting, 3 dropped, 4 claimed, 5 blocked, 6 done), reason, `skip_reason` (why the last pass skipped it), blockers, a claim's `run_id` and `lease_until`, and what the last run left: `handoff`, `attempts`, `merges`, `releases` (the releases it waits on, each with its own step), `last_run_status` |
| `tick_decisions`  | One row per decision (kind 1–16) but a live project's `skipped` one, all rows of a tick sharing `tick_id`; kept for 30 days ([what a pass writes](#what-a-pass-writes)) |
| `tick_passes`     | One row per pass: start, duration, decisions counted by kind, stop or hold reason, `ci_pending` (the CI backlog the pass read) and `ci_pending_by_repo` (its split by repository), both `NULL` when it read none; kept for 30 days |
| `tick_parked_events` | One row per event of a parked run on a live project: kind 1 continued (by the run in `detail`), 2 refused, 3 issue closed, 4 chain ended |
| `red_diagnoses`   | One row per PR whose red head awaits diagnosis: `pr`, `key` (the head and its failed check addresses) and `at`, replaced after each merge pass |
| `tick_plan_inputs` | One row per focus repository: the candidates of the last planning run the starter claimed, when, and the order its answer gave |
| `queue_projects`  | Per project, `shadow`, `holds_carried_at` and `repo_id`, its repository's GitHub id ([Renamed repositories](#renamed-repositories)); a project without a row is in shadow mode |
| `queue_plan`      | One row: the last plan's hashes and time, which decide when to plan again              |
| `gate_sweep`      | One row: when the last gate sweep started                                              |
| `gate_adoptions`  | One row per PR head the gate sweep adopted (`pr`, `head`, `adopted_at`)                |
| `tick_load_holds` | One row per held pass: signal, value, limit and what it let through; kept for 30 days |
| `tick_red_mains`  | One row per red streak the tick has decided, or the dispatcher found on a live project (`repo`, `pipeline`, `issue` and `since`, when the streak began: set on insert and again on a new pipeline, which the [daily report](engine-report.md#what-the-report-says) reads), deleted when main is green |
| `red_main_streaks` | One row per red streak, kept after it ends (`repo`, its first red `pipeline`, fix `issue`, `started_at`, and `ended_at`, empty while main is still red); at most one open streak per repository |
| `tick_release_steps` | One row per release and stage the tick has recorded (`release_id`, `stage`)         |
| `queue_releases` | One row per merged PR of a live project that asked for a release with a valid recipe ([merges that landed](#merges-that-landed)): `source`, `repo`, `issue`, `level`, `recipe`, `stage`, `after` (the first item's step, kept as history: the tick reads `queue_items.releases`); the release steps fill `version`, `pr`, `head`, `bump`, `merge_commit`, `tag`, `pipeline`, `since` and `error` ([the release's build and publish](#the-releases-build-and-publish)) |
| `project_idle_holds` | One row per live project ever held after an idle streak: `until`, ended or not   |
| `tick_push_marks` | One row per trouble or milestone push sent (`key`, `value`): [trouble pushes](#trouble-pushes) (`gh_failed:<site>`, `dry_pushed`, `ci_stuck`, `stale_handoff:<issue>`, `no_tick`), [milestone pushes](#milestone-pushes) (`stuck_pushed:<repo>:<milestone>:<blocker>`, `wait_cycle_pushed:<members>`, `milestone_done:<repo>:<title>`) |

A queued item of a project set to `shadow = false` gets `start`, and its parked runs get
`continue`, and its planning runs get `plan` ([below](#planning-runs-on-a-live-project)).

### Parked runs on a live project

A parked run of a stopped project
([engine-projects.md](engine-projects.md#stop-a-project)) stays parked: a `skipped` decision says
`its project is stopped: <reason>`, nothing is read and nothing is recorded, so it continues once
the stop is cleared.

A parked run whose project has no free lead slot is `skipped` with the reason it has no slot, and
GitHub is not asked about it: its closed issue or lasting refusal is found once a slot is free.

Before a parked run of a live project is decided, the tick reads its issue's state
(`gh api repos/<repo>/issues/<n>`). A closed issue ends the run for good: a `skipped` decision says
"is closed, so the run ends", and a kind-3 event in `tick_parked_events` keeps it from coming back,
even when the issue is reopened. A 404 or 410 counts as a lasting refusal; any other failed read
waits for the next pass.

A refusal that lasts (a model the engine does not know, a folder outside `srv/code`, a malformed
issue reference, an issue not by `ENGINE_OWNER`, or an issue that is gone) is recorded as a kind-2 event.
Two of them, with the old engine's `refused` events, give the run up. A refusal that can clear by
itself (another run in the folder or on the issue, an author `gh` could not read) is only a
`skipped` decision and counts for nothing.

A run that may go gets `continue`, and takes a slot under the same group limit, ceiling and per-project
limits as a `start`. After the commit, the starter reads the run again from its own `engine_runs`
row, never from issue text, and claims it with a kind-1 event; a unique index lets only one run
claim it. It checks the model, the issue reference and that the folder lies in
`<home>/srv/code`, then starts a fresh lead run there with the parked run's model and a brief
that carries its handoff. A start that answers a failure deletes the claim, so the run waits; a
refused row keeps it permanently. A throw leaves it pending for the dispatcher to check by run id.

A continuation that parks again with a handoff is continued under the same rules: the tick and the
starter read it from its `runs` row, which a kind-1 event names as a continuation. A chain holds at
most two continuations, counted back through both engines' `continued` links (the old
`MAX_CONTINUATIONS`). The run that parks after the second gets a `skipped` decision that says its chain
holds 2 continuations, the limit, and on a live project a kind-4 event keeps it from coming back.

### Planning runs on a live project

A stopped project, like an idle-held one, plans nothing and writes no row.
A focus repository of a live project that step 6 would plan gets `plan`, under the same group limit,
ceiling and per-project limits as a `start`. Its repository must be a plain `owner/name`, and every
candidate an issue of it or of `<owner>/dotfiles` or `spy4x/ringmaster-prototype`, the tooling fixes the first
focus repository on the same account carries; the folder comes from the repository alone. The tick checks this
before the lead slot, so a plan that fails it is `skipped` and takes no slot. That row is written
once per project and reason while the row is kept (30 days): a pass whose refusal a `skipped` row already holds writes none, so a
plan that fails on every pass does not bury the tick log. That lookup reads the partial index
`tick_decisions_refusals`, so it stays fast. After the commit, the
starter checks the same again, then claims the start in
`tick_plan_inputs`: one row per repository with the candidates and the time, which a second claim
within 12 hours cannot replace. The tick reads that row as the last planning input when it is newer
than the imported planning input, so the next pass plans again only after the gap. The
claim is kept after a failed start or a failed read of the issues below, as the old engine keeps
its stamp, so a broken unit is not retried on every pass.

The run is a `Plan` run in `<home>/srv/code/<name>`, on `opus` at medium effort, with 20 minutes,
$5 and 40 turns. Its brief is `plan-brief.md`, then the repository, the candidates in the queue's
order now, their texts, the titles of the owner's other open issues, and the relations already
recorded from the candidates, every GitHub-written value on one line.

The run has no tools ([Plan mode](engine-runs.md#what-it-does)), so the starter reads the issues for it,
right after the claim: the open ones of the repository and of each tooling repository with a
candidate (`ownIssueThreads`, `github.ts`). Only the owner's text reaches the planner: code drops
every issue and comment by another or a deleted account. Each candidate's labels, milestone, body
and comments, newest first, are one JSON line (`plan-texts.ts`). The candidates share 500,000 bytes
equally, or what the rest leaves under the supervisor's 1 MiB limit if that is less, at most 8,000
each; a cut text ends in ` [cut]`. The other issues' titles take at most 100,000 bytes, then a line
counts the rest. A closed candidate has no text line. A read that fails starts nothing and logs
one line.

The relations are this engine's own `issue_links` and the mirrored `engine_issue_links`,
each pair and kind once whatever its letter case, the own row winning, so the run does not propose
again what an earlier planning run recorded. While it runs, it takes a lead slot of its project and
no second planning run of that project starts.

When it ends, settling it applies its answer (`apply-plan.ts`), as data: the repository and the
candidates come from its `tick_plan_inputs` row, never from the answer. A run that did not end
`done`, or an answer with no `order` list, changes nothing, and a note on the run says why. Else
`order`, cut to the candidates, each once, is stored in `order_refs` for every later plan and
ranks the candidates' queued items now, tooling candidates included, as in the old engine: the
ranks they hold are handed out again in that order, so items that are no candidate keep their
places. Each `blocked_by` relation from a candidate to another `<owner>/` issue is linked on GitHub
and recorded in `issue_links`, at most 50 relations of both kinds. A `blocked_by` one that would
close a wait cycle is left out, with no GitHub call and a note naming the path: the blocker already
leads back through the open `blocked_by` links in `issue_links`, what the waiting items wait on, or
an open link written earlier from the same answer. A `related` one from a
candidate to another `<owner>/` issue is recorded in `issue_links` only, with that issue's state and
title from one GitHub read for all of them: GitHub has no link of that kind, and the next plan's
brief is the only reader. One GitHub cannot find is left out, and a read that fails is one note. A
closing note counts what was applied and what was left out.

The Priorities page shows each repository's newest done planning run's `order` as the run gave it
([priorities-page.md](priorities-page.md#what-it-shows), `libs/server/engine-overview/plan-orders.ts`).

## Code

The code is in `libs/server/engine-queue/`, one file per step of the pass. `tick.ts` runs the
pass, `dispatcher.ts` decides when, `starter.ts` starts the decided runs, `close-out-main.ts`
holds a run after a merge while `main` is not green, and `merge-green.ts`
merges the gate-passed PRs, merging main into a conflicting one through `merge-main.ts`, and
`live-red-main.ts` reads main of each live project, `seed-sync.ts` files an app's Seed sync,
`library-upgrade.ts` its library upgrades, and `trouble-pushes.ts` sends the trouble pushes, `tick-outage.ts` the one when no tick commits, and `standstill.ts` the standstill pushes. A release in code moves through `release-bump.ts`, `release-tag.ts` and
`release-publish.ts`; `release-stop.ts` holds how each of them retries, waits and fails, and
resolves a failed release, and `landed.ts` settles the item or hands it to a lead. The tick takes no runner but the dispatcher's pin bump (`pin-bump.ts`); `engine:tick` may
run `gh`, `/usr/bin/cat` and `gitleaks` and nothing else (`--allow-run=gh,/usr/bin/cat,gitleaks`),
and write only the runs folder, where `gitleaks` reads each answer it scans. Tests sit beside the
code, and the
`engine-queue` and `engine-dispatcher` integration tests in `tests/integration/` run on Postgres.
Code outside the folder imports its `+lib.ts`, whose module doc lists the exceptions.

## Next

- [Engine waiting](engine-waiting.md): what the tick reads as waiting on the owner.
