# Now

Now, the operator's home, shows the projects of the old engine you may see
([Who sees what](#who-sees-what)) on one page, those of the selected group or of all your groups
([The group Now shows](#the-group-now-shows)), read from the
[engine mirror](engine-mirror.md) and the [transcript import](engine-import.md), and updates itself
when a pass of either changes rows. Each project also has [a page of its
own](engine-project-page.md).

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                              | What                                                                  |
| ---------------------------------- | --------------------------------------------------------------------- |
| SPA, `/`                           | Now, the live overview. An operator lands here after sign-in.         |
| SPA, `/projects/:name`             | One project's live page; each row of [Projects](projects-page.md) opens one. |
| SPA, `/dashboard…`                 | The old addresses, replaced by the matching new one.                  |
| Rail, "Now"                        | The first entry, with the count of what needs the owner.              |
| Admin app, `/engine`               | Now's cards and more, read-only, read once when the page opens.       |
| `GET /api/engine/overview`         | The SPA's read, cut to your groups, or to one with `?group=<id>`. Anyone below operator gets 404. |
| `GET /api/engine/projects/:name`   | The SPA's read of a project's page. 404 below operator, too.          |
| `GET /api/admin/engine/overview`   | The admin app's read, cut to your groups too.                         |

The admin app has no project pages: it shows the overview with project names as plain text.

Seed's own `/overview` page is unchanged.

## What it shows

### Now

Now answers one question: what runs now, and what needs the owner. Top to bottom
(`libs/ui/now-screen.tsx`, its words under `Now.*` in the `i18n/app` catalogs, translated into
every app language; durations stay English until #539):

1. **The first line**, always: "Nothing needs you. 2 runs working.", "Nothing needs you." (the
   "Running now" section says why nothing runs) or "3 things need you · 2 running". The count is
   `needsYouCount`
   (`libs/domain/engine/needs-you.ts`), the same function as the rail's badge, so the two always
   agree. It counts the rows with no answer
   ([engine-asks.md](engine-asks.md#answers-to-needs-you)), each group held by its daily limit
   and each sign-in request. The "Needs you" title counts only its own unanswered rows.
2. **Today**, muted: today's spend against the sum of the group limits, "Spent today", "$42 of
   $300", with "Group limits $300" under the bar to name that sum, as Spend draws it, and merged
   issues per $100 over 7 days. Nothing stops at the sum: each group stops at its own limit. So the
   bar stays neutral past the sum, with no "over", and turns red only while a group is held. A
   screen reader hears the bar as "Spent today, $42 of $300 group limits".
3. **Alarms**, each with one action. First each group held by its daily limit, by name: "NeatSoft
   reached its $200 daily limit", "Its runs already going finish; its projects start nothing new
   until midnight on the engine's clock.", with **Open Limits**. The held groups (`banner.held`,
   `readHeldGroups`) are the live groups that own an account, with a limit above 0 that
   today's spend has reached, of the groups the viewer sees. A limit of 0 holds its group
   as well, but Limits already says it is not set, so it raises no alarm. Then each account
   with a live sign-in hold from a job without an issue gets one **Open run** link. Only a viewer
   who can see both the account and the run gets the request. It counts once in the first line
   and rail. A successful later run on the account or an expired hold removes the request.
   Failures alone stay in Runs. A run that cost over $100, stalls of the headless loop and an old
   transcript import are not alarms on Now.
   After the alarms, as warnings, comes each group that has stood still for three hours or more
   ([Standstill pushes](queue-pushes.md#standstill-pushes)), longest first: "NeatSoft has started
   nothing for 4 h" and the newest cause as the engine wrote it, in English. When the machine's
   ceiling holds it, **Open Runs** shows the running runs of the groups you see. Each of the
   group's live
   projects with failed checks adds "Checks failed on the default branch in spy4x/seed."
   **View default branch commits** opens the history until a fix issue is filed. Then the link
   reads **Open the fix, seed#912** and opens the issue. The line goes when the stretch ends.
   It informs, so "Needs you" does not count
   it; a paused group keeps its line beside the pause banner
   (`readStandstills`, `libs/server/engine-overview/standstills.ts`).
4. **Banners** over the lists, as warnings: the pause a pass obeys with its reason, which is the
   [engine's own pause](engine-pause.md) while any project is live (none once its end has passed),
   else the mirrored one (no button,
   so it is no red alarm: `engine.pause.set` lifts the own pause, and `agent-run unpause` on the old
   engine lifts the mirrored one); a timed own pause says "Resumes at 18:30." (`banner.pausedUntil`;
   the date too when the end is not today) and the page reads again when it passes; until when
   GitHub's [requests are used up](queue-dispatch.md#when-githubs-requests-run-out)
   (`banner.githubUntil`); the newest
   GitHub check older than 15 minutes (with its date when not today), and one per
   repository the last check could not read or whose list it cut, both from the new engine's
   `waiting_checks`.
5. **Running now**: the newest 50 runs with status `running` in either engine (`RUNNING_MAX`: an
   old-engine run left `running` after a crash stays so forever), newest first, on shared columns
   (project mark and name, issue number, title, ticking time, cost; the project page omits the
   mark and name). Rows do not repeat "Running". Each links to its page and shows its newest
   progress note (cut to 200 characters) only when the same run has at least one earlier note:
   "Updated just now: …" under a minute (or slightly in the future), "Updated 12 min ago: …" on a
   live page, and "Updated at 14:02: …" (with date when another day) offline or on a cached copy.
   A run of the new engine takes its notes from `run_events`, and its cost is its estimate until it
   ends.
   With nothing running, the section says
   the lead checks the queue every 30 minutes, or offers **Open projects** to enable Automation
   when it is off for every visible project.
6. **Needs you**, hidden when empty: the open asks ([engine-asks.md](engine-asks.md): the new
   engine's own GitHub asks and `engine:ask` asks, not the old engine's frozen ones or injection
   reports) and blocked queue items (a live project's from the new engine's queue, any other's from
   the
   old one's, as engine-asks.md says), oldest first, one line
   each with its kind (an outlined badge, or for a blocked item the queue's "Blocked" status mark),
   project, age and "Pushed 14:02", the time of the run's first `ask` push at or after the row's
   start (with the date when not today). The first 10 show; "Show N more" reveals the rest in place
   and moves
   focus to the first new row. Each row in the data carries its address (`askId`, or `issue` and
   `since`) and its live `answer`, or `null`. An answered row stays listed until the tick posts or
   applies its answer (a blocked item, or a run's own ask still holding one, until applied; an
   `outside` row stays listed), after the ones that
   wait, as "Answered: Ship today · 14:32", with the date when not today ("Done" for Mark done,
   "Own answer" for a decision
   answered in words, and a question's typed answer, its first line cut at 40 characters), and
   keeps its link. The title counts only what waits ("Needs you · 3"),
   and reads "Answered" when nothing does.

**Answer next** (`a`), the page's primary action while something waits, takes the owner to the
decision dock (spy4x/issuemill#1411): a collapsed dock expands with its question focused, and an
open one stays open, takes focus and blinks for a second (a static ring under reduced motion). A
click or Enter on an unanswered row, and the palette's Answer and Mark done, open the dock on that
row, and on All when the chosen kind hides it. Now has no modal. The dock shows one row as the
answer body (`libs/ui/now-answer-panel.tsx`, spy4x/ringmaster-prototype#250), "2 of 5", its kind,
project, run, age and GitHub link, its question focused, and under it the row's context: for a
GitHub question or manual step, what the issue's body asks
([engine-waiting.md](engine-waiting.md#what-it-reads)), as plain text. The row:

- a decision, and a GitHub question whose body names valid options: its options, the recommended
  one first and none chosen, by click or `1`–`9`, or the owner's own words (`n`);
- any other question: "Your answer" and **Send answer**;
- every other row, blocked items too: **Mark done** (`e`), with an optional note. An outside
  author's item says "Kept here only. Nothing is posted on an outsider's item."

Every other card also says before submit what the answer does: it is posted as a comment on the
ask's issue, or, on an ask with no issue, files a new issue in the project once a note is typed,
and otherwise stays here; an injection report's answer always stays here
([engine-queue.md, answers](queue-answers.md#answers-posted-on-github) and
[notes](queue-answers.md#notes-filed-as-issues)).

With a typed note, the same line starts with "Includes the note you typed.", also while the note is
folded away. A note or answer holds up to 2,000 characters after trimming, as its label says; for
a longer one, the line under the actions says so and every answer is disabled until it is shorter.

An answer saves through the command `engine.answer`
([engine-asks.md](engine-asks.md#answers-to-needs-you)),
that row's card disabled meanwhile; other rows can be answered at the same time. Saved, the row says
so at once and the dock moves to the next unanswered row. "Answer saved." or "Marked done." offers
**Undo** for 10 seconds: on the dock's
line while it is open, and in a toast once it is collapsed. Ctrl+Z (⌘Z on a Mac) does the same
while Undo is offered, except in a field, and undoes once; its hint shows only with a fine pointer.
Undo is the command `engine.answer.undo`; of several answers, it takes back the one given last. An
Undo that fails says why and is offered for 10 more seconds, unless the API refused it for good. A
row answered or closed elsewhere meanwhile says "This was already answered or closed. Nothing
changed." and reads again; any other error shows on the row's card, or in an error toast when the
card is not in view: the dock is collapsed, or another row, page or group is open.

**The decision dock** (`libs/ui/decision-dock.tsx`, spy4x/ringmaster#473) answers on every
operator page, Now included. It is preact-components' `Dock` at the bottom, titled "Needs your
answer", and holds
every unanswered row of every project and kind, newest first (blocked rows and the rest answer with
"Mark done", as on Now). Once two kinds wait, chips above the answer filter it by kind ("All" and
each kind, with its counts; not kept, and All again when the chosen kind has no rows left), and
**Previous** and **Next** wrap around. The toggle's count stays the total. On a run's
page it leaves out that run's rows, which the page answers in place. It starts expanded on a
desktop and collapsed on a phone, and keeps the owner's choice on this device
(`apps/spa/src/state/decision-dock.ts`). A new row never expands it, never replaces the row being
read and never takes focus: the count rises and a polite announcement says "New decision from
seed." (another kind: "Manual step from seed."). Its header names the project and issue (or "run"),
linked to the run, then "2 of 5",
**Previous** and **Next** (`k`, `j`) and **Collapse**; the card is Now's `AnswerBody`, with only the
age and "Open on GitHub" on its meta line. `a` expands it and focuses the question; Escape
collapses it, except in a note with text. `1`–`9`, `e`, `n`, `j` and `k` act only while focus is in
it. A saved answer offers Undo on the dock's line and moves focus to the next row; after the last,
"All answered." stays with Undo until the offer ends, and then the dock hides and focus returns to
where it was, else the page's title. Collapsing it or leaving the page moves the offer to the Undo
toast. A row answered elsewhere leaves with "Answered elsewhere." Offline the rows stay readable
and answering is off. Now, the dock and a run's page share one answer and Undo controller
(`apps/spa/src/views/answer-undo.ts`). The dock and run pages keep unfinished notes in memory by
question until the answer is saved or the server says the question was handled elsewhere.
Failed answers keep their notes. Reloading or signing out clears them.

`j` and `k` move one highlight over the running and "Needs you" rows. Enter opens the row: an
unanswered one in the decision dock, else its run's page, else its GitHub address, in a new tab as a
click opens it. `o` opens it on GitHub, only at `https://github.com/`. Focus landing in a row (Tab,
a click) moves the highlight there, so one row is highlighted. They match the physical key, so they
work on any layout, and
do nothing in a field, with a modifier, or with single-key shortcuts turned off.

With no projects Now asks for one (**Add project**). While it loads it shows nothing for 300 ms,
then skeletons shaped like Now: the first line, the "Today" meter and rows. A failed first read
shows an error with **Try again** per section; a failed later
read keeps the last overview under one error. When the server cannot be reached (no network, or a
proxy's 502 during a deploy), it shows the device's copy, says it is not live with the copy's time
(and date, when not today),
online too, and stops the clocks; offline with nothing read yet it says so in a card. A refusal
(401, 403 or 404) clears the page and says once that the server refused, not to check the
connection. Times read "1 h 27 min"
and every run's cost has cents ("$12.00"), since a run often costs under a dollar; the day's spend
and the group limits' sum read as on Spend ("$42 of $300"). While the live socket reconnects it
says "Live updates paused.
Reconnecting…", then "Live again." for a few seconds.

### The admin overview

The admin app's read-only cards have a page of their own: [The admin
overview](engine-admin-overview.md).

### A project's page

`/projects/:name` has a page of its own: [A project's page](engine-project-page.md).

## How it reads

The API reads every card in one read-only transaction, so the cards agree with each other while a
pass commits. The code is in `libs/server/engine-overview/`, one file per card; a project's page
runs the same readers with the project's name. The three answers share the rows at work and what
waits. Now and the admin overview also share the list of projects and the banner (the pause, today's
spend, the group limits' sum and the held groups). A project's page returns neither
([Who sees what](#who-sees-what)): it reads none of the banner's facts, and the project names only
to check its own name and count its spend. The slower reads run
only where they are shown: the daily spend, the stalls, spend by project, time lost, slow steps,
outcomes and the last day's runs are read for [the admin overview](engine-admin-overview.md) alone,
the newest runs and the queue for it and a project's page, and the key figures for it and Now. A
project is worked out in code from a run's issue or folder, as the old engine did, so the name is
never part of a query: the API checks its shape with arktype, and the readers compare it with the
names they read.

The JSON columns are untrusted, since the old engine wrote them. So is a lesson's text and a
tool's name: the API reads a lesson's kind and a tool's name cut to 100 characters, and a lesson's
detail to 200, so a huge one costs neither time nor memory, and the page prints them as text. A
decision's options are checked
with arktype against the limits an ask holds (`Decision` in `libs/domain/engine/result.ts`: 1 to
10 options, a label of at most 200 characters, a detail of at most 1,000, a context of at most
4,000), and a bad one leaves that ask out. A list of strings keeps at most 50 entries. The
queue shows at most 200 open items. A PR or a waiting row links only to `https://github.com/`.

## Who sees what

Now shows only the projects of your groups ([Groups](engine-projects.md#groups)): an operator below
administrator sees those of the groups
they are a member of, and an administrator also those of no group. A project of another group does
not appear. For someone who sees every group and the projects of no group, the API reads the
overview of all projects and cuts it for each request (`viewerOverview` in
`libs/server/engine-overview/read-overview.ts`). For anyone else it reads the runs, the running
runs and the open queue items of their projects only, before their caps (20 runs, 50 running runs,
200 queue items), so other groups' rows never push theirs out, and their totals from those projects
only. The admin app's overview is read and cut the same way.

The panel's reads of both kinds are kept in memory (`overview-cache.ts`,
[Live updates](#live-updates)); the admin app's is read on each request. A kept answer belongs to
what it was computed from, never to a person: the groups in the viewer's scope, whether that scope
has the projects of no group, and
which group each project is in (one answer serves everyone who sees all). The API reads your groups
and each project's group on every request, before it looks for a kept answer, so leaving a group or
moving a project takes effect on the next one.

`GET /api/engine/overview?group=<id>` answers Now for one group, as Projects and Limits do: that
group's projects, plus those of no group for an administrator, read like anyone's who does not see
every group. A `group` that is no UUID is 400 without a read; a group you are no member of, deleted
or unknown, is 404 `GROUP_NOT_FOUND`, read with one query for your groups and nothing more. Other
keys are ignored.

- **Cut to your groups:** everything that names a project, an issue or a group: the project list,
  the runs and the running runs, the waiting rows, the failed GitHub checks (by repository), the
  open queue items (by the issue's repository), the banner's runs and held groups, the groups that
  stand still, "Spend by project" and "Slowest steps". "Time lost" groups lessons of every project
  into one text, and the
  outcomes count every project's runs, so both show only to someone who sees every group and the
  projects of no group. A read for some groups' projects does not work either of them out.
- **Totals of your projects:** for anyone who does not see every group, the key figures, the daily
  spend, today's spend and the queue's counts are of their projects only, and the group limits'
  sum is of their groups. Their merged issues are the overall figure's, cut to those projects by
  each issue's repository; their cost comes from those projects' runs, over the same 7 and 30
  engine days.
- **Links cut too:** a row you see names no issue of another group's project, by the issue's
  repository: a run's parent issue, a queue item's blockers and the issues it waits on, and the
  issue an `unblock` item frees are dropped, as are a waiting row's address and issue when they
  point to one. A queue item's pull requests in another group's repository are dropped too, as is,
  for everyone but the host, an entry that is no GitHub pull request address
  (`https://github.com/<owner>/<repo>/pull/<n>`).
  In a run's name, title and activity line, in every text of a waiting row, in a queue
  item's title, source, reason, skip and blockers' titles, and in a standstill's cause, such an
  issue reads "another group's issue", on Now, in the admin overview and on a project's page. The
  row's own
  project always shows. An option shortened this way is answered by the label shown and stored in
  full ([engine-asks.md](engine-asks.md#answers-to-needs-you)). With one group selected, a waiting
  row still names the issues of every group you are in, so its label is the one an answer accepts;
  every other row is cut as for a member of that group alone.
  Such a text may name it as `owner/repo#n`, by its GitHub address or API path, or, when `repo` is a
  known project, as `repo#n`, `repo: #n`, `repo PR n`, `#n in repo` or a command's `--repo
  owner/repo`. A name after a number is read without the emphasis around it, a known name written
  against its number (`shop#5 from site`) owns it unless another digit follows on the line,
  `to/file.ts#12` stays in a text, not in a list of issues, when no known project is named
  `file.ts`, and a word with percent-encoded characters is also read decoded once. GitHub ignores
  a name's letter case and Issuemill's projects do not: the exact name of a project in a group is
  that project, and any other name is seen only by someone who sees every
  known project it may mean. A repository of no project counts as one of no group (`issueScope` in
  `libs/server/engine-overview/project-scope.ts`).
- **A project's page:** a member of its group gets that project's own rows, and only the groups
  they see to move it to. The answer holds no list of projects and no banner, so no pause, no held
  groups, no engine-wide spend and no sum of the group limits, whoever asks.
- **The engine's, for everyone:** the stalls' times, the last import, the pause and every
  number above for someone who sees every group and the projects
  of no group.

### The group Now shows

The SPA reads Now with `?group=` for the group the rail's picker holds (`nowGroup` in
`apps/spa/src/state/now-scope.ts`), so the title ("Now · <group>"), both lists, their counts, the
rail's count and the decision dock all show that group (Now, the rail and the dock share one read,
`needsYouStore`).
A person with two groups or more also gets **All my groups**, a button with `aria-pressed` under
the title: pressed, the SPA reads with no `?group=`, the title says "Now · All my groups", and
everything above shows every group they see. Choosing another group in the picker, on this device
or another, turns it off. It is kept in memory only, so a reload opens on the selected group. While
no group is selected yet, Now reads every group and the title is plain "Now". Switching clears the
rows shown before the next answer, and the device keeps its copy of Now's read per group
(`READ_KEYS.engineOverview`), so no group's rows show under another's name, offline included. A
project's page never sends `group`.

## Live updates

1. A mirror or import pass that changed rows, "Add project", a lead limit or group limit set, an
   answer or Undo on "Needs you", and a run's start, note, read of its events, usage reading and
   end ([engine-runs.md](engine-runs.md#units-and-state)), and the queue's tick pass, red-main and
   release writes ([queue-waits.md](queue-waits.md#what-a-pass-writes)), a standstill's new cause,
   push and end ([queue-pushes.md](queue-pushes.md#standstill-pushes)) and a waiting read that
   changed rows ([engine-waiting.md](engine-waiting.md#the-tick-step)) send `engine_change`
   ([engine-mirror.md](engine-mirror.md#change-notifications)).
2. The API discards the kept overviews and project pages as soon as it hears a notice or a
   Postgres subscription, and after each engine command of its own that succeeds, before answering
   it. The first notice or subscription also starts a one-second window. Later notices join it
   without extending it. The API then discards the pages again and sends one hint with the group id
   `engine` to every operator's sockets; it reads no page until one is asked for. Changes during
   that work start another window once it finishes. A failed operator lookup retries after a
   second, even without a new write.
3. The SPA reads the open page again, `/api/engine/overview` or `/api/engine/projects/:name`, only
   while it is open; Runs reads `/api/engine/runs` and a run's page its run again the same way. An
   operator's rail reads `/api/engine/overview` for Now's groups on every page. Each of these has
   one read at a time for hints, reconnects and polls: any number asked while it runs share one
   more, started after it ends. A page's own read, on opening or after an answer, does not wait.
   A hidden tab reads nothing on a hint and reads once when it is shown.

A group change, such as a rename, also drops the kept overviews and project pages, which show group
names. It sends no `engine` hint.

Once the server has adopted a reconnected socket, the SPA reads the open engine pages again, so a
change made meanwhile shows up. While no socket is open, a visible page checks on a timer instead
([offline.md](offline.md)).

Two copies keep these pages fast:

- **On the server.** The API keeps the last overview of each scope and of each project's page in
  memory. An answer older than 15 seconds is served at once while a new read replaces it; if that
  read fails, the answer stays. An answer older than 5 minutes is not served: the request waits for
  a new read, while the page shows the device's copy. It does the same for the first request after
  a change, and the requests that arrive meanwhile share its read. At most one read of a page runs
  at a time: when a change arrives while a read from before it runs, one new read waits for that
  one to end and every request until then shares it, so a slow read is never run several times at
  once ([spy4x/ringmaster#875](https://github.com/spy4x/ringmaster/issues/875)).
- **On the device.** The SPA keeps the last answer in the signed-in person's read cache. The page
  draws it at once and replaces it when the server answers. A refused read takes it off the screen
  and deletes it, and so does sign-out. A change made on this device (a stop, an answer, a pause
  that ended) shows at once over the copy, and the notice keeps the copy's time, because the rest
  of the copy is still that old.

## Daily dollar limits

Each group's daily limit, the only dollar limit, has a page of its own:
[Daily dollar limits](engine-budget.md).

## Next

- [A project's page](engine-project-page.md): one project, live.
- [A run's page](engine-run-page.md): one run, live.
- [Daily dollar limits](engine-budget.md): what each group may spend in a day.
