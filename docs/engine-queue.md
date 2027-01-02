# Engine queue

Edit the topic that describes the change.

- **[Getting started](queue-inputs.md)** Run a tick and identify the projects and data it reads.
  <a id="what-it-reads"></a>[What it reads](queue-inputs.md#what-it-reads) ·
  <a id="a-live-project-owns-its-queue"></a>[A live project owns its
  queue](queue-inputs.md#a-live-project-owns-its-queue) ·
  <a id="renamed-repositories"></a>[Renamed repositories](queue-inputs.md#renamed-repositories)
- <a id="one-pass"></a>**[One pass](queue-pass.md)** Follow the tick from its first transaction
  through issue selection.
- <a id="what-a-pass-writes"></a>**[What a pass writes](queue-waits.md)** Trace saved decisions,
  blockers, wake conditions and dependency updates.
  <a id="what-a-waiting-issue-waits-for"></a>[What a waiting issue waits
  for](queue-waits.md#what-a-waiting-issue-waits-for) ·
  <a id="condition-wakes"></a>[Condition wakes](queue-waits.md#condition-wakes) ·
  <a id="pin-bump"></a>[Pin bump](queue-waits.md#pin-bump)
- <a id="when-a-pass-runs"></a>**[When a pass runs](queue-dispatch.md)** Change dispatch timing,
  locks, dry runs, account limits and lead briefs.
  <a id="the-start-lock"></a>[The start lock](queue-dispatch.md#the-start-lock) ·
  <a id="dry-run"></a>[Dry run](queue-dispatch.md#dry-run) ·
  <a id="accounts"></a>[Accounts](queue-dispatch.md#accounts) ·
  <a id="a-refusal-at-the-usage-limit"></a>[A refusal at the usage
  limit](queue-dispatch.md#a-refusal-at-the-usage-limit)
- <a id="merge-on-green"></a>**[Merge on green](queue-merge.md)** Follow the merge rules and the
  order of checks.
- <a id="required-checks"></a>**[Required checks](queue-checks.md)** Handle missing, pending or
  stuck checks.
  <a id="a-head-with-no-checks"></a>[A head with no checks](queue-checks.md#a-head-with-no-checks) ·
  <a id="a-main-commit-with-no-build"></a>[A main commit with no
  build](queue-checks.md#a-main-commit-with-no-build) ·
  <a id="a-head-with-only-its-wip-check"></a>[A head with only its wip
  check](queue-checks.md#a-head-with-only-its-wip-check) ·
  <a id="a-stale-pending-woodpecker-status"></a>[A stale pending Woodpecker
  status](queue-checks.md#a-stale-pending-woodpecker-status) ·
  <a id="a-stuck-pr"></a>[A stuck PR](queue-checks.md#a-stuck-pr)
- <a id="a-red-pipeline"></a>**[A red pipeline](queue-red.md)** Diagnose and retry a failed PR
  build.
- <a id="one-decision-per-pull-request"></a>**[One decision per pull request](queue-pulls.md)**
  Trace PR decisions, unfinished work and worktree cleanup.
  <a id="unfinished-pull-requests"></a>[Unfinished pull
  requests](queue-pulls.md#unfinished-pull-requests) ·
  <a id="worktree-sweep"></a>[Worktree sweep](queue-pulls.md#worktree-sweep)
- <a id="merges-that-landed"></a>**[Merges that landed](queue-releases.md)** Follow merged work
  through versioning, publishing and recovery.
  <a id="the-releases-bump-pr"></a>[The release's bump PR](queue-releases.md#the-releases-bump-pr) ·
  <a id="how-a-release-stops"></a>[How a release stops](queue-releases.md#how-a-release-stops) ·
  <a id="the-releases-merge-and-tag"></a>[The release's merge and
  tag](queue-releases.md#the-releases-merge-and-tag) ·
  <a id="the-releases-build-and-publish"></a>[The release's build and
  publish](queue-releases.md#the-releases-build-and-publish) ·
  <a id="a-stopped-release"></a>[A stopped release](queue-releases.md#a-stopped-release)
- <a id="a-red-main-of-a-live-project"></a>**[A red main of a live project](queue-main.md)** Handle
  a failing main branch, Seed syncs and library upgrades.
  <a id="seed-syncs"></a>[Seed syncs](queue-main.md#seed-syncs) ·
  <a id="library-upgrades"></a>[Library upgrades](queue-main.md#library-upgrades) ·
  [Linked libraries](queue-main.md#linked-libraries)
- <a id="trouble-pushes"></a>**[Trouble pushes](queue-pushes.md)** Send alerts about trouble,
  progress and stalls.
  <a id="milestone-pushes"></a>[Milestone pushes](queue-pushes.md#milestone-pushes) ·
  <a id="standstill-pushes"></a>[Standstill pushes](queue-pushes.md#standstill-pushes)
- <a id="claims"></a>**[Claims](queue-claims.md)** Track who owns a run and recover abandoned work.
- <a id="answers-posted-on-github"></a>**[Answers posted on GitHub](queue-answers.md)** Apply
  answers, notes and decisions.
  <a id="notes-filed-as-issues"></a>[Notes filed as issues](queue-answers.md#notes-filed-as-issues)
  · <a id="answered-decisions"></a>[Answered decisions](queue-answers.md#answered-decisions)
- <a id="a-conflicting-pr"></a>**[A conflicting PR](queue-conflicts.md)** Update a branch after a
  conflict.
- <a id="answered-review-questions"></a>**[Answered review questions](queue-review.md)**
  Apply review answers, evidence and session replies.
  <a id="marked-done"></a>[Marked done](queue-review.md#marked-done) ·
  <a id="recorded-evidence"></a>[Recorded evidence](queue-review.md#recorded-evidence) ·
  <a id="answered-session-asks"></a>[Answered session asks](queue-review.md#answered-session-asks)
- <a id="limit-full-ci-per-repository"></a>**[Limit full CI per repository](queue-limits.md)** Set
  load limits, priorities and ranking.
  <a id="set-the-cpu-limit"></a>[Set the CPU limit](queue-limits.md#set-the-cpu-limit) ·
  <a id="set-the-priorities"></a>[Set the priorities](queue-limits.md#set-the-priorities) ·
  <a id="the-ranking"></a>[The ranking](queue-limits.md#the-ranking)
- <a id="trunk-based-landings"></a>**[Trunk-based landings](queue-trunk.md)** Land reviewed
  branches onto `trunk` with `engine:land`, trailers and `readTrunkLandings`.
- <a id="tables"></a>**[Tables and code](queue-tables.md)** Find queue tables, parked and planning
  runs, and their source files.
  <a id="parked-runs-on-a-live-project"></a>[Parked runs on a live
  project](queue-tables.md#parked-runs-on-a-live-project) ·
  <a id="planning-runs-on-a-live-project"></a>[Planning runs on a live
  project](queue-tables.md#planning-runs-on-a-live-project) ·
  <a id="code"></a>[Code](queue-tables.md#code) · <a id="next"></a>[Next](queue-tables.md#next)

## Resolve a conflict with the split

When merging main, use `git diff MERGE_HEAD...HEAD -- docs/engine-queue.md` to see your branch’s
edits to the old guide. Keep main’s index with
`git restore --source=MERGE_HEAD --staged --worktree docs/engine-queue.md`, apply those edits under
the same headings in the linked topic files and stage them.
