# Engine report

How the new engine writes the daily report the owner reads each morning, as the old engine's
digest does ([spy4x/ringmaster-prototype#182](https://github.com/spy4x/ringmaster-prototype/issues/182)). It reads the
mirror's tables, so the same facts give the same text as the old report; it writes only with
`--ntfy`: the digest's row ([What is stored](#what-is-stored)) and a push it sends. Some facts come
from this instance as well:

- **The new engine's own runs** (`runs`, with their notes from `run_events`) join the mirrored runs.
  Both are needed: a run a skill starts with `agent-run start` is written to the old engine's SQLite
  file and reaches this report only through the mirror, while a run the new engine starts is only in
  `runs`. A run in both counts once, as the new engine's row. The starter records a follow-up
  run's cause in `runs.cause` ([engine-queue.md](engine-queue.md#when-a-pass-runs)), so those runs
  count in the follow-up line. The new engine has no child runs, so its runs add nothing to the
  deadline-request line; a run that hit its deadline counts as timed out.
- **The new engine's queue** (`queue_items`) joins the mirrored queue for its projects live in the
  window only: a project in shadow mode starts nothing, so its items are only what the tick would
  have done. A project counts as live in the window when it is live now or the tick recorded a
  start, continue or plan for it in the window, which it does only off shadow mode, so a project
  set back to shadow keeps its earlier rows. An
  issue the new engine worked in the window (waiting, claimed, blocked or done) shows once, as the
  new engine's row. A queued or dropped row is only the tick's plan, so the mirror's row stays: an
  issue the old engine finished, which the tick then dropped, still counts as merged. A done item
  keeps no run,
  so its PRs and summary come from the lead run that settled it: the last lead run on its issue
  that ended by the item's last change, else the last one that ended before the report's end. A
  later read-only or failed run does not hide them.
- **The new engine's lessons** (`lessons`) join the old engine's (`engine_lessons`): each kind's
  open lessons of both count together, its newest detail shown.
- **The tick's load holds** (`tick_load_holds`) join the mirrored ones while a project is live in
  the window. A tick hold within 5 minutes of a mirrored one is the same load, seen by both
  engines, and counts once, as the mirror's.
- Today's spend and the sum of the group limits (item 2 below), the slowest steps, which the
  [transcript import](engine-import.md) writes (item 6 below), and, while a project is live, the
  engine's own pause (item 7 below), and the groups with their limits and holds (item 8 below).

The live instance pushes the report each morning ([The push](#the-push)). An instance without
`ENGINE_PUSHES_LIVE=true` prints and stores it, and pushes nothing.

**You need:** this instance's Postgres with its migrations applied and the mirror running
([engine-mirror.md](engine-mirror.md)), `gh` signed in, and for a push the settings of
[engine pushes](engine-pushes.md#settings).

## engine:report

```sh
deno task engine:report
deno task engine:report --since 6h
deno task engine:report --since 24h --ntfy
```

| Flag                 | What it does                                             | Default |
| -------------------- | -------------------------------------------------------- | ------- |
| `--since <duration>` | The window, ending now: `90`, `90s`, `30m`, `2h` or `1d` | `24h`   |
| `--ntfy`             | Stores the report, and pushes it once pushes are live    | off     |

The window is 1 second to 7 days. A bad argument exits with 2 and reads nothing; a failed read
exits with 1 and stores nothing. A push never fails the command: its outcome is the output's last
line.

## What is stored

Each `--ntfy` run stores one `digests` row, whether or not it pushes; a run without `--ntfy` stores
nothing. The row holds when the report was made (`at`, the window's end), the window's start
(`since`), the whole printed report (`text`, never the push's cut body nor the push line) and the
facts it was made from (`facts`, the `Digest` object as JSON), and its summary (`summary`, `NULL`
when there is none: [The summary](#the-summary)).

The SPA reads the rows back on `/digests`, for the operator only: [Daily digest pages](digest-pages.md).

The row is stored before the push. When it cannot be stored, the push still goes, the output gets
`Digest not stored: <error>.` above its push line, and the command exits with 1.

## What the report says

While the engine update has deployed nothing for an hour or more, it opens with that, as `Deploys
stopped since 2026-11-30 13:37 UTC: the checkout is on a detached head, not main`, read from the
update's state file ([homelab-engine-jobs.md](homelab-engine-jobs.md), "The engine update").
Each repository whose red main has held merges for more than 3 hours gets a line next, oldest
first, as `Red main holds merges since 2026-11-30 02:05 UTC: main of spy4x/seed is red; its fix
spy4x/seed#1636 is queued.`: the streak's start is `since` in `tick_red_mains`, and the fix is
`running` (a lead run claimed it), `queued`, `held: <the queue's reason>`, `held: not in the
queue`, or the line says main `has no fix issue yet`. A reader that fails leaves these lines out.
Then it gives the window's start, as `Since 2026-11-16 02:00 UTC`, and up to three lines about how the
window's runs ended:

- `Outcomes: 3 done, 12 handed to merge, 1 parked with work left, 0 waiting, 0 blocked`, always.
  It counts top-level lead runs only, and any other status counts in none. A run is **handed** when
  it ended parked and the `merge` list in its result is not empty, whatever the list holds.
- `Follow-up runs: merge 4 ($3.10, median wait 12 min), conflict 2 ($1.05)`, when the tick started
  any: by cause, the most expensive first. The wait runs from the end of the issue's previous
  top-level lead run of either engine to the follow-up's start, and a run with no such lead run
  has no wait.
- `Deadline: 2 lead runs ended at their deadline, $4.00`, when there are any: top-level lead runs
  that timed out, or that parked when their latest stop request since their last launch was the
  deadline's.

Then, in this order, each section only when it has something:

1. **Achievements**: the queue issues done in the window, under one `<repo>:` header per
   repository (the one with the most first), each as `#<n> <title>` with the first sentence of its
   last run's summary under it, then the runs' good news. `- none` when there is neither.
2. **Spend**: today's spend against the sum of the group limits
   ([Daily dollar limits](engine-budget.md)), the window's, the merged issues per $100,
   and how many done issues were features, split steps and dependencies.
3. **Failures**: failed, timed-out, over-budget and out-of-turns runs, and the blocked issues.
4. **Waiting**: the waiting issues with their PRs and what they wait on. A blocker the database
   knows is closed reads `spy4x/seed#4 (closed)`: it is done in either queue, or the newest state a
   link recorded of it (`issue_links`, the mirror's `engine_issue_links`) is closed. The report asks
   GitHub nothing: each tick records the state of every issue a waiting item of the new queue
   waits on ([engine-queue.md](engine-queue.md)), so such a blocker closed on GitHub reads as
   closed from the next tick on. One of the old engine's waiting items still reads as open until
   its link is recorded again.
5. **Obstacles**: the open `p1-tooling` issues of every `<owner>/*` repository, at most 100 and a
   line that says so when there are more, or a line that says `gh` could not list them in 60
   seconds, then one line when the memory checkout
   `/srv/code/memory` (`ENGINE_MEMORY_DIR`) has uncommitted changes or is behind
   `origin/main`, with the counts, or when `git` could not read it. A clean, current checkout adds
   no line. The report fetches `origin/main` first and changes nothing else in the checkout. Last,
   one line per worktree with no PR whose last commit is 14 days old or more, which the
   [worktree sweep](engine-queue.md#worktree-sweep) keeps, or a line when a repository's worktrees
   could not be read.
6. **Bottlenecks**: the load holds, the 5 lesson kinds with the most minutes, and the 5 slowest
   steps.
7. Whether the loop is paused, and why: the [engine's own pause](engine-pause.md) while any project
   is live, else the mirrored one.
8. **Groups**: one section per live group, by name, headed `Group <name>`: its runs of the window,
   its merged issues and what those runs cost (`- 12 runs, 3 merged, $14.20 spent in the window`),
   then its spend today against its own daily limit, with `, held` once the spend has reached it
   (`- Today: $9.10 of $40, held`). A run counts for its project's group, else for the group of
   the account it signed in as, as the [daily limits](engine-budget.md) count it; a new-engine
   run's cost is its estimate until its cost is known. Last, a `No group` section counts the runs
   and merged issues of no group, when there are any. The parity report compares the text without
   these sections, which the old engine never wrote.
9. **Runs**: each run that started or ended in the window, or still runs, with its status (a handed
   run reads `(handed to merge)`), cost (a new-engine run's estimate until its cost is known, as
   today's spend counts it), summary, PRs (as `PR owner/repo#n`), notes, what it needs
   from the owner, a reported injection, and what a running one does now.

Text a run wrote is quoted with its id, on one line, at most 300 characters, so it cannot pass for
the report's own line.

## The summary

Before it stores the digest, a `--ntfy` run asks a cheap model for three to five plain sentences:
what was merged and spent, every item waiting on the owner by its issue (or exactly "Nothing waits
on you."), the failures and blocked items, and the biggest bottleneck. The model reads the digest's
facts without the run list, each list capped at 10 items (5 for lessons and slow steps) with a count
of the rest, and each agent text cut to 300 characters (`libs/server/engine-report/summary.ts`).

The call is a read run named `digest-summary` on Haiku, started through the run lifecycle as the
retro is, so it shows on the Runs page with its cost. It gets no tools at all (`--tools ""`), not
even the read tools, so text injected into the facts cannot make it read a file from the engine's
checkout into the stored summary. It has a 90-second deadline and $0.25 budget,
and the report waits at most 2 minutes for it. A run that cannot start, ends other than done, still
runs after the wait, names an issue the facts do not, says in any words that nothing waits while
something does, or leaves out the issue of a listed item waiting on the owner or of a listed failed
run gives no summary: the digest is stored and pushed without one, and standard error says
`digest summary skipped: <why>`. A summary is cut at a sentence end to 1200 characters, and an
issue named only past the cut counts as left out.

## The push

With `--ntfy` and `ENGINE_PUSHES_LIVE=true`, the summary, when there is one, then the report go through the push module as a digest
push: title `Background lead digest`, priority default, after the same guard and secret scan as
every push. A digest is no good news, so the good-news cap never holds it back. A longer report is
cut to 4096 bytes: whole items go from the end, and a last line names the command that prints all
of them. A push ntfy took is a `pushes` row of kind 4.

Without `ENGINE_PUSHES_LIVE=true`, `--ntfy` sends no push and records none; it still stores the
digest. The output then ends with
`Push skipped: ENGINE_PUSHES_LIVE is not true, so this instance pushes no digest.`

The daily unit runs `engine:report --since 24h --ntfy` at 09:00 local time
(`infra/systemd/issuemill-engine-report.timer`, missed runs caught up on boot):
[install and enable it](homelab-engine-jobs.md#the-daily-report).

## Next

- [Engine pushes](engine-pushes.md): the guard, the scan and `ENGINE_PUSHES_LIVE`.
- [Mirror the old engine's data](engine-mirror.md): the tables the report reads.
