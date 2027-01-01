# Projects

Projects lists activity from the [engine mirror](engine-mirror.md), including
how many runs go now against its lead limit, what waits in its queue, what needs the owner and
what it cost over 7 days. A glance tells a busy project from an idle one, and each name opens
[the project's page](engine-project-page.md).

**You need:** an account with the operator role or higher, and a database the mirror has filled.

## Where it is

| Where                      | What                                                                             |
| -------------------------- | -------------------------------------------------------------------------------- |
| SPA, `/projects`           | The page. The rail's "Projects", `g p`, and the palette's "Go to projects" open it. |
| `GET /api/engine/projects` | The SPA's read: one row per project, `?group=<id>` for the selected group. Anyone below operator gets 404, and no read. |

The admin app has no Projects page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

The projects are those with a page: every project with a run, a queue item, a lead limit or
a [registration](engine-projects.md), so a project added a
moment ago is listed with nothing yet. The group picker chooses which projects to show. **All my
groups** combines the groups you can see across Now, Projects, Runs, Spend, Limits and Priorities
until you switch groups or reload. This leaves the group picker unchanged. Administrators also see
unassigned projects ([Groups](engine-projects.md#groups)). They come most runs first, then
by name.

| Column         | What                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| Project        | Its name, the link to its page.                                                          |
| Running        | The active count, such as "2 of 3 running". Without a project cap it reads "0 running" or "1 running". |
| Queued         | Its queue items with status `queued`, those waiting for a free lead slot. Claimed items run already (Running counts them), waiting ones wait on other issues, parked ones were set aside, and blocked ones are in Needs you, so none of those count here. |
| Needs you      | Its unanswered "Needs you" rows, counted as Now counts them: open asks and blocked items, an answered row left out. |
| Account        | The account and group. If the group is inactive or the host lacks a sign-in, the row explains how to resume runs ([Set the account](engine-projects.md#set-the-account)). |
| Spend · 7 days | What its sessions cost since exactly 7 × 24 hours ago, read as "Spend by project, 7 days" on Now reads it: by the session's folder, its worktrees and subfolders included. |

A 0 in Queued, Needs you or Spend is left out rather than written, so the facts that matter stand
out. Long names and activity wrap inside the row. On a phone, controls sit below activity.
Every name and number is isolated to keep its order.

Administrators can change **Automation** and **Lead limit** beside activity. The switch shows On
or Off and asks for confirmation in both directions. Off prevents new runs and automatic merges.
Existing runs can finish. A lead limit step saves
immediately and offers Undo, which returns focus to the same project. A conflict shows the current
limit and leaves the other person's change in place. Each setting names who last changed it and
when. The lead limit caps regular runs. Runs that unblock issues and some merge follow-ups
can exceed it. A lead limit of 0 is Unlimited. Shared limits still apply.
A saved copy, an offline connection or a role below administrator makes these controls read-only.

Above the list, [Limits](limits-page.md) opens the shared controls. [Priorities](priorities-page.md)
sets how projects share run time. Administrators see "Edit priorities" and readers see
"View priorities".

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
administrator; `groups`, where a project or an account may move, stays every group the person is in.
A `group` that is no UUID is 400 without a read; one the person is not a member of, a deleted one or
an unknown one is 404 `GROUP_NOT_FOUND` ("This group doesn't exist, or you're no longer in it.").
Without it the read lists every group the person sees. Any other key is ignored. It reads in one
repeatable-read, read-only snapshot with a fixed number of queries, whatever the number of projects:
the project names (3), the running runs, the `queued` items, the lead limits (`v_lead_limits`: [set
here](engine-projects.md#set-the-lead-limit)), the "Needs you" rows (up to 5, as Now reads them) and
the 7-day sessions summed by folder (1), the live projects (`queue_projects` off shadow mode), and,
for the [Limits page](limits-page.md), the engine's own pause, the lead ceiling, the CPU limit in
force (`loadLimits`) and the newest audit row of each Limits setting (`changes`, 1). Each fact is
read for every project at once and counted in code, because a run's project comes from its issue and
folder and a session's from its folder and the project names. A row with a 100-character name its
account (`personal`) and its group (`Personal`, by id and name) is about 294 bytes of JSON, so 1,000
projects are under 300 KB.

The page reads again on every mirror hint while it is open, as Now does
([live updates](engine-overview.md#live-updates)).

When the server cannot be reached (no network, or a proxy's 502 during a deploy), the page shows
the device's copy with a notice and the copy's time, online too. A refusal (401, 403 or 404)
clears the
rows and says the server refused; a failure with no copy says to check the connection.

## Next

- [Now](engine-overview.md)
- [Add a project](engine-projects.md)
- [Runs](runs-page.md)
