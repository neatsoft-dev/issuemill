# Runs

Runs lists every run of both engines an operator's groups see
([Groups](engine-projects.md#groups)): the old engine's from the
[engine mirror](engine-mirror.md) and the new engine's from its `runs` table
([engine-runs.md](engine-runs.md)). Running runs come at the top, then the newest first. A search
and
filters narrow the list, and each row opens [the run's page](engine-run-page.md).

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                    | What                                                                        |
| ------------------------ | --------------------------------------------------------------------------- |
| SPA, `/runs`             | The page. The rail's "Runs", `g r`, and the palette's "Go to runs" open it. |
| `GET /api/engine/runs`   | The SPA's read: one page of runs. Anyone below operator gets 404, no read.  |

The admin app has no Runs page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

Each row has the run's title ("#312 Its title", or "Lead run, 12 Nov 14:32" without an issue), its
project, its status (the status's meaning is the tooltip), when it started, how long it ran
(counting up while it runs) and what it cost. For a failed job without an issue, the title uses
the job name
when available. A second line shows the recorded cause and whether a retry is scheduled.
On a desktop a long project name is cut, with the full name in its tooltip.
On a phone the title and any failure explanation come first, then
its status, project, duration and cost on one line (the project shortens to fit). The page loads
fifty rows at a time: "Show more" under the list, or scrolling to its end, adds the next fifty, and
focus moves to the first new row after a press. A press while the list is being read again is kept:
the next fifty follow when that read ends. The count above the list is the total the filters keep.

Only the rows near the viewport are in the page, so a long list stays light. `j`, `k` and the focus
after "Show more" still cover every loaded run.

The search finds a run by its title and project, its issue as `#104`, `104`, `shop#104` or
`<owner>/shop#104`, its status and its kind. The title line, the status and the kind match in the
language the page shows, and in English in every language. It forgives one typo and a query typed
on the other keyboard layout (`згкыулшт` finds shop). The filters are status (several at once),
project, kind
(lead, planning, read, write) and period (today, 7 days, 30 days, all). Each choice shows how
many runs it would leave, counted among the runs the other filters keep. "Today" starts at the
reader's local midnight.

The search and the filters live in the address (`q`, `status` as a comma-separated list,
`project`, `kind`, `period`), so a reload or a shared link shows the same rows. An old link with
`page=` still opens, at the first page.

Without search text, "Show more" extends the [offline copy](offline-data.md) up to 500 runs.
When the server cannot be reached, the page shows the saved list if available, with a notice
and the copy's time. A running run's duration stops at that time.

Searches never use or save a copy. If the server is unreachable, switching to or from a
different search clears the previous results. Refreshing the same search keeps its rows.
A failure with no copy says to check the connection. A refusal (401, 403) clears the rows.

| Key           | What it does                                  |
| ------------- | --------------------------------------------- |
| `f`           | Focuses the search                            |
| `x`           | Clears the search and every filter            |
| `j`, `k`      | Highlights the next or previous row          |
| Enter         | Opens the highlighted run                     |

The keys match the physical key, so they work on a Cyrillic layout too. The palette offers
"Search runs", and "Clear filters" while a filter is set.

## How it reads

`GET /api/engine/runs` answers one page: `{runs, next, total, counts, choices}`. Its query:

| Param     | What                                                                   |
| --------- | ---------------------------------------------------------------------- |
| `group`   | One live group UUID. Omit it for all work the viewer can see.          |
| `q`       | The search, at most 200 characters                                     |
| `status`  | Statuses, comma-separated                                              |
| `project` | One project                                                            |
| `kind`    | One kind                                                               |
| `since`   | An ISO time; only runs started at or after it                          |
| `tz`      | The reader's time zone, for the titles the search matches              |
| `locale`  | The reader's region format, for the same titles                        |
| `hour`    | The reader's clock, `h12` or `h23`, for the same titles                |
| `lang`    | The page's interface language (`en`, `ar`, …), whose words also match |
| `cursor`  | The `next` of the previous page                                        |
| `limit`   | Rows per page: 50 by default, cut to 500                               |

Administrators also see unassigned runs when a group is selected. The scope applies before
search, filters, menu choices, counts and pagination. A group outside the viewer's memberships
returns 404 `GROUP_NOT_FOUND`. Switching groups clears the rows and cursor immediately. Each group
has its own offline copy.

A bad value answers 400 and reads nothing; an unknown status, project or kind finds no run, as a
filter does. `next` is a signed cursor bound to the user, holding only the last row's position
(running, started, id), so a run added or removed between pages shifts nothing. `counts` are the
menu counts, each counted among the runs the other filters keep, and `choices` the menu options.

Two paths answer, by whether `q` has text (a blank one counts as none), both over `engine_runs`,
`runs` and the queues' titles (a new run costs its estimate until it has a cost) and both by the
same rules (`libs/domain/engine/runs-filter.ts`); a test over a seeded table checks that they give
the same page, `next`, `total`, `counts` and `choices`, for the host and for each scope. Both keep
only the runs of the reader's groups, so the project menu offers and counts no other group's
project.

- **Without a search, SQL answers.** One grouped query counts the runs by repository (or, for a run
  with no issue, its folder), account, status and kind: one row per such mix, not one per run.
  A run's group depends on its project and account only, so the groups the reader does not see
  are dropped there, before the total, the menu counts and the choices are worked out. A second
  query filters by status, kind, `since` and the seen groups (and the chosen project), orders
  running runs first, then the newest, starts after the cursor with a row comparison, and reads
  one row more than the page to know whether a next page exists. A request reads one page of runs
  and those group rows. A run's project comes from its issue and folder in code (`codeProject`),
  so each group's project is worked out once in code. The database still scans both tables to
  group them: the saving is the rows sent and held, not the scan.
- **With a search, memory answers.** Every run's lean row of the reader's groups is read in one
  query, then searched, filtered, counted and sorted in memory, so the search keeps its issue
  aliases, typo tolerance and other-layout matching. Every such request reads every row (about 300
  bytes each in memory), but the answer is one page, under 20 KB for 50 rows at 10,000 runs
  instead of 3.1 MB.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)): it re-reads from the start as many rows as it
shows (at most 500) and replaces them.

## Next

- [A run's page](engine-run-page.md)
- [Now](engine-overview.md)
