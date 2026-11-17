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
| SPA, `/projects/:name`             | One project's live page; each row of [Projects](projects-page.md) opens one. |
| SPA, `/dashboard…`                 | The old addresses, replaced by the matching new one.                  |
| Rail, "Now"                        | The first entry, with the count of what needs the owner.              |
| Admin app, `/engine`               | The same overview, read-only, read once when the page opens.          |
| `GET /api/engine/overview`         | The SPA's read of the overview. Anyone below operator gets 404.       |
| `GET /api/engine/projects/:name`   | The SPA's read of a project's page. 404 below operator, too.          |
| `GET /api/admin/engine/overview`   | The admin app's read.                                                 |

The admin app has no project pages: it shows the overview with project names as plain text.

Seed's own `/overview` page is unchanged.

## What it shows

### Now

Now answers one question: what runs now, and what needs the owner. Top to bottom
(`libs/ui/now-screen.tsx`, its words in `libs/ui/now-text.ts`):

1. **The first line**, always: "Nothing needs you. 2 runs working.", "Nothing needs you." (the
   "Running now" section says why nothing runs) or "3 things need you · 2 running". The count is `needsYouCount`
   (`libs/domain/engine/needs-you.ts`), the same function as the rail's badge and the "Needs you"
   title, so the three always agree. It counts only the rows with no answer
   ([engine-asks.md](engine-asks.md#answers-to-needs-you)).
2. **Today**, muted: today's spend against the daily budget, a bar that warns from 90%, and merged
   issues per $100 over 7 days.
3. **Alarms**, each with one action: the spent budget (**Change budget**, to
   [Limits](limits-page.md)), a run that failed in the last 24 hours (**Open run**), whose second
   line says what happened and what the system did: the failure counts as an attempt, and the
   issue is now blocked, or two failures block it, or a run with no issue counts nothing. A run that
   cost over $100, stalls of the headless loop and an old transcript import are not alarms on Now.
4. **Banners** over the lists, as warnings: the lead's pause with its reason (no button: there is
   no API to resume the lead yet, so it is no red alarm), the newest GitHub check older than 15
   minutes, and one per repository the last check could not read.
5. **Running now**: every run with status `running`, each linking to its page with its project,
   issue and title, a ticking time, its cost and "Now: <note>", the run's newest progress note cut
   to 200 characters. A run with no note shows no Now line. With nothing running, the section says
   the lead checks the queue every 30 minutes, or, when every project's lead limit is 0, says so
   with **Open projects**.
6. **Needs you**, hidden when empty: the open asks and blocked queue items, oldest first, one line
   each with its kind, project, age and "Pushed 14:02", the time of the run's first `ask` push at or
   after the row's start. The first 10 show; "Show N more" reveals the rest in place and moves
   focus to the first new row. Each row in the data carries its address (`askId`, or `issue` and
   `since`) and its live `answer`, or `null`. An answered row stays listed after the ones that
   wait, as "Answered: Ship today · 14:32" ("Done" for Mark done, "Own answer" for a decision
   answered in words, and a question's typed answer, its first line cut at 40 characters), and
   keeps its link. The title counts only what waits ("Needs you · 3"),
   and reads "Answered" when nothing does.

**Answer next** (`a`), the page's primary action while something waits, opens the oldest unanswered
row in the answer panel (`libs/ui/now-answer-panel.tsx`, spy4x/ringmaster#250); a click or Enter on
an unanswered row opens that row. The panel is a dialog from 640 px up and the whole page below.
It shows one row as a `DecisionCard`, "2 of 5", its kind, project, run, age and GitHub link, its
question focused:

- a decision: its options, the recommended one first and none chosen, by click or `1`–`9`, or the
  owner's own words (`n`);
- a question: "Your answer" and **Send answer**;
- every other row, blocked items too: **Mark done** (`e`), with an optional note. An outside
  author's item says "Kept here only. Nothing is posted on an outsider's item."

An answer saves through `POST /api/engine/answers` ([engine-asks.md](engine-asks.md#answers-to-needs-you)),
the card disabled meanwhile. Saved, the row says so at once and the panel moves to the next
unanswered row (`j` and `k` move too, Escape closes); with none left it closes, and focus goes to
**Answer next** or the page's title. "Answer saved." or "Marked done." offers **Undo** for 10
seconds: on a line in the panel while it is open, since toasts sit under the panel's top layer,
and in a toast once it is closed. Ctrl+Z (⌘Z on a Mac) does the same while Undo is offered, except
in a field; its hint shows only with a fine pointer. Undo is `DELETE /api/engine/answers/:id`. A row answered or closed elsewhere meanwhile says "This was
already answered or closed. Nothing changed." and reads again; any other error shows in the panel.

`j` and `k` move one highlight over the running and "Needs you" rows. Enter opens the row: an
unanswered one in the answer panel, else its run's page, else its GitHub address, in a new tab as a
click opens it. `o` opens it on GitHub, only at `https://github.com/`. Focus landing in a row (Tab,
a click) moves the highlight there, so one row is highlighted. They match the physical key, so they work on any layout, and
do nothing in a field, with a modifier, or with single-key shortcuts turned off.

With no projects Now asks for one (**Add project**). While it loads it shows nothing for 300 ms,
then skeletons shaped like Now: the first line, the "Today" meter and rows. A failed first read shows an error with **Try again** per section; a failed later
read keeps the last overview under one error. Offline, it keeps what was running at the last read,
says so, and stops the clocks; with nothing read yet it says so in a card. Times read "1 h 27 min"
and every cost and budget has cents ("$12.00"), since a run often costs under a dollar. While the live socket reconnects it says "Live updates paused.
Reconnecting…", then "Live again." for a few seconds.

### The admin overview

The admin app's `/engine` shows cards whose wording and numbers match the old
engine's dashboard:

1. **Alarms**: the lead's pause, today's budget when spent, a run that failed or cost over $100
   in the last 24 hours, stalls of the headless loop in that time, and a transcript import whose newest session is older
   than a day.
2. **Needs you**: open asks and blocked queue items, grouped by project, read-only. Its caption
   counts only the rows with no answer.
3. **Today's budget**: the cost of the runs that started today against the daily budget. The
   budget is the one [set here](#set-the-daily-budget), else the mirrored
   `engine_meta.daily_budget_usd`, or $300 when that is unset or invalid.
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

A project has a page when it has a run, a queue item, a lead limit (set here or in the old engine)
or a registration (in the old engine or here). "Other sessions" and sessions outside `~/sync/code`
have none. Its screen is `ProjectScreen` (`libs/ui/project-screen.tsx`), wired by `ProjectView`.

- **The header**: the project's name, a link back to Projects and one line, "2 of 3 running · 7
  queued · $112 7d", each part only when it says something. More actions holds "Stop all
  runs", while a run goes and the browser is online, and "Open on GitHub".
- **Lead limit**: a stepper from 0 ("Off") to 10 that applies each change at once
  ([Set the lead limit](engine-projects.md#set-the-lead-limit)). A toast says "Lead limit set to
  N." with Undo, and adds that the runs already going finish when the limit drops below them, or
  that the daily budget still applies when it rises. Clicks that come while a change is saved are
  sent after it, each with the limit the last one set as `expected`. Each open page saves its own
  changes, so a save still on its way when you leave never reports on the next page. When the API
  answers that the limit was that number already (another tab set it), the toast says "Lead limit
  is N." with no Undo. A 409 shows the limit now and
  the API's words under the stepper. Offline the stepper is inert and says "Connect to change the
  lead limit." `l` focuses it, as does the palette's "Change the lead limit".
- **Running now** and **Needs you**: Now's rows for this project, hidden when empty. A "Needs you"
  row opens its run or its GitHub item; answering stays on Now.
- **Queue · N**: the open items, blocked first, each with what its status means; a waiting item
  says what it waits on. The whole row opens its issue on GitHub; the issues it waits on are links
  of their own. Empty, it says "The queue is empty. Open issues join it at the lead's
  next check."
- **Recent runs**: the newest 10, and "View all ›" to the Runs page filtered to this project
  (`/runs?project=<name>`).
- **Stop all runs** asks first, then asks each of this project's runs going now to wrap up and
  stop (`POST /api/engine/runs/:id/stop` with `{ "now": false }`). Only the new engine's runs can
  be stopped; until the handover the old engine's runs answer "No such run", and the toast says
  how many could not be stopped, that those keep going, and how to try again.

The page shows nothing for 300 ms, then skeletons; a failed read gives each section its own error
with "Try again". An address with a name that has no page, or that is not a name a project can have
(letters, digits, `.`, `_` and `-`, 1 to 64 characters), shows "Project not found" with a link to
Add project.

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
with arktype against the limits an ask holds (`Decision` in `libs/domain/engine/result.ts`: 1 to
10 options, a label of at most 200 characters, a detail of at most 1,000, a context of at most
4,000), and a bad one leaves that ask out. A list of strings keeps at most 50 entries. The
queue shows at most 200 open items. A PR or a waiting row links only to `https://github.com/`.

## Live updates

1. A mirror or import pass that changed rows, "Add project", a lead limit or daily budget set, and
   an answer or Undo on "Needs you" send `engine_change` ([engine-mirror.md](engine-mirror.md#change-notifications)).
2. The API hears it and sends a hint with the group id `engine` to every operator's sockets. The
   hint carries no data.
3. The SPA reads the open page again, `/api/engine/overview` or `/api/engine/projects/:name`, only
   while one of the two is open; Runs reads `/api/engine/runs` and a run's page its run again the
   same way.

A reconnecting socket pulls everything, the dashboard included, so a change missed while offline
shows up. There is no polling.

## Set the daily budget

`PUT /api/engine/budget` with `{ "value": 150, "expected": 200 }` sets the daily budget in whole
dollars: `value` is the new budget, `expected` the budget the page showed. Who may call it is the
same as for every engine write: an administrator with the second factor (below operator 404, an
operator or supervisor 403 `ENGINE_ADMIN_ONLY`), behind the same-origin check. Spend sets it in place
([spend-page.md](spend-page.md#change-the-daily-budget)), and so does [Limits](limits-page.md).
The answers, in order:

| Answer | Code             | When                                                                                |
| ------ | ---------------- | ----------------------------------------------------------------------------------- |
| 400    | `BUDGET_INVALID` | The body is not JSON, is over the API's 64 KiB cap, or is not exactly `{ value, expected }` with `value` a whole number from 0 to 1000 and `expected` a whole number from 0. |
| 409    | `BUDGET_CHANGED` | The budget now is not `expected`; `details.current` holds it, and the message says it. |
| 200    |                  | `{ budgetUsd, previous, todayUsd }`: the budget now, the one before, and today's spend in dollars. |

A `value` equal to the budget now answers 200 with `previous` equal to `budgetUsd` and writes
nothing, so a retried request logs once. Undo is the same call with the two numbers swapped. A
budget at or below `todayUsd` stops no run: the runs already going finish, and the pages show the
over-budget alarm. The maximum, 1000, is the old engine's (`MAX_DAILY_BUDGET_USD` in
`libs/domain/engine`).

A change writes, in one transaction, the one row of `daily_budget` (the dollars, who set it and
when), an `audit_events` row of kind `engine.budget_set` with `{ old, new }` in `details` and the
actor and request id, and an engine change notification. Two sets take one lock, so the second
reads the first's budget and answers 409.

Now, a project's page, Spend and the daily report read the budget set here when there is one,
else the mirrored `engine_meta.daily_budget_usd` (`readBudget` in
`libs/server/engine-overview/budget.ts`). The set never writes `engine_meta` nor the old engine's
file, so the old engine keeps its own budget until the handover
([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)). The tick reads only the
mirrored budget, so the shadow tick keeps comparing with the old engine honestly
([engine-queue.md](engine-queue.md#what-it-reads)).

## Next

- [A run's page](engine-run-page.md)
- [Runs](runs-page.md)
- [Mirror the old engine's data](engine-mirror.md)
- [The rebuild plan](https://github.com/spy4x/ringmaster/issues/21#issuecomment-6712891615)
