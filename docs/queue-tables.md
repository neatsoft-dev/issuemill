## Tables

| Table             | What it holds                                                                          |
| ----------------- | -------------------------------------------------------------------------------------- |
| `queue_items`     | One row per issue: rank, status (1 queued, 2 waiting, 3 dropped, 4 claimed, 5 blocked, 6 done), reason, `skip_reason` (why the last pass skipped it), blockers, a claim's `run_id` and `lease_until`, and what the last run left: `handoff`, `attempts`, `merges`, `releases` (the releases it waits on, each with its own step), `last_run_status` |
| `tick_decisions`  | One row per decision (kind 1–16) but a live project's `skipped` one, all rows of a tick sharing `tick_id`; kept for 30 days ([what a pass writes](queue-waits.md#what-a-pass-writes)) |
| `tick_passes`     | One row per pass: start, duration, decisions counted by kind, skips by reason (`skip_counts`), stop or hold reason, why live work waited on an idle pass (`idle_reason`), why green PRs waited by repository (`merge_waits`), `ci_pending` (the CI backlog the pass read) and `ci_pending_by_repo` (its split by repository), both `NULL` when it read none; kept for 30 days |
| `tick_parked_events` | One row per event of a parked run on a live project: kind 1 continued (by the run in `detail`), 2 refused, 3 issue closed, 4 chain ended |
| `red_diagnoses`   | One row per PR whose red head awaits diagnosis: `pr`, `key` (the head and its failed check addresses) and `at`; a merge pass writes only the rows it changed |
| `pull_steps`      | One row per run of equal merge passes over a gate-passed PR: its facts, what merge on green did and what `nextStep` answers, kept for 21 days after its last pass ([One decision per pull request](queue-pulls.md#one-decision-per-pull-request)) |
| `tick_plan_inputs` | One row per focus repository: the candidates of the last planning run the starter claimed, when, and the order its answer gave |
| `queue_projects`  | Per project, `shadow`, `holds_carried_at`, `repo_id`, its repository's GitHub id, and `repo_name`, its current `owner/name` ([Renamed repositories](queue-inputs.md#renamed-repositories)); a project without a row is in shadow mode |
| `queue_plan`      | One row: the last plan's hashes and time, which decide when to plan again              |
| `gate_sweep`      | One row: when the last full gate sweep started, and `owed`, the repositories still to search    |
| `gate_adoptions`  | One row per PR head the gate sweep adopted (`pr`, `head`, `adopted_at`)                |
| `tick_load_holds` | One row per held pass: signal, value, limit and what it let through; kept for 30 days |
| `tick_red_mains`  | One row per red streak (`repo`, `pipeline`, `issue`, remembered `failed` checks and `since`, set on insert and again on a new pipeline for the [daily report](engine-report.md#what-the-report-says)). Only the dispatcher ends a streak marked `live`, even after a switch to shadow. |
| `red_main_streaks` | One row per red streak, kept after it ends (`repo`, its first red `pipeline`, fix `issue`, `started_at`, and `ended_at`, empty while main is still red); at most one open streak per repository |
| `tick_release_steps` | Historical stages of mirrored releases (`release_id`, `stage`). The tick no longer writes here.|
| `queue_releases` | One row per merged PR of a live project that asked for a release with a valid recipe ([merges that landed](queue-releases.md#merges-that-landed)): `source`, `repo`, `issue`, `level`, `recipe`, `stage`, `after` (the first item's step, kept as history: the tick reads `queue_items.releases`); the release steps fill `version`, `pr`, `head`, `bump`, `merge_commit`, `tag`, `pipeline`, `since` and `error` ([the release's build and publish](queue-releases.md#the-releases-build-and-publish)) |
| `tick_push_marks` | One row per trouble or milestone push sent (`key`, `value`): [trouble pushes](queue-pushes.md#trouble-pushes) (`gh_failed:<site>`, `dry_pushed`, `stale_handoff:<issue>`, `no_tick`), the current GitHub REST [shortage](queue-dispatch.md#when-githubs-requests-run-out) (`github_rest`), [milestone pushes](queue-pushes.md#milestone-pushes) (`stuck_pushed:<repo>:<milestone>:<blocker>`, `wait_cycle_pushed:<members>`, `milestone_done:<repo>:<title>`) |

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
issue reference, an issue not by `ENGINE_OWNER`, or an issue that is gone) is recorded as a kind-2
event.
Two of them, with the old engine's `refused` events, give the run up. A refusal that can clear by
itself (another run in the folder or on the issue, an author `gh` could not read) is only a
`skipped` decision and counts for nothing.

A run that may go gets `continue`, and takes a slot under the same group limit, ceiling and
per-project
limits as a `start`. After the commit, the starter reads the run again from its own `engine_runs`
row, never from issue text, and claims it with a kind-1 event; a unique index lets only one run
claim it. It checks the model, issue reference and folder. An issue parked at `ENGINE_CODE_ROOT`
resumes in its checkout. A run already in that checkout or one of its worktrees keeps its folder,
as does a run without an issue. A different project's folder prevents the start. The new lead
keeps the parked run's model and handoff. A start that answers a failure deletes the claim, so
the run waits. A refused row keeps it permanently. A throw leaves it pending for the dispatcher
to check by run id.

A continuation that parks again with a handoff is continued under the same rules: the tick and the
starter read it from its `runs` row, which a kind-1 event names as a continuation. A chain holds at
most two continuations, counted back through both engines' `continued` links (the old
`MAX_CONTINUATIONS`). The run that parks after the second gets a `skipped` decision that says its
chain
holds 2 continuations, the limit, and on a live project a kind-4 event keeps it from coming back.

### Planning runs on a live project

A stopped project plans nothing and writes no row.
A focus repository of a live project that step 6 would plan gets `plan`, under the same group limit,
ceiling and per-project limits as a `start`. Its repository must be a plain `owner/name`, and every
candidate an issue of it or of `<owner>/dotfiles` or `spy4x/ringmaster-prototype`, the tooling fixes
the first
focus repository of the same group carries; the folder comes from the repository alone. The tick
checks this
before the lead slot, so a plan that fails it is `skipped` and takes no slot. That row is written
once per project and reason while the row is kept (30 days): a pass whose refusal a `skipped` row
already holds writes none, so a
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

The run has no tools ([Plan mode](engine-runs.md#what-it-does)), so the starter reads the issues for
it,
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
([priorities-page.md](priorities-page.md#what-it-shows),
`libs/server/engine-overview/plan-orders.ts`).

## Code

The code is in `libs/server/engine-queue/`, one file per step of the pass. `tick.ts` runs the
pass, `dispatcher.ts` decides when, `starter.ts` starts the decided runs, `close-out-main.ts`
holds a run after a merge while `main` is not green, and `merge-green.ts`
merges the gate-passed PRs, merging main into a conflicting one through `merge-main.ts`, and
`live-red-main.ts` reads main of each live project, `seed-sync.ts` files an app's Seed sync,
`library-upgrade.ts` its library upgrades, `library-unlink.ts` its return from a linked library,
and `trouble-pushes.ts` sends the trouble pushes,
`tick-outage.ts` the one when no tick commits, and `standstill.ts` the standstill pushes.
`next-step.ts` answers the one next step of a PR, and `pull-steps.ts` records it beside what merge
on green did. A release in code moves through `release-bump.ts`, `release-tag.ts` and
`release-publish.ts`; `release-stop.ts` holds how each of them retries, waits and fails, and
resolves a failed release, and `landed.ts` settles the item or hands it to a lead. The tick takes no
runner but the dispatcher's pin bump (`pin-bump.ts`); `engine:tick` may
run `gh`, `/usr/bin/cat` and `gitleaks` and nothing else (`--allow-run=gh,/usr/bin/cat,gitleaks`),
and write only the runs folder, where `gitleaks` reads each answer it scans. Tests sit beside the
code, and the
`engine-queue` and `engine-dispatcher` integration tests in `tests/integration/` run on Postgres.
Code outside the folder imports its `+lib.ts`, whose module doc lists the exceptions.

## Next

- [Engine waiting](engine-waiting.md): what the tick reads as waiting on the owner.
