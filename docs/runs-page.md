# Runs

Runs lists every run of the old engine for an operator, read from the
[engine mirror](engine-mirror.md): running runs at the top, then the newest first. A search and
filters narrow the list, and each row opens [the run's page](engine-run-page.md).

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                    | What                                                                        |
| ------------------------ | --------------------------------------------------------------------------- |
| SPA, `/runs`             | The page. The rail's "Runs", `g r`, and the palette's "Go to runs" open it. |
| `GET /api/engine/runs`   | The SPA's read: every run. Anyone below operator gets 404, and no read.     |

The admin app has no Runs page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

Each row has the run's title ("#312 Its title", or "Lead run, 12 Nov 14:32" without an issue), its
project, its status (the status's meaning is the tooltip), when it started, how long it ran
(counting up while it runs) and what it cost. On a phone each row is two lines: the title, then
its status, project, duration and cost on one line (the project shortens to fit). Fifty rows fit
a page; the pager shows only when there are more.

The search finds a run by its title and project, its issue as `#104`, `104`, `financy#104` or
`spy4x/financy#104`, its status and its kind. It forgives one typo and a query typed on the other
keyboard layout (`аштфтсн` finds financy). The filters are status (several at once), project, kind
(lead, planning, read, write) and period (today, 7 days, 30 days, all). Each choice shows how
many runs it would leave, counted among the runs the other filters keep. "Today" starts at the
reader's local midnight.

The search, the filters and the page live in the address (`q`, `status` as a comma-separated list,
`project`, `kind`, `period`, `page`), so a reload or a shared link shows the same rows.

| Key           | What it does                                  |
| ------------- | --------------------------------------------- |
| `f`           | Focuses the search                            |
| `x`           | Clears the search and every filter            |
| `j`, `k`      | Highlights the next or previous row          |
| Enter         | Opens the highlighted run                     |

The keys match the physical key, so they work on a Cyrillic layout too. The palette offers
"Search runs", and "Clear filters" while a filter is set.

## How it reads

`GET /api/engine/runs` takes no input and answers every run in one query over `engine_runs` and
the queue's titles, with nothing read per row: about 300 bytes of JSON per run, so 10,000 runs are
about 3.1 MB before compression. The device searches, filters, counts and pages them.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)).

## Next

- [A run's page](engine-run-page.md)
- [Now and a project's page](engine-overview.md)
