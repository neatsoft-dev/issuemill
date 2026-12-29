# A project's page

`/projects/:name` shows one project live: its lead limit, what runs and waits there, its queue and
its recent runs.

**You need:** an account with the operator role or higher, and a database the mirror has filled
([engine-mirror.md](engine-mirror.md)).

Operators and supervisors can read saved settings and follow runs and issues. Only administrators
can change the lead limit, account, group or daily review, or stop all runs. Only they see the
controls, shortcuts and palette commands for those actions.

## Where it is

| Where                            | What                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------- |
| SPA, `/projects/:name`           | One project's live page; each row of [Projects](projects-page.md) opens one. |
| `GET /api/engine/projects/:name` | The SPA's read of a project's page. Anyone below operator gets 404.          |

A project has a page when it has a run, a queue item, a lead limit (set here or in the old engine)
or a registration (in the old engine or here). "Other sessions" and sessions outside `/srv/code`
have none. Its screen is `ProjectScreen` (`libs/ui/project-screen.tsx`), wired by `ProjectView`.

## What it shows

- **The header**: the project's name, a link back to Projects and one line, "2 of 3 running · 7
  queued · $112 7d", each part only when it says something. "$112 7d" is what the project's
  sessions cost since exactly 7 × 24 hours ago, read as the Projects list's "Spend · 7 days"
  ([Projects](projects-page.md)), not the lead's run costs. More actions holds "Stop all runs",
  while a run goes and the browser is online, and "Open on GitHub".
- **Lead limit**: a stepper from 0 ("Unlimited") to 10 that applies each change at once
  ([Set the lead limit](engine-projects.md#set-the-lead-limit)). See
  [The lead limit](#the-lead-limit).
- **Account**: chips, one per account with a sign-in on the host, each naming the account's agent
  ("work · Codex"; the name alone while the agent is unknown), that apply a pick at once
  with a toast and Undo ([Set the account](engine-projects.md#set-the-account)), laid out like the
  lead limit: the label on the left, the chips on the right or under it on a phone. An account
  with no sign-in shows a danger notice above them, since none of the project's runs start.
- **Running now** and **Needs you**: Now's rows for this project, hidden when empty. A "Needs you"
  row opens its run or its GitHub item; answering stays on [Now](engine-overview.md#now).
- **Queue · N**: the open items, blocked first, each with what its status means; a waiting item
  says what it waits on, and a queued or claimed one why the planner queued it, from its source
  ("Part of the milestone Beta 2.", "From the backlog, low priority."; an unknown or empty source
  adds no line). The whole row opens its issue on GitHub; the issues it waits on are links
  of their own. Empty, it says "The queue is empty. Open issues join it at the lead's
  next check."
- **Relations**: which open issues block which queue items, hidden while no listed item has an
  open blocker. It starts with "Finish #12 first: it holds up 3 issues.", the blocker that frees
  the most queue items once closed, counted through chains and each item once (a tie goes to the
  first in queue order, then to the lower issue); its box has a thicker outline. The graph draws
  an arrow from each blocker to the item it blocks; each box links to its GitHub issue, says the
  item's queue status or "Not in the queue", and names another repository's issue as `zond#5`. It
  scrolls sideways inside its own frame, and "Show as a list" lists the same arrows for the
  keyboard and small screens. The blockers are each item's open "blocked by" links of both
  engines (`engine_issue_links`, where an unknown state counts as open, and `issue_links`),
  compared without letter case; an item's `waits_on` is not read, since settling a waiting run
  already writes its links.
- **Recent runs**: the newest 10, and "View all ›" to the Runs page filtered to this project
  (`/runs?project=<name>`). A run with no issue is titled by its kind ("Lead run"); its start is in
  the line under the title only.
- **Stop all runs** asks first, then asks each of this project's runs going now to wrap up and
  stop (the command `engine.run.stop` with `{ id, "now": false }`). Only the new engine's runs can
  be stopped; any other run answers "No such run", and the toast says
  how many could not be stopped, that those keep going, and how to try again. The toast is titled
  with the project, and a stop that answers on another project's page leaves its dialog alone.

The page shows nothing for 300 ms, then skeletons; a failed read gives each section its own error
with "Try again". A refusal (401 or 403) says the server refused, not to check the connection. When
the server cannot be reached (no network, or a proxy's 502 during a deploy), the page shows the
device's copy and warns, online too, that it is one, with its time, and its date when that was
not today ("Not live: showing this page as of 14:00. …"). An address with a name that has no
page, or that is not a name a project can have
(letters, digits, `.`, `_` and `-`, 1 to 64 characters), shows "Project not found" with a link to
Add project.

Days are the engine's local days, as in the old dashboard. Times on the page use the person's own
format and time zone.

The page reads the same way as Now ([How it reads](engine-overview.md#how-it-reads)) and updates
on the same hints ([Live updates](engine-overview.md#live-updates)).

## The lead limit

- The cap applies to regular runs. Runs that unblock issues and some merge follow-ups can exceed
  it. Shared limits still apply.
- A toast says "Lead limit set to N." with Undo. It adds that the runs already going finish when
  a positive cap drops below them. Removing the cap reminds you that shared limits still apply.
- Clicks that come while a change is saved are sent after it, each with the limit the last one set
  as `expected`.
- Each open page saves its own changes, so a save still on its way when you leave never reports on
  the next page.
- When the API answers that the limit was that number already (another tab set it), the toast says
  "Lead limit is N." with no Undo.
- A 409 shows the limit now and the API's words under the stepper. A server fault or timeout shows
  "The server couldn't save this change. Try again in a minute." instead of the API's words.
- Offline the stepper is inert and says "Connect to change the lead limit."
- `l` focuses it, as does the palette's "Change the lead limit".

## Next

- [Add a project](engine-projects.md): register a repository and set its lead limit through the
  API.
- [Runs](runs-page.md): every run, filtered to one project with `?project=`.
