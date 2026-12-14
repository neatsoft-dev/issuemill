# Engine parity report

The parity report shows, for one UTC day, whether the new engine behaves like the old one: the
dashboard's data and costs, what each engine's queue chose, the pushes each sent, the merges the
new engine held on a red main, and the daily report each wrote. It was built as the check before the old instance went off ([spy4x/ringmaster-prototype#59](https://github.com/spy4x/ringmaster-prototype/issues/59)); the old instance is off now, so a report reads days from before then.

**You need:** this instance's Postgres with its migrations applied and the mirror filling it
([engine-mirror.md](engine-mirror.md)), the shadow tick recording decisions
([engine-queue.md](engine-queue.md)), and read access to the old engine's SQLite file.

## Write the report

Run it right after a mirror pass, so the data compares the same moment on both sides:

```sh
DB_HOST=127.0.0.1 DB_PORT=5442 \
  ENGINE_SQLITE_PATH=$HOME/.local/state/agent-run/runs.sqlite \
  deno task engine:parity --day 2026-11-16 --markdown
```

Without `--markdown` it prints one JSON line, `{ "success": true, "output": <report> }` or
`{ "success": false, "error": … }`. The Markdown is meant for a GitHub comment. It writes every
`owner/repo#n` and `@name` as code, and escapes backticks in values, so posting it adds no
"mentioned" event to the issues it lists and pings nobody.

It reads both databases and writes to neither: SQLite is opened read-only, and Postgres is read in
read-only snapshots. It runs no program.

| Exit | When                                                              |
| ---- | ----------------------------------------------------------------- |
| 0    | The report was written, clean or not.                             |
| 1    | A read failed: a database is away, a query failed, a row is bad.  |
| 2    | `--day` is missing or not a real date, or an extra argument came. |

| Variable             | What it does                                                           |
| -------------------- | ---------------------------------------------------------------------- |
| `ENGINE_SQLITE_PATH` | The old engine's file. Required.                                       |
| `DB_HOST`, `DB_PORT` | Where Postgres listens. They win over the [env file](development.md#env-files)'s. |

## Data

Every dashboard view, run on the old SQLite file and on Postgres, as
[`engine:compare`](engine-mirror-views.md#compare-the-views) runs them. Each view shows its rows on each
side and how many rows only one side has, with the first 10 of them. A view whose columns differ
lists both column lists instead. The section also gives the time the snapshots were taken.

The views cover all time, not only the chosen day.

## Costs

`v_daily_spend` of that date on both sides, side by side per kind of session: sessions and dollars.
The view's day is the engine's (`ENGINE_TIME_ZONE`): in UTC+7 the row for `2026-11-16` covers
17:00 UTC of the 15th to 17:00 UTC of the 16th. A kind one side lacks shows as `–`.

## Queue

The [shadow report](engine-shadow-report.md) of the same UTC day. Each issue
only one engine chose is marked **explained**, with its cause, or **unexplained**:

| Only in | Explained when                                                                           |
| ------- | ---------------------------------------------------------------------------------------- |
| old     | The new engine skipped the issue because its project had no lead slot, and no other issue of the project skipped for that reason ranked ahead of it in that tick. |
| old     | The new engine's pass before the start stopped at the overall ceiling of lead runs.      |
| old     | The new engine skipped the issue for its project's lead slot behind other such skips of the project in that tick, and the old engine started every one of them between that tick and this start: several slots freed at once. |
| old     | The new engine's latest pass skipped the issue because the old tick was watching its pipeline, also when the new queue holds it `waiting`, or because the old queue held it `waiting`: the old engine saw the condition wake it first. |
| old     | The new engine's latest pass recorded the issue as waiting in the new queue (a skip starting `it waits in the new queue`), and the oldest pass after the start with a row that reflects the blockers shows them clear, or the new engine wrote no row on the issue after the start: the old engine saw the condition first. Clear rows are written only after the tick found no open blocker, or for an item that finishes a merge, which no blocker holds, so the tick reads none: `would_start` outside the gate sweep, and the skips `checks still running on …` and `another run works on <this issue>`. |
| old     | The new engine's pass before the start was held for load and wrote at least one row on the issue, every one a hold skip. The issue's latest row earlier that day, in a pass that was not held, shows the new engine would have started it: `would_start`, `would_continue` or a skip for a lead slot. The old engine did not start the issue through a hold of its own. |
| old     | The issue's release ended just before the start and the mirror had not copied the end when the new engine's latest pass ran. That pass either skipped the issue for its unfinished release (`the tick finishes its release`), and one release ended no earlier than 5 minutes before that pass; or it wrote no row on the issue (the report never reads release-step rows) and walked its whole queue, ending with `no queued item` or `<n> queued item(s) skipped, none started`, or with no stop row because it would start another issue, and one release reopened the issue unseen by that pass, while the new queue still held it `done`. A release reopened the issue unseen when it is `failed`, or `done` with after-steps (a non-empty `after`), its `updated_at` lies from 5 minutes before the pass to the start, and no pass up to and including this one recorded it reaching that stage; or when it is `resolved` and the first pass that recorded it `failed` came after this pass and within 15 minutes after the start; or when it is `resolved`, no pass recorded it `failed`, and its `updated_at` lies in that same window. A `done` release without after-steps leaves the issue closed, and a `resolved` one recorded `failed` at or before the pass had already reopened it where that pass could see, so neither counts. Either way the issue had at least one release by the start and each had ended. A `done` or `failed` release ended at its `updated_at`. A `resolved` one ended at its `updated_at` too, or, when that is after the start, at the first pass that recorded it `failed`, if that pass came within 15 minutes after the start. That last case is an accepted limit: the mirror keeps no stage history, so such a release counts as ended even if it failed just after the start. |
| new     | The old engine was already running the issue when the new engine chose it.               |
| new     | The choice is a gate-sweep `would_start` row, and the old queue row has pending merges or is `done`: the old engine merges the PR in code, without a run. |
| new     | The choice is no gate-sweep row, the new engine's pass was not held, and the old engine held a tick within 5 minutes of the choice without letting this issue through. |

Each engine samples CPU pressure and CI backlog at its own moment, so one can start an issue while
the other holds. Every signal the old engine recorded counts as a hold (`load`, `cpu-pressure`,
`ci-pending`). A `continue <run id>` label on an old hold names a run, not an issue, so it may be
this very start: an old start within 5 minutes after such a hold is not explained by the new
engine's hold. A held pass that walks the whole queue writes a row for every queued item and every
capped parked run. With no row on the issue, the pass did not have it queued or ended before
reaching it, at the overall ceiling or with no focus project, so its hold explains nothing. That
covers an old planning run too: a held pass writes no row for one. A held pass writes its hold skip
before the checks that would have stopped the item anyway (the old queue holding it `waiting`, an
idle hold, the milestone, the blockers), so that skip alone proves nothing. The report reads the
issue's latest row earlier that day in a pass that was not held, skipping over every held pass
between. Only `would_start`, `would_continue` or a skip for a lead slot proves the issue was
startable; after any other row the hold explains nothing. An issue with no earlier unheld row that
day stays unexplained, because the report cannot prove it was startable. A held new pass that let a
finishing run through differs by rule, not by sampling, so that choice is not explained by an old
hold. Neither engine's hold stops the gate sweep, so a gate-sweep choice is never explained by a
hold. A difference with no hold on either side stays unexplained.

In the first three, the issue was first in line, or behind only issues the old engine started too,
and the old engine took the free slot before the new engine's next pass: passes come up to 10
minutes apart, and the mirror lags up to 5. The decision
read comes from the new engine's latest pass at or before the old start: the issue's row in that
pass, else that pass's stop. An older row on the issue does not count when a later pass before the
start wrote none, for example because it stopped for a pause. Everything else is unexplained:

- another issue of the project skipped for its lead slot, ranked ahead in that tick, that the old
  engine did not start between that tick and this start (the report names it);
- the new engine has no decision row for the issue;
- a later pass than the issue's row stopped for another reason than the ceiling, such as a pause
  or a load hold that wrote no row on the issue (the report names the reason), or did not stop yet
  wrote no row on the issue, unless a release reopened the issue unseen as the table above says;
- its decision in that pass was something else: in a pass that was not held, `waiting` or a skip
  for another reason; in a held pass, a hold skip of an issue not proven startable as above, or the
  pass's stop when it wrote no row on the issue;
- the oldest pass after the start with a row that reflects the blockers still holds the issue, with
  a `waiting` row or a skip starting `it waits in the new queue`; a hold beats a clear row of the same pass;
- the new engine wrote rows on the issue after the start and none reflects the blockers, such as
  skips for a lead slot or a load hold: nothing proves the blocker cleared;
- the new engine's latest pass skipped the issue for its unfinished release, or wrote no row on it
  after walking its queue, and the issue has no release from before the start or one of them had
  not ended by the start (`joined` and every other unfinished stage count as not ended);
- the new engine's latest pass skipped the issue for its unfinished release, and the last of its
  releases ended more than 5 minutes before that pass;
- the new engine's latest pass wrote no row on the issue after walking its queue, and no release
  reopened the issue unseen by that pass as the table above says: for example a `done` release
  without after-steps, or a release that pass or an earlier one had already recorded as `failed`
  or `done`;
- the new engine's latest pass wrote another row on the issue, or stopped before its queue or for
  load, even when a release had just ended;
- the old engine was not running an issue only the new engine chose, and did not merge it in code
  as above; a gate-sweep item the old queue holds `queued` without merges, after its issue stayed
  open, counts here, even when the old engine held a tick around the choice.

A day with no tick decisions proves nothing, so its queue section is never clean.

## Pushes

The ntfy pushes the old engine sent that UTC day (`engine_pushes`) against those the new engine
would have sent from the same facts, built with the new engine's own push code:

- each run that ended that day: its answer's alert, injection and good-news pushes. Good news stops
  at 3 per engine day (`ENGINE_TIME_ZONE`), counted from that engine day's start, so runs that ended
  the evening before (UTC) count too;
- each `over100` event: the run's over-$100 warning;
- each `decision` ask: the `<project>: decision needed` push;
- each `would_alert` row of the shadow tick: the urgent `Red main: <owner/repo>` push of that red
  streak;
- one `Background lead digest`, which the old daily report sends at 02:00 UTC.

Pushes match by kind and title, whatever their times. The section counts each kind on both sides
and lists every push only one side has, **explained** or **unexplained** with its cause.

| Only in | Explained when                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| either  | It is within 10 minutes of the day's start or end, and its partner lies just across that edge.                                       |
| old     | It names a run and its title is none the new engine's rules send: a run's own `agent-run push`, which `engine:push` sends after the move. |
| new     | It is good news, and the old engine had already sent 3 good-news pushes that engine day before it: the old cap counted manual pushes too. |

Everything else is unexplained. An old push from a rule the new engine does not have yet names that
rule: the pause after failed ticks, the idle-project hold (`<project>: nothing the lead can start`),
the empty queue (`Background lead: nothing to start`), `Milestone done: …`, a milestone stuck on a
blocker, and `Background lead: gh failed in …`.

## Red main

Each PR the new engine held (`would_hold_merge`) that the old engine merged that UTC day, judged
against when main went green. Holds and releases are read from 24 hours before the day to 15 minutes
after it, and the merge time comes from `engine_pr_stats`.

The end of a hold is read from the `would_release` row the tick writes when the mirror stops showing
a red main, never from the last hold row. The old engine clears an item's pending merges when it
merges the item's PRs in code, and before a lead run merges them. The new engine's hold rows stop at
the first pass after the mirror copies that change, so the last hold row can lie well before the
merge or a few minutes after it, whether or not main was still red. It says nothing about whether
main was red at the merge.

For a PR merged at `m`, `prior` is its latest hold at or before `m`, `next` its earliest hold after
`m`, and `green` the earliest release of its repository after `prior`. The lag is 15 minutes: the
mirror runs every 5 minutes, and shadow passes come up to 10 minutes apart.

| Case                                             | Result                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| No `prior`, and `next - m` is at most the lag    | **Explained:** merged just before the new engine saw the red main.      |
| No `prior`, and `next` is later or there is none | **Agreed:** merged before any hold, nothing listed.                     |
| `prior`, and `green` is at or before `m`         | **Agreed:** main was green first, nothing listed.                       |
| `prior`, and `green` is after `m`, within the lag | **Explained:** the old engine saw green first, and the mirror lags.    |
| `prior`, and no `green` within the lag           | **Unexplained:** merged while the new engine held it.                   |

The section counts the PRs held that day and the agreed, explained and unexplained merges, and lists
each explained or unexplained merge with its merge time, first hold, last hold and cause. A held PR
not merged that day adds no line. A day with no holds is clean.

The report cannot see:

- **A hold only the old engine made.** The old engine keeps no log of its holds, so only the new
  engine's holds are compared.
- **A second PR of a held item.** A hold row names only the item's first PR in a red repository, so
  another PR of that item is not compared.
- **A merge the mirror does not know.** A PR with no `engine_pr_stats` row, or one with no
  `merged_at`, counts as not merged.
- **Who merged a PR.** `engine_pr_stats` gives only the merge time, so a merge by hand on a red main
  is listed as the old engine's.
- **A hold row whose PR does not read as `owner/repo#n`.** The PR comes from the old queue's
  `merges`, so such a row is skipped.
- **A streak that ends and restarts between two passes.** The tick sees no green main and writes no
  release, so a merge in that gap is listed as unexplained.
- **A day before this check was deployed.** Such a day has no `would_release` rows, so a merge after
  a hold reads as unexplained even on a green main. A day before the tick's red-main step has no
  `would_alert` rows either, so the old `Red main:` pushes read as differences.

## Report

The daily reports the old engine wrote that UTC day, read from its SQLite file's `digests` table
(the mirror does not copy it), each against the text the new engine's
[`engine:report`](engine-report.md) gives for the same window: from the old report's start to the
time it was written, read from the mirror. The new side leaves out the obstacles, since it runs no
`gh`. An old file without a `digests` table reads as no reports and says so.

Both texts are split into their parts: the first line with the `Outcomes:`, `Follow-up runs:` and
`Deadline:` lines under it, each header (`Achievements`, `Failures`,
`Waiting`, `Obstacles`, `Bottlenecks`, `Runs`) with the lines under it, the spend lines (`Spend:`,
`Merged issues per $100`, `Done:`) and the loop line, wherever they stand. Blank lines and the
headers themselves are not compared. Within each part, lines match when they are exactly the same,
in any order; a line one side has twice and the other once is one difference. The section lists
every line only one side has, **explained** or **unexplained** with its cause.

A difference is explained only when the line depends on the moment it was read, because the new
side reads now what the old one read at the time:

- every old obstacle line, since the new side reads no `gh`;
- an `Outcomes:`, `Follow-up runs:` or `Deadline:` line, when the runs shown `(running)` in either
  text can account for the difference. A run's status is read as it is now, so each running run can
  move a count by one. A run running on both sides counts once. With no run running, a line that
  cannot be read, or lines that differ in neither a count nor a cost (groups in another order at the
  same costs), the difference stays unexplained. Each line has its own limit:
  - `Outcomes:`: each of the five counts differs by at most the number of running runs.
  - `Deadline:`: the run counts differ by at most that number, a missing line counting as 0 runs.
    The dollars may differ, because a running run's cost grows.
  - `Follow-up runs:`: for each cause on either side, the counts differ by at most that number, a
    missing cause counting as 0. The costs may differ. A cause with the same count on both sides
    must show the same median wait, because a run's status changes neither a follow-up's cause nor
    its wait;
- every line of a run that was running in either text, since its cost, answer and notes changed
  after one of the reads. A run's head pairs with the other side's whatever its status, `(handed to
  merge)` included. The new side reads a run that is still running only when it started
  before the old report was written. A run is known by its id. A running block with no id yet is
  known by its name and issue, and only when its head is unpaired: the other side has no unmatched
  identical head. Its candidates are the unpaired blocks of the other side with that name and
  issue whose run id, if any, does not appear on its own side. They are explained only when there
  are no more of them than unpaired running blocks with no id, of that name and issue, on its
  side; with more, which one is the running run cannot be told, so none of them is. A block on its
  own side never stands for it;
- the `Spend:` line when only today's amount differs, since the new side reads today's spend now.
  When the window's amount differs too, it is explained only when a run was running, and so is the
  `Merged issues per $100` line when only its numbers differ;
- a waiting or failure line, and a done issue in the new format with its PR lines, whose queue row
  changed after the old report was written;
- an open-lesson line in `Bottlenecks`, since open lessons are read as they are now;
- the loop line, since the paused flag is read as it is now.

Everything else is unexplained, including a first line or an achievement that differs only in
format: such a difference shows that the new text drifted from the old one. A day without an old
report proves nothing, so its section is never clean. The Markdown gives each report's time, window
and counts, then at most 10 unexplained lines and, folded, at most 10 explained ones.

## The verdict

Each section is **clean** or **differs**. Data is clean when no view differs. Costs are clean when
every kind matches on both sides. The queue and the pushes are clean when every difference is
explained. Red main is clean when no merge of a held PR is unexplained. The daily report is clean
when the old engine wrote one that day and every difference is explained. The report is clean only
when all six are: data, costs, queue, pushes, red main and the daily report.

## Size

The data section holds every view in memory, as `engine:compare` does
([engine-mirror-views.md](engine-mirror-views.md#size)). On the host's data of 2026-11-17 (120,363 rows in
`v_slow_steps`), the whole report took 32 seconds and peaked at 467 MiB. The queue reads one day of
decision rows, that day's held passes (`tick_load_holds`, kept for 30 days) and the old engine's
holds from 5 minutes before the day to 5 minutes after it (`engine_load_holds`), and every release
the mirror holds (`engine_releases`, without its recipe) with the first `reached failed` and `reached done` rows of each
(`tick_decisions`, kept for 30 days), so that read grows with all releases ever made; the pushes read about 31 hours of pushes and ended runs (from the start of the
engine day before) and one day of events, asks and alert rows; red main reads about 48 hours of hold
and release rows and one `engine_pr_stats` row per held PR; the daily report reads that day's old reports
(one of 100 KB on 2026-11-17) and the report's facts for each window. The data section stays small: at most 10
differing rows per view and side, and the Markdown cuts any cell after 300 characters. The JSON
also carries every differing line of the daily report, uncapped (only the Markdown caps them), and
its size has not been measured since.

## Next

- [Engine queue](engine-queue.md): the shadow tick whose decisions the queue section reads.
- [Mirror the old engine's data](engine-mirror.md): the views the data section compares.
- [Engine report](engine-report.md): the daily report the report section compares.
- [The rebuild plan](https://github.com/spy4x/ringmaster-prototype/issues/21#issuecomment-6712891615).
