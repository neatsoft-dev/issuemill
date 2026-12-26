# Limits

Limits is where the administrator sets what the lead may spend and run: the engine's pause and lead
ceiling, whether pushes are on (with a test push), the load hold's limits, each group's daily dollar limit, and each project's lead limit, the most lead runs the
lead starts there at once, and whether Issuemill can start runs and merge pull requests there.

The accounts, the projects' lead limits and live switches, and the group's daily limit are those of
the group chosen in the rail's group picker, and for an administrator also those of no group, so
they can be assigned; choosing another group reads the page again. The engine's pause, the lead ceiling and the load hold's
limits are the engine's, the same whatever group is chosen
([Groups](engine-projects.md#groups)).

**You need:** an account with the operator role or higher, and its second factor, to open it; a
change needs the administrator role (an operator or supervisor gets 403 `ENGINE_ADMIN_ONLY`).

## Where it is

| Where                                         | What                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| SPA, `/limits`                                | The page. The rail's "Limits" (in the Account sheet on a phone), `g l`, the palette's "Go to limits" (or "limit", "lead limit", "budget", "concurrency", "slots") and Spend's "All limits" open it. Anyone below operator goes to the app's home. |
| The command `engine.group.limit`              | Sets one group's daily limit ([engine-budget.md](engine-budget.md#a-groups-daily-limit)). |
| The command `engine.project.lead-limit`       | Sets one project's lead limit ([engine-projects.md](engine-projects.md#set-the-lead-limit)). |
| The command `engine.pause.set`                | Pauses or resumes the engine ([engine-pause.md](engine-pause.md)).                       |
| The command `engine.account_pause.set`        | Pauses or resumes one account ([engine-pause.md](engine-pause.md#pause-one-account)).    |
| The command `engine.ceiling.set`              | Sets the lead ceiling ([engine-projects.md](engine-projects.md#set-the-lead-ceiling)).    |
| The command `engine.load_limits.set`          | Sets the five load-hold limits ([engine-queue.md](engine-queue.md#set-the-load-limits)). |
| The command `engine.project.live`             | Turns Live on or off for one project ([engine-projects.md](engine-projects.md#set-a-project-live)). |
| The command `engine.push.test`                | Asks the engine for a test push ([engine-pushes.md](engine-pushes.md#test-pushes)).      |

The admin app has no Limits page: its counterpart waits for the owner's word (`AGENTS.md`).

## What it shows

- **Engine**, first:
  - **Pause**: "Running", "Paused: <reason>" or, for a timed pause, "Paused until 18:30: <reason>"
    (the time alone when the end is today, else the date and time), and a quiet button. "Pause…"
    opens a dialog that asks for a reason (1 to 300 characters once trimmed, checked in the dialog
    before any request) and when to resume: In 30 min, In 1 hour (checked), In 2, 4 or 8 hours,
    Tomorrow 09:00 (the next calendar day, in the browser's time zone) or Until I resume (no end).
    The end is counted from the clock when the dialog is confirmed and sent as `until`
    ([engine-pause.md](engine-pause.md#a-pause-until-a-time)); when it passes, the page reads again
    and shows the engine running. "Resume" opens one that only asks to confirm. The page sends
    the pause shown when the dialog opened, as `expected` and `expectedUntil`: the engine's own
    pause, the one `engine.pause.set` compares with, not the mirrored one the banner may show. An
    account's pause dialog does the same. A landed change toasts "Engine paused." or "Engine resumed.", with no
    Undo: the dialog is the guard.
  - **Lead ceiling**: a stepper from Off (0) to 99, saved at each step like a lead limit, with a
    toast "Lead ceiling set to N." and Undo, which focuses the stepper again. On a phone the
    stepper sits under its help text, so the text uses the row's full width.
- **Load hold**, after the engine (and Pushes, below, for an administrator): one read-only row with the five limits at which the engine holds new
  runs ([Set the load limits](engine-queue.md#set-the-load-limits)): "Hold every new run: CPU above
  40% · CI above 4", "Only the focus project: CPU above 20% · CI above 2" and "Finishing runs
  during a hold: 2 at once" (a limit of 0 reads "off", a cap of 0 "none"), and a quiet "Change…"
  button (named "Change load limits"). It opens a dialog with five whole-number fields in three
  fieldsets: CPU pressure from 0 to 100, CI workflows waiting and finishing runs from 0 to 99 (the
  domain's `MAX_PRESSURE_PERCENT` and `MAX_LOAD_COUNT`). A field that is no whole number in its
  range (`40.5`, `1e2`, `-1`, empty, `101`) is refused on Save before any request, with focus on
  the first bad one. A focus-only limit at or above its first limit (neither off) gets a muted hint
  that it never acts, and still saves. Enter saves, Escape cancels. Save sends one
  `engine.load_limits.set` with the five limits as `value` and the limits the page read as
  `expected`; limits equal to the read send nothing and close the dialog. A landed save toasts
  "Load limits set." listing what changed ("CPU: 40% → 60%.") with Undo, which focuses "Change…"
  and sends the two swapped. A refusal keeps the dialog open with why above its
  buttons: after a 409 its fields show the limits now (`details.current`), otherwise the typed ones
  stay. Offline the dialog's Save sends nothing and says so. An older server's read carries no load
  limits, and the page then shows no load hold.
- **Pushes**, between the engine and the load hold, for an administrator only (an operator's page has no such group and
  never reads it): whether the engine's pushes are on, as the dispatcher last recorded it
  ([Push state and test pushes](engine-pushes.md#push-state-and-test-pushes)). "The engine has not
  checked pushes yet." before its first poll; "Pushes are off: <reason>" with the two settings to
  set in `infra/envs/.env`; or "Pushes go to <host>/<topic>", with "This is a test topic, not the
  live one." when `ENGINE_PUSHES_LIVE` is not `true`. The token never reaches the page. While pushes
  are on, a quiet "Send a test push" sends `engine.push.test`; a line under it says what came of the
  latest one: "Waiting for the engine to send it…" until the dispatcher's next poll, "Sent" with its
  time, "Not sent: <why>", or "The engine took it but recorded no outcome.". A second press while
  one waits answers the same request, so one push goes out. A refusal shows why under
  the button. Offline or over a saved copy the button is disabled like the page's other controls.
- **Group limits**: the chosen group's row, when it owns an account (a group with none runs
  nothing, so it is not listed), with today's spend against its limit ("$12.50 of $50 spent today")
  and an edit button that opens a field of whole dollars, 0 or more (`engine.group.limit`, [A
  group's daily limit](engine-budget.md#a-groups-daily-limit)). Enter saves, Escape cancels, and
  anything that is no whole number of dollars (`150.5`, `1e3`, `-1`) is refused in the field
  before any request (`BudgetField` in `libs/ui/budget-field.tsx`). This limit is the only dollar
  limit: there is no engine-wide budget. A group at its limit, or with none set (0), gets a danger
  line saying its projects start nothing until tomorrow, or until a limit is set; other groups go
  on. From 80% of its limit until it reaches it, a group gets a muted line, "Close to its limit: $X
  left today.", for display only: it never holds a run. A saved limit toasts with today's spend and
  Undo, which focuses its edit button.
- **Lead limits**: one row per project, in the API's order, with its runs going, "View project" and
  a stepper from Off (0) to 10. A step saves at once and toasts "<project>: lead limit set to N."
  with Undo, which focuses the stepper again. Each row also has a "Live" switch (named
  "Live: <project>"). Turning it on asks "Set <project> live?" and lets Issuemill start runs and
  merge pull requests as the settings allow. Turning it off asks "Turn off Live for <project>?"
  and stops new runs and merges. Existing runs can finish. Cancel leaves the switch unchanged.
  After a change, the toast says "<project> is live." or "Live is off for <project>."
- **Accounts**: one row per account with a sign-in, a project or a pause. A signed-in account's
  row first names its agent: "Agent: Codex" (Claude Code, Codex or Antigravity). Each row has a
  "Pause…" button (or "Resume" while paused) that opens the same pause dialog with an extra
  "Weekly reset (<when>)" resume choice whenever the account has a future weekly reset; while
  paused, the row shows "Paused: <reason>" or "Paused until <when>: <reason>" in place of any
  automatic hold. Then come its
  session and weekly usage and when it was read, its projects, and a danger line when it has no
  sign-in, which holds its projects. The usage is information: no percentage holds anything, and
  99% reads as calmly as 10%. An account with no current reading (none, 15 minutes old or more, or
  dated ahead) says "No recent run reported its usage." with no warning, unless it has no
  sign-in: then only the danger line shows. Under the usage, a muted line gives its weekly pace
  from the stored reading of any age, as the ranking reads it ([The ranking](engine-queue.md#the-ranking)):
  "Behind pace: 62% of the week left · resets in 30 hours" (hours up to two days, then days; the
  time is a button whose tooltip gives the exact reset on hover, keyboard focus or a tap),
  "On pace · week resets in 3 days", or,
  once the reset has passed, "Week reset 3 hours ago · no run has read it since"; no line while the
  reset is unknown or more than a week ahead. An account its agent refused at its usage limit shows
  a warning line "Refused at its usage limit. Its projects wait until <time>."; one held after two
  failed lead runs in a row shows "Two lead runs failed in a row. Its projects wait until <time>."
  ([engine-pause.md](engine-pause.md#a-failing-account-is-held)). Its
  projects wrap between names, and inside a name only when it is wider than the row
  ([Accounts](engine-queue.md#accounts), [Set the account](engine-projects.md#set-the-account)).
  Each row says "Group: <name>"; an account of no group says "No group: it is offered to no project
  until you assign it.", and an administrator gets an "Assign to group" menu of their groups, which
  saves at once ([Groups](engine-projects.md#groups)). Under its usage, two muted lines give its
  runs, merged PRs and spend: "Today: 3 runs · 1 merged PR · $4.20 of the group's $50" (the
  group's daily limit only when the page has it) and "7 days: 12 runs · 5 merged PRs · $31.00", zeros
  included. The group is hidden when there is no account.
- **Who changed it last**: under the pause, the ceiling and the load limits, a small muted line
  "Changed by <name>, <when>"; in a project's row "Lead limit changed by …" and, right under its
  switch, "Live changed by …". The name is the person's first and last name, else their sign-in
  address; "the engine" when nobody made it (a script's change, for example), and "a deleted
  account" when the account is gone. When is relative ("3 days ago"), the exact time on
  hover. A setting never changed in this instance has no line.
- **All groups**, before the last row: a row "Runs, spend and holds of every group" with the
  link "View all groups" to [All groups](all-groups-page.md), every group at once.
- **Priorities**, last: a row "Which project gets the next free run" with the link "Edit
  priorities" to [Priorities](priorities-page.md).
- A change made elsewhere since the page read it (a 409) shows the value now and the API's words:
  in a group limit's field, which stays open, or under the pause, the ceiling or that project's row.
  The value comes from the 409's own answer (`details.current`), with no second request. The pause
  is the exception: its 409 names only the reason, so the page reads the settings again and shows
  the new reason and end together. Any other refusal (403 `ENGINE_ADMIN_ONLY` for an operator,
  400) shows the API's words under its row. A server fault or timeout on any setting of this page
  shows "The server couldn't save this change. Try again in a minute." instead.
- Offline each group's limit is plain text, the pause button, "Change…", every stepper and every switch are disabled,
  and the page says why once, under its title.
- The page shows nothing for 300 ms, then skeletons; a failed read gives its group its own error
  with "Try again", and the other groups still show. The Engine and Load hold groups come from the
  projects read, so they wait for and fail with that read, as the lead limits do. A refusal (401,
  403 or 404) says "The server refused to show these limits." instead of to check the connection.
  When the server cannot be reached and the device has a copy (the Pushes group has its own), the
  page shows it and warns, online too, that it is one, with its time, and its date when that was not today ("Not live: showing this page
  as of 14:00. …"), and disables every setting control until the server answers, each pointing at
  that notice. With no project, it offers Add project.

`j` and `k` move focus through the pause button, the ceiling's stepper, "Send a test push", the
load hold's "Change…",
each group limit's edit button
and each lead limit's stepper, and back, stopping at the ends; they do nothing while a limit's
field is open or single-key shortcuts are off. The live switches are reached by Tab.

## How it reads

It shares the Projects page's list (`GET /api/engine/projects`, for each lead limit,
live switch and its runs going, the engine's own pause, its end (`pauseUntil`) and lead ceiling, and `loadLimits`, the
limits from `readLoadLimits` in `libs/server/engine-settings/load-limits.ts`), with each group's
daily limit and its spend today. The page refreshes on each engine change notification.
For an administrator the page also reads `GET /api/engine/pushes`, on the same hints.

The projects read also carries `changes`: the newest `audit_events` row of each setting, the one
its setter writes in the same transaction (`changes.loadLimits` from `engine.load_limits_set`), per project for the lead limits and live switches, in
one query (`readSettingChanges`, `libs/server/engine-overview/setting-changes.ts`). The lead limit and live changes come only for
the projects of every group the person is in, plus those of no group for an administrator; the
pause, ceiling and load limits changes come for all. A row with
neither actor nor request, such as a script's change, shows as the engine's; one whose actor was deleted keeps its request and
reads as a deleted account. Of two rows at the same instant the higher id wins.
`tests/integration/engine-setting-changes.integration.test.ts` covers it against a real Postgres.
An older server sends no `changes`, and the page then shows no line. Each save is one request; the page's savers are made when it opens and dropped when it
closes, so a save still on its way never reports on the next page.

Each account carries `stats`, its numbers, for every account at once: runs and spend from one query
over both engines' runs, merged PRs from a second (`readAccountRuns`, `readAccountMerged` and
`accountStats`, `libs/server/engine-overview/account-stats.ts`, called by `readAccountUsage`). A new
engine's run counts for the account it signed in as. An old engine's run, whose table names no
account, counts for its project's account now, and for none when that project has none. Runs and
spend count by when the run started: "today" is the engine day (`engine_local_day`, as the group
spend counts it), "7 days" the 7 × 24 hours before the read. Spend is a run's cost or, for a new
engine's run without one, its estimate, as the group spend reads it.

A merged PR is one a new engine's run of the account names, in `result.prs` or `result.merge`
(`v_run_prs`), that `engine_pr_stats` stores as MERGED ([PR stats](engine-import.md#pr-stats) reads
it from GitHub). The run's status and end time do not matter, so a parked run's PR the engine merged
later counts. It counts by when it merged, once per account and period. A PR is its merge commit and
number, so one named under a repository's old and new name counts once, and two PRs merged in one
commit count twice; without a stored merge commit it is its repository, in any letter case, and
number. An old engine's run adds no merged PRs. Only the accounts the selected group sees are listed, so another group's runs never reach these numbers: the integration
test "a run of another group's account never counts in this group's numbers"
(`tests/integration/engine-account-groups.integration.test.ts`) covers it. An older server sends
no `stats`, and the row then shows no numbers lines.

## Next

- [Spend](spend-page.md): today's spend against the sum of the group limits, and a month's costs.
- [Add a project](engine-projects.md): register a repository, which starts at lead limit 0.
