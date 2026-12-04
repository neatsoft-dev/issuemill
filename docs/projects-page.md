# Projects

Projects lists the projects of the group chosen in the rail for an operator, read from the [engine mirror](engine-mirror.md):
how many runs go now against its lead limit, what waits in its queue, what needs the owner and
what it cost over 7 days. A glance tells a busy project from an idle one, and each row opens
[the project's page](engine-project-page.md).

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                      | What                                                                             |
| -------------------------- | -------------------------------------------------------------------------------- |
| SPA, `/projects`           | The page. The rail's "Projects", `g p`, and the palette's "Go to projects" open it. |
| `GET /api/engine/projects` | The SPA's read: one row per project, `?group=<id>` for the selected group. Anyone below operator gets 404, and no read. |

The admin app has no Projects page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

The projects are those with a page: every project with a run, a queue item, a lead limit (set here or mirrored) or
a registration, whether the old engine's or [added here](engine-projects.md), so a project added a
moment ago is listed with nothing yet. Only those of the group chosen in the rail's group picker
show, and for an administrator also those of no group, so they can be assigned; choosing another
group reads the page again ([Groups](engine-projects.md#groups)). They come most runs first, then
by name.

| Column         | What                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| Project        | Its name, the link to its page.                                                          |
| Running        | "2 of 3 running": runs going now against its lead limit. A limit of 0 reads "Lead limit Off", or "1 running · lead limit Off" while a run still goes. |
| Queued         | Its queue items with status `queued`, those waiting for a free lead slot. Claimed items run already (Running counts them), waiting ones wait on other issues, parked ones were set aside, and blocked ones are in Needs you, so none of those count here. |
| Needs you      | Its unanswered "Needs you" rows, counted as Now counts them: open asks and blocked items, an answered row left out. |
| Account        | The Claude account its runs sign in as, with "no sign-in" when the host has none for it ([Set the account](engine-projects.md#set-the-account)). |
| Spend · 7 days | What its sessions cost since exactly 7 × 24 hours ago, read as "Spend by project, 7 days" on Now reads it: by the session's folder, its worktrees and subfolders included. |

A 0 in Queued, Needs you or Spend is left out rather than written, so the facts that matter stand
out. On a phone each row is two lines: the name, then the rest on one line (the Running text
shortens to fit; a left-out fact takes no room). Every name and number is isolated, so a
right-to-left language keeps its order.

With no project at all the page says "No projects yet" and offers Add project. "Add project" is
the page's one action; `c` opens it too. After the server refuses the page, neither the button nor
`c` offers it, since the add would be refused as well; the command palette still lists it.

| Key      | What it does                         |
| -------- | ------------------------------------ |
| `c`      | Opens [Add project](engine-projects.md) |
| `j`, `k` | Highlights the next or previous row  |
| Enter    | Opens the highlighted project        |

The keys match the physical key, so they work on a Cyrillic layout too.

## How it reads

`GET /api/engine/projects` takes one optional input, `?group=<id>`, the selected group (a UUID of
any version). With it, the rows and the accounts are that group's, plus those of no group for an
administrator; `groups`, where a project or an account may move, stays every group the person is
in. A `group` that is no UUID is 400 without a read; one the person is not a member of, a deleted
one or an unknown one is 404 `GROUP_NOT_FOUND` ("This group doesn't exist, or you're no longer in
it."). Without it the read lists every group the person sees. Any other key is ignored. It reads in one repeatable-read, read-only snapshot with
a fixed number of queries, whatever the number of projects: the project names (3), the running
runs, the `queued` items, the lead limits (`v_lead_limits`: [set here](engine-projects.md#set-the-lead-limit), else mirrored), the "Needs you" rows (up to 5, as Now reads them) and
the 7-day sessions summed by folder (1), the live projects (`queue_projects` off shadow mode), and,
for the [Limits page](limits-page.md), the engine's own pause, the lead ceiling, the load limits in force (`loadLimits`: the own
row, else the mirrored ones; 1 or 2) and the newest audit row of each Limits setting (`changes`, 1). Each fact is
read for every project at once and counted in code, because a run's project comes from its issue
and folder and a session's from its folder and the project names. A row with a 100-character name
its account (`personal`) and its group (`Personal`, by id and name) is about 294 bytes of JSON, so
1,000 projects are under 300 KB.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)).

When the server cannot be reached (no network, or a proxy's 502 during a deploy), the page shows
the device's copy with a notice and the copy's time, online too. A refusal (401, 403 or 404) clears the
rows and says the server refused; a failure with no copy says to check the connection.

## Next

- [Now](engine-overview.md)
- [Add a project](engine-projects.md)
- [Runs](runs-page.md)
