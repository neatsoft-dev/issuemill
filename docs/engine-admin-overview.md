# The admin overview

The admin app's `/engine` shows the engine's state read-only, in cards whose wording and numbers
match the old engine's dashboard.

**You need:** an account that can sign in to the admin app
([Give operators access](operator-access.md)), and a database the mirror has filled
([engine-mirror.md](engine-mirror.md)).

## Where it is

| Where                            | What                                                    |
| -------------------------------- | ------------------------------------------------------- |
| Admin app, `/engine`             | The overview, read-only, read once when the page opens. |
| `GET /api/admin/engine/overview` | The admin app's read, cut to your groups too.           |

The API reads it on each request and keeps no copy of it. It holds everything
[Now](engine-overview.md) reads and the cards only this page shows, which Now and a project's page
do not read.

The admin app has no project pages: it shows the overview with project names as plain text.

## The cards

1. **Alarms**: the lead's pause ([the one Now shows](engine-overview.md)), a run that failed or cost over $100
   in the last 24 hours, stalls of the headless loop in that time, and a transcript import whose
   newest session is older than a day.
2. **Needs you**: open asks and blocked queue items, grouped by project, read-only. Its caption
   counts only the rows with no answer.
3. **Today's spend**: the cost of the runs that started today against the sum of the group
   limits ([Daily dollar limits](engine-budget.md)). Nothing stops at the sum.
4. **Key figures**: merged issues per $100 over 7 and 30 days, runs today and running now, and
   failed runs over 7 days.
5. **Lead runs**: the last 20, newest first. Each opens [the run's page](engine-run-page.md).
6. **Spend per day**: 30 days, one series per kind of session.
7. **Queue**: counts per status and the open items, blocked first: a live project's from the new
   engine's queue, any other's from the old one's.
8. **Spend by project, 7 days**: what the sessions of the last 7 × 24 hours cost and how many there
   were, per project read from the session's folder, the 8 costliest.
9. **Time lost, 7 days**: lessons recorded in that time that cost minutes (both engines', open or
   closed), one row per kind, and the measured CI waits, the 5 longest. The CI-wait row takes the
   measured waits' time and cost, and a lesson's estimate only when no wait was measured.
10. **Slowest steps, 7 days**: the 5 longest tool calls, by tool name, project and run. A call's
    input is never read: it can hold prompts or secrets.
11. **Run outcomes, 7 days**: both engines' runs that started in the last 7 × 24 hours and have
    ended, counted per status.

Cards 8 to 11 are on the overview only, as on the old dashboard. Each is a table with its
numbers in columns, so a screen reader reads every row.

The overview also lists every project with a page under its header, and links each project name in
"Needs you" and in the runs to that page. A group with more than five rows links to the page
as "N more on X's page".

The cards are read the same way as Now's ([How it reads](engine-overview.md#how-it-reads)).

## Next

- [Now](engine-overview.md): the SPA's live overview of the same data.
- [Spend](spend-page.md): the spend cards, by month.
