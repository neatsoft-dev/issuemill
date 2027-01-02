#### A red pipeline

A gate-passed PR whose checks all finished with one failed is judged by where its red checks ran
(`ci-flake.ts`, ported from the old engine's `src/ci-flake.ts`):

- **Every red check is a GitHub Actions job** (its link is `github.com/<repo>/actions/runs/<id>`):
  the failed jobs of each run are re-run once per head, with `gh run rerun <id> --failed`, no log
  read. A head red again after that, or a rerun GitHub refused, gets a lead run.
- **Every red check is a pipeline on the engine's own Woodpecker**
  (`ENGINE_WOODPECKER_URL`; without it none is): the
  table below.
- **Anything else**, CircleCI or a mix of CIs: a lead run, since the engine cannot restart it.

Before any of that, a PR whose every failed Woodpecker step (`<workflow>/<step>`) also failed on
a deciding red commit of main (either across all checks, covering nightly-only failures, or across
push checks when a nightly failure sits above an older failed push) is held with `held: its failed
steps … also failed on main at <commit>; fix issue <issue>` (`no fix issue yet` when there is
none): a restart or a lead run cannot help until the fix lands on main. Canceled pipelines are
ignored when collecting failed steps (an all-canceled PR is not held). Main never runs the `wip`
workflow, so a failed `wip` step also matches when main failed a step of the same name in any
workflow, including when only `wip` failed or beside a canceled full pipeline. The fix PR itself, a
main or PR pipeline that cannot be read or has no failed step, any non-Woodpecker check and any step
main did not fail take the rules below. The comparison is by step, not by test, so a PR's own
failure in the same step waits too, and the next sweep after main turns green judges it as usual.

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
| A killed step with no log after a Docker network collision in its workflow           | A network fault (below)                |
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
code 137 and an error containing `received oom kill`. A failed workflow can also report that
Docker's `wp_<run>_<number>_default` network already exists. This counts as a network fault for
its killed steps with an id, exit code zero, no step error and an empty or unreadable log.
Any other passing fault comes from the log:
a dropped connection (also a JVM's uncaught `Connection reset` and a JSR package manifest that
failed to load), a failed name lookup (DNS), a timeout, a registry error or
a Lighthouse performance score, in the last 50 lines of the log; a failed test, a type error, a
refused connection or a wrong package checksum anywhere in the log is a real failure and wins,
but for the kinds of failed test below. An
uncaught `TimeoutError` whose stack frames all lie inside Deno (`ext:`), as when a smoke or e2e
step's server misses its boot deadline under load, is a timeout too; one frame of the project's
own code makes it a real failure. The
test runner's own line `Timed out after <n>s: deno …` or `Timed out after <n>s: bun …` in those
last 50 lines is a timeout as well,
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
counts, the message may be missing), Deno's `ERRORS` sections (as many as its summary's
failures, so a test file that failed
to load makes it a real failure), Bun's `(fail)` lines paired with their file header above (as many
as its non-zero `N fail` summaries add up to, with no `# Unhandled error between tests`) and
Playwright's list of failures (a section for each test its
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
canceled again after that restart, or whose restart was refused, waits like one whose
checks are still running, and after 2 hours
a stuck lead run takes it. `ci_red_heads` holds one row per
PR, head and act (and the item it was claimed for, #1498), so a head is restarted once
and gets one lead run, two after one that ended: the
row is written before the restart or rerun, and one the CI refuses is not tried again; its own
row (act 3) tells the next lead run the restart was refused. A lead run that surely did not start
gives its row back. One whose run ended, with any status (a run at the usage limit ends failed at
once), and whose head did not move, gives it back once, which its own row (act 4) records, so a
head gets two repair runs at most. A head still red after the second gets one diagnosis.
A lead row older than 5 minutes with no run row since it (the dispatcher stopped before the run
began) holds nothing: it is taken again, and that does not use the one retake.

The restart row reserves distinct Woodpecker pipelines or GitHub Actions runs in `restarts`. After a
dispatcher stop, only pending requests still eligible on that head can resume, subject to CI room.
Each request changes from pending to sending before the POST, then to sent or refused. A missing
reply leaves it in sending. The queue waits as for unfinished checks, with the same two-hour limit,
without repeating that request or counting a second failure. Older rows have no request list and
keep their one-attempt limit. Once the checks end, no request can resume. A later failure on the
same head counts as a second failure even if the dispatcher never sent the reserved request.

The restart's row (act 1) also records the first end of the head's checks after it: `ended_at`, and
`green` true or false. Both stay null when the engine saw no end: the head was canceled again or got
a new push, or a red one was only held (the same steps failed on main, or the engine paused itself).
The view `v_restarted_heads` shows these rows, without the refused restarts, to the
[retro](engine-lessons.md#the-retros-database-access).
The dispatcher checks for these and for stalled PRs without a passed gate every three hours.
The same sweep first [rechecks the owner's visible requests](engine-asks.md#the-sweeps-recheck); a
failure there is logged and the repairs still run.
It reads the current PR before claiming work, skips forks, drafts, reserved branches,
other authors and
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
closes, or the open issue it was built for, is labelled `manual` or `needs-decision`, or while its
labels cannot be read. It takes no claim either, so a later pass can start it once the hold ends.

Before starting a red-CI or conflict repair, both the merge sweep and the recovery sweep check
the PR branch's local worktree in the same repository. A live process there or in a subdirectory
holds the repair without taking a claim or a slot. The next pass checks again after the process
exits. A missing checkout, failed read or timeout does not hold the repair.
The worktree lookup and process check share a three-second limit.

The same sweep diagnoses recent failed jobs outside that repair path, including failed jobs
without an issue when the checkout identifies a live project. It uses the project's checkout
and account. It looks back seven days and excludes later attempts, jobs waiting on the owner,
ordinary queue retries and the diagnoses themselves. The `recovery_claims` table reserves
the sweep and each diagnosis across restarts. An unavailable slot leaves the job for a later sweep.

A one-time PR or job claim and a parked continuation carry the intended run's id in
`pending_run_id` until the launcher reports success. A definite failure releases only that
reservation. If the start throws or the dispatcher stops, the next dispatcher pass or recovery
sweep checks the pending ids. A launcher holds a Postgres session lock on its id until it
returns, even past the five-minute room deadline. The check skips locked ids. After taking the
lock it releases a reservation with no run. Registration alone does not prove the worker started.
The launcher records Start under the run's row lock before asking the host to start the unit.
That event counts even if the host has since collected the unit. Without it, a bare registration
or one already closed as failed or stopped can be retried if the unit is known to be dead.
Recovery closes an open registration as stopped before releasing its claim, so a delayed launcher
cannot proceed. A live unit confirms the claim. An unknown unit state leaves it pending for the
next pass. Older claims, permanent refusals and the sweep itself have no pending id and stay
untouched.

The lead run starts outside the queue (`startUnqueued`, `starter.ts`), with the reason in its
brief, but only where a queue start could: the tick hands merge on green what its pass left of the
room (`leadRoom`, `merge-green.ts`). A stop (paused, the ceiling) or
no focus holds every one; the load hold holds none, since a repair is not new
work; the project's stop
([engine-projects.md](engine-projects.md#stop-a-project)) holds it; the ceiling and the project
limits count the queue's starts of the pass and each red lead run before it; a running run that
works on the item holds it. A held head writes no row, so a later sweep tries again. The old
queue's hold does not apply, since a live project has none. Test names and step names in
that reason are
JSON-quoted, cut, and have every `<!--` broken up, since they come from the build. The Woodpecker
token from the accounts file goes only into the `Authorization` header to the installation's
Woodpecker (`ENGINE_WOODPECKER_URL`).

#### An approval check

A repository can have a check that stays red until a named person approves the pull request. List it
in the project's `approval-checks` ([engine-projects.md](engine-projects.md#set-a-projects-checks)).
When every other check passed and only such a check is red, merge on green holds the PR with `held:
it awaits approval: <check>`. It restarts nothing, starts no lead run and does not merge main in,
because a new head needs a new approval. A check that reports only after the others finish leaves a
moment in which the head looks complete without it: list it in `checks` too, so a head without it is
never merged. A conflict is the exception: main is merged in, and the new head asks again.

The [read of what waits on the owner](engine-waiting.md) shows one request per head in "Needs you",
which names the pull request and the commit. It closes once the check is green, the head moves or
the PR closes. Recovery leaves such a PR alone too. Once the check is green, a later sweep merges
the PR. Where GitHub requires an up-to-date branch and main has moved meanwhile, main is merged in
first, and the new head needs its own approval.

Any other red check makes the head a red pipeline again, [above](#a-red-pipeline). A missing
required check is still recovered as on any other PR. The approval check itself must turn green: a
second run of it that passed beside the red one still holds the PR. A [version
PR](queue-releases.md#the-releases-bump-pr) of a release does not use this list.
