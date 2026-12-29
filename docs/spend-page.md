# Spend

Spend answers whether the lead is worth what it costs, for an operator, from the
[engine mirror](engine-mirror.md): today's spend against the sum of the group limits,
merged issues per $100,
and for one month at a time what was spent per day, by project, where the slowest steps were and
where time was lost.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                    | What                                                                              |
| ------------------------ | --------------------------------------------------------------------------------- |
| SPA, `/spend`            | The page. The rail's "Spend", `g s`, and the palette's "Go to spend" (or "cost", "budget", "money", "usage") open it. `/spend?month=2026-11` shows that month; no `month` shows the current one. |
| `GET /api/engine/spend`  | The SPA's read, `?from=YYYY-MM-DD&to=YYYY-MM-DD` for a named month, neither date for the current one. Anyone below operator gets 404, and no read. |

The admin app has no Spend page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

From the top:

1. **The month picker.** It changes only the sections below the figures. `[` and `]` step a month
   back and forward, `t` comes back to this month. A month is the engine's calendar month in
   `ENGINE_TIME_ZONE`, as every engine day is; the read answers the zone as `timeZone`, and until
   it arrives the person's own zone names the month shown. With no month in the address the page
   asks for the current month without naming its days, so the engine picks it in its zone and the
   page reads once. Its name follows the app's locale, as the page's dates do.
2. **The figures, as of now, whatever the month.** "Spent today", "$42 of $300": the lead's runs
   that started on today's engine day against the sum of the daily limits of the groups that own an
   account, a run of the new engine at its cost or, without one, at its estimate. Under the
   bar, "Group limits $300" names that sum, read only; Now draws the same three lines. Nothing
   stops at the sum: each group stops at its own limit ([Daily dollar limits](engine-budget.md)).
   So the bar stays neutral past the sum, with no "over", and turns red only while a group is
   held by its limit; there is no percentage. "Merged per $100, last 7 days" and "last
   30 days", such as "3.2" with "8 issues for $250" under it, as Now reads them; a dash when
   nothing was merged or spent, so a $0 week never divides by zero. "Failed runs, last 7 days".
   The three cards sit three in a row from `sm`; on a phone the two "Merged" cards share a row and
   "Failed runs" takes the next one whole, so no card stands alone in half a row.
3. **Spend per day** in the month, one line per kind of session (Interactive, Headless,
   Subagents and the [nightly docs check](engine-docs.md)), with the sum of the group limits as a
   dashed line, "Group limits $300". The chart's accessible name is
   "Spend per day in November 2026, by kind of session". "Show the numbers" opens the same numbers
   as a table. Days after today are not charted.
4. **Spend by project**: what the sessions that started in the month cost and how many there
   were, by the session's folder, the 8 costliest projects.
5. **Slowest steps**: the 5 slowest tool calls that started in the month, with the project and the
   run.
6. **Time lost**, closed: the 5 kinds of lost time with the most minutes in the month, from the
   lessons recorded in it (both engines', open or closed) and the measured CI waits, with their
   tokens and cost.

A section with no rows is left out; a month with none at all says "Nothing was spent in November
2026.", unless the month holds today's engine day and the lead's runs already cost something
today: then the sessions are not imported yet, and it says "Spend for November 2026 shows once its
sessions are imported." Costs are Issuemill's own, from its price table
([engine import](engine-import.md)), not Claude Code's figures.

Spend on this page, and on every other page, means what the sessions cost: every Claude Code
session, the owner's own included. "Spent today" and "Merged per $100" are the exceptions: they
measure the lead, so they read the lead's run costs, which the group limits stop.

| State             | What the page shows                                                                     |
| ----------------- | --------------------------------------------------------------------------------------- |
| Loading           | Nothing for 300 ms, then skeletons. Another month keeps the figures while it loads.     |
| Read failed       | "Couldn't load spend. Check your connection, then try again." with **Try again**; what was shown stays. |
| Nothing yet       | "No spend yet. Costs show here once the first run ends." while the mirror holds no run and no imported session. |
| Not imported yet  | "Spend for November 2026 shows once its sessions are imported." in place of the sections, while this month has no session rows and "Spent today" is above $0. |
| Import stale      | "Nothing imported since 11 Nov 22:00. Spend from later sessions is missing." when the last recorded import pass finished over 15 minutes ago. A pass counts even if it found no new sessions. |
| Offline           | The last read, with "Not live: showing spend as of 14:32…" (with the date when not today), or a line saying it shows once back online. |

## Who sees what

An optional `group` UUID limits the rows, chart, figures and limits to one live membership.
Administrators also see unassigned projects. A malformed group returns 400 and an
unavailable group returns 404 `GROUP_NOT_FOUND`. Switching groups clears the previous figures
immediately. Each group has its own offline copy for each range.

Without `group`, Spend shows only the spend of the groups the signed-in person sees
([Groups](engine-projects.md#groups)):
"Spend by project" and "Slowest steps" keep the projects of their groups (an administrator also
those of no group), and "Time lost", which holds agents' text from any project, shows only to
someone who sees every group and no group. The figures are cut too, so they add up to the rows
shown: "Group limits" sums the limits of their groups, only their groups show as held, and
"Spent today", the key figures and the chart count their projects alone. Today and the key figures
come from the runs that started in the last 30 engine days, merged counts the issues of those
projects as the engine-wide figure does, and each day of the chart from the sessions that started
on it. An administrator who sees every group and no group gets the engine-wide figures described
above.

## Limits

"All limits", a small link under the group limits' sum, opens [Limits](limits-page.md), which sets
each group's daily limit beside each project's lead limit.

## How it reads

`GET /api/engine/spend` takes `from` and `to` together, or neither for the current engine month.
Both are real `YYYY-MM-DD` days, `from` not after `to`, at most 62 days apart counted inclusively;
anything else is 400 with reason `SPEND_RANGE_INVALID`, before any read. Other query keys are
ignored. The answer echoes the range it covers.

It reads in one repeatable-read, read-only snapshot with a fixed number of queries: today's spend,
the sum of the group limits, the newest session, the last completed import pass, whether any run
exists, the key figures (as Now reads them), the
project names, and one query each for spend per day, spend by project, the slowest steps and the
two parts of time lost. For someone who does not see everything it also reads the projects'
groups, reads today and the key figures' cost and runs from the runs of the last 30 engine days
(the merged issues from the same rows as for everyone), and the chart
from the month's sessions instead (and time lost not at all). The month's queries are bounded by
its first local midnight and the one
after its last day, clipped to today; a range wholly after today reads none of them. The worst
input it accepts is a 62-day range: each of those queries then scans at most 62 days of sessions,
tool calls and lessons, and the answer stays a few kilobytes, since every list is capped.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)).

## Next

- [Limits](limits-page.md): each group's daily limit beside each project's lead limit.
- [Import Claude Code transcripts](engine-import.md): where the costs come from.
