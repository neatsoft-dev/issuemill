### Merge on green

After its starts, the dispatcher's per-repository merge chains
([When a pass runs](queue-dispatch.md#when-a-pass-runs)) merge the
gate-passed PRs its sweep found, without a lead run (`merge-green.ts`). The merges walk every open
PR of every live project and can take ten minutes, while a merge never frees a slot the tick
already decided on, so the decided runs start first, and the next pass, which may start more, does
not wait for them either (spy4x/ringmaster#1255). The merges use only the lead room the tick left
after reserving its own starts, so a lead run merge on green starts takes no slot a decided start
needs; each merge that wants a lead run counts the runs running at that moment, read again, since
a later pass may have started some, and an unreadable read holds the run.
Only the dispatcher does this: `engine:tick` merges nothing, and no GitHub write
happens inside the tick's transactions. The tick hands over a PR only when the pass is not paused,
no running run holds it, and the pass did not just decide to start or continue work on it.
A run holds a PR it links or records, a PR it works on directly, and any PR that closes its issue,
names it with `Refs #n` in the body or appears in that issue's queued merges. A reference alone
does not make the PR close the issue.
Only PRs of active projects enter merge review.

A retired combined PR (`[Batch]` title or `batch/` branch) never enters the squash queue.
While it is open with `manual` or `needs-decision`, the sweep holds the source PRs listed in its
generated body, even after a push. Clear both labels or close the combined PR to let the sources
proceed on their own checks. If the sweep cannot verify a possible hold, that repository waits
for another sweep. A saved merge for the combined PR returns to a lead with its follow-up steps
when the usual grace period ends and no other PR in the item can still merge.

#### Merge trains

A single ready, gate-passed PR still merges immediately via squash with zero wait. When a live
project has `merging` on, `manual-only` off, `main` green, merge commits enabled on GitHub
(`allow_merge_commit`), and no active train PR (`[Train]` title or `train/` branch), merge on
green (`merge-train.ts`) can combine at least two eligible gate-passed owner PRs that are queued
behind `BEHIND` or held by a push wait when `merge-all` is off.

Eligible PRs are ordered oldest first (capped at 10), excluding drafts, `[WIP]`, owner labels,
active lead runs, outdated gates, `.github/` changes, and heads previously marked
`RedAct.TrainFailed`. Assembly runs in a scratch worktree with `git merge --no-ff --no-edit` so
source commits keep their history; any conflicting candidate aborts and is skipped, any
candidate that repeats an identical edit to the same base lines alongside separate edits in that
file is deferred to a single-PR update, and fewer than two clean merges fall back to single-PR
handling. The train PR opens on `train/<base>-<ts>` with
the hidden `<!-- issuemill-merge-train -->` marker, the included PR heads, and exact `Closes #n`
lines for same-repo issues.

Before refreshing a train base (`BEHIND`, overlap, new migrations, or a base-modified merge error),
the engine skips the refresh and closes the train without recording `RedAct.TrainFailed` if any
listed source PR has merged, closed, or moved off its manifest head (confirming missing or stale
snapshots via a fresh read, and forcing fresh reads after a base-modified merge error). A missing
snapshot or failed read alone never closes the train; it holds until a source can be read.

Before merging a green train PR with `--merge`, merge on green checks for overlapping edits and
overlapping migrations gained on `main` since the train branched off (refreshing on a hit) and
re-verifies every listed source PR freshly from GitHub and git (state, owner, labels, active runs,
exact head, gate marker, issues, exact clean merge trees, and zero `.github/` paths including
renames). Only
PRs carrying `<!-- issuemill-merge-train -->` are managed by the engine; hand-made or owner-labeled
train PRs are never closed or deleted. On a real CI failure, repeated cancelled CI, refresh cap,
merge-failure cap, or two-hour pending timeout, `RedAct.TrainFailed` is recorded per source head
before closing the train so unaffected PRs return to the single-PR queue without looping. After a
forced base refresh, an engine-managed train reserves its base branch for up to 30 minutes
(`MAX_TRAIN_RESERVE_MS`) so ordinary ready PRs wait while the refreshed head runs CI; red-main
repairs, other repositories or base branches, and PR inspection keep moving. After a
`--merge` landing, each unchanged source remote branch is deleted and runs `closeOut` and
`closeNarrowed`.

Each project has its own merge switch (`queue_projects.merge_on_green`), off on a new project, so
its first green PRs wait for the person to look. While it is off, a green, gate-passed PR that
would merge stays open, with the line `<repo>#<n> held: merging on green is off for this project`.
Everything before the merge still happens: `[WIP]` is dropped, a stale Woodpecker status is
reposted, a red pipeline is restarted, a lead run is started for a red or stuck PR,
and main is merged into a conflicting one. A release's
bump PR is held too, until a person merges it
([The release's merge and tag](queue-releases.md#the-releases-merge-and-tag)). The
switch is set with `engine:settings set merge-on-green on --project <name>` or the `merging` key
of `engine.project.checks` ([Set a project's checks](engine-projects.md#set-a-projects-checks)).
The migration `t_2026_12_03_220223_queue_projects_merge_on_green.sql` turned it on for every
project that existed then, so they merge as before.

`manual-only` overrides both `merge-on-green` and `merge-all`. A reviewed PR waits for a
person even if it was queued before the switch changed. Both the dispatcher and the release
worker check the setting again before asking GitHub to merge. A merge already sent to GitHub
cannot be recalled. The next pass recognizes a human merge and continues any steps after it.

A project stop ([Stop a project](engine-projects.md#stop-a-project)) holds every PR of the
project without reading it: no fresh read, no read of main, nothing written. Each stopped project
logs one line, `merge-green: held <n> PR(s) of <project>: its project is stopped: <reason>`, and
the first pass after the stop is cleared reads its PRs again. A project whose group is deleted is
held the same way, its reason `group <name> was deleted`, until the group is restored or the project
moves to a live one. A group at its daily limit holds no PR: its finished work still merges.

The old engine must be stopped, as for a start: one `systemctl --user is-active
runs-dashboard.service` per pass with a live PR, and anything but `inactive` or `failed` refuses
every live PR of the pass with one `merge-green: refused` line; so does a fresh deploy marker or a
deploy hold, as for a start. The pass requests snapshots of the candidate PRs
no live lead run holds, across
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
`red_diagnoses`, so a restart of the dispatcher does not. A pass writes only the diagnoses it added,
changed or removed, all or nothing, so another repository's rows stay as they are. A pass for named
repositories that finds no candidate after a search with no failure removes their rows. A head
whose red checks a fresh read can all drop is never held this way, nor held from its snapshot as red
while it waits for a merge of main. A diagnosed head that now conflicts takes the conflict path.
A mergeable PR still waiting on checks at the gated head
can hold without separate reads of the PR and main. Its pending clock runs as usual and
Woodpecker checks its live pipelines for redundant work. Once the title loses `[WIP]`, cleanup
cancels pending or running `pull_request` and `pull_request_metadata` pipelines on earlier commits.
This frees slots when a push leaves the previous title edit's full run queued. The list and a
fresh pipeline read must agree on the commit and identify this PR by its `refs/pull/<n>/head`
or `refs/pull/<n>/merge` ref. On the current head, cleanup cancels wip-only runs and cancels
duplicate full runs only if the kept run can still replace every full check.

For a head held from the batch the pass does not wait for its cleanup before it inspects the next
PR. Up to 4 such cleanups run at once across all lanes. When all slots are busy, the next free
slot goes to the oldest waiting cleanup, including those skipped on earlier passes. A PR keeps
its place only if the same head qualifies again. This order does not affect merge turns.
On abort or at the 40-second action cutoff, the pass starts no more queued cleanups and waits
for those already running. A cleanup after an individual read finishes before anything else
happens to that PR.

The batch can also hold green heads blocked by main and red heads whose failed steps all
failed on main. The pass reads main’s failed steps once per deciding commit.

A failed wip check blocks the merge.
It may be the only run that compared migration names with main. With a full CI status present
(`ci/woodpecker/pr/ci`, `ci-browser`, or a single `ci/woodpecker/pr/woodpecker`), the
dispatcher ignores a wip error only when Woodpecker confirms a canceled wip run on this head
without failed steps or a timeout, including one canceled before it started. While Woodpecker
cannot answer for that error and the full checks are green, the PR is held and gets no red pipeline
lead run, only the [stuck one](queue-checks.md#a-stuck-pr) if that lasts.

A restarted wip run reports `ci`, never `wip`, so its old failure stays on the commit. The
dispatcher ignores it when each failed step's log shows a network fault and every full check came
from a direct restart of that run. Those full checks must still be green.

A PR that needs main merged into its branch, because it conflicts or is `BEHIND`, waits until after
the ordinary merges of the pass, and is read once more right before its update starts.

An incomplete read, a changed head or
a clock old enough for recovery sends the PR through the usual fresh read. Every merge still
checks the PR and each issue's closure state afresh. Within a pass, PRs in the
same repository share successful reads of the default branch and the open PR list. A successful
merge clears both reads for that repository before close-out. Closing a PR whose changes already
landed removes only that PR from the shared list. For a PR linked to an issue, the pass reads
all open PRs in pages of 100. PR numbers must be distinct and the total must stay the same.
A failed or incomplete read holds the merge. The next candidate retries. The list is incomplete
if any PR by `ENGINE_OWNER` closes more than 100 issues. Other authors' links are ignored.
A PR that fixes its repository's red main skips this list check.

After a merge, a fresh read of main can hold all remaining green snapshots in that repository
without reading each PR again. A red-main repair still gets its own decision. Once the pass merged
a PR of a repository, the first later `UNKNOWN` answer leaves the other PRs waiting to merge unread
until the shared wait, and the first `BEHIND` answer after that wait leaves the rest for the base
merge unread. Every merge still has its own fresh read right before it.

Each lane first settles every PR that its snapshot or a lead record decides, then handles the others
one by one, while the next two PRs' reads are already in flight. The dispatcher normally stops
reading new candidates after 30 seconds and starting individual actions after 40 seconds; past 40
seconds it still logs the PRs a push hold covers, which cost no read. It finishes each action and
its close-out. The limits count up to ten seconds of snapshot preparation so a slow GitHub response
still leaves time to act. The log includes the full elapsed time, a line with the batch reads and
each lane's time, PR count and single PR reads, and how many PRs are left for another pass, split
into those not inspected and those waiting for a turn. The dispatcher puts those unchanged heads
ahead of new arrivals next time, the ones not inspected first, and [continues at
once](queue-dispatch.md#when-a-pass-runs) when some were not inspected. A restart rebuilds this
order from the live queue.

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
| Its title starts with `[WIP]` and Woodpecker confirms a failed `wip` step on this head | Keep the title and handle the red pipeline below, including the one restart for a transient fault |
| Its title starts with `[WIP]` and has text after it | Drop `[WIP]` without waiting for a running, canceled or unreadable check. A later sweep checks the gate and full CI again |
| Only the project's [approval checks](queue-red.md#an-approval-check) are red and every other check passed | Held for the approval, also while `BEHIND` or main is red |
| Every check finished and one failed, with at least one check other than `*/wip` | A red pipeline, below |
| No checks, and the project allows merging without CI                           | Goes on to the rows below                    |
| No checks, only `*/wip` checks, or any check not green | Held; a stale Woodpecker status is reposted, and a head with only `*/wip` checks gets a pipeline triggered, below. With any check not green, a required check the head can never report [merges main in](queue-checks.md#required-checks) |
| A required check of the project is missing or not green                        | Held, naming it, or [main merged in](queue-checks.md#required-checks) when it can never report |
| The newest commit of main with finished checks is red, counting only checks of pushed code; `error` or `CANCELLED` alone under a newer commit, or failed checks that all passed on a newer one, are passed over, [below](queue-main.md#a-red-main-of-a-live-project) | Held, naming the fix issue, unless the item is that main's fix issue or the PR closes it among several |
| Main cannot be read (also when one of the commits read of it has over 1,000 checks, which are read 100 at a time), or none of those commits has finished checks | Held |
| One of its issues is closed as not planned or as a duplicate, or is gone      | Held, naming the issue                       |
| One of its open issues is labelled `manual` or `needs-decision`, even for a PR that fixes its repository's red main. | Held, naming the issue and label (`manual` first if both apply) |
| It has a linked issue and the open PR list or an owner PR's closing issues are incomplete; never a PR that fixes its repository's red main | Held until the list is complete |
| Another open PR by `ENGINE_OWNER` closes one of its issues; never a PR that fixes its repository's red main | Held, naming that PR |
| One of its issues, or its repository's open PRs, cannot be read                | Held                                         |
| `mergeStateStatus` is `BEHIND`                                                 | Main merged in after the pass's merges, one PR per repository at a time |
| It adds a migration and main gained an overlapping one since it left main     | Main merged in after the pass's merges |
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

Projects requiring `ci/woodpecker/pr/woodpecker` use `ci/woodpecker/push/woodpecker` on main
unless they also require `ci/woodpecker/pr/ci`. All other projects use `ci/woodpecker/push/ci`.
Only that project's push check counts toward the last finished push.

By default, when that check appears on any commit read of main, the dispatcher
merges at most one PR per pass or merge step
([When a pass runs](queue-dispatch.md#when-a-pass-runs)) for that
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
action limits without leaving ready PRs waiting.
Use `off` to restore one merge per green push. This leaves the required checks and
stopped projects alone.

In every project, with `merge-all` on or off, the dispatcher compares the PR's paths with what main
changed since the branch last took main, including both names of a renamed file. CI tests the branch
alone, so those changes were never tested with it. A shared path other than Markdown sends the PR
through the existing base update and fresh checks.

The dispatcher answers this, and the migration and workflow checks, from the project's main
checkout, fetching a commit it lacks. It reads main's tip for the last two from GitHub. When git
cannot answer (such as no checkout, a shallow clone, no common ancestor, or a failed or slow fetch),
it asks GitHub's comparison instead. Only there does a limit apply: when main changed something and
either side reaches 300 files, the PR also gets the base update. A failed comparison, or a tip that
moved during the migration check, holds the PR.

The main watch cancels older pending or running push builds only after matching the newest push
to GitHub's main tip. Until that push is green, the oldest unfinished build keeps running, so main
still gets results when merges come faster than CI. It leaves deployments, other workflows and
unknown steps alone.

The fix of a red main goes first. Then comes the pull request whose review passed first.
The first gate marker sets its place, so a later marker does not cost it that place.

A head that lacks main's newest commits but neither conflicts nor shares a changed file with them
merges as it is, without another CI run, when the repository allows it (`mergeStateStatus` is not
`BEHIND`): the owner chose merge speed over the rare case of two green PRs
that break main together, which the
fix-first rule on a red main then handles. When a repository requires branches to be up to date
(`mergeStateStatus` is `BEHIND`, or `gh pr merge` fails as out of date), or a head can
[never report a required check](queue-checks.md#required-checks), merge on green merges
`origin/<base>` into the PR's branch after its repository's merges
and moves its gate marker instead.
It does the same for a PR that adds a migration while the base branch gained an overlapping one
since the branch left it, because the PR's checks never applied the two together. Only `.sql` files
directly in a `migrations` folder count, and the rule goes by the branch point.

Two migrations overlap when one changes a table, view, function or other object that the other names
anywhere outside a comment. A constraint's name counts as a changed object. Two new tables that both
reference an untouched table do not overlap. These always overlap:

- a file not named by its UTC time (`YYYY_MM_DD_HHMMSS_`, with or without `t_`);
- a statement the reader does not know, such as `DO`, `TRUNCATE`, `DROP INDEX` or `WITH`;
- `execute` in a string or function body, or `cascade` other than after `on delete` or `on update`;
- an unclosed or nested comment or quote, a quoted name with other characters than letters, digits
  and `_`, a three-part name, or a file over 200,000 characters;
- `PARTITION OF`, `ATTACH PARTITION`, `DETACH PARTITION` or `ALTER TABLE ALL IN TABLESPACE`;
- a name or string written with `U&`, or a function or procedure given an `E'…'` string that holds a
  backslash;
- the same path added on both sides, or more than 50 files added by both sides together.

Indirect effects are not followed, such as a trigger that fires on another table's rows. Names that
PostgreSQL generates, such as `a_pkey` or `a_id_seq`, are not followed either. When
neither git nor GitHub can read the base branch and its files (GitHub cutting a file tree short
included), the PR is held.
The update (the merge, the push and what follows) runs off the pass, so the pass does not wait for
the network: it logs `merging origin/<base> into its branch off the pass`, and the update logs its
own last line when it ends. The repository's other ready PRs merge meanwhile.
A running update counts
towards the limit on full CI runs.

PRs that are only `BEHIND` update one at a time per repository, the first in merge order first,
because the first merge makes every other update stale and each costs a full CI run. The others log
`held: it is behind the base branch, and the update of <pr> goes first`. The updated PR keeps the
turn while its update runs, at most 35 minutes (45 where the project may merge with no CI), and
then while the checks of the head it pushed run, at most 45 minutes. After a restart the engine
reads the time of the push from its own gate
comment for the current head. The batch read holds a PR's first 20 comments; a fresh read of the PR
finds a later one. An updated PR that is no candidate of a later pass is read once in that pass and
keeps the turn by the same rules, unless its project is stopped; after a restart it holds no turn.
The PR gives the turn away at once when it merges, is red, conflicts, is a draft or `[WIP]`, is
labelled `manual` or `needs-decision`, has an issue that is labelled `manual`, gone, or closed as
not planned or a duplicate, or is green and still held by anything but main's push or an `UNKNOWN`
answer. A PR whose update pushed nothing at this tip of main goes after the others.
These do not wait for the turn: the fix of a red main, a PR that
changes a file main changed since it branched off, a conflicting PR, and one updated for a missing
check or a migration.

Right before its push an update fetches main again. When main gained
commits since the update merged it, and they touch a file the PR changes,
the update pushes nothing and the PR waits for the next pass, without a lead run. Each
pass logs `merge-green: pass took <s> s over <n> PR(s)`, with `, <k> branch update(s) still running`
when updates run on. A stop waits for the updates in flight. If merging main into such
a PR stops, the engine starts a stuck lead run once per head. It reads the fix issue from
its own `tick_red_mains` row
([below](queue-main.md#a-red-main-of-a-live-project)).
A PR counts as the fix when its own item is the fix issue,
when it closes or says `Refs #n` for the fix issue among its repository's issues, or when the fix
issue's stored merge entries name it, since one PR can fix both its own issue and the
red main, or when the fix issue waits directly on the PR or its item (`waits_on`). A direct wait
on a same-repository issue whose merge entries name the PR also counts, even if the PR closes
nothing. The engine never follows a second wait. A run that found an existing PR fixing
main ends Waiting on that PR, and holding the PR for the red main would deadlock. The merge
passes `--match-head-commit`, so GitHub refuses it when a push
lands after the read. Every outcome is one `merge-green:` log line, and a failed title edit or merge
is tried again by the next sweep.

A merge is logged as `merge-green: <owner/repo>#<n> merged at <head>`
under the registered name. When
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

Right after a merge, the close-out (`close-out.ts`) reads each issue and skips any it cannot
verify as the owner's. It removes `in-progress` when present and posts a `<!-- agent -->` comment
naming the merged PR unless an owner comment already starts with those two lines. Then, in the
main checkout `/srv/code/<repository>`, it removes the worktree that has the PR's branch checked
out, but only when it is not the main checkout, its HEAD is the merged head and no file in it keeps
it. A running run’s working folder or tool calls naming the worktree keep it too, as does a failure
to read the runs or their logs, by the same rule as the daily sweep
([Worktree sweep](queue-pulls.md#worktree-sweep)); then it deletes the
local branch when its tip is the merged head, and runs
`git worktree prune`, also when the worktree's removal failed. Anything else is kept, with a line
saying why, and a failed call is a line that stops nothing else.
A missing main checkout is one line. The close-out does not fast-forward
the main checkout or run an `after-merge` task.

Right after the close-out, the pass may close the issue the PR was built for
(`narrowed.ts`). An issue
narrowed to its first step has later steps that are issues of their own, whose bodies start with
`Step of <ref>` or `Step 2 of <ref>`. A `<ref>` here, and in the PR's body below, may use the
repository's current name or the registered one. Its first step's PR closes no issue on GitHub, so
the issue stays open after the merge.

The lead links each sibling once in the first issue's body and once in the run's `summary` at
close-out, including siblings already closed. The merge pass only needs one matching sibling.
It does not use dependency links to find siblings. Independent steps A and B can run together.
If C needs both, the lead links C to A and C to B separately. Only real prerequisites (code, data
or a decision) are linked, and a library change must be released before use. The lead checks each
existing link before removing it.

The issue the PR was built for is the queue item whose stored `merge`
entries name the PR; a PR no item names closes nothing. That issue is closed as completed, with an
`<!-- agent -->` comment naming the PR, when all of these hold:

- the PR is in the issue's own repository: a library PR only prepares the work;
- the issue is open and was filed by `ENGINE_OWNER`;
- an issue by `ENGINE_OWNER` in that repository, open or closed,
  has a `Step of` line naming it, outside
  fenced code (GitHub's search for the reference in bodies only filters);
- the merged PR's body names it on a line, such as `Narrows #5 to its first step.`;
- no line of the PR's body that names it says `Ref`, `Refs`, `Part of`, `Partly`, `Partially` or a
  negated close (`not close`, `doesn't close`, `won't close`). A PR that says `Part of #5` keeps #5
  open.

No other issue the body names is ever closed, so `Unblocks #5` or `Follow-up to #5` closes nothing.
The pass posts the comment before closing. If a read or write fails during ordinary or narrowed
issue cleanup (including GraphQL quota exhaustion), checkout cleanup still runs independently and
the unfinished issues are persisted in `tick_push_marks` under `merge_cleanups` (`merge-cleanup.ts`)
with the failing operation and next retry time (the GraphQL reset when active, otherwise 60 seconds
later). The dispatcher loads pending cleanups on startup and wakes at the earliest `nextRetryAt`,
making no GitHub requests before that time or the reset. Before retrying any writes, resume rechecks
the merged PR (`mergeView`): if the PR cannot be read, it holds the entry for retry without writing;
if the PR is not `MERGED` at the expected head or its author is outside or unreadable, it drops the
entry without touching any issue. On retry, already-completed label removals, comments (including
on comment threads spanning multiple GraphQL pages), and closed issues are skipped; outside-author
issues are left untouched and never retried.
