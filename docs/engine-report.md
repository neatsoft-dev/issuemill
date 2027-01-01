# Engine report

How the new engine writes the daily report the owner reads each morning, as the old engine's
digest does
([spy4x/ringmaster-prototype#182](https://github.com/spy4x/ringmaster-prototype/issues/182)).
It reads the
mirror's tables, so the same facts give the same text as the old report; it writes only with
`--store`: the digest's row ([What is stored](#what-is-stored)). It pushes nothing. Some facts come
from this instance as well:

- **The new engine's own runs** (`runs`, with their notes from `run_events`) join the mirrored runs.
  Both are needed: a run a skill starts with `agent-run start` is written to the old engine's SQLite
  file and reaches this report only through the mirror, while a run the new engine starts is only in
  `runs`. A run in both counts once, as the new engine's row. The starter records a follow-up
  run's cause in `runs.cause` ([queue-dispatch.md](queue-dispatch.md#when-a-pass-runs)),
  so those runs
  count in the follow-up line.
- **The merged issues** are the ones the dashboard counts, the rows of `v_goal_merged_issues`
  whose time (`at`) is in the window ([engine-mirror-views.md](engine-mirror-views.md)), so the
  report of a whole engine day names as many as the dashboard's chart. An issue dropped as closed
  after its work merged counts, and one of a project in shadow mode now does not. An issue's time is
  when its last pull request merged, and it is a row only once its queue item settled. So when a
  report is made between the two, the issue belongs to that report's window, as on the dashboard,
  and no stored report lists it. The PRs and the summary of an issue come from the lead run that
  settled it: the last lead run on its issue that ended by the item's last change, else the last
  one that ended before the report's end. A later read-only or failed run does not hide them.
- **What waits on the owner** is what "Needs you" on Now lists without an answer
  ([engine-asks.md](engine-asks.md)), except requests from chat runs. The report includes requests
  still open when it is made, however old. Only the
  [summary](#the-summary) and the stored `facts` (`needsYou`) have it.
- **The new engine's queue** (`queue_items`) joins the mirrored queue's blocked and waiting issues
  for its projects live in the window only: a project in shadow mode starts nothing, so its items
  are only what the tick would have done. A project counts as live in the window
  when it is live now or the tick recorded a
  start, continue or plan for it in the window, which it does only off shadow mode, so a project
  set back to shadow keeps its earlier rows. An
  issue the new engine worked in the window (waiting, claimed, blocked or done) shows once, as the
  new engine's row. A queued or dropped row is only the tick's plan, so the mirror's row stays.
- **The open lessons** are this engine's (`lessons`), by kind with the newest detail shown. The old
  engine is off, so nobody closes its lessons (`engine_lessons`) any more, and they are left out.
- **The tick's load holds** (`tick_load_holds`) join the mirrored ones while a project is live in
  the window. A tick hold within 5 minutes of a mirrored one is the same load, seen by both
  engines, and counts once, as the mirror's.
- Today's spend and the sum of the group limits (item 2 below), the slowest steps, which the
  [transcript import](engine-import.md) writes (item 6 below), and, while a project is live, the
  engine's own pause (item 9 below), and the groups with their limits and holds (item 10 below).

The report goes to no push: the owner reads it in the panel ([The push](#the-push)).

**You need:** this instance's Postgres with its migrations applied and the mirror running
([engine-mirror.md](engine-mirror.md)) and `gh` signed in.

The report's code is in `libs/server/engine-report/`. Code outside the folder imports its `+lib.ts`,
whose module doc lists the exceptions.

## engine:report

```sh
deno task engine:report
deno task engine:report --since 6h
deno task engine:report --store
```

| Flag                 | What it does                                             | Default   |
| -------------------- | -------------------------------------------------------- | --------- |
| `--since <duration>` | The window, ending now: `90`, `90s`, `30m`, `2h` or `1d` | see below |
| `--store`            | Stores the report as a `digests` row                     | off       |

Without `--since`, a `--store` run's window starts where the last stored report ended (the newest
`at` in `digests`), however long ago, so the report after a failed one covers its hours too. With
no stored report yet, or without `--store`, the window is the last 24 hours. A `--since` window is
1 second to 7 days. A bad argument (`--ntfy` too, which is gone) exits with 2 and
reads nothing; a failed read exits with 1 and stores nothing.

## What is stored

Each `--store` run stores one `digests` row; a run without `--store` stores nothing. The row holds
when the report was made (`at`, the window's end), the window's start (`since`), the whole printed
report (`text`) and the facts it was made from (`facts`, the `Digest` object as JSON),
and its summary (`summary`, `NULL`
when there is none: [The summary](#the-summary)).

A chat run is listed with its cost and status, never its answer, last words or notes, and its
requests, refused commands and slow steps are left out.
Rows stored before that rule can hold them; deleting
an account for good removes most of them ([engine-runs.md](engine-runs.md#chat-questions) says what
stays).

The SPA reads the rows back on `/digests`, for the operator who sees every
group: [Daily digest pages](digest-pages.md).

When the row cannot be stored, the output gets `Digest not stored: <error>.` under the report and
the command exits with 1.

## What the report says

A renamed repository appears under its current name, in headings, refs and links, and two registered
names of one repository share one heading. Text an agent or a person wrote is quoted word for word,
old names included. A repository keeps its registered name when the current one cannot be safely
told ([Renamed repositories](queue-inputs.md#renamed-repositories)), and every one does when the
registered projects cannot be read. All the GitHub reads together get 30 seconds; a repository read
by then under none of its registered names keeps the registered one. The summary is written from the
renamed facts; the row's `facts` keep the registered names.

While a [manual update hold](deploy-updates.md#roll-back) is in place, the report opens with
`Updates paused manually: "Investigating a regression"`, even before the first update check.
An empty or blank file means no reason was given. If the file cannot be read, the report asks
you to check whether updates are paused. The summary model never receives the hold reason.

Without a manual hold, if the engine update has deployed nothing for an hour or more, the report
opens with `Deploys
stopped since 2026-11-30 13:37 UTC: the checkout is on a detached head, not main`, read from the
update's state file ([homelab-engine-jobs.md](homelab-engine-jobs.md), "The engine update").
Each repository whose main has been red for more than 3 hours gets a line next, oldest
first, as `Main red since 2026-11-30 02:05 UTC: main of spy4x/seed is red; its fix
spy4x/seed#1636 is queued.`: the streak's start is `since` in `tick_red_mains`, and the fix is
`running` (a lead run claimed it), `queued`, `held: <the queue's reason>`, `held: not in the
queue`, or the line says main `has no fix issue yet`. A reader that fails leaves these lines out.
Then each engine day that ended in the window with no retro gets `No retro ran on 2026-12-21.`,
oldest first. Failed and usage-limited retros do not count, a day with no earlier counted retro is
not named, and a reader that fails leaves these lines out.
Then each live project whose [nightly docs check](engine-docs.md) failed in the window or is behind
gets a line that starts `Nightly docs check of spy4x/seed:` and says how many runs failed, what the
last one said, and up to when its merged pull requests are
checked. A project whose last check is over 7 days old is
named only when a run failed, because its check was switched
off; a reader that fails leaves these lines out.
Then it gives the window's start, as `Since 2026-11-16 02:00 UTC`, and
up to three lines about how the
window's runs ended:

- `Outcomes: 3 done, 12 handed to merge, 1 parked with work left, 0 waiting, 0 blocked`, always.
  It counts top-level lead runs only, and any other status counts in none. A run is **handed** when
  it ended parked and the `merge` list in its result is not empty, whatever the list holds.
- `Follow-up runs: merge 4 ($3.10, median wait 12 min), conflict 2 ($1.05)`, when the tick started
  any: by cause, the most expensive first. The wait runs from the end of the issue's previous
  top-level lead run of either engine to the follow-up's start, and a run with no such lead run
  has no wait. A new-engine run's cost is its estimate until its cost is known.
- `Deadline: 2 lead runs ended at their deadline, $4.00`, when there are any: top-level lead runs
  that timed out, or that parked after the deadline asked them to wrap up. For a mirrored run, that
  is when its latest stop request since its last launch was the deadline's.

Then, in this order, each section only when it has something:

1. **Achievements**: the issues merged in the window, under one `<repo>:` header per
   repository (the one with the most first), each as `#<n> <title>` with the first sentence of its
   last run's summary under it, then the runs' good news. `- none` when there is neither.
2. **Spend**: today's spend against the sum of the group limits
   ([Daily dollar limits](engine-budget.md)), the window's, the merged issues per $100,
   and how many done issues were features and dependencies.
3. **Failures**: failed, timed-out, over-budget and out-of-turns runs, and the blocked issues.
4. **Waiting**: the waiting issues with their PRs and what they wait on. A blocker the database
   knows is closed reads `spy4x/seed#4 (closed)`: it is done in either queue, or a link recorded it
   closed. The newest link of this engine (`issue_links`) wins, and the mirror's
   `engine_issue_links` count only when this engine has none. The report asks
   GitHub nothing for this: each tick records the state of every
   issue a waiting item of the new queue
   waits on ([queue-waits.md](queue-waits.md#what-a-waiting-issue-waits-for)), so
   such a blocker closed on GitHub reads as
   closed from the next tick on. One of the old engine's waiting items still reads as open until
   its link is recorded again.
5. **Obstacles**: the open `p1-tooling` issues of every `<owner>/*` repository, at most 100 and a
   line that says so when there are more, or a line that says `gh` could not list them in 60
   seconds, then one line when the memory checkout
   `/srv/code/memory` (`ENGINE_MEMORY_DIR`) has uncommitted changes or is behind
   `origin/main`, with the counts, or when `git` could not read it (naming that folder when
   `ENGINE_MEMORY_DIR` points outside `<ENGINE_CODE_ROOT>/memory`). A clean, current checkout adds
   no line. The report fetches `origin/main` first and changes nothing else in the checkout. Last,
   one line per worktree with no PR whose last commit is 14 days old or more, which the
   [worktree sweep](queue-pulls.md#worktree-sweep) keeps, or a line when a repository's worktrees
   could not be read. Only a worktree whose last commit is that old is looked up on GitHub.

   Then, under `Behind Seed`, one line per live app of the owner that is built on Seed, with how
   many of Seed's commits it lacks, read from GitHub as [Seed syncs](queue-main.md#seed-syncs)
   reads them: `- acme/shop: 299 commits`, `- acme/shop: up to date`, or `- acme/shop: could not be
   read`. A reader that fails leaves the section out. The report files no sync issue.

   **Weekly scan** reads the latest `~/.local/state/issuemill/scans/status.json` updated in the
   report window. A missing, empty or out-of-window snapshot means no scan. An unreadable or
   malformed snapshot means status unavailable. A retry marks a failed or incomplete stage.
   Each project shows the latest result and its confirmed grouped issues for the UTC ISO week.
   A retry with no new changes keeps the weekly count. Never add counts across reports.
6. **Bottlenecks**: the load holds, the 5 lesson kinds with the most minutes, and the 5 slowest
   steps.

   **Idle hours over the past 7 days** groups [pass reasons](queue-waits.md) for delayed starts
   and, separately, merge waits by repository. These waits can overlap. Each pass counts until
   the next pass before the report, clipped at the week's start. Gaps over 30 minutes break
   the sequence, as in the tick outage check. Without measured waits the section is absent.
7. **Wait from passed gate to merge**: one line per repository of the owner where a pull request
   that the owner opened merged in the window, the one with the most first, as `- acme/seed: 48
   merged, median 19.1 h, 90th percentile 26.3 h`. Other authors' pull requests are not counted.
   A wait runs from the first gate comment that names the head that
   merged to the merge, so a gate on an older head counts for nothing. A gate comment is the
   owner's, starts with `<!-- agent -->` and holds the `gate-passed` marker, as the
   [gate sweep](queue-pass.md#one-pass) reads it. A
   pull request with no such comment before its merge is
   merged but has no wait, and the line says how many had one (`20 merged, 11 with a passed gate`,
   or `none with a passed gate`). Each source pull request counts once. Only a comment among
   a pull request's last 100 is read. Under an hour a wait
   prints in minutes, from there in hours. `gh` reads GitHub when the report is made; when it
   cannot within 60 seconds, or returns fewer results than it counted (a search returns at most
   1,000), the section says the merged pull requests could not be read.
8. **Stood still**: each stretch of 3 hours or more in which a group
   [stood still](queue-pushes.md#standstill-pushes) during the window, oldest first, with its start,
   its end or `still going`, and each cause in the order it
   began, as `- Group Acme, 2026-12-21 13:04
   UTC to 2026-12-21 16:28 UTC: "first cause", then "second cause"`. A stretch that began before the
   window keeps its true start. A reader that fails leaves the section out.
9. Whether the loop is paused, and why: the [engine's own pause](engine-pause.md) while any project
   is live, else the mirrored one.
10. **Groups**: one section per live group, by name, headed `Group <name>`: its runs of the window,
   its merged issues and what those runs cost (`- 12 runs, 3 merged, $14.20 spent in the window`),
   then its spend today against its own daily limit, with `, held` once the spend has reached it
   (`- Today: $9.10 of $40, held`). A run counts for its project's group, else for the group of
   the account it signed in as, as the [daily limits](engine-budget.md) count it; a new-engine
   run's cost is its estimate until its cost is known. Last, a `No group` section counts the runs
   and merged issues of no group, when there are any. The old engine's digests have no such
   sections.
11. **Runs**: each run that started or ended in the window, or still runs, with its status (a handed
    run reads `(handed to merge)`), cost (a new-engine run's estimate until its cost is known, as
    today's spend counts it), summary, PRs (as `PR owner/repo#n`), notes, what it needs
    from the owner, a reported injection, and what a running one does now.

Text a run wrote is quoted with its id, on one line, at most 300 characters, so it cannot pass for
the report's own line.

## The summary

Before it stores the digest, a `--store` run asks a cheap model for three to five plain sentences:
what was merged and spent, every listed item waiting on the owner by its issue (or exactly "Nothing
waits on you."), the failures and blocked items, and the biggest bottleneck. The model reads the
digest's facts without the run list, each list capped at 10 items
(5 for lessons and slow steps) with a count
of the rest, and each agent text cut to 300 characters (`libs/server/engine-report/summary.ts`).
What waits on the owner is listed with agents' questions first, then blocked issues, other asks and
his own GitHub chores, the oldest first in each.

The call is a read run named `digest-summary` on Haiku, started through the run lifecycle as the
retro is, so it shows on the Runs page with its cost. Its own page opens only for those who may read
the digest ([Who may open a run](engine-run-page.md#who-may-open-a-run)).
It gets no tools at all (`--tools ""`), not
even the read tools, so text injected into the facts cannot make it read a file from the engine's
checkout into the stored summary. It has a 90-second deadline and $0.25 budget,
and the report waits at most 2 minutes for it. A run that cannot start, ends other than done, still
runs after the wait, names an issue the facts do not, says in any words that nothing waits while
something does, or leaves out the issue of a listed item waiting on the owner or of a listed failed
run gives no summary: the digest is stored without one, and standard error says
`digest summary skipped: <why>`. A summary is cut at a sentence end to 1200 characters, and an
issue named only past the cut counts as left out.

## The push

There is none. The owner asked on 2026-12-17 that the digest not go to his phone: it needs nothing
from him, and a push that needs nothing teaches him to ignore the ones that do. The digest is
stored and read on `/digests`, and `ENGINE_PUSHES_LIVE` does not matter to it.

The daily unit runs `engine:report --store` at 09:00 local time
(`infra/systemd/issuemill-engine-report.timer`, missed runs caught up on boot):
[install and enable it](homelab-engine-jobs.md#the-daily-report).

## Next

- [Engine pushes](engine-pushes.md): the pushes the engine does send.
- [Mirror the old engine's data](engine-mirror.md): the tables the report reads.
