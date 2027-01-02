## One pass

First, before the pass takes its lock and before the stops, **what waits on the owner**: GitHub's
"Waiting on you" read, at most every 10 minutes, mirrored into asks, and the run decisions whose
item moved on closed ([engine-waiting.md](engine-waiting.md#the-tick-step)). It never fails the
pass; what it did is the output's `waiting`.

A repository is **owed** a search (`gate_sweep.owed`) when the merge part of a pass that searched
it is dropped, or a deploy refuses its merges, unless a newer full search has run since. A sweep
that finds no full search due searches only the owed repositories, merges only in them and leaves
the last full search's time alone. A full search covers and clears them. A search of owed
repositories that fails is not asked for again: the next full search covers it. At most one merge
runs per repository: passes of one dispatcher share one lock session, and a set in the process
stops two of them from merging the same repository.

Then, also before the lock, **the gate sweep** reads GitHub, as the old engine's
`adoptGatePassed` does, at most every 10 minutes and never while the pass is paused (by the own
pause with a live project, else by the old engine's), nor while GitHub's requests
[run low](queue-dispatch.md#when-githubs-requests-run-out). It stores the sweep's time first, so an
overlapping tick reads nothing, then lists every open PR the owner opened in an owner repository
(`gh search prs`, at most 1,000, GitHub search's maximum) and reads each one (`gh pr
view`). A PR is found when the owner opened it and the owner's newest `<!-- agent -->` comment
with a `<!-- gate-passed <commit> -->` marker names its head commit, with no newer agent comment
saying the gate failed; comments by other accounts and the owner's unmarked ones do not count.
The dispatcher leaves pull requests that require a merge commit out of the squash queue.
Its item is its one closing issue in its own repository, else the PR itself. GitHub lists a renamed
repository's PRs under its new name, while the engine keeps the old one (`queue_projects`, queue
items, red mains), so when a listed repository is not registered, the sweep looks up the current
name of each registered project listed under no PR (`gh api repos/<repo> --jq .full_name`), and a
PR of a repository a project was renamed to is found under the project's name, its item too, and
keeps the new name as `listedAs`. When two registered projects were renamed to the same repository,
the PR is found under the one off shadow mode, else the first by name, so merge on green merges it
and does not only say what it would do. GitHub answers later reads under the old name, and
`gh pr merge`
finds the PR through it, but it lists closing issues and other PRs' closing issues under the new
name, and a run stored its PR under the name `gh pr create` printed: merge on green maps each such
ref to the old name (`underRepo` in `refs.ts`) before comparing it, as the queue build does with
"blocked by" lists. A failed search, a failed
lookup or read of one PR adds a line to the output's `queue`. The sweep continues with the other
PRs and never fails the pass.

If the pass fails or the dispatcher stops before the tick commits, the tick releases its own
sweep time so the next pass can read the PRs again. It also releases its time when the pass
finds a pause that stops the merges. A sweep that could not list the PRs keeps its ten-minute
wait after a failed pass or a pause. A tick that skipped the sweep or whose time a
newer sweep replaced leaves that sweep's ten-minute interval intact.

Then, still before the lock, the owner's answers are posted on their issues
([below](queue-answers.md#answers-posted-on-github)),
and `needs-decision` comes off issues with [answered decisions](queue-answers.md#answered-decisions)
once no other decision or question needs an answer, and off issues a run recorded as done
([below](queue-review.md#recorded-evidence)).

The rest runs under the tick's lock, a Postgres session lock; another tick running at the same time
makes this one answer `another tick runs` and write nothing. The lock is a session's, not a
transaction's, so the pass holds no transaction while it reads GitHub, Woodpecker, JSR or the load:

1. **Start writes**, one short transaction: expired claims are queued again and the owner's answers
   and recorded evidence are applied. They stay when the pass fails later, so an answer is applied
   once and never lost with the pass.
   [Answered review questions](queue-review.md#answered-review-questions) are
   applied here too.
2. **Start reads**, one read-only `REPEATABLE READ` transaction, so everything the pass decides on
   comes from one moment, and a mirror pass is seen whole or not at all.
3. **GitHub, CI and the load** are read and the pass decides, all in memory.
4. **The save step**, one short `READ COMMITTED` transaction. When it fails, or a stop comes before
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
the rescue's lease extension included, so the check sees each change. Only the skip reasons of
the save step keep `updated_at`. They are checked the same way. A row changed during the pass
keeps its last reason. Every other row gets its new one. The pass never inserts again a row another
process deleted, and an item new to the pass loses to a row another process made for the same issue.
The pass changes a carried
row and a landing (after a merge, a release or a watch) in memory, decides on them, and writes them
in the save step, which writes, in this order: the gate and red main records, the
repository ids and names, the carried holds, the alias moves, the landed merges with their
releases, the landed releases, the landed watches, the changed queue rows, the links moved to
their registered names, the blocker links and the plan's hashes. A pass that stops early (a pause,
a full lead ceiling) still writes its carry and landings.
What the pass logs:

- an alias row it renames or deletes: `kept <alias> as it changed during the pass`. The row is left
  out of the rest of the pass, and the next pass tries again.

- a queue row it saves, carries, lands after a merge or a release, or clears of a settled watch:
  the line `kept <item> as it changed during the pass`, once. A merge it did not land records no
  release. The pass's `skipped`, `waiting` or `dropped` decision about that row is not recorded
  either. A row whose carry or landing was refused starts nothing: the pass drops its `start` and
  its lead slot. A start of a row only the final save refused is still recorded,
  as the start's own claim checks the row again.
- a `carried <item> from the old queue: …` or `landed: …` line only for what the save step wrote.
- a blocker link: `kept the links to <blocker> as one changed during the pass`, or
  `kept the link <item> → <blocker> as it changed during the pass`. The pass writes a link only
  while its `at` is still the one it read at its start, and adds one only if none is there.
- links under a former or current name
  ([Renamed repositories](queue-inputs.md#renamed-repositories)):
  `moved N links to their registered names`, and `kept N links as they changed during the pass` for
  those left for a later pass.
- a red main's record in `tick_red_mains`: `kept the red main of <repo> as it changed during the
  pass`. The pass writes or deletes only a shadow row with the pipeline and fix issue it read,
  and changes its history only then. If Live claimed it, the pass drops its pending release.
  A record already deleted stays deleted; the pass says so only when it meant to
  write it, not to delete it.
- a lock it could not release, after its connection dropped:
  `could not release the tick's lock: <error>`. A pass that failed loses this line.

Any other database error still fails the whole pass, which starts nothing.

1. **The gate-passed PRs**, before the stops, as the old engine adopts them at any limit. A PR
   head adopted before is left alone. A PR [held by a run](queue-merge.md#merge-on-green) is
   `skipped` (`gate-sweep left <pr>: a run holds <ref>`) and not recorded,
   so the next sweep tries it again. Any other is
   a `would_start` row at rank 0 whose reason starts with `gate-sweep:`, recorded in
   `gate_adoptions`. These rows take no lead slot and change no queue item. The dispatcher merges
   the PR of a live project ([merge on green](queue-merge.md#merge-on-green));
   the old engine merges the others
   in code once their checks pass.

   **The red mains** come next, also before the stops, because the old engine's `mergeReady` runs
   before them too. This step covers the repositories in shadow mode only: a live project's red
   main is the dispatcher's
   ([a red main of a live project](queue-main.md#a-red-main-of-a-live-project)), so
   its mirrored row is ignored and its `tick_red_mains` row is never rewritten or deleted here.
   This protection follows a streak the dispatcher claimed even after its project leaves Live.
   Only the dispatcher can end it when monitoring resumes.
   While the pass is paused (by the own pause with a live project, else by the old engine's) this
   step does nothing at all: no row, and `tick_red_mains` stays as it is. Otherwise it compares the
   mirrored `engine_red_mains` with `tick_red_mains`. A repository with no recorded row, another
   pipeline, or a recorded fix issue the mirror no longer shows opens a new streak: one
   `would_file_fix` and one `would_alert` row, whatever the mirror's `issue` and `alerted` say,
   because the mirror usually first shows a streak after the old tick already filed and alerted. A
   fix issue appearing on a recorded streak is stored with no row. The row's `since`, when the
   streak began, moves only with a new pipeline: a new fix issue on the same pipeline keeps it, as
   main stayed red. A shadow streak the mirror no longer shows went green: its row is deleted
   and one `would_release` row records when the streak ended. Older passes can also show
   `would_hold_merge`. The tick now reads only which queued or waiting issues have pending
   merges. They keep their ordinary queue decision even when the merge details are unreadable.

   The tick uses unfinished mirrored releases to keep their issues out of the running order.
   Older passes can show `would_hold_release` and `would_release_step`. Their stage history in
   `tick_release_steps` stays unchanged. [Live releases](queue-releases.md) use `queue_releases`.
2. **The stops**, in the old engine's order: paused, the overall ceiling reached. No dollar amount
   stops a whole pass. The first that holds is one `stopped` row, and the pass ends. No usage
   percentage stops a pass or holds a project. An account with no sign-in, a pause or a refusal
   still running holds only its projects, and only while no other account of their group can take a
   run. Their items record `its account is held: …`
   ([Accounts](queue-dispatch.md#accounts)). A group whose projects spent its daily limit today
   holds only its projects, which record `its group is held: …` ([A group's daily
   limit](engine-budget.md#a-groups-daily-limit)).

   **The load hold** comes next and does not end the pass. It holds when the host's CPU pressure
   (`some avg60` in `/proc/pressure/cpu`, Docker's CI jobs included) is above the CPU limit (default
   40, 0 for off; an invalid limit reads as the default). A pass with a live project reads the limit
   from `engine_load_limits` once a row is there
   ([Set the CPU limit](queue-limits.md#set-the-cpu-limit)). A
   pressure that cannot be read never holds. It holds new work only: a held pass starts no planning
   run and skips every queued item as `held: <why>`, except repairs and finishing runs, which start
   as in any other pass:
   - parked continuations;
   - items with a handoff or a merge to finish (`merge_after` or `merge_stopped`) that are `queued`,
     or `waiting` and queued again by `requeueWaiting` in the same pass;
   - the queued fix issue of a red main (`tick_red_mains`);
   - merge on green's lead runs on a red, conflicting or stuck pull request, which start after the
     tick (`leadRoom`, `merge-green.ts`).

   They are what lets the queue empty, so holding them kept the machine busy for longer
   ([spy4x/issuemill#2585](https://github.com/spy4x/issuemill/issues/2585)). Every other start check
   still applies to them: the ceiling, the project's lead limit, account and group holds. The pass
   ends with one `stopped` row that says why and how many it let through, unless a full ceiling or
   step 4 ends it first. Each held pass adds a row to `tick_load_holds`.

   The CI backlog holds nothing. A pass that nothing held or stopped reads it once from Woodpecker's
   queue (`/api/queue/info`) and records it
   ([What a pass writes](queue-waits.md#what-a-pass-writes)).

   **The focus** is the list of repositories a pass reads and plans: all registered live projects
   and registered shadow projects with positive limits, in priority order
   ([Set the priorities](queue-limits.md#set-the-priorities)). It
   gives no project a place before another; [the ranking](queue-limits.md#the-ranking) does that.

   `engine:tick` and `engine:dispatch` read the CPU pressure through `/usr/bin/cat`, with a 2-second
   deadline, so they need no extra read permission. A read that fails counts as unreadable.
3. **The parked runs**, oldest first: top-level lead runs that ended `parked` with a
   handoff, that the old engine's queue did not claim, not yet continued and refused fewer than
   twice, plus the new engine's own continuations that parked again. A run whose chain holds two
   continuations already stays parked with a `skipped` row. A full ceiling ends the pass with a
   `stopped` row. A run whose project has no lead slot is `skipped` before anything is read from
   GitHub. A run the old engine would refuse (a
   model it does not know, another writing run in its folder, another run on its issue, an issue
   not by `ENGINE_OWNER`) is `skipped`; else `would_continue`, which
   takes a slot unless some project is live, since it never launches. On a live project the
   issue's state is read first, and a run that may go gets `continue` instead ("Parked runs on a
   live project" below). A continuation is never exclusive and never an unblock item, and a queued
   exclusive item does not hold it, but a claimed one does. A ceiling that the continuations filled
   ends the pass here.

   With focus projects, their parked runs go first within each
   [weight group](queue-limits.md#the-ranking). A weight 0 project's parked runs and planning
   run wait until the weighted queue has had its turn. Outside runs with room wait until after
   their group's queue, oldest first. If the two-start cap held back a focus item in that group,
   its outside runs stay parked until another pass, even with spare slots (#2360). This costs no
   refusal or slot. A cap holding weighted work also defers the entire spare group. With no
   focus, parked runs keep their original order within each group.
4. **No project in focus** is a `stopped` row, and the pass ends.
5. **The queue**, planned again from GitHub only when a focus project is drained, there is no plan
   yet, the list of focus repositories changed, a focus repository's current milestone or the set
   of the owner's open issues in it changed, the set of `p1-critical`, `p1-tooling` and `p2-high`
   tooling candidates changed, or the plan is 7 days old. A project is drained when no queued item
   is in its own repository and its plan would add one: a candidate with no row or a dropped one.
   The line reads `planned N item(s): no queued item in <owner>/<repo>, …`. Another project's queued
   item does not count, so one busy project never leaves another waiting (the old engine looked at
   the whole queue). Otherwise the queue keeps its order: an issue whose `needs-decision` label is
   removed waits for the next plan.

   If a focus or tooling repository cannot be read, the pass logs `gh could not read <owner>/<repo>`
   followed by a safe category such as `GitHub: access refused`, `GitHub: timed out` or
   `unexpected error`. Queued and waiting items show that reason until the next successful read.
   The pass counts one skip for the project regardless of category. Only shadow projects save
   that decision. Unread items sit out
   planning, wakes and starts, but the pass still follows their stored waits so readable blockers
   keep their place and handoff. A repository also used for tooling is read only once.
   If every focus read fails, the pass fails with the first error.

   Before planning,
   a live project's items whose stored merges landed leave merging ([Merges that
   landed](queue-releases.md#merges-that-landed)). Next, the pass reads the state
   (and an issue's labels) of every issue a waiting item waits on, then of the other
   issue of each open `related` link in `issue_links` (the one recorded longest ago first) and of
   each open link the pass moves to its registered names, in one
   GraphQL call per 100 issues (one call after another, the blockers first by the lowest ranks; a
   call that fails adds one line and its issues count as open until a later tick) and records it
   in `issue_links`, for each recorded link to that issue of either kind and for each waiting
   item's own, so the report and the run page read it with no GitHub
   call of their own. A link that already says the same is not written, except that an open
   `related` one takes the pass's time once its own is 10 minutes old, which keeps the oldest-first
   turns going. Then each waiting or blocked item whose own issue is closed is dropped
   as `closed`, with
   what it waited on and its handoff: the owner's open issues of its repository were just read
   (fewer than 1,000, so the list is whole) and do not hold it, no parked run stored merges for
   it, and GitHub, asked for that one issue, answers it closed or gone.
   An issue moved to another repository is
   missing from the old list but still open through GitHub's redirect, so its item stays `waiting`
   (`kept <issue>: its issue is open elsewhere (moved)`); a failed read keeps it until the next
   tick. Without
   this a closed issue's item that waited on an open one stayed `waiting` for good. Then each
   waiting item whose issue
   the owner changed on
   GitHub after its row, every one of whose blockers that call found closed, one of whose JSR
   refs is met, or whose start date arrived
   (see [Condition wakes](queue-waits.md#condition-wakes)) is
   queued again. An open or unread issue hold in the current queue defers a condition wake,
   including its pin bump, even on later passes. The owner's changes are an edit of the body
   or title, a label added or removed,
   and a comment or an edit of a comment. Nobody else's change counts,
   nor does a mention or a cross-reference. While an item waits on a JSR version that is not
   published, a comment alone does not queue it, and his other changes do. These checks require
   the issue's `updatedAt` to be later than the row's last write. Removing a "blocked by" link can
   leave that time unchanged. Each pass also checks one dependency wait in each queue (current and
   old), rotating by issue name. The latest removal of that blocker must be by the owner after
   the write. A tie with another or unknown actor keeps the link. The pass checks current links
   and declarations before dropping it, then evaluates the remaining waits as usual.
   The GraphQL call (`owner-change.ts`) reads the newest 100 comments and,
   apart from them, the newest 100 of the other events. The answer is reused for up to an hour
   while `updatedAt` stays the same, except that a probe refreshes a possible owner removal.
   A failed read counts as no change, is a line of the pass's
   output, and the next tick reads again. When the call that reads the blockers
   fails, the pass logs one line, records nothing and queues no item again for its blockers.
   Then every waiting row meets the one rule of
   [What a waiting issue waits for](queue-waits.md#what-a-waiting-issue-waits-for),
   which queues it again once
   nothing it waits on moves. In the repositories the pass works on, that rule also queues the rows
   whose blockers are all closed, since it first reads what else blocks them.
   A new plan never moves a queued item with
   a merge to finish to `waiting`, and does not drop one with `merge_after` or with merges a parked
   run stored that it no longer lists;
   `merge_stopped` alone does not keep an unplanned item. An `in-progress` issue is no candidate
   unless its claim is stale (no
   new label, no commit on an open pull request of its repository that works on it, and no commit
   on an open pull request the repository's owner opened that references it from any repository
   (a commit dated in the future does not count), for 24 hours; no claim comment
   by the repository's owner, with "working on it" or a
   session or run id, for 48 hours; and no running run works on it),
   the old engine's queue claimed it, or its item in the new queue names a run. The plan is
   the old engine's (`p1-critical`, `p1-tooling`, `p2-high` tooling fixes, the due-first
   milestone, else the backlog, in the planning run's order; `p4-low` and `p5-someday` outside
   milestones wait for the owner and are not planned in the backlog). A tooling repository's issues
   join only the plan of the first focus repository of the same group, so they rank in
   that plan and a planning run, which signs in as an account of its project's group, never reads
   or orders another group's issues. A repository's group is that of the project whose repository
   it is; repositories with none (the shadow plan, which reads no groups) count as one group.
   With no focus repository in its group, a repository's issues are planned nowhere.
   A lead run signs in as an account of its issue's own repository's group whichever plan holds
   the issue
   (`libs/server/engine-runs/lifecycle.ts`). A `p1-tooling` issue of the planned
   milestone keeps its place but takes the source `milestone:<title>`. The plan moves past a
   milestone whose open issues are all settled: waiting or claimed in this queue, claimed in the
   old one or worked on by a running run, or `blocked` or `done` in the old queue.
   A completed item returns to planning when GitHub still shows it open and its latest
   reopen happened after the last lead ended. The pass checks up to 100 issues per query.
   An edit, a comment or an unreadable history leaves the item done. When the plan picks it,
   the item gets its current rank and title and loses the previous run's handoff and merge steps.
   New issues are queued,
   items the plan no longer holds are dropped (an item that continues an
   [unfinished pull request](queue-pulls.md#unfinished-pull-requests) stays,
   and so does one its repository's list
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
   name ([Renamed repositories](queue-inputs.md#renamed-repositories)). Then
   each condition wake queues its issue. Every tick, planned or not, what
   a waiting focus item waits on in another repository is queued first as an unblock item (source
   `unblock:<item>`, rank 0), outside its project's lead limit, unless its project is not
   registered (no run can start for it, so a queued unblock row it has is dropped as `no longer a
   candidate`). A blocker in the item's own repository is
   queued as an unblock item too when it has no row, a dropped one or a stale `in-progress` claim:
   a row dropped while its claim was live comes back by itself only at the next replan, up to 7
   days later
   ([spy4x/issuemill#1651](https://github.com/spy4x/issuemill/issues/1651)). The `exclusive`
   label is copied onto the items; one a full list does not hold keeps what it had. An exclusive
   item that waits after a run holds its project, but not what it waits on, directly or through
   queued and waiting items of any project, unless it is running now. A queued exclusive item that
   never started then does not hold that blocker either
   ([spy4x/issuemill#2227](https://github.com/spy4x/issuemill/issues/2227)).

6. **Planning runs**: each focus repository with two candidates or more, whose last planning input
   is missing, 7 days old, or at least 12 hours old and lacking one of them, and with no planning
   run of its project running. Till then code ranks a new candidate, as the old tick does
   ([spy4x/ringmaster-prototype#414](https://github.com/spy4x/ringmaster-prototype/issues/414)). No
   lead slot is `skipped`; else `would_plan`, or `plan` on a live project, which takes a slot.
7. **Each item already `waiting`** gets one `skipped` row before the walk below, which says since
   which day it waits, and for what: `it has waited since 2026-12-27 for acme/shop#9 (queued)`
   ([What a waiting issue waits for](queue-waits.md#what-a-waiting-issue-waits-for)).
   It takes no slot and counts
   in no total, so the pass ends as it would without the row. A live project's is no row, but its
   `queue_items.skip_reason` ([what a pass writes](queue-waits.md#what-a-pass-writes)).
   A lead run that ends
   `waiting` with no wait says so in the row's `reason`, before the run's summary.
   **Each queued item**, by rank (on a pass with a live project, in the order of
   [the ranking](queue-limits.md#the-ranking)), then gets one row. Inside a project, each
   `p1-tooling` or `tooling` item ranked before the project's last queued `milestone:` item is tried
   right after it (`milestone-first.ts`), so startable milestone items take the project's free lead
   slots first and tooling items fill what is left. Unblock items go first within a project. A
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
   - `skipped` before taking a slot when a lead parks twice in a row and leaves a handoff without
     a valid merge, watch or issue wait and without rescue work. The queued row keeps a retry time
     in `lease_until`, 30 minutes after settlement. The skip names that time and the summary.
     A wake or a merge continuation takes precedence. Otherwise the handoff is eligible again
     at the retry time, even if the lead changed the wording;
   - `skipped`, next, before any slot or the ceiling, in a project in shadow mode
     ([A live project owns its queue](queue-inputs.md#a-live-project-owns-its-queue)):
     its old queue row is `done`, `blocked` or
     `waiting`, which the reason names (`the old queue holds it done`), so it takes no slot. The
     old tick starts only `queued` items, but first queues a `waiting` one again when its issue
     changed after the row's `updated_at`, an issue in its `waits_on` is closed, a JSR version in it
     or a newer one is published, a pipelines hold in it is met or a start date in it arrived. This
     pass does not skip an item it finds so, but of the changes to its issue it counts only the
     owner's, by the rules of step 5
     ([spy4x/ringmaster-prototype#394](https://github.com/spy4x/ringmaster-prototype/issues/394));
   - `skipped`, checked next, on a pass with a live project: its project is stopped
     (`project_stops`, [engine-projects.md](engine-projects.md#stop-a-project); reason
     `its project is stopped: <reason>`; a deleted group's project reads the same way, the reason
     `group <name> was deleted` unless the owner stopped it by hand);
   - `skipped`, checked next: no lead slot (its project's limit, which never holds back an item
     with `merge_after` or a watch that passed, or an exclusive item holds the project);
   - `skipped`, checked next: the pass already started 2 new items (`START_CAP`), and this one has
     no handoff or merge to finish (reason `held: at most 2 new start(s) per pass`). This holds on
     every pass, whatever the CPU pressure, because pressure is an average that lags the starts, so
     a pass cannot see the load it adds itself. A red main's fix counts as new when it has no
     handoff or merge to finish. Planning runs, continued parked runs and repair runs do not count;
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
     ([Condition wakes](queue-waits.md#condition-wakes));
   - `waiting`, checked before the blockers: a `Needs pipelines:` line in its body is unmet
     (`Needs pipelines: 20 green pull_request_metadata in spy4x/seed after 2231`, after an
     optional quote, list marker or bold mark, outside fenced code; a lowercase event, a count of
     1 to 200). Its reason and `waits_on` list the unmet pipelines holds, and a met hold wakes it
     ([Condition wakes](queue-waits.md#condition-wakes)). A run that ends `waiting`
     stores issue and JSR refs or a measurement sample. The check reads the body again
     when the item comes back;
   - `waiting`: it is blocked by open issues (GitHub's "blocked by" and its "Needs first" and
     blocker lines), listed in `waits_on`. "Needs first:" counts only at a line's start or after a
     full stop, `!` or `?`, so a sentence that quotes it names no blocker. A pull request counts
     only when such a line names it; one its texts merely mention holds nothing. Of these, only the
     ones that hold it by
     [What a waiting issue waits for](queue-waits.md#what-a-waiting-issue-waits-for) count,
     and an issue the next pass would queue as an unblock item. Its reason is `blocked by <refs>`.
     One GitHub does not answer for skips the item (reason `gh could not read <ref>`). An item with
     a merge to finish skips this check and the two above: its gate passed with those issues open;
   - `skipped`, for a run after a merge: `main` of the issue's repository, or of a repository of
     the merged PRs in the handoff's last `## After the merge` section, is not green or cannot be
     read (["Merges that landed"](queue-releases.md#merges-that-landed)), so it takes no slot.
     Each repository's
     `main` is read at most once per pass;
   - `skipped`, after the blockers: a pull request its handoff names (`owner/repo#n` or a GitHub
     URL) still has checks running (reason `checks still running on <urls>`), so it takes no slot.
     A `gh` error or unreadable output counts as not
     running;
   - `skipped`: another run works on it (reason `another run works on <its reference>`): under the
     same reference in any letter case, or one of the two is a pull request that closes the other,
     or both close one issue (`overlap.ts`). GitHub is read only while another run has an issue; a
     failed read skips the item (`gh could not read what <ref> closes`) until the next pass;
   - `skipped`, for new work on a live project (no handoff, no merge to finish): an agent removed
     `manual` or `needs-decision` and the owner has not commented since (reason ``an agent removed
     `manual` on <time>; held until the owner comments``, `owner-held.ts`). The owner and agents
     share the account `ENGINE_OWNER`, so the newest removal of either label
     counts as an agent's when a
     `ENGINE_OWNER` comment starting `<!-- agent -->` came within 10 minutes of it;
     the owner's click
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
     untouched for longer holds nothing; nor does the engine's own [return to published
     libraries](queue-main.md#linked-libraries), from the branch `chore/library-bump-<n>` of the
     issue's own repository), or else the owner's claim comment (the stale check's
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
     would. An item whose `in-progress` claim is stale says so in its reason; an unblock item in a
     repository outside the focus, or an item that continues an unfinished pull request, checks its
     own claim. The reason of an item a condition woke starts with `woken: ` and names the
     condition. A `start` of new work (no handoff, no merge to finish) reads the issue's newest 100
     cross-references first, in one GraphQL call (`referenced.ts`): when a merged pull request the
     owner opened in one of his own project repositories references it, the reason ends `; a merged
     PR references it: <owner/repo#n, …>` (at most 5 named), and the lead brief tells the run to
     verify the issue and close it before any implementation, because a fix PR without a `Closes #n`
     line leaves its issue open
     ([spy4x/ringmaster#606](https://github.com/spy4x/ringmaster/issues/606)). Open and
     closed-unmerged pull requests do not count. A failed read adds no note, so the item starts as
     before, and is a line of the output's `queue`. A `would_start` reads nothing.

   A full ceiling ends the pass with a `stopped` row. A pass that would start no queued item ends
   with a `stopped` row too; a gate-sweep row does not count as a start.
