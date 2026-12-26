# A run's page

A run's page shows an operator one run of either engine: its report, its facts and its progress
notes. A run of the old engine is read from the [engine mirror](engine-mirror.md), and a run of
the new engine ([engine runs](engine-runs.md)), which the mirror does not hold, from `runs`,
`run_events` and `lessons`. Previous and next step through the runs of both engines together, by
start time.
It updates itself when a mirror pass changes rows, so the status, the activity line and the cost
follow a running run.

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                              | What                                                           |
| ---------------------------------- | -------------------------------------------------------------- |
| SPA, `/runs/:id`                   | The live page. A row on Now, Runs or a project's page opens it. |
| Admin app, `/engine/runs/:id`      | The same page, read-only, read once when it opens.             |
| `GET /api/engine/runs/:id`         | The SPA's read. Anyone below operator gets 404, and no read.   |
| `GET /api/admin/engine/runs/:id`   | The admin app's read: the same page of the same runs.          |

Both reads hold `messages` too: the owner's messages to a run of the new engine, each with when it
was delivered ([engine-runs.md](engine-runs.md#messages)). The page shows them in the timeline
([Messaging a run](#messaging-a-run)).

An id that is no UUID, a run neither the mirror nor the new engine holds, or a run the reader may
not open ([Who may open a run](#who-may-open-a-run)), answers 404, and the page says "Run not
found". Both reads are cut to the person's groups ([Issues of other
groups](#issues-of-other-groups)). The run a run picks up from links to its own page. The project shows as text,
not as a link.

## Who may open a run

A run opens for the people who see its group ([Groups](engine-projects.md#groups)). Two kinds of
run hold text the group may not read, so they open for fewer of them
(`libs/server/engine-runs/run-text.ts`):

- **A chat's run**, every attempt of it, opens for those who may open the chat. For a chat about no
  run that is its starter; once the starter is deleted, nobody. For a chat about a run it is whoever
  may open that run. A chat run no question names any more (after two retries, the attempt in the
  middle) opens for nobody.
- **The digest's summary run** (`digest-summary`) opens for those who may read the digest
  ([Who may read them](digest-pages.md#who-may-read-them)).

The same rule decides the previous and next run, the MCP server's `get_run` (a personal token opens
no chat's run there), which run a chat may ask about, and which runs a chat about recent runs is
told of. The Runs list, the counts and Spend go by the group alone, so they still show these runs
and their cost. The previous and next run are
read from the nearest one outwards, until one the reader may open is found.

## What it shows

A failed job without an issue shows its name and the same outcome as Runs. Time, budget and
turn limits come from the run status. A provider refusal names a sign-in failure only when a
matching account hold records it and the viewer can see the account. A missing cause stays
unknown even when the provider reported a successful exit. No retry is scheduled by a hold.
Raw end details are omitted from these jobs' timelines.

The layout follows [the spec on spy4x/ringmaster-prototype#58](https://github.com/spy4x/ringmaster-prototype/issues/58#issuecomment-6826937674).
A part with nothing to show is left out, and so is a fact with no value. The one exception: a
running run says "The report appears when the run ends." under What happened.

1. **Header**: the run "#12 Its title", the status with its meaning as text, the activity line
   ("Now: …") while the run goes, and one line: project · model · started · duration · cost, each
   left out when empty. The header has one primary action, in this order: **Give
   instructions** while the run takes them, **Stop run** while the
   run can be stopped, **Answer** while one of its decisions waits on you, else **Open pull
   request** for a run that ended with a GitHub pull request, which opens the first
   one. The others move to the "More actions" menu and keep their keys. In the SPA, an
   administrator's menu ends with **Ask about this run**, which opens a new chat about the run
   ([engine-runs.md](engine-runs.md#chat-questions)); the palette has it too.
2. **Needs you** (SPA only): the rows Now lists for this run, answered in place
   ([below](#needs-you)).
3. **Report**: what happened, its pull requests, a handoff, then "What the run asked for" (the
   report's own words to the owner, titled apart from the section above), what it waits on, an
   alert, good news, a planning run's queue order and proposed relations, the issue's
   relations on GitHub, what it noticed outside the issue, and its lessons.
4. **Progress notes**: the run's notes and the old engine's own events, oldest first. The prompt
   (`start`) and every tool call (`tool`) are left out. While the run goes, the timeline follows
   new entries; scrolled up, it counts them ("3 new events") and offers to jump to the end.
5. **Facts**: the issue with its full title, turns, review rounds, CI wait, and the run it picks
   up from.

The title is on one line on a phone and wraps from `sm` up, so Facts carries the full title a
phone cuts. It reads "Run" while the page loads and when the read fails; after a successful Try
again, focus moves to it. The SPA's rail marks Runs, the admin's Engine.

When the server cannot be reached (no network, or a proxy's 502), the SPA shows the device's copy
of the run with a notice and the copy's time, online too: a running run then shows no "Now:" line
and no "Working now", and its duration stops at the copy's time. A refusal clears the run and says
the server refused; a failure with no copy says to check the connection, never the raw error. A
run neither engine holds (404 `not_found`) says "Run not found" and deletes the copy.

In the SPA, while single-key shortcuts are on, `m` opens the message form, `p` opens the pull
request, `i` the issue on
GitHub, `.` pauses or resumes following the timeline, `s` opens the Stop dialog, `[` opens the
previous run (the one that started before it, of either engine) and `]` the next one, in the
order of start time, then id (unlike the Runs page, running runs do not come first), among the
runs the reader's groups see. At
either end the key does nothing. The command palette has the same commands; "Previous run" and
"Next run" are there only while that run exists ("Stop run" is also found as kill, cancel or
halt; the message command as message, steer, tell, say, write or nudge). The admin app has no
shortcuts here.

## Messaging a run

In the SPA, an administrator can message a run of the new engine while it is running, including
one asked to wrap up ([spy4x/ringmaster#512](https://github.com/spy4x/ringmaster/issues/512)).
The header's **Give instructions** (the same for a lead and any other run), `m` or the palette
opens a form at the end of "Progress notes", with focus in it. The engine writes the instructions
to a file the agent reads after its next tool call, so "Queued" never means the model has read
them.

- The text is 1 to 2,000 characters; the count shows from 1,800. Send, or Ctrl+Enter, sends it
  through `engine.run.message`, which checks the text, the role and the run again.
- Each message is an entry "You" in the timeline, by the time it was sent, with "Waiting for the
  agent to read them", "Read by the agent 14:03" (the lead was shown it), or, once the run ended
  first, "Not read: the run ended first". Its text is untrusted text, never markup.
- A failed send, going offline or the run ending keeps the draft. A send refused because the run
  ended reads the run again. Once the run ends, the form goes and the draft stays in a notice with
  **Copy instructions**.
- Each run keeps its own draft, open form and send error while the app stays open, until sign-out:
  a send that answers after you moved on shows its result on the run it was sent to. A form with
  nothing written in it is closed when you come back.
- An ended run, a mirror run and the admin app's page show the messages only: no action and no
  form.

## Needs you

In the SPA, the rows Now's "Needs you" lists for this run ([engine-asks.md](engine-asks.md#answers-to-needs-you))
sit after the header, before the report. Each is the decision dock's answer body, inline: a decision with
its options and a note, any other ask with **Mark done**. No option is preselected. The answer,
Undo (in the toast, or Ctrl+Z), the messages and a refusal are Now's. An answered row reads
"Answered: Ship today · 14:32" (with the date when not today) and moves below the waiting ones; the page reads the run again. The
answer keys (`1`–`9`, `e`, `n`) work only while focus is in that row, so they never answer a row
the person is not looking at. **Answer** in the header moves focus to the first waiting question.
The decision dock on this page leaves out this run's rows, and an answer here offers its Undo in the
toast, never on the dock's line. The admin app's page shows no "Needs you".

## Stopping a run

In the SPA, a run of the new engine that is running and was not asked to stop has **Stop run** in
the header's "More actions" menu, behind the message action, still on `s`. It opens a dialog, "Stop the run on #312?" (or
"Stop this run?" for a run with no issue), with three answers:

- **Wrap up and stop** asks the run to push its work and park; it is stopped anyway after 10
  minutes. The page then shows "Asked to wrap up at 14:32. It stops by itself by 14:42.", the time
  left counting down to 00:00, and **Stop now**. The countdown is no live region, so a screen
  reader does not read every second; the result is said in a toast.
- **Stop now** ends the run at once, and anything it has not pushed stays off GitHub.
- **Keep running**, or Escape, closes the dialog.

The page shows a confirmed stop at once, without waiting for the next read. A run that had already
ended says "This run had already ended. Nothing was stopped."; any other failure stays under the
dialog's text. A stop goes through the project page's `stopRun` call
([engine runs, "From the API"](engine-runs.md#from-the-api)). A stop that answers after you left its
run's page changes no other run's dialog: its toast names the run, and a failure shows there.

The data: `stop` is the stop asked of a run of the new engine (`askedAt`, the graceful stop's
`deadline`, or `now: true`), `null` when none was, and `stoppable` is true only for a run of the
new engine that is running. A run of the old instance has `stop: null` and `stoppable: false`, so
the page never offers to stop it. The admin app's page offers no stop. Times use the person's own
format and time zone.

A run's relations are those recorded from its issue in both engines' tables (`issue_links` and
the mirror's `engine_issue_links`), each pair and kind once whatever its letter case, the new
engine's row winning. A run of the new engine has no parent, review rounds or CI wait; its
timeline holds its stop asks (its wrap-up request before the deadline among them), its handoff
advice, its notes, its stop, its cost alert, its end, and each push it asked for ("Push
requested": the push's title and body) with what came of it ("Push result": sent, held by the
daily cap, or failed). A push request the page cannot read, such as one cut at 20,000 characters,
shows its stored text.

A run's lessons, open and closed, are read from `lessons` for a run of the new engine and from the
mirror's `engine_lessons` for the old one's.

## How it reads

The API reads the run, its notes, its lessons and its issue's relations in one read-only
transaction. The code is in `libs/server/engine-run/`.

Everything the run wrote is untrusted. Its answer (`runs.result`) is checked field by field with
arktype, and a malformed field is left out. Each text keeps at most 20,000 characters, a list at
most 50 entries, the timeline the newest 500 events, and the lessons and relations 100 each. The
timeline's details are at most 200,000 characters together, counted before other groups' issues are
replaced. Every reader sees only the newest events that fit.

The run's text never renders as HTML. Reports, lessons, notes and reasons show bold text, lists
and code. Only GitHub pull request addresses (`https://github.com/<owner>/<repo>/pull/<n>`)
become links, shown as `repo#n` in a sentence. Commands, names, the owner's own words and a quoted
injection appear exactly as written. Chat answers and questions follow the same split
(`AgentText`, `libs/ui/engine-parts.tsx`).

## Issues of other groups

A run may name issues of groups its reader is not in. The API takes them out of the page, by the
rule Now follows ("Links cut too" in
[engine-overview.md](engine-overview.md#who-sees-what)); the run's own project always
shows.

- **Left out:** the relations, the pull requests, "Waits on" entries, planned issues and proposed
  relations that name such an issue, the parent run's issue, the "Needs you" rows of a project the
  reader does not see, and the issue and address of a row that point to such an issue.
- **Replaced:** in every text of the page, such an issue or its GitHub address reads "another
  group's issue". An option shortened this way is answered by the label shown and stored in full
  ([engine-asks.md](engine-asks.md#answers-to-needs-you)).

Someone who sees every group and the projects of no group reads the page whole. The cut is
`scopedRun` (`libs/server/engine-run/scoped-run.ts`).

## Live updates

The page uses the dashboard's path ([engine-overview.md](engine-overview.md#live-updates)): a pass
that changed rows sends `engine_change`. The API sends one `engine` hint per batch to every
operator's sockets, and the SPA reads the open run again. While no socket is open, a visible page
checks on a timer instead.

The mirror passes every 5 minutes, so the activity line is at most about 5 minutes behind the
run. A pass rewrites only the rows that changed.

## Next

- [The operator's dashboard](engine-overview.md)
- [Mirror the old engine's data](engine-mirror.md)
