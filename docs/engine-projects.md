# Add a project, set its lead limit and account, set it live, stop it, review it

"Add project" registers a GitHub repository as a project in this instance. A
new project starts in shadow mode. Turn on Automation to allow new runs and automatic merges.
The lead limit caps regular lead runs at once in a project. Zero means Unlimited.
Shared limits still apply. Set it
on the project's page or on [Projects](projects-page.md), which send a command ([Set the lead
limit](#set-the-lead-limit)).

**You need:** an account with the administrator role, its second factor, and a checkout of
the repository in the host's code folder that the [engine mirror](engine-mirror.md#checkouts)
has seen.

## Where it is

| Where                                  | What                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------- |
| SPA, `/projects/new`                   | The page: the repository name and the account its runs sign in as.  |
| [Projects](projects-page.md)           | "Add project", its primary action; `c` opens it too.                       |
| Command palette                        | "Add project", also found by `register`, `new project` and `repo`.         |
| `GET /api/engine/projects/:name/check` | The page's check as you type: `{ name, state }`.                           |
| The command `engine.project.add`       | The add, with `{ "name": "shop", "account": "personal" }`: `{ name, repo, account }`. |

The command goes over the socket or `POST /api/call/engine.project.add`, with an idempotency key:
a retry with the same key adds once and answers the first answer again. Anyone below operator gets
404 from the check, and the page sends them home. The check and the add need the administrator
role with the second factor: anyone else signed in gets 403 `ENGINE_ADMIN_ONLY`, before the name
or the payload is read, and nothing is written. Project names are one namespace for every group, so
a name another group's project holds answers `exists` and `PROJECT_EXISTS` as any other
taken name does: an administrator learns that it is taken, never its group or anything else about
it ([Groups](#groups)). The add takes the
same-origin check every signed-in write takes: a request from another site, or without the
session cookie, is refused and writes nothing.

## What it checks

Enter the repository name alone, even when its folder has a different name. By default the
repository belongs to `ENGINE_OWNER` and its checkout has the same name. To override either,
set `ENGINE_CHECKOUTS` identically for the host engine and the API before scanning and adding
projects. For example, `team/ShopApp=shop-app,org/Books=Books` registers `ShopApp` and `Books`
from the folders `shop-app` and `Books` under `ENGINE_CODE_ROOT`. Only `ENGINE_OWNER` remains
trusted to author issues, pull requests and comments.

Repository and folder names take up to 100 letters, digits, dots, dashes and underscores, never
starting with a dot or dash. A mapping cannot reuse another mapping's name or folder, even with
different case. The names `other`, `workspace` and `worktrees` are reserved. Keep mappings in place
while projects are registered. Changing the setting does not rewrite project registrations.

The answers, in order:

| Answer                                   | Code                  | When                                               |
| ---------------------------------------- | --------------------- | -------------------------------------------------- |
| 400                                      | `PROJECT_NAME_INVALID` | The payload is not exactly `{ name, account }` with such a name. |
| 400                                      | `ACCOUNT_INVALID`      | The name is fine, but `account` is missing or no account name. |
| 400                                      | `ACCOUNT_NOT_SIGNED_IN` | The host has no sign-in for `account` ([Set the account](#set-the-account)). |
| 409                                      | `PROJECT_EXISTS`       | The old engine's registry or this one has it.      |
| 400                                      | `PROJECT_NO_CHECKOUT`  | The mirror's last pass saw no checkout of it.      |
| 200                                      |                        | Added.                                             |

The page says an invalid name at once, as it is typed, and a name that is a project already once
typing pauses. It says a missing checkout only on submit. When the add's answer doesn't arrive, the
page asks the check: it says the name is a project now, or that it may have been added. A person who
has left the page is not moved, and reads a failed add in a toast.

## What it writes

One transaction writes the row in `projects_added` (`name`, `repo` as `<owner>/<name>`, who added
it and when), its row in `project_accounts`, an `audit_events` row of kind `project.added` with the
name and the repository in
`details`, and an engine change notification, so open dashboards read their data again
([engine-mirror.md](engine-mirror.md#change-notifications)). Two adds of the same name take one
lock, and the second answers 409.

The registry lives in `projects_added`. The migration imports earlier registrations and lead
limits once, keeping existing entries: for a name already registered here, the local repository
and position stay, and the old engine's are dropped. Projects without a lead limit start at 0. Now,
Projects and
the [waiting list](engine-waiting.md) all read the same registry.

A demo server has no checkouts, so it refuses every name there ([demo.md](demo.md)).

## Set the lead limit

Runs that unblock issues can exceed the project cap. So can merge follow-ups when a watch
passes or the queue marks the issue `merge_after`. They still need room under the shared ceiling.

Zero removes the project cap. A registered project without a limit row also has no cap. Automation,
project stops, account and group holds, the engine ceiling and machine limits still apply.
On upgrade, projects previously held by a zero or missing limit switch to shadow mode. Review
those projects before turning Automation back on. A shadow-only pass keeps the old mirror’s rules.

The command `engine.project.lead-limit` with `{ "name": "shop", "value": 3, "expected": 1 }`
sets a project's lead limit: `value` is the new limit, `expected` the limit the page showed. It
goes like the add, with an idempotency key, and only an administrator with the second factor may
send it (anyone else signed in: 403 `ENGINE_ADMIN_ONLY`), behind the same-origin check. The answers,
in order:

| Answer | Code                 | When                                                                                |
| ------ | -------------------- | ----------------------------------------------------------------------------------- |
| 400    | `LEAD_LIMIT_INVALID` | The payload is not an object.                                                       |
| 404    |                      | `name` is no project name, or no project with a page has it: "Project not found".   |
| 400    | `LEAD_LIMIT_INVALID` | Besides `name`, the payload is not exactly `{ value, expected }` with `value` a whole number from 0 to 10 and `expected` a whole number from 0. |
| 409    | `LEAD_LIMIT_CHANGED` | The limit now is neither `expected` nor `value`; `details.current` holds it, and the message says it. |
| 200    |                      | `{ name, leadLimit, previous, running }`: the limit now, the one before, and the project's runs going now. |

A body over the call route's 64 KiB cap is refused before any of this, with 413. A `value` equal to
the limit now answers 200 with `previous` equal to `leadLimit` and writes nothing, whatever
`expected` says, so a retry under a new key of a change that landed already answers 200 again and
logs once; a retry under the same key answers the first answer again. Undo is the same command, a
new key, with the two numbers swapped. A new positive
limit below `running` stops nothing. Existing runs finish, and new runs wait until fewer run
than the limit. The highest selectable cap, 10, is the old engine's `AGENT_RUN_MAX_PROJECT_LEADS`
(`MAX_PROJECT_LEADS` in `libs/domain/engine`).

A change writes, in one transaction, the row in `project_lead_limits` (the project, the limit, who
set it and when), an `audit_events` row of kind `project.lead_limit_set` with
`{ project, old, new }` in `details` and the actor and request id, and an engine change
notification. Two sets of one project take one lock per project, so the second reads the first's
limit and answers 409, or 200 unchanged when it asked for the same limit.

Every page reads the limit through `v_lead_limits`, which exposes `project_lead_limits`.
While any project is live, the dispatcher and the tick use the same view.

## Set the account

Each project has one account of its own, and its group's other accounts share its new runs
([group pools](engine-providers.md#group-pools)). An account is a profile name such as `personal`,
`neatsoft` or a client's, lowercase letters, digits and dashes, up to 40. A Claude Code account's
sign-in is the token file `~/.config/claude-<name>/token` on the engine's host, which `claude-as
<name> --setup` writes (dotfiles `docs/claude-accounts.md`), or instead an Anthropic API key in
`~/.config/claude-<name>/api-key` ([engine-runs.md](engine-runs.md#accounts)). Only the name is
stored, in `project_accounts`, with the project's group ([Groups](#groups)); a project without a row
belongs to no group and runs nothing, never on another account. How a run uses the token:
[engine-runs.md](engine-runs.md#accounts).

The accounts on offer are the ones of the project's group whose sign-in the dispatcher last
found, in `engine_accounts`; it looks on every poll and replaces the set when it changes.
The project's page names the group and shows the account as chips, one per account on offer, each
with its agent after its name ("work · Codex"; Add project adds the group: "work · Codex ·
Personal"), so a move to another account never changes the agent unseen. It applies a pick at once
with a toast and
Undo; the chips stay focusable while it saves, and a pick made then is ignored. Once the save lands
or is refused, focus on a chip moves to the checked one, so the next Space keeps the account the
page shows. Add project asks for
one, picks it for you only when the host has one, and says so with Try again when the accounts could
not be read; once they arrive after Try again, focus goes to the checked chip or the first one. Its
refusal for the account goes as soon as a chip is picked. Projects shows each
project's account. If the host lacks a sign-in, Projects tells admins to sign in on the host
or switch accounts on the project page. Readers see a prompt to ask an admin to switch accounts.
The project page also warns about that
account, though the group's other accounts may still run the project. Limits shows each account's
usage, and its runs, merged PRs and spend today and in 7 days ([limits-page.md](limits-page.md)).

The command `engine.project.account` with `{ "name": "shop", "value": "neatsoft", "expected":
"personal" }` sets it, with an idempotency key, the administrator role and the second factor,
like the lead limit. The answers, in order:

| Answer | Code                    | When                                                                     |
| ------ | ----------------------- | ------------------------------------------------------------------------ |
| 400    | `ACCOUNT_INVALID`       | The payload is not an object.                                            |
| 404    |                         | `name` is no project name, no project with a page has it, or its group is not one of the writer's. |
| 400    | `ACCOUNT_INVALID`       | Besides `name`, the payload is not exactly `{ value, expected }` with `value` an account name. |
| 400    | `PROJECT_NO_GROUP`      | The project has no account, so no group, or its group is deleted: move it with `engine.project.group`. |
| 200    |                         | `value` is the account now: `previous` equals `account`, nothing written. |
| 409    | `ACCOUNT_CHANGED`       | The account now is not `expected`; `details.current` holds it.           |
| 400    | `ACCOUNT_NOT_SIGNED_IN` | The host has no sign-in for `value`.                                     |
| 400    | `ACCOUNT_OTHER_GROUP`   | `value` is not an account of the project's group.                        |
| 200    |                         | `{ name, account, previous }`.                                           |

A change writes the `project_accounts` row, an `audit_events` row of kind `project.account_set`
with `{ project, old, new }`, and an engine change notification, in one transaction. A project
whose `project_accounts` row is removed while the command runs answers 404 and writes none of
them. Runs going
now keep the account they started on (`runs.account`); the next one signs in as the new one.

## Groups

A group owns its accounts and its projects, so a client's work runs only on that client's
accounts (spy4x/ringmaster#375). An account belongs to at most one group, in
`account_groups`; the dispatcher never writes there, so an account it finds with no row belongs to
no group, is offered to no project, and shows "No group" on Limits with an "Assign to group" menu.
There is no default group. A project belongs to a group: its `project_accounts` row
holds the group and may name an account of it. The database ties that pair to `account_groups`,
so no write can put a project on another group's account, and runs take the group's accounts
whether or not one is named. So an account of a live group cannot change
group from the app while a project runs on it. The supervisor places a run only on an account of the
project's group ([engine-runs.md](engine-runs.md#accounts)). A project with no row, and one whose
group has no account that can take a run, runs nothing, and its page says why; the other projects
keep running. When a group is deleted, runs in progress finish. Each project's new runs, merges and
queued releases wait until the group is restored or an administrator moves the project to an active
group. A release whose tag was already pushed continues. The project counts as one of no group, so
only an administrator sees it, and its page names the deleted group and offers to move it to a live
one. Its account cannot change until it moves (`PROJECT_NO_GROUP`); restoring the group runs it
again as it was. An account of a deleted group shows "No group" on Limits too, and when an
administrator assigns it to a live group there, every project on it moves with it. A group's hard
delete takes its accounts and its projects' rows with it, so those projects then run nothing.

A person sees and changes only the accounts and projects of their own groups (`group_members`);
an administrator also sees those of no group. A blocked or deleted person sees no group's, though
their memberships stay (`readGroupScope`). To anyone else a project of another group does not
exist: reads leave it out (Now included, and the admin app's overview too: [Who sees
what](engine-overview.md#who-sees-what); Spend
too, its figures included: [Who sees what](spend-page.md#who-sees-what); the stored daily digests
only to who sees every live group and the projects of no group, [Who may read
them](digest-pages.md#who-may-read-them); the push status holds no project or group and is the
administrator's alone, [Push state](engine-pushes.md#push-state-and-test-pushes); the MCP server's
tools, by the token's own group, or for an approved app all its person's groups, [Who gets
in](mcp.md#who-gets-in)), and a
write answers 404 as for a missing name. Only its name stays visible, as taken, to an administrator
adding a project of that name ([What it checks](#what-it-checks)). A run belongs to its project's
group, or, for a project of
no group, to its account's (an old engine's run, which names no account, then to none). Runs and
its project menu leave out another group's runs, and a run's page of one answers 404
`not_found` with "No such run", its previous and next skipping them ([runs-page.md](runs-page.md),
[engine-run-page.md](engine-run-page.md)), in the main app and on the admin app's run page alike; a
stop, a message or a chat about a run of another group answers 404
`RUN_NOT_FOUND` (a follow-up in its chat `CHAT_NOT_FOUND`) and writes nothing
([From the API](engine-runs.md#from-the-api)). The chats list and a chat's page leave out a chat
about a run of another group (404 `CHAT_NOT_FOUND` by id), and show a chat about no run only to
the person who started it ([Chat questions](engine-runs.md#chat-questions)). The run that answered
a chat, and the digest's summary run, open for fewer people than their group ([Who may open a
run](engine-run-page.md#who-may-open-a-run)). A "Needs you" row and its answer belong to the
row's project's group; an answer to a row of another group answers 409 `ASK_NOT_WAITING` and an
Undo of such an answer 404 `ANSWER_NOT_FOUND`, whether the row is answered or the answer undone,
and neither writes anything ([engine-asks.md](engine-asks.md)). Limits and Projects
show one group at a time: the one chosen in the rail's group picker (`selectionStore`, which the
SPA reads with `GET /api/engine/projects?group=<id>`), plus those of no group for an
administrator. A group the person is not a member of answers 404 `GROUP_NOT_FOUND`. The groups a
project or an account may move to stay every group the person is in. The same read's planning
orders, with the issues in them, and its last changes of a lead limit or Automation switch cover
only the projects of every group the person is in, whichever is chosen, plus those of no group for
an administrator ([priorities-page.md](priorities-page.md), [limits-page.md](limits-page.md)).
`libs/server/engine-settings/groups.ts` is the one place that reads a project's, an account's or a
run's group and the groups a person sees.

Each account's membership stores a whole weight from 0 to 10. Existing and new memberships
start at 1. Moving the account to another group resets it to 1. Assigning the same group again
keeps the weight. Only a live administrator who belongs to the group can change it. A change
writes an `account.weight_set` audit event with `{ account, group, old, new }` and sends one
engine change notification. The weights share the group's
new runs over its accounts ([group pools](engine-providers.md#group-pools)).

Two commands move them, each with an idempotency key, the administrator role and the second
factor, like the lead limit. Limits uses the first to assign an account of no group, or of a
deleted one, then focuses
the account's new "Group: X" line. The project page uses the second to put a project of no group,
or of a deleted group, on an account: the chips only pick, and "Put in <group>" applies the pick,
so an arrow key moves
nothing on its own; focus then goes to the checked chip. Once the project has a group, a chip
applies at once, as before. Moving an assigned account or project to another group has no screen:
send the command. On the host, `engine:settings group move-account` moves an account together with
every project on it ([Groups](homelab-engine-jobs.md#groups)).

`engine.account.group` with `{ "account": "client", "group": "<id>", "expected": null }` assigns
an account to a group, or moves it. `expected` is its group now, `null` for none. It writes the
`account_groups` row, an `audit_events` row of kind `account.group_set` with `{ account, old, new }`
and an engine change notification, in one transaction, and answers `{ account, group, previous }`.
An account of a deleted group takes `"expected": null` from an administrator, and every project on
it moves in the same transaction, keeping its account, each with its own `project.group_set` audit
row as below. `old` and `previous` keep the deleted group's id.

`engine.project.group` with `{ "name": "shop", "group": "<id>", "account": "client",
"expected": "<id>" }` moves a project to a group, on one of that group's accounts. It writes the
`project_accounts` row, an `audit_events` row of kind `project.group_set` with `{ project, old,
new, oldAccount, newAccount }` and a change notification, and answers `{ name, group, account,
previous, previousAccount }`. A project of a deleted group takes `"expected": null`, while `old`
and `previous` keep the deleted group's id, so its history shows where it came from.

| Answer | Code                    | When                                                                       |
| ------ | ----------------------- | -------------------------------------------------------------------------- |
| 400    | `GROUP_INVALID`         | The payload is not exactly the shape above, or the group is no UUID.       |
| 404    |                         | `engine.project.group` only: no project with a page has `name`, or its group is not one of the writer's. |
| 404    | `GROUP_NOT_FOUND`       | The group is not live or not one of the writer's; for an account, also when the host does not know it or its group now is not the writer's. |
| 200    |                         | It is there already: nothing written.                                      |
| 409    | `GROUP_CHANGED`         | Its group now is not `expected`; `details.current` holds it, `null` for none or a deleted one. |
| 409    | `ACCOUNT_IN_USE`        | `engine.account.group` only: a project runs on the account, whose group is live. Move that project first. |
| 400    | `ACCOUNT_OTHER_GROUP`   | `engine.project.group` only: `account` is not one of the group's.          |
| 400    | `ACCOUNT_NOT_SIGNED_IN` | `engine.project.group` only: the host has no sign-in for `account`.        |

Add project offers only the accounts of the writer's groups, and the new project joins its
account's group; an account of no group answers `ACCOUNT_NO_GROUP` (400).

### The migration

`t_2026_11_27_221054_group_accounts.sql` gave every existing account and project the owner's group:
the oldest live group of the oldest live administrator, made as "Personal" with them as its owner
when they owned none. Every account in `engine_accounts` or `project_accounts` went to that group.
Every project kept the account it had; a registered project with no row (in `engine_projects`,
`projects_added` or `v_lead_limits`) got `personal`, the account it already ran on, so no running
project changed account. A database with no engine data gets nothing; one with engine data and no
administrator stops the migration with an error.

## Set a project live

When several names share a verified GitHub repository ID, only the live name accepts settings.
Turning automation off keeps that name in control until the audit event expires (365 days by
default). If all names are in shadow and no switch record remains, writes are refused. If several
names are live, you can still turn one off. Other writes to ambiguous or stale names return 404
without redirecting to another project. The CLI applies the same checks.

Each project's "Automation" switch on [Projects](projects-page.md#what-it-shows) sends this command
after confirmation. A project in shadow mode only has its decisions recorded; a live project gets
real runs, and while any project is live the whole pass reads the new engine's own settings
([queue-inputs.md](queue-inputs.md#what-it-reads)). The command `engine.project.live` with
`{ "name": "dotfiles", "live": true }` sets a project live; `"live": false` sets it back to shadow
mode, which is the undo. It has no `expected`: either state is safe to ask for twice. It goes like
the lead limit: an idempotency key, the administrator role with the second factor (anyone else
signed in: 403 `ENGINE_ADMIN_ONLY` before the payload is read; an administrator whose second factor
is pending: 401), and the same-origin check. The answers, in order:

| Answer | Code                   | When                                                                              |
| ------ | ---------------------- | --------------------------------------------------------------------------------- |
| 400    | `PROJECT_LIVE_INVALID` | The payload is not an object.                                                     |
| 404    |                        | `name` is no project name, or no project with a page has it: "Project not found". |
| 400    | `PROJECT_LIVE_INVALID` | Besides `name`, the payload is not exactly `{ live }` with `live` true or false.  |
| 200    |                        | `{ name, live, previous }`: the state now and the one before.                     |

A project already in the asked state answers 200 with `previous` equal to `live` and writes
nothing. A change writes, in one transaction, the project's `queue_projects` row (`shadow` is the
opposite of `live`), an `audit_events` row of kind `project.live_set` with `{ project, old, new }`
in `details`, and an engine change notification. Setting the last live project back to shadow mode
returns every pass to the old engine's settings at the next tick; runs already going finish.

## Set a project's checks

To leave all merges to a person while keeping work and review running, use
`deno task engine:settings set manual-only on --project <name>`. Read
`deno task engine:settings` and look for `checks.manualOnly` on the project. It appears only
when enabled. Use `off` to resume the existing merge settings. Other edits preserve this choice.

To restart a failed push build on the default branch once on a known passing fault before filing a
fix issue, use `deno task engine:settings set restart-main on --project <name>`. It is off by
default and appears as `checks.restartMain` in `deno task engine:settings` only when enabled. Use
`off` to disable it. Other edits preserve this choice.

To have leads reserve files they plan to change and see overlapping reservations from other running
leads, use `deno task engine:settings set reserve-files on --project <name>`. It is off by default
and appears as `checks.reserveFiles` in `deno task engine:settings` only when enabled. Use `off` to
disable it. Other edits preserve this choice.

Some repositories have a check that stays red until a named person approves the pull request. Name
it with `deno task engine:settings set approval-checks <names> --project <name>`, comma-separated,
so the engine [waits for the approval](queue-red.md#an-approval-check) instead of repairing a
pipeline that is not broken. It appears as `checks.approvals` in `deno task engine:settings` only
when set. Use `off` to clear the list. Other edits preserve it.

To set a deno task name for local trunk-based landings, use
`deno task engine:settings set trunk-check <task> --project <name>`. It is off by default and
appears as `checks.trunkCheck` in `deno task engine:settings` only when set. Use `off` to clear it.
Other edits preserve it.

Merge on green merges a PR only when its head's checks pass the project's rule
([queue-checks.md](queue-checks.md#required-checks)): the checks that must be green by name, and
whether a head with no checks at all may merge because the project has no CI. It also holds the
project's merge switch, `merging`: whether merge on green merges at all, off on a new project
([queue-merge.md](queue-merge.md#merge-on-green)). No page sets it yet; the settings CLI
(`checks`, `merge-without-ci`, `merge-on-green`, [homelab-engine-jobs.md](homelab-engine-jobs.md))
and the command `engine.project.checks` do, with
`{ "name": "dotfiles", "required": ["ci/woodpecker/pr/ci"], "withoutCi": false, "merging": true }`.
The list replaces the one there; an empty list lists nothing. A payload without `merging` keeps
the switch as it is. It has no `expected`, as `live` has none:
setting the same rule twice is safe. Access, the idempotency key and the same-origin check are as
for the Automation switch. The answers, in order:

| Answer | Code                     | When                                                                                       |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------ |
| 400    | `PROJECT_CHECKS_INVALID` | The payload is not an object.                                                              |
| 404    |                          | `name` is no project name, or no project with a page has it: "Project not found".          |
| 400    | `PROJECT_CHECKS_INVALID` | Besides `name`, the payload is not exactly `{ required, withoutCi }` with an optional `merging`: at most 20 names of 1 to 200 characters, trimmed, with no control character, and `withoutCi` and `merging` true or false. |
| 200    |                          | `{ name, required, withoutCi, merging, previous }`: the rule now and the one before.       |

A name listed twice is kept once. The same rule again answers 200 with `previous` equal to it and
writes nothing. A change writes, in one transaction, the project's `queue_projects` row (a new row
stays in shadow mode), an `audit_events` row of kind `project.checks_set` with
`{ project, old, new }` in `details`, and an engine change notification.

## Stop a project

A stop keeps one project from starting anything while the rest of the engine runs on, for example
while its CI is broken. The command `engine.project.stop` with
`{ "name": "shop", "value": "broken CI", "expected": null }` stops a project: `value` is the
reason, `expected` the reason the page showed, `null` when it showed none. `"value": null` clears
the stop. It goes like the lead limit: an idempotency key, the administrator role with the second
factor (anyone else signed in: 403 `ENGINE_ADMIN_ONLY` before the payload is read; an administrator
whose second factor is pending: 401), and the same-origin check. The answers, in order:

| Answer | Code                   | When                                                                              |
| ------ | ---------------------- | --------------------------------------------------------------------------------- |
| 400    | `PROJECT_STOP_INVALID` | The payload is not an object.                                                     |
| 404    |                        | `name` is no project name: "Project not found".                                   |
| 400    | `PROJECT_STOP_INVALID` | Besides `name`, the payload is not exactly `{ value, expected }` with `value` a reason of 1 to 300 characters after trimming (no NUL, no broken surrogate pair, as the [pause](engine-pause.md) takes) or `null`, and `expected` a string or `null`. |
| 404    |                        | No project with a page has the name: "Project not found".                         |
| 409    | `PROJECT_STOP_CHANGED` | The reason now is not `expected`; `details.current` holds it (`null` for none), and the message says it. |
| 200    |                        | `{ name, reason, previous }`: the reason now and the one before, `null` for none. |

The `expected` check comes first, so a `value` equal to the reason now answers 200 unchanged only
when `expected` matches too; then it writes nothing. Undo is the same command, a new key, with
`value` and `expected` swapped. A change writes, in one transaction under a lock per project, the
project's `project_stops` row (the reason, who set it and when; clearing deletes it), an
`audit_events` row of kind `project.stop_set` with `{ project, old, new }` in `details`, and an
engine change notification.

The tick reads the stops only on a pass with a live project, as it reads every own setting
([queue-inputs.md](queue-inputs.md#what-it-reads)); the old engine has no such stop, so with no
project live a stop does nothing. A stopped project's queue items are skipped with
`its project is stopped: <reason>`, its parked runs stay parked, it plans nothing, and merge on
green holds its PRs without reading them, with one line per pass
([queue-merge.md](queue-merge.md#merge-on-green)). A project whose group is deleted is held the
same way, without a `project_stops` row ([Groups](#groups)). Every other project in the
same pass starts and merges as before. A stop never ends runs already going. No page sets it yet,
so the command is sent over the socket or `POST /api/call/engine.project.stop`.

A recorded [release](queue-releases.md#the-releases-bump-pr) is held before its version PR opens,
before that PR merges and before its tag is pushed, while either the released repository's project
or the project of the issue it is for is stopped, or while the stop cannot be read. Each pass logs
`release of <repo> held: <why>`, with the version once one is saved, and nothing fails. The time
limits of a held release start anew after the stop is cleared. A tag already pushed is followed to
its end. A held release with no saved version is passed over, so another project's release of the
same repository can open; one with a saved version keeps its place, and the others wait behind it.
While the released repository's own project is stopped, every release of the repository is held.

## Turn on the daily review

With the daily review on, every morning one read-only run reads the product's signals and files at
most three improvement issues. [engine-review.md](engine-review.md) describes the job. The project
must have Seed's self-improving feature (the brief `infra/agents/self-improve.md` and either
`package.json` `scripts.signals` or `deno task signals`); the job refuses a project without the
brief, and fails when the signals command runs and exits non-zero.
From a shell on the host, turn it on with
`deno task engine:settings set review on --project seed`
([settings](homelab-engine-jobs.md#read-and-change-the-settings)).
After turning it on, run `deno task engine:review --check-briefs` to verify checkout and
`infra/agents/self-improve.md` availability before the next scheduled run. It checks brief
availability only ([engine-review.md](engine-review.md#enginereview)).

The "Daily review" section on the project's page shows whether the review is on, with one button:
"Turn on" when it is off, "Turn off" when it is on. Neither asks for confirmation, because both are
easy to undo. The button sends the command `engine.project.review` with
`{ "name": "shop", "on": true }`; `"on": false` turns the review off. It has no `expected`:
either state is safe to ask for twice. It goes like the lead limit: an idempotency key, the
administrator role with the second factor (anyone else signed in: 403 `ENGINE_ADMIN_ONLY` before
the payload is read; an administrator whose second factor is pending: 401), and the same-origin
check. The answers, in order:

| Answer | Code                     | When                                                                              |
| ------ | ------------------------ | --------------------------------------------------------------------------------- |
| 400    | `PROJECT_REVIEW_INVALID` | The payload is not an object.                                                     |
| 404    |                          | `name` is no project name, or no project with a page has it: "Project not found". |
| 400    | `PROJECT_REVIEW_INVALID` | Besides `name`, the payload is not exactly `{ on }` with `on` true or false.      |
| 200    |                          | `{ name, on, previous }`: the state now and the one before.                       |

A review already in the asked state answers 200 with `previous` equal to `on` and writes nothing.
Names sharing a verified repository ID share one switch. Only the sole live name, or the last
one paused when all are paused, can change it. Other names return 404. Turning on adds a
`project_reviews` row with who did it. Turning off deletes every enabled name for that repository.
One transaction locks the registrations, writes an `audit_events` row of kind `project.review_set`
with `{ project, old, new }` in `details` for each changed row and sends one engine change
notification.

## Set the lead ceiling

The lead ceiling is the most lead runs the engine starts at once across every project; the "Lead
ceiling" stepper on [Limits](limits-page.md#what-it-shows) sets it. The command
`engine.ceiling.set` with `{ "value": 2, "expected": 0 }` sets the engine's own ceiling: `value` is
the new ceiling, from 0 to 99, where 0 is no ceiling, as in the old engine's Limits form; `expected`
is the ceiling the page showed. Who may send it, the idempotency key and the same-origin check are
as for the lead limit. The answers, in order:

| Answer | Code              | When                                                                                         |
| ------ | ----------------- | -------------------------------------------------------------------------------------------- |
| 400    | `CEILING_INVALID` | The payload is not exactly `{ value, expected }` with `value` a whole number from 0 to 99 and `expected` a whole number from 0. |
| 409    | `CEILING_CHANGED` | The ceiling now is neither `expected` nor `value`; `details.current` holds it.               |
| 200    |                   | `{ ceiling, previous }`: the ceiling now and the one before, 0 for none.                     |

The ceiling comes from `engine_ceiling` and defaults to 0. Repeating the current value succeeds
regardless of `expected`, without another audit event or notification. Undo is the same command
with the two numbers
swapped. A change writes the `engine_ceiling` row (the ceiling, who set it and when), an
`audit_events` row of kind `engine.ceiling_set` with `{ old, new }` in `details`, and an engine
change notification. Two sets at once take one lock, so the second answers 409, or 200 unchanged.

While any project is live, the tick and the dispatcher stop starting runs once the lead runs going
reach this ceiling. A ceiling of 0 leaves each project's own limit in force. Limits shows and sets
the ceiling. Outside that page the command is sent over the socket or `POST
/api/call/engine.ceiling.set`.

## Next

- [Now](engine-overview.md): where the new project shows.
- [Mirror the old engine's data](engine-mirror.md#checkouts): how the checkouts are recorded.
