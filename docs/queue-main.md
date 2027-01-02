### A red main of a live project

A claim, a fix-issue link or a removal of a `tick_red_mains` row that changed a row announces
`engine_change` ([engine-mirror.md](engine-mirror.md#change-notifications)); a claim that finds
an existing Live claim announces nothing. A Live failure takes over a shadow streak, preserving
its start and fix issue. The `live` flag stays set until the dispatcher removes the row.

`red_main_streaks` keeps the history: one row per streak, with its start, its end, its first red
pipeline and its fix issue. A streak with no end is open, and a repository has at most one. A
streak opens and ends in the same transaction as the `tick_red_mains` change, for live and shadow
repositories alike; a new pipeline on a repository still red stays the same streak.

Each pass of the dispatcher, before the tick, reads the default branch of every live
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
checks decides. What holds merges is that rule alone, read over the checks of pushed code only:
Woodpecker's cron, tag, manual and other non-push checks are left out, unless no commit read has a
check of pushed code. The commits of main are
the first-parent chain among GitHub's 20 newest commits: the commits a merge
commit brought in are left out, but they count towards the 20, so merging a long PR leaves fewer
to read. Check runs of `pull_request`, `pull_request_target` and `pull_request_review` workflows
are left out too; a commit that had any reads by
the checks left. Woodpecker posts the status `error`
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
| Red, spec being fixed                             | None, or no fix issue                       | The owner's open issue naming the failing tests adopted                                                          |
| Red, spec just fixed                              | None, or no fix issue                       | Row claimed, no issue filed, one line                                                                            |
| Red                                               | Fix issue open                              | A comment for a newly failed check; the remembered checks updated, when they changed                             |
| Red, pipeline just triaged                        | None, no fix issue, or its fix issue closed | The owner's fix issue closed in the last 24 h naming the same pipeline recorded, nothing filed, one line         |
| Red                                               | No fix issue, or its fix issue closed       | Fix issue adopted or filed                                                                                       |
| Red, no failed commit among those read            | Fix issue closed or gone                    | Row deleted, nothing filed, one line                                                                             |
| Red                                               | Its fix issue's state cannot be read        | Nothing filed this pass                                                                                          |
| Green                                             | Fix issue open, or its state unread         | Fix issue with a recognized title closed with a comment, then the row deleted                                    |
| Green                                             | Adopted issue without that title            | Issue left open, one line; row deleted                                                                           |
| Green                                             | Title unread, or closing failed             | Row kept, one line; the next pass tries again                                                                    |
| Green                                             | No fix issue, or it is closed or gone       | Row deleted                                                                                                      |
| Green                                             | None                                        | Nothing                                                                                                          |
| Unreadable, or unfinished with nothing remembered | Any                                         | Nothing, one line                                                                                                |

New fix issues start with `Red default branch:`. The step also recognizes the older `Red main:`
prefix when adopting an issue, checking for a recent fix or closing an issue.

The row is written first. After a crash the step adopts an open issue the owner opened with
either prefix before filing another. A filed one has the
labels `bug` and `p1-critical`, created first when the repository lacks one, and names the failed
check's link (the pipeline in the failed
`ci/woodpecker/push/*` status when there is one, else the first
failed check with a plain `https` link), the first red commit of the failed checks' run and the
failed checks. No push goes
out: the fix issue is the engine's own work, and a push that needs nothing from the owner teaches
him to ignore the ones that do. A fix issue that cannot be filed keeps the
row without one, and the next pass tries again. Once every failed check has passed, the fix issue is
closed before the row goes, so a failed close or a
crash between the two leaves the row, and the next
pass closes the issue or finds it closed or gone.
Only an issue whose title starts with either prefix
is closed; another one the step adopted for naming the failing tests stays open. The kept row holds
no merge: merge on green reads main itself, so a row kept for a nightly check lets every PR through
while main's checks of pushed code are green. Every outcome is logged as a `red-main:` line.

A project opted in with `deno task engine:settings set restart-main on --project <name>` (off by
default) restarts a failed Woodpecker push build on the default branch once per commit before filing
a fix issue. Only push checks (`ci/woodpecker/push/*`) with a Woodpecker pipeline link are eligible;
GitHub Actions, cron, tag and checks without a Woodpecker link are never restarted. Every workflow
in the pipeline must be listed in the project's `required_checks` (with `ci/woodpecker/pr/` or
`ci/woodpecker/push/` stripped), and `required_checks` must contain at least one `ci/woodpecker/pr/`
or `ci/woodpecker/push/` entry, so deploy or publish
workflows are never restarted. Every failed step must be an OOM kill or a main-safe passing fault
(`network`, `registry`, `lighthouse`, `timeout` without axe-core `specs`, or `load` without `hung`
checks); `untouched`, `timing`, axe-core `timeout`, `hung` checks, deterministic steps, timed-out
pipelines, unreadable pipelines and unreadable logs file immediately without restarting. The restart
is recorded in `ci_red_heads` (`pr = <owner/repo>#main`, `head = <commit>`,
`act = RedAct.Restarted`) before calling Woodpecker. While the rerun is pending or its restart reply
was lost, subsequent passes wait up to `MAIN_RESTART_DEADLINE_MS` (60 minutes) without restarting
again or filing. When the default branch turns green on that commit, `recordEnd(..., true)` closes
the record (a newer green commit leaves the earlier commit's record without an end). If
the rerun fails with a new pipeline number on the same commit, Woodpecker refuses the restart, or
the deadline expires, `recordEnd(..., false)` closes the record and the fix issue is filed without a
second restart.

One kind of red main has nothing for a lead run to fix, so it files no issue: a spec already being
fixed. The logs are read only when no open fix issue and no covering closed one was found, either
to judge a `restart-main` push-build restart or to file a fix issue, at most once a pass. Each
distinct Woodpecker pipeline of the failed checks is
read: each failed step but the service containers, and each step's log, judged as merge on green
judges a red PR (`classifyLog` in `ci-flake.ts`). Without the dispatcher's Woodpecker, for a failed
check with no Woodpecker pipeline link, or when a pipeline or any failed step's log cannot be read,
the skip stays off and the red main files as the table's first row says.

- **A spec already being fixed.** When no open fix issue is adopted and every failed step's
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

A red main whose pipeline a fix issue closed lately is not filed again. Fix issues record exact
per-check evidence lines (`- Check: <name> at <sha>: <url>`) when failed checks are known. Such an
issue covers the red main when the owner opened it, its title starts with either prefix, it closed
in the last 24 hours, and either:

- its body has the line `- Pipeline: <the red pipeline's address>` (or `- Newest red commit: <sha>`
  when no check named a link), compared as a whole line so `.../pipeline/2797/1` never matches
  `.../pipeline/27971/1`, and—when the issue has `- Check:` lines and the red main lists checks—
  every remaining failed check has its exact `- Check:` line in the body; or
- every remaining failed check has a link, appears verbatim as a `- Check: <name> at <sha>: <url>`
  line in the body, and has an unfinished replacement (`PENDING` or `EXPECTED`) on a newer commit of
  the default branch.

Workflow run IDs alone are never compared, so a retry with a new job ID, a different run, a new
failing job, a failed replacement, or inconclusive evidence (such as a missing link) files a new
issue. A pending replacement cannot defer a repair past the 24-hour close window. When no open fix
issue is adopted, the step first reads by number
the fix issues in `red_main_streaks`, of the open streak and of the streaks that ended in the last
24 hours, newest streak first, and takes the first that covers. A read by number works under a
repository's old name. When none covers, it searches the owner's 30 newest closed issues for each
prefix (`gh issue list --state closed`, under the repository's current name, sorted by
creation) and takes the covering one with the highest number. The covering issue is the row's issue,
nothing is filed and the step logs one line; the next pass finds it again for as long as it closed
less than 24 hours ago. This covers a fix just merged, which closed its issue while main stays red
until the fix's own pipeline passes, a multi-job run whose first job passed while a remaining job's
replacement is still pending, and a main whose deciding commit falls back to an old red
pipeline while a cron pipeline on the new head still runs, after the green main closed the fix issue
and deleted the row. A newer failed pipeline, on
any commit, files a new issue. A streak's issue that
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
dispatcher files the upgrade as its own issue. At most once an hour, beside the passes (an install
takes minutes), it reads each live project's repository whose owner is the installation's, with the
pause and the hour as in Seed syncs (`libs/server/engine-queue/library-upgrade.ts`).

A repository with a release recipe, `.ringmaster/release.json`, is a library. Its newest version is
what JSR has for the first package of the recipe, checked until every package of `jsr` is on JSR at
that version. Its upgrade notes are the `## x.y.z` sections of `CHANGELOG.md` with a `### Upgrade`
heading. Every other repository is an app of it when an entry of `imports` in its root `deno.json`
or `deno.jsonc` has a package of the recipe as its key and pins that package at an exact version.
The lowest such pin counts; a key under another name and a range do not.

When the app is listed in the recipe's optional `apps` array (`owner/repo`), any newer version
files an upgrade issue and opens or updates one `[WIP]` pull request on `chore/library-bump-<n>`
that closes it. Otherwise, the upgrade's target is the higher of the newest version's new major
(`19.0.0`) and the newest noted version above the pin, up to the newest on JSR; with neither,
nothing is filed.

An issue of the owner's is this library's upgrade when its body has
`<!-- library-upgrade <owner/repo> -->` alone on a line, or its title starts with
`Library upgrade: <name>` or reads `build(deps): take <name>` (also `chore(deps)`, `bump` and a `!`
before the colon), in any letter case.

- **None open:** it files `Library upgrade: <name> <target>`, labelled `enhancement` and
  `p1-tooling` (or `p3-medium` for a routine release of a listed app with no new major or Upgrade
  note). A duplicate at or above the target blocks filing. A completed or declined issue at or above
  the target blocks filing until JSR has a newer stable release than the higher of the version in
  its title and the one recorded under `Newest version when filed`, even a patch. Without a valid
  record, only a decline or duplicate blocks filing. The dispatcher remembers the last 1,024 issue
  and version pairs it logged to avoid repeating the same message every hour.
- **The engine's own is open**, its title exactly in that form: a higher target renames the newest,
  except a routine release leaves an `in-progress` issue alone. The body is never written.
- **Any other upgrade issue of the library is open:** it is left alone and nothing is filed.
- **Listed app bump PR:** unless the issue is `in-progress`, has a fresh claim comment, is closed by
  another open pull request of the owner's, or the branch's pull request was closed or merged, the
  dispatcher moves exact pins and `deno.lock` in a scratch worktree (`bumpPinsInTree`), pushes
  `chore/library-bump-<n>` without force, and opens one `[WIP]` pull request when the branch has
  commits ahead of `main`.

A recipe, a version, a manifest or a list that cannot be read, or a write GitHub refuses, is a log
line, and the next library or app is still checked.

### Linked libraries

An app can link an unreleased library commit: its `linked.txt` names one library and full commit a
line ([development.md](development.md)). While that file is on main, the app cannot be deployed or
released, so the dispatcher returns it to published versions
(`libs/server/engine-queue/library-unlink.ts`). At most once an hour, with the pause and the hour as
in Seed syncs, it reads `linked.txt` on the default branch of each live project's repository whose
owner is the installation's. It runs beside the passes, because an install takes minutes. When the
dispatcher stops, it starts no new command and waits for the running one to end.

A linked library is the repository of the same name and owner. It is ready when the tag of its
newest version on JSR contains the linked commit and every package of its release recipe is on JSR
at that version. Until every linked library is ready, nothing is filed or opened and the step logs
why.

Then the step files `Return to published library versions`, labelled `enhancement` and
`p1-tooling`, unless the owner has one open with a line that starts with `<!-- library-unlink`. A
closed one that names the same commits means no: nothing is filed again until the links change.
From main, in a scratch worktree, it runs `sh infra/scripts/linked.sh fetch`, then `deno task unlink
<library>=<version>` with every library and `deno install --frozen` (or, for a Bun app with
`bun.lock`, `bun install --ignore-scripts --frozen-lockfile`, `bun run unlink <library>=<version>`
and `bun install --lockfile-only --ignore-scripts --frozen-lockfile`; a dual repo with both locks
also runs `bun install --ignore-scripts --frozen-lockfile` before `deno task unlink` and checks both
locks). It commits, pushes the branch
`chore/library-bump-<n>`, never forced, and opens one `[WIP]` pull request that closes issue `n`.
The engine's own pull request does not hold its issue, so a lead takes it, reviews it and merges it.

- **The same commits are still linked:** the open pull request stays as it is, and a later release
  does not change it. A branch pushed without a pull request gets one.
- **Main is linked to another commit meanwhile:** the pull request conflicts in `linked.txt`, so it
  cannot merge and remove the new link. Once a release contains the new commit, the step makes the
  change again from main and adds it to the same branch. A branch that also has someone else's
  commits is left alone.
- **Nothing is pushed** while the issue is `in-progress`, has a fresh claim comment or is closed by
  another open pull request of the owner's, or after the branch's pull request was closed or merged.

A read, a command or a write that fails is a log line, and the next app is still checked. The next
hour tries again.
