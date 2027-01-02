### Merges that landed

A run that parks with `merge` entries leaves them on its row (`queue_items.merges`), and step 7
skips the item as merging while they are there. Each pass that reaches step 5 reads them first
(`landed.ts`), and the walk of the same pass decides on the result; the row and its releases are
written in the pass's save step ([One pass](queue-pass.md#one-pass)). Only a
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

A recipe is valid when it is JSON of at most 65,536 characters that `recipe.ts` accepts
(`bump`, `checks`, `tag`, `jsr` and optional `readiness`, [`batch`](#releases-in-batches) and
`apps`, unknown keys refused). A recorded release
is a `queue_releases` row with `stage = 'queued'`, the item as `issue`, the entry's `level`, its
`after` and the recipe as read; `source` is the merged PR and unique, so recording it twice keeps
one row. While the row is `queued` with no pushed `head`, it takes the highest requested level
and keeps the first item's issue, recipe and step. Each item lists its own `level` and `after` in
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
again); for PRs that cannot merge on green, the entries' steps, why each PR cannot and what to do;
`## After the merge`, with each PR's `after` and, for its `release`, `cut a <level> release of
<repo> by its recipe .ringmaster/release.json` or `... by hand (the tick cannot: <why>)`; or the
PRs that merged while the issue stays open. The start carries the reason, which the row keeps
until a run settles it. A run after the merge, and the run a stopped release hands to a lead
([a stopped release](#a-stopped-release)),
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

The dispatcher calls the release steps for all repositories. Passing a repository to the internal
`bumps` call limits alerts, resolution, tagging, publication and bumps (including batches) to that
exact `queue_releases.repo`. The issue that requested the release can belong to another project.

Each pass of the dispatcher, after the merges and outside the tick, because the bump
and its push take minutes, opens the bump PR of a recorded release (`release-bump.ts`, ported from
the old engine's `openBump`). With a live project, it and the merge and tag below first read the
pause and then the start guard ([when a pass runs](queue-dispatch.md#when-a-pass-runs)). While the
engine's own pause holds ([engine-pause.md](engine-pause.md)), or the old engine may run, or a
fresh deploy marker or a deploy hold is there,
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
| No `version`                                         | Reads the first `jsr` package's `https://jsr.io/<name>/meta.json`. Raises the highest `x.y.z` among `latest` and the keys of `versions` by the release level and saves it. Yanked numbers stay reserved. Missing or empty `versions` leaves `latest` as the base. Unreadable `latest` or a malformed version map makes the release wait. |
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
nothing, and one GitHub cannot read is a wait. With no `head`, a higher level on the row or another
queued row makes the pass recompute the saved version. Otherwise it first tries to follow a PR or
adopt a pushed branch without asking JSR. Before a fresh bump it checks JSR again. If the saved
number is `latest` or a key in `versions`, even if yanked, it chooses again as for a new release.
Only a changed version is saved, so an unchanged one keeps the wait clock. With a `head` the
version stays. Before merging, the engine checks `main` for higher-level queued changes. Before
adopting or pushing a tag it checks the squash commit, repeating the check after the recipe runs.
A change outside that revision or already in the tag of JSR's `latest` does not raise the level.
An included, unshipped change that needs a higher level holds the release, except as
[batches recut](#releases-in-batches).
If the comparison after the recipe makes the release wait, the engine replaces the checks'
start marker with the wait reason and restores the attempt count from before the checks.
The original wait limit still applies.

Stale JSR metadata can point the engine back to an older merged bump. Before adopting the merge
and again before running checks or adopting a tag, it verifies that the squash contains the
requesting PR's merge commit. A missing fix or unreadable comparison is a wait under the limits
below, even for a green release. A crash retry with the fix present can reuse the merge and tag.

### Releases in batches

A recipe's optional `batch` releases a repository's merged changes together:

```json
"batch": { "everyHours": 3, "ignore": ["infra", "pages", "deno.lock"] }
```

Both keys are required and no other is allowed. `everyHours` is above 0 and at most 168. `ignore`
lists paths relative to the repository root, maybe none: a commit that touches only those asks for
no release. A recipe without `batch` releases one request at a time, with no extra read.

**Level.** The engine reads the commits from the last release tag (the recipe's `tag` with the
highest version) to `main`. A `!` after the type or a `BREAKING CHANGE:` footer asks for `major`,
`feat` for `minor`, `fix` and `perf` for `patch`; other types ask for none. A release takes the
highest of its row's level, the other queued rows' and these commits'. With no tag yet, it goes on
as without `batch`.

**Time.** A queued release with no saved version starts nothing, saves nothing and runs no wait
clock while any of these holds, one line per pass:

- fewer than `everyHours` have passed since the last tag's commit (the line says when it opens);
- the owner has an open PR into `main` titled `chore: release <another version>`, with or without
  `[WIP]`;
- `main` holds a release commit that no tag names;
- the tags or commits cannot be read.

An open owner PR titled exactly `chore: release <the computed version>` is followed at once, inside
the time wait too. A row with a saved version never waits for the time.

**Urgent changes.** A lead's requested release waits for the batch like any other. To release
sooner, open the release PR yourself, titled with the computed version: the queued release follows
it at once. With no queued release, the pass records none before the time, so publish by hand.

**Merged changes with no request.** Each pass, before the bumps, for every repository that has had
a release, has none `queued`, in flight or `failed`, whose own project is live and not stopped,
and whose recipe on `main` has `batch`, the same conditions apply. When they pass, the newest
releasable commit whose merged PR has no release row gives that PR: it is recorded as a `queued`
release with that PR as both `source` and `issue`, at the highest level, and can open in the same
pass. An unreadable recipe, commit list or PR is one line and never stops the next repository.

How the PR of a releasable commit is found:

- On `main`'s first-parent line (a squash, rebase or merge commit): its first line ends ` (#n)`,
  and PR `n` merged as that commit; a merge train is never the source here either.
- Brought in by a merge (a merge train, or a merge commit): the commit itself, then the merges that
  brought it in, innermost first. The first of them that is a merged PR's merge commit gives the
  PR. The ` (#n)` text is not used, and a merge train is never the source. Only the 50 newest
  merged PRs are read, so a source older than those is not found. A commit with no source is
  passed over, and with no other the repository waits with a line.

A repository records nothing for `everyHours` after a release the batch recorded was resolved (it
failed, then stopped holding the repository). Otherwise a bump that always fails would record the
next merged PR each time and push the owner once per PR. The line says when it tries again. A
resolved release a lead asked for does not hold it.

**Recut.** A batched release's own bump PR (never a followed one) that finds `main` needs a higher
version is not held: the engine deletes `release/v<version>` while it is at the saved head, which
closes the PR, then queues the row again with no version, PR or head. A crash between the two
leaves a closed PR, which fails the row and frees the repository. In `checks` the release waits as
any other does. Before merging and before tagging, a batched release counts the commits since the
previous tag too.

**Alert.** No lead hears of a release the batch recorded, so each `failed` one of a live project is
pushed to the owner as urgent, naming the saved error, and then gets one comment on its PR without
the error. A push not sent or a comment that failed is tried again next pass, also for one day after
the release is `resolved`, and no longer.

### How a release stops

Every step of a release (the bump above, the merge and tag, the build and publish below) ends a
pass that does not move its row in one of three ways (`release-stop.ts`). Each failure logs
`release of <repo> failed at <stage>: <why>`, and every error is saved as `the <stage> step stopped:
<why>`, at most 300 characters. Every save that moves a row to a new stage, `failed` included, sets
`attempts = 0` and `since` to now. A [batch's wait](#releases-in-batches) is not one of the three:
it logs one line, runs no clock and has no limit.

| The stop                                                          | What the pass does                                                                                                          |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| A retry: a check deadline or a failed fetch, bump, push, PR creation or merge | Saves `error` and `attempts + 1`, logs `release of <repo> stopped at <stage> (attempt <n> of 3): <why>`; the third fails the release |
| Final: no retry fixes it (a red or failed check, a closed PR, a moved head, a tag at another commit, a malformed pipeline address) | `stage = 'failed'` at once                                          |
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
`gh pr view --json` and the fields `state`, `headRefOid`, `headRefName`, `baseRefName`, `author`,
`title`, `isDraft`, `mergeable`, `statusCheckRollup`, `mergeCommit`, `comments`
and its checks as merge on green reads them, under the merge switch and required checks of the
released repository's own project, never those of the project whose issue asked; the tick's own PR
needs no gate comment, since it is at the head the tick pushed, and main's state does not
hold it, since the recipe's checks
run on the merged commit. An open bump PR GraphQL calls `UNKNOWN` takes the REST read's `mergeable`,
as merge on green's read does; a merged or closed one asks no REST read.

A followed PR (its branch is not `release/v<version>`) differs from the table in five ways. Its
head may move: it is merged, or adopted, at the head just read. As a draft or `[WIP]` it waits.
Every wait is up to 24 hours. A title that is no longer `chore: release <version>`, with or without
`[WIP] `, or a target other than `main` fails it, open or merged. An open one, after every other
check, is merged only when the [review marker](queue-merge.md#merge-on-green) names its head,
or its tree is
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

With no tag, a recipe can require CI on the saved merge before the checks start. Set
`"readiness": ["deno", "task", "release:ready", "{commit}"]` to run that command once per pass
in the same scratch worktree after the main ancestry check. The command is a nonempty array of
nonempty strings. It gets the full merge SHA in place of `{commit}` and has 30 seconds to exit
zero with exactly `ready` or `pending` on stdout, ignoring surrounding whitespace. Any other
result or timeout fails the release. Omit `readiness` to start checks immediately.

`pending` saves the reason in `error` and leaves the row in `checks` without spending an attempt.
The next pass asks again. Only `ready` within two hours of entering `checks` starts ordinary checks.
A project hold clears the wait clock. If a newer push cancels CI, rerun the canceled pipeline
on the saved `merge_commit`. A pass on the newer commit cannot establish readiness for this one.
If the release already failed, follow the manual recovery steps below.

If a recipe check reaches its deadline, the pass stops without tagging. The next pass checks the
tag and main again and reruns all checks at the saved `merge_commit` if the tag is still absent.
A deadline on the third attempt fails the release. The start already counts the attempt, even if
the tag or push fails. A failed check, a runner error or a malformed saved commit, version or tag
fails the release at once. Check errors identify the check by position, starting at 1, and omit
the command and its output.

### The release's build and publish

In the same pass, after the merge and tag and before the bumps, the dispatcher moves each release
of a live project on from `tag-build` and then from `publish` (`release-publish.ts`, ported from
the old engine's `watchTagBuild`, `confirmPublish` and `announce`), so the tags of earlier passes
are watched while the next bump waits behind them. It waits out the old engine or a deploy as the
bump does. Every save is guarded by the row still being in the stage it was read in. Woodpecker
and JSR are read as the wakes read them (`wakes.ts`): the token goes only to
`ENGINE_WOODPECKER_URL`, none is sent without it, and each answer has a deadline and is cut at
4 MiB.

| `tag-build`, the row                               | What the pass does                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| No `pipeline`                                      | Lists the repository's 50 newest tag pipelines and saves the first `tag` event with `ref = refs/tags/<tag>` and `commit = merge_commit`. When no row names the tag, its push may be [sent again](queue-checks.md#a-release-tag-with-no-build) |
| New or saved pipeline                              | Looks up the repository on every pass and checks its id against the address. The detail must match the pipeline number, tag event, ref and merge commit before its status counts. |
| The pipeline is `success`                          | `stage = 'publish'`, `since` now, `error` cleared, `attempts = 0`                      |
| `created`, `pending` or `running`                  | No line, a wait of up to 24 hours: a long CI queue can hold a tag pipeline pending for hours before it starts |
| Malformed saved pipeline address                   | Fails immediately |
| Missing tag or missing or invalid merge commit     | Reports the missing or invalid release data and retries for up to 3 hours even with a saved pipeline |
| Malformed tag name with a valid merge commit       | Fails immediately |
| Missing, unreadable or inconsistent pipeline identity | Reports what could not be verified and retries for up to 3 hours, or 24 hours with a known pipeline |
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

For a `done` release, the published version must meet the item's requested level. The tick counts
`x.0.0` as major, other `x.y.0` versions as minor and the rest as patch. Older references without
a level still accept any `done` release.

Without a bump PR, the saved version is the latest when the tick found the change already shipped.
If that version falls short, the tick checks whether the recipe's tag for `x.0.0` (major request)
or `x.y.0` (minor request) contains the source PR's merge commit. For example, a major shipped
in `2.0.0` still counts at `2.0.1` or `2.1.0`. A match names the qualifying version in the item's
result and leaves the shared row alone. A missing tag or merge commit, a tag without the change,
or a missing or invalid version sends the lead the item's step and asks for verification before
another release. A bump PR's own version below the requested level goes straight to the lead.

| The item's releases                                   | The item                                                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| All requests met, one with `after`                    | Queued first: `its PRs merged; steps after the merge are left`, a merge run, with a `## Release done` section: `- The tick released <repo> <version> in code (<bump PR URL>, tag <tag>); now: <after>` per release (`nothing after it` for one without), or `- <repo> <version> already shipped this change, so the tick released nothing; …` for one settled with no bump PR |
| All requests met, no `after`, the issue closed or gone | `done`: `its release <repo> <version> is out`                                            |
| All requests met, no `after`, the issue open          | Queued first: `its PRs merged, but the issue is still open`, with `## Release done, issue open`, which lists each release's `done` line when one was settled with no bump PR |
| All requests met, the issue state cannot be read      | Untouched, one `landed: <issue> stays releasing: …` line                                 |
| All ended, a PR or tag read fails                     | Untouched, one `landed: <issue> stays releasing: …` line                                 |
| All ended, one `failed`, `resolved` or request unmet  | Queued first: `its release stopped; a lead finishes it`, a merge run, with a `## Release in code stopped` section: the way out, then `- <repo> (<stage>): <error>. State: version <v or not chosen>, branch <release/v… or none>, bump PR <URL or none>, tag <tag or not made>, after it: <after or nothing>.` per stopped release and the shortfall and step per unmet request, and the `done` line per satisfied one. A `failed` release's line ends with the way out its PR allows (open: close it unmerged; merged: a newer version by hand); the section says the tick opens no other release of that repository only while such a PR is open or merged |
| One not ended among them                              | Untouched                                                                                |

A merge run counts like the one after `its PRs merged; steps after the merge are left`: no project
limit holds it, and neither its closed issue nor a new plan drops it.

An item waiting on the version (`jsr:@scope/name@x.y.z` in `waits_on`), or on an older one that
was never published, wakes on the pass after
`done`, not before: until then its own `queue_releases` row holds the package back ([condition
wakes](queue-waits.md#condition-wakes)).
