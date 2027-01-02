### What a pass writes

The pass writes its decisions to `tick_decisions` in one INSERT, all at the pass's start, except a
live project's `skipped` decisions: about 99% of every pass and read by nothing, they are no row.
A planning refusal stays a row, read to write each refusal once
([below](queue-tables.md#planning-runs-on-a-live-project)), and so does every skipped decision of a
shadow
project, so its decisions can be read back. The pass's output still lists every decision,
and the dispatcher reads them all ([Trouble pushes](queue-pushes.md#trouble-pushes)).

A live project's skip is kept as `queue_items.skip_reason`, set in the same transaction by one
UPDATE per pass. Queued and waiting items held because their repository could not be read get
the [read failure](queue-pass.md) ahead of any other reason. A pass that stops before reading
the queue leaves that failure in place until the next read. Otherwise an item's first `skipped`
decision gives its reason. A queued or waiting item with no decision gets the pass-wide `stopped`
reason, if any, such as a full lead ceiling or a pause. Other items get `NULL`. Only a row
whose value changes is written, and never its `updated_at`. A row another writer changed during
the pass keeps its last reason, and if the UPDATE meets such a change every reason stays as the
last pass left it, for the next pass to write. A pass refused by the tick lock and a dry pass write
nothing, so the last pass's reasons stay. The project page's queue shows the reason of a queued or
waiting item.

Each pass also adds one row to `tick_passes`: its `started_at` (before its GitHub reads), its
`duration_ms` up to that write, its decisions counted by kind (`counts`, keyed by the
`tick_decisions` kind: `{"2": 760, "14": 1}`), skipped ones included, and `stop`: the reason of its
`stopped` row, else its stop or load hold, `NULL` when it ran to the end. `skip_counts` counts
live and shadow `skipped` decisions by reason, including those with no decision row. It is `{}`
when nothing was skipped and `NULL` for passes recorded before the breakdown began.

`idle_reason` explains a pass that left live items queued or waiting without a live start,
continuation or plan. It keeps the stop or load hold. For a generic ending such as `no queued item`,
it takes the first recorded live skip in decision order, or `live work is waiting` if none exists.
Other passes and older rows have `NULL`.

After the merge sweep, the dispatcher fills `merge_waits` for repositories where it saw an open
PR with green checks but confirmed no merge. For example, `{"owner/repo":"Main"}` means the
default branch held the first such PR in candidate order. The reason names the observed wait or
action from [the pull record](queue-pulls.md). `MergeFailed` covers a failed or refused merge,
`NoTurn` a PR seen without a decision, and `Other` an unclassified decision. A merge excludes
only its own repository. The column stays `NULL` without a recorded wait, including before the
sweep finishes. Each merge pass adds its repositories' reasons to the tick's, the newest winning. A
standalone merge step has no pass to update.

`ci_pending` is the CI backlog the pass read (Woodpecker's pending workflows), a record that
decides nothing, and
`ci_pending_by_repo` the split of that same read by repository, `{"owner/repo": n}`, with
repositories without one omitted. Both are `NULL` when the pass did not read the backlog (a stop, a
load hold, no Woodpecker) or the read failed, and the split is `NULL` too when the queue answer had
no list of pending workflows; an empty list is `{}`. The split can sum to less than the total: the
list can be shorter than Woodpecker's count. Then it deletes the rows of `tick_decisions` and
`tick_passes` older than 30 days. A held pass also prunes `tick_load_holds` on that schedule. A dry
run rolls back all writes. A pass that took the lock announces `engine_change` when its save step
commits ([engine-mirror.md](engine-mirror.md#change-notifications)), so an open page shows its
decisions. Start writes that changed something announce at their own commit too, even when the pass
then fails or stops. A dry run and a pass that did not get the lock announce nothing themselves. The
[waiting read](engine-waiting.md#the-tick-step) runs before the lock and sends its own hint when it
changed rows, whether or not the pass then gets the lock.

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

### What a waiting issue waits for

One rule says whether a blocker still holds an issue (`waits.ts`). A pass asks it of every waiting
row, and of every queued item before it starts. A blocker holds while something moves it:

| What the blocker is                                                             | Holds | Shown as                |
| ------------------------------------------------------------------------------- | ----- | ----------------------- |
| A start date, a JSR version or a pipelines hold                                  | Until [its wake](#condition-wakes) | `not met yet` |
| Closed or merged (unless an owner comment says `Superseded by`, `Replaced by`, `Duplicate of` or `Moved to` another issue, which is followed up to 5 hops) | No | |
| On the owner's "Waiting on you" list, `blocked` in the queue, or labelled `manual` or `needs-decision` | Yes | `on your list` |
| A run works on it, or it has a fresh `in-progress` claim in a registered project | Yes  | `running`               |
| `queued` in a registered project                                                | Yes   | `queued`                |
| `queued` in a project you stopped: resume it, and the issue goes on             | Yes   | `queued in a stopped project` |
| `waiting` itself, on something that holds by this table                         | Yes   | `waiting`               |
| An open pull request updated in the last 24 hours, or named in the result of a run on another issue that moves | Yes | `an open pull request` |
| GitHub did not answer for it, or it is open in a repository GitHub could not identify | Yes | `GitHub did not answer` |
| Anything else that is open                                                      | No    |                         |

A fresh pull request does not hold its own issue when an ended run on that issue named it,
the installation owner opened it on the same repository, and it closes only that issue. A live
claim or another moving worker still holds it. The pass removes that pull request from the wait
and tells the next lead to continue its branch. When other blockers clear and again before a
start, the pass checks that pull request even if the issue never mentions it. An unread pull
request delays the start. A closed or reassigned one loses the branch instruction.

Issues that wait only on each other move nothing, so a circle never holds. A pass queues every
row that nothing holds, then puts back those that the check before a start would hold now, the last
in the queue first, and repeats both until nothing changes; of a circle one row is queued and the
others wait for it. The pass saves the result in one transaction with its decisions, so nobody sees
a row released and held again. A pipeline watch holds its issue until it settles. An open
question to the owner about the issue itself holds it too, unless every blocker it names is closed.

A waiting row that nothing holds is queued again, with one line in the pass's output:
`queued <issue> again: nothing moves <refs>`, or `it names nothing it waits on`. When its last two
runs both ended waiting on what it waits on now, another run would only say the same, so it is
`blocked` instead and the owner is asked how to go on. Only rows of the repositories the pass works
on are moved.

Before a row leaves `waiting` either way, the pass reads what blocks it now, as the check before a
start does (`blockersOf`): GitHub's "blocked by" links and the issues its text needs first, but for
its parent. New ones join `waits_on`, and the rule is asked again. The row keeps waiting, with
`it has waited since <day> for what blocks it (<why>)`, when a read failed or when the next pass
queues a blocker just found. A new blocker GitHub cannot read is not stored, so the next pass reads
the row again.

A row that something it names holds costs no calls. Any other costs two or three each pass until it
leaves or a stored blocker holds it, plus one per 100 new blockers and one or more for each new
blocker that is open and that nothing moves.

A blocker that closed before the first of those two runs began counts as one
another run would name again. A wait on a JSR version has no such check. A published version
queues the row again unless an issue it also waits on is open or unread. Closed issues alone
cannot wake a row waiting for an unpublished version.

A live issue does not wait for a blocker that is only `queued` or `waiting` in a shadow project,
because nothing starts it there. A blocker keeps holding when the read that would have queued it
failed. Repositories are compared under their registered name, whatever the letter case. When the
lookup of a registered repository's current name fails, its issue may be named by a name nobody
knows yet, so an open blocker holds unless its repository is registered with a known id.

A pass reads the stale claims of the repositories it works on. It asks about the claim of a blocker
in another registered repository on its own: one call per pass, and up to two more an hour. A
claim it cannot read holds. The check of
[unfinished pull requests](queue-pulls.md#unfinished-pull-requests)
asks about every claim so, and reads no pipeline watches or stopped projects.

`queue_items.waiting_since` holds when the wait began: a trigger sets it when a row starts to wait,
or waits on something else, and clears it when the row leaves `waiting`.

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

For a measurement, a lead can end `waiting` with a checkpoint in `handoff` and
`"waits_on": ["sample owner/repo 600 after 8676"]`. The count is 1 to 600 and the baseline
is a nonnegative integer of up to nine digits, both without leading zeros. Only a single
sample entry is accepted. In a mixed list the tick keeps the ordinary issue and JSR waits
and ignores the sample. Prose and a `parked` result set no sample wait.

Each tick counts distinct Woodpecker pipeline numbers strictly above the baseline, across
all events and statuses. It requests up to 14 pages of 50, allowing two pages of overlap
for a full sample. An unreadable list or a count still short at that limit leaves the item
waiting. The next lead gets the checkpoint and verifies the sample before measuring.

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
([spy4x/ringmaster-prototype#425](https://github.com/spy4x/ringmaster-prototype/issues/425)). It
reads the one open
pull request by `ENGINE_OWNER`, from the repository itself, that closes the issue, and takes its
head
branch from that data; `main`, `master`, or a name with a character outside a short safe set or
one `git` would read as an option or a range, stops the bump before any git command, and the name
never enters the reason, not even in `git`'s own error output. In a detached worktree of the main
checkout
`/srv/code/<repo>`, in a fresh folder under `~/.local/state/issuemill/pins` that it
removes (a killed dispatcher's goes at the next start,
[Worktree sweep](queue-pulls.md#worktree-sweep)), it moves every exact pin of the awaited package
below the version that met the wait in
each tracked `deno.json` and `deno.jsonc`: `jsr:` imports, subpath pins and `npm:@jsr/` copies
alike. A range
stays as written, a package pinned above that version anywhere is left out, and no pin is
ever lowered.
Before it writes anything it stops where `deno install` could leave the worktree, by the check a
[conflicting PR](queue-conflicts.md#a-conflicting-pr) gets against the pull request's base branch,
and here even the
base's own link at `node_modules` or `vendor` beside a tracked manifest stops it. An unsafe base
name stops it before any git command too, and only `main` or `master` may show in the reason.
It runs `deno install` until `deno.lock` stops changing (at most 6 times), then
`deno install --frozen` must pass, and it commits nothing while an older pin of a moved package
survives. Then it commits once and pushes to the branch, never forced and without the pre-push hook
(`--no-verify`): CI on the pushed head runs the same checks, and the merge waits for them. Where the
project may merge with no CI, or that setting cannot be read, the hook runs.

What happened becomes the requeued item's reason, which the next lead brief shows: the commit it
pushed, the packages it left because the branch pins them higher, or the step that stopped it. A
stopped bump still wakes the item. The reason also names the JSR versions the item still waits for,
since the wake clears its `waits_on`. A project in shadow mode only records the bump it would make;
`engine:tick` bumps nothing and says the lead must. The bump runs under the pass's lock, so
a slow `deno install` or push holds the pass, with no transaction open; each step has its
own deadline. The push runs under `timeout`, whose 5-minute deadline kills the whole process group,
and the bump answers at that deadline even if something outlives it. Each `deno install` runs under
`timeout` the same way, with a 10-minute deadline.

A merge run skips the blocker and "Needs first" reads, and is still dropped
when its issue is closed or no candidate. The overall ceiling, an exclusive item and "runs alone"
still hold it back.

The dispatcher does not watch these conditions: it keeps polling, so a wake can reach the new engine
one pass after the old tick acts on it.

In shadow mode, the planning runs and continuations are decisions only: the old engine starts both,
and records
its own `refused` and `continued` events. The old engine's `AGENT_RUN_PLAN=off` is not ported,
since this repository has no environment setting for the tick.

Merges in code are a decision only: an item the old tick merges is skipped
([spy4x/ringmaster-prototype#377](https://github.com/spy4x/ringmaster-prototype/issues/377)), and
the old engine still
merges. In the tick the gate sweep is a decision only too; the dispatcher does the merging
([merge on green](queue-merge.md#merge-on-green)). A red main of a shadow repository is a decision
only: the
tick files no fix issue, sends no alert and calls neither GitHub nor Woodpecker for it. It reads
the mirror, so unlike the old tick it holds while the mirrored row exists even when Woodpecker
cannot be read. A live project's red main is not: the dispatcher reads it from GitHub, files its
fix issue and sends no push
([a red main of a live project](queue-main.md#a-red-main-of-a-live-project)). Releases are a
decision only too: the tick publishes, tags and pushes nothing and calls neither GitHub, JSR nor
Woodpecker for them. The old tick resolves a failed release by reading GitHub and JSR; the shadow
tick reads the mirror, so a failed release holds its repository until the mirror shows `resolved`.
An item with an unfinished release is skipped like one the old tick merges, and takes no lead slot.
A shadow repository gets no claims, merges
or releases from the new engine; a live project gets its claims and merges from
[claims](queue-claims.md#claims)
and [merge on green](queue-merge.md#merge-on-green), and its releases from
[merges that landed](queue-releases.md#merges-that-landed).
