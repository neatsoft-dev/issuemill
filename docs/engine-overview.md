# Now and a project's page

Now, the operator's home, shows every project of the old engine on one page, and each project on
a page of its own, read from the
[engine mirror](engine-mirror.md) and the [transcript import](engine-import.md), and updates itself
when a pass of either changes rows.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                              | What                                                                  |
| ---------------------------------- | --------------------------------------------------------------------- |
| SPA, `/`                           | Now, the live overview. An operator lands here after sign-in.         |
| SPA, `/projects/:name`             | One project's live page. Now links each project's name here.          |
| SPA, `/dashboard…`                 | The old addresses, replaced by the matching new one.                  |
| Rail, "Now"                        | The first entry, with the count of what needs the owner.              |
| Admin app, `/engine`               | The same overview, read-only, read once when the page opens.          |
| `GET /api/engine/overview`         | The SPA's read of the overview. Anyone below operator gets 404.       |
| `GET /api/engine/projects/:name`   | The SPA's read of a project's page. 404 below operator, too.          |
| `GET /api/admin/engine/overview`   | The admin app's read.                                                 |

The admin app has no project pages: it shows the overview with project names as plain text.

Seed's own `/overview` page is unchanged.

## What it shows

The wording and the numbers match the old engine's dashboard.

1. **Alarms**: the lead's pause, today's budget when spent, a run that failed or cost over $100
   in the last 24 hours, stalls of the headless loop in that time, and a transcript import whose newest session is older
   than a day.
2. **Needs you**: open asks and blocked queue items, grouped by project, read-only.
3. **Today's budget**: the cost of the runs that started today against the daily budget. The
   budget is `engine_meta.daily_budget_usd`, or $300 when unset or invalid.
4. **Key figures**: merged issues per $100 over 7 and 30 days, runs today and running now, and
   failed runs over 7 days.
5. **Lead runs**: the last 20, newest first. Each opens [the run's page](engine-run-page.md).
6. **Spend per day**: 30 days, one series per kind of session.
7. **Queue**: counts per status and the open items, blocked first.
8. **Spend by project, 7 days**: what the sessions of the last 7 × 24 hours cost and how many there
   were, per project read from the session's folder, the 8 costliest.
9. **Time lost, 7 days**: open lessons that cost minutes, one row per kind, and the measured CI
   waits, the 5 longest. The CI-wait row takes the measured waits' time and cost, and a lesson's
   estimate only when no wait was measured.
10. **Slowest steps, 7 days**: the 5 longest tool calls, by tool name, project and run. A call's
    input is never read: it can hold prompts or secrets.
11. **Run outcomes, 7 days**: the runs that started in the last 7 × 24 hours and have ended,
    counted per status.

Cards 8 to 11 are on the overview only, as on the old dashboard. Each is a table with its
numbers in columns, so a screen reader reads every row.

The overview also lists every project with a page under its header, and links each project name in
"Needs you" and in the runs to that page. A group with more than five rows links to the page
as "N more on X's page".

### A project's page

A project has a page when it has a run, a queue item, a lead limit or a registration in the old
engine. "Other sessions" and sessions outside `~/sync/code` have none. The page shows the same
cards for that project only, with these differences, as the old dashboard had them:

- No "Today's budget" card: the budget is one for all projects.
- "Alarms" lists only this project's runs; the pause, the spent budget, stalls and the import
  stay global.
- "Needs you" is one list, not grouped.
- The runs leave out the project's name.
- Spend per day counts the project's sessions, by their folder.

An address with a name that has no page, or that is not a name a project can have (letters,
digits, `.`, `_` and `-`, 1 to 64 characters), shows "Project not found" and a link back to all
projects.
Days are the engine's local days, as in the old dashboard. Times on the page use the person's own
format and time zone.

## How it reads

The API reads every card in one read-only transaction, so the cards agree with each other while a
pass commits. The code is in `libs/server/engine-overview/`, one file per card; a project's page
runs the same readers with the project's name. A project is worked out in code from a run's issue
or folder, as the old engine did, so the name is never part of a query: the API checks its shape
with arktype, and the readers compare it with the names they read.

The JSON columns are untrusted, since the old engine wrote them. So is a lesson's text and a
tool's name: the API reads a lesson's kind and a tool's name cut to 100 characters, and a lesson's
detail to 200, so a huge one costs neither time nor memory, and the page prints them as text. A decision's options are checked
with arktype, and a bad one leaves that ask out. A list of strings keeps at most 50 entries. The
queue shows at most 200 open items. A PR or a waiting row links only to `https://github.com/`.

## Live updates

1. A mirror or import pass that changed rows sends `engine_change`
   ([engine-mirror.md](engine-mirror.md#change-notifications)).
2. The API hears it and sends a hint with the group id `engine` to every operator's sockets. The
   hint carries no data.
3. The SPA reads the open page again, `/api/engine/overview` or `/api/engine/projects/:name`, only
   while one of the two is open, and a run's page reads its run again the same way.

A reconnecting socket pulls everything, the dashboard included, so a change missed while offline
shows up. There is no polling.

## Next

- [A run's page](engine-run-page.md)
- [Mirror the old engine's data](engine-mirror.md)
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615)
