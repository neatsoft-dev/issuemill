#### Required checks

Each project lists the checks its PRs need green, by name, in `queue_projects.required_checks`,
and says in `merge_without_ci` whether a head with no checks may merge. Both are set from the
settings CLI or `engine.project.checks`
([engine-projects.md](engine-projects.md#set-a-projects-checks)). Every check on the head must be
green, listed or not, except those of a replaced Actions run (above). Each named check must also
exist, so a check that never started does not slip through. When a project requires several
Woodpecker workflows, their links must identify the same repository and pipeline.

For Issuemill require `ci/woodpecker/pr/ci` alone. It includes the linked-library guard.
A green `ci` supersedes WIP and ready jobs on the same head. The obsolete PR browser
status cannot hold a merge, start a repair or conceal a missing `ci` webhook.
The [hourly suite](woodpecker-ci-setup.md#how-a-merge-reaches-the-live-instance)
gates deployment. Set this list explicitly on an existing installation. Older migrations
could seed both `ci` and `ci-browser`. Other repositories keep their own required lists.
Every other project starts with an empty list
and merging without CI off.

| Head's checks | Required list | Without CI | Result                                                          |
| ------------- | ------------- | ---------- | --------------------------------------------------------------- |
| None          | Not empty     | Any        | Held as a lost webhook, below                                   |
| None          | Empty         | Off        | Held: "no CI reports to GitHub for this project; set its …"     |
| None          | Empty         | On         | Merges                                                          |
| Some          | Any           | Any        | Held until all are green and every listed one is there by name  |

The second row's hold redelivers no webhook, starts no clock and no lead run: only the owner can
fix it, by listing the checks or allowing merges without CI.

Where merging without CI is on, the engine's own pushes to a pull request branch run the
repository's pre-push hook, since no CI may follow them.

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
no run at all on the head; main is green, or the PR is the fix for the red main; no update of this
PR's branch is running; the checks have held the head for 10 minutes, so a job that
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
the trigger at 15 minutes (below), merge on green asks GitHub to redeliver it (`redeliverPull`,
`github.ts`, ported from the old engine's `redeliver` in `src/merge-ready.ts`): among the webhooks
of the PR's own repository that post to the installation's Woodpecker (`ENGINE_WOODPECKER_URL`), it
takes the newest failed delivery of an `opened`, `synchronize` or `reopened` event whose payload
names the PR at that head, reading at most 10 payloads, and redelivers that one. A hook's URL, which
holds the Woodpecker token, never leaves `gh`: the hook list prints only ids and a payload read only
the PR number and head, and no error text of these calls is kept.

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
[`ready.yml`](woodpecker-ci-setup.md), a request for full checks. The dispatcher waits for
the head's WIP push to finish before restarting it if no full checks exist. If the push is
missing, it restarts the request itself.
The request alone never counts as a full check. Each head is triggered once: its
`ci_red_heads` row (act 10) is written before the edit, and an edit that fails gives the row back,
so a later sweep tries again. A trigger gives the pending clock (act 7, below) back. A queued
Woodpecker pipeline posts its pending statuses at once, so a head still missing its pipeline 15
minutes after its trigger (`TRIGGER_GRACE_MS`) had no pipeline started: the stuck lead run starts
then, not 2 hours later.

#### A main commit with no build

A push to main can lose its webhook too, when Woodpecker is unreachable at that moment
(spy4x/issuemill#2646). Then no pipeline tests that commit, and main has no result for it. The
engine notices this when it reads main ([a red main of a live
project](queue-main.md#a-red-main-of-a-live-project)): the newest commit of main is 15 minutes old
by its commit date (`LOST_MAIN_AFTER_MS`, `lost-main.ts`) and has no `ci/woodpecker/push/` status,
while an older commit read with it has one. It then asks Woodpecker for a push pipeline of that
commit. A build that is only late or queued is there, so nothing is sent, and while Woodpecker does
not answer, nothing is sent either.

When Woodpecker has none, the engine asks GitHub to send the lost webhook again (`redeliverMain`,
`github.ts`): the newest failed `push` delivery that names this commit on the default branch. The
pipeline it starts is an ordinary push build, so every reader of main's checks counts its result.

The engine reads at most 10 failed `push` payloads across all Woodpecker hooks combined
(`MAX_DELIVERY_READS`). After ten newer failures for other branches or commits, it misses a
matching eleventh delivery. A completed search with no match, even at this limit, gets the same
`ci_red_heads` row (act 6, under `<owner/repo>#main`) as a successful resend. Waiting or restarting
the engine won't make it search again for that commit. An unreadable or partial response or a
refused resend leaves no row, so a later pass can retry. If the engine stops between a resend and
writing the row, it checks Woodpecker for the build again on restart.

To recover a missed delivery by hand, verify that the repository hook points to your Woodpecker
instance. Stop if any check is uncertain. List its failures and copy the full numeric `id` of a
failed `push` from the raw list. JavaScript and some `jq` versions round long IDs, causing a 404.
Inspect only the fields needed to identify the push.

```sh
gh api "repos/<owner>/<repo>/hooks/<hook>/deliveries?status=failure&per_page=100"
gh api "repos/<owner>/<repo>/hooks/<hook>/deliveries/<delivery>" \
  --jq '.request.payload | {ref, after}'
```

Require the exact default branch ref (`refs/heads/<default-branch>`) and the commit's full SHA in
`after`. Immediately before the POST, check Woodpecker for a push build of that commit. If one
exists, even queued, stop. Otherwise resend only the verified delivery. The engine's `repo` scope
is sufficient.

```sh
gh api -X POST "repos/<owner>/<repo>/hooks/<hook>/deliveries/<delivery>/attempts"
```

The engine does not cover: a commit whose webhook Woodpecker accepted without starting a pipeline,
since there is no failed delivery to resend; an older commit once main has a newer one, whose build
tests both; and a repository that is paused or not live.

#### A release tag with no build

A tag's push can lose its webhook like a pull request's or main's, and then the release waits at
`tag-build` for a pipeline that never starts ([the release's
build](queue-releases.md#the-releases-build-and-publish)). The engine asks Woodpecker first. It
acts only when Woodpecker lists the repository's tag pipelines and no row names this tag. A failed
or odd answer, or a row of this tag that does not match the merge commit, sends nothing, since a
second build could publish the release twice.

10 minutes into `tag-build` (`RESEND_MS`, `release-publish.ts`) the engine asks GitHub to send the
failed `push` delivery of `refs/tags/<tag>` at the merge commit again (`redeliverTag`, `github.ts`).
Each try is saved in `queue_releases.resend_tried_at` before the call, and whatever its outcome the
next one is at least 10 minutes later, until the release fails 3 hours into `tag-build`. A pass that
cannot reach Woodpecker is no try. The payload read prints only the ref and the commit.

Not covered: a tag whose webhook Woodpecker accepted without starting a pipeline, since there is no
failed delivery to resend.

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
Woodpecker is checked against that pipeline, read once per sweep. Only a pipeline that reports
the reviewed head commit counts. If the commit is missing or different, the hold line says why,
the statuses stay pending and that pipeline neither resets the clock nor counts as progress.
When the workflow named by the context's last segment finished, merge on green posts the
status again (`postStatus`) with the same
context and link and the state Woodpecker would have posted: `success` for `success`, `failure` for
`failure` or `declined`, `error` for `killed`, `error` or `canceled`. Any other workflow state, a
pipeline that cannot be read or a missing workflow posts nothing. The PR stays held that sweep, its
line names each repost, and it starts no stuck lead run. The next sweep still needs every required
check green on the current reviewed head to merge. A red result takes the red path below.
A post GitHub refuses is named on the line and changes nothing else.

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
after any merge. Only a refusal about the PR counts: `gh`'s "not mergeable", a required check or
review, a rule violation, or a head or base that moved. Any other failed merge, such as no sign-in,
a network error or a 5xx, is about `gh` or GitHub, which no lead run can fix: it holds the PR on one
line a sweep and counts nothing. The same fault fails the tick's own `gh` reads, which the trouble
push already reports.

A head that got that run and is still `BEHIND` is not left for good. While the run may be live the
head is held. Once the run ended, or never began, the next pass that may update the repository tries
the base merge again, but only when the base branch's tip moved since the merge last stopped
(`ci_red_heads` act 14 records the tip). A merge that stops again holds the head and starts no
second run.
