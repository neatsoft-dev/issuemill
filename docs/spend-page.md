# Spend

Spend answers whether the lead is worth what it costs, for an operator, from the
[engine mirror](engine-mirror.md): today's spend against the daily budget, merged issues per $100,
and for one month at a time what was spent per day, by project, where the slowest steps were and
where time was lost.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                    | What                                                                              |
| ------------------------ | --------------------------------------------------------------------------------- |
| SPA, `/spend`            | The page. The rail's "Spend", `g s`, and the palette's "Go to spend" (or "cost", "budget", "money", "usage") open it. `/spend?month=2026-11` shows that month; no `month` shows the current one. |
| `GET /api/engine/spend`  | The SPA's read, `?from=YYYY-MM-DD&to=YYYY-MM-DD`. Anyone below operator gets 404, and no read. |

The admin app has no Spend page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

From the top:

1. **The month picker.** It changes only the sections below the figures. `[` and `]` step a month
   back and forward, `t` comes back to this month. A month is the engine's calendar month in
   `Asia/Ho_Chi_Minh`, as every engine day is. Its name follows the app's locale, as the page's
   dates do.
2. **The figures, as of now, whatever the month.** "Spent today", "$42 of $200": the lead's runs
   that started on today's engine day against the daily budget, a run of the new engine at its cost
   or, without one, at its estimate. The bar warns from 90% of the
   budget and turns red past it; there is no percentage. "Merged per $100, last 7 days" and "last
   30 days", such as "3.2" with "8 issues for $250" under it, as Now reads them; a dash when
   nothing was merged or spent, so a $0 week never divides by zero. "Failed runs, last 7 days".
   The three cards sit three in a row from `sm`; on a phone the two "Merged" cards share a row and
   "Failed runs" takes the next one whole, so no card stands alone in half a row.
3. **Spend per day** in the month, one line per kind of session (Interactive, Headless,
   Subagents), with the budget as a dashed line, "Budget $200". The chart's accessible name is
   "Spend per day in November 2026, by kind of session". "Show the numbers" opens the same numbers
   as a table. Days after today are not charted.
4. **Spend by project**: what the sessions that started in the month cost and how many there
   were, by the session's folder, the 8 costliest projects.
5. **Slowest steps**: the 5 slowest tool calls that started in the month, with the project and the
   run.
6. **Time lost**, closed: the 5 kinds of lost time with the most minutes in the month, from the
   lessons and the measured CI waits, with their tokens and cost.

A section with no rows is left out; a month with none at all says "Nothing was spent in November
2026.", unless the month holds today's engine day and the lead's runs already cost something
today: then the sessions are not imported yet, and it says "Spend for November 2026 shows once its
sessions are imported." Costs are Ringmaster's own, from its price table
([engine import](engine-import.md)), not Claude Code's figures.

Spend on this page, and on every other page, means what the sessions cost: every Claude Code
session, the owner's own included. "Spent today" and "Merged per $100" are the exceptions: they
measure the lead, so they read the lead's run costs, which the daily budget stops.

| State             | What the page shows                                                                     |
| ----------------- | --------------------------------------------------------------------------------------- |
| Loading           | Nothing for 300 ms, then skeletons. Another month keeps the figures while it loads.     |
| Read failed       | "Couldn't load spend. Check your connection, then try again." with **Try again**; what was shown stays. |
| Nothing yet       | "No spend yet. Costs show here once the first run ends." while the mirror holds no run and no imported session. |
| Not imported yet  | "Spend for November 2026 shows once its sessions are imported." in place of the sections, while this month has no session rows and "Spent today" is above $0. |
| Import stale      | "Nothing imported since 11 Nov 22:00. Spend from later sessions is missing." once the newest imported session is over 15 minutes old. |
| Offline           | The last read, with "You're offline. Showing spend as of 14:32…", or a line saying it shows once back online. The budget cannot change. |

## Change the daily budget

"Daily budget $200" sits under the "Spent today" bar. Pressing the amount (its name says "Change
daily budget, now $200") opens a field, "Daily budget in dollars", with the amount selected; Enter
or moving focus away saves, Escape cancels. The field takes a whole number of dollars from 0 to
1000, written as the page writes it or as plain digits (`150`, `$1,000`). Anything else keeps the
field open with the API's words, "Choose a whole number of dollars from 0 to 1000. Nothing was
saved.", and saves nothing; the amount shown closes the field without a save.

The save is the command `engine.budget.set` with the budget the page showed as `expected`
([engine-budget.md](engine-budget.md)). Once it lands, the bar and the
chart's budget line change at once, and a toast says "Daily budget set to $150." with today's
spend ("$42 spent today.", or that no new run starts today when the spend is at or over it) and
**Undo**. Undo sets the budget back the same way, and its own toast offers Undo again. A budget
that was that number already, set in another tab, says so with no Undo. A budget changed elsewhere
since the page read it (409) keeps the field open with the API's words and shows the budget now;
other tabs read the new budget from the change notice. A later change replaces the toast, and
leaving the page removes it.

Offline, the amount is plain text with "Connect to change the daily budget." under it: no button
that cannot act (ui-layout rule 3). The code: `BudgetField` in `libs/ui/budget-field.tsx`,
which Limits renders too, and `createBudget` in `apps/spa/src/state/budget-actions.ts`, one per
open page.

"All limits", a small link under the budget, opens [Limits](limits-page.md), which sets the budget
too, beside each project's lead limit.

## How it reads

`GET /api/engine/spend` takes `from` and `to` together, or neither for the current engine month.
Both are real `YYYY-MM-DD` days, `from` not after `to`, at most 62 days apart counted inclusively;
anything else is 400 with reason `SPEND_RANGE_INVALID`, before any read. Other query keys are
ignored. The answer echoes the range it covers.

It reads in one repeatable-read, read-only snapshot with a fixed number of queries: today's spend,
the budget and the newest import, whether any run exists, the key figures (as Now reads them), the
project names, and one query each for spend per day, spend by project, the slowest steps and the
two parts of time lost. The month's queries are bounded by its first local midnight and the one
after its last day, clipped to today; a range wholly after today reads none of them. The worst
input it accepts is a 62-day range: each of those queries then scans at most 62 days of sessions,
tool calls and lessons, and the answer stays a few kilobytes, since every list is capped.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)).

## Next

- [Limits](limits-page.md): the daily budget beside each project's lead limit.
- [Import Claude Code transcripts](engine-import.md): where the costs come from.
