# Add a project, set its lead limit and account, set it live, stop it

"Add project" registers one of the owner's GitHub repositories as a project in this instance. A
new project starts with lead limit 0, so the lead plans and starts nothing there until its limit
is raised. The lead limit is the most lead runs the lead starts at once in a project; it is set
on the project's page or on [Limits](limits-page.md), which send a command ([Set the lead limit](#set-the-lead-limit)).

**You need:** an account with the administrator role, its second factor, and a checkout of
the repository in the homelab's code folder that the [engine mirror](engine-mirror.md#checkouts)
has seen.

## Where it is

| Where                                  | What                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------- |
| SPA, `/projects/new`                   | The page: the repository name and the Claude account its runs sign in as.  |
| [Projects](projects-page.md)           | "Add project", its primary action; `c` opens it too.                       |
| Command palette                        | "Add project", also found by `register`, `new project` and `repo`.         |
| `GET /api/engine/projects/:name/check` | The page's check as you type: `{ name, state }`.                           |
| The command `engine.project.add`       | The add, with `{ "name": "financy", "account": "personal" }`: `{ name, repo, account }`. |

The command goes over the socket or `POST /api/call/engine.project.add`, with an idempotency key:
a retry with the same key adds once and answers the first answer again. Anyone below operator gets
404 from the check, and the page sends them home. An operator or supervisor may run the check, but
the add needs the administrator role with the second factor: anyone else signed in gets 403
`ENGINE_ADMIN_ONLY`, before the payload is read, and nothing is written. The add takes the
same-origin check every signed-in write takes: a request from another site, or without the
session cookie, is refused and writes nothing.

## What it checks

The name is the repository's name only, the owner `spy4x` is fixed: letters, digits, dots, dashes
and underscores, up to 100 characters, not starting with a dot or a dash. The answers, in order:

| Answer                                   | Code                  | When                                               |
| ---------------------------------------- | --------------------- | -------------------------------------------------- |
| 400                                      | `PROJECT_NAME_INVALID` | The payload is not exactly `{ name, account }` with such a name. |
| 400                                      | `ACCOUNT_INVALID`      | The name is fine, but `account` is missing or no account name. |
| 400                                      | `ACCOUNT_NOT_SIGNED_IN` | The host has no sign-in for `account` ([Set the account](#set-the-account)). |
| 409                                      | `PROJECT_EXISTS`       | The old engine's registry or this one has it.      |
| 400                                      | `PROJECT_NO_CHECKOUT`  | The mirror's last pass saw no checkout of it.      |
| 200                                      |                        | Added.                                             |

The page says an invalid name at once, as it is typed, and a name that is a project already once
typing pauses. It says a missing checkout only on submit.

## What it writes

One transaction writes the row in `projects_added` (`name`, `repo` as `spy4x/<name>`, who added
it and when), its row in `project_accounts`, an `audit_events` row of kind `project.added` with the name and the repository in
`details`, and an engine change notification, so open dashboards read their data again
([engine-mirror.md](engine-mirror.md#change-notifications)). Two adds of the same name take one
lock, and the second answers 409.

It never writes the mirrored `engine_projects` or `engine_project_limits`, which the mirror
overwrites, nor the old engine's file. A project with no lead limit, set here or mirrored, has lead
limit 0. The dispatcher, the queue mirror and the waiting list read only `engine_projects`, so they
do nothing for an added project; Now and the project's page list it, since they read
`projects_added` too.

A demo server has no checkouts, so it refuses every name there ([demo.md](demo.md)).

## Set the lead limit

The command `engine.project.lead-limit` with `{ "name": "financy", "value": 3, "expected": 1 }`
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
new key, with the two numbers swapped. A new
limit below `running` stops nothing: the runs already going finish, and no new one starts until
fewer run than the limit. The maximum, 10, is the old engine's `AGENT_RUN_MAX_PROJECT_LEADS`
(`MAX_PROJECT_LEADS` in `libs/domain/engine`).

A change writes, in one transaction, the row in `project_lead_limits` (the project, the limit, who
set it and when), an `audit_events` row of kind `project.lead_limit_set` with
`{ project, old, new }` in `details` and the actor and request id, and an engine change
notification. Two sets of one project take one lock per project, so the second reads the first's
limit and answers 409, or 200 unchanged when it asked for the same limit.

Every page reads the limit through the view `v_lead_limits`: the row set here when there is one,
else the old engine's (mirrored `engine_project_limits`), else 0. So Now, the Projects page and a
project's page (`leadLimit` in its answer) show the limit set here. The set never writes the
mirrored `engine_project_limits` or `engine_limit_changes`, nor the old engine's file, so the old
engine keeps its own limit until the handover
([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)). While any project is live,
the dispatcher and the tick read `v_lead_limits` too. With none live they read only the mirrored
limits, so the shadow tick keeps comparing with the old engine honestly
([engine-queue.md](engine-queue.md#what-it-reads)).

## Set the account

Each project runs on one Claude account: a profile name such as `personal`, `neatsoft` or a
client's, lowercase letters, digits and dashes, up to 40. Its sign-in is the token file
`~/.config/claude-<name>/token` on the engine's host, which `claude-as <name> --setup` writes
(dotfiles `docs/claude-accounts.md`). Only the name is stored, in `project_accounts`; a project
without a row runs on `personal`, the machine's login before accounts existed. How a run uses the
token: [engine-runs.md](engine-runs.md#accounts).

The accounts on offer are the ones whose token file the dispatcher last found non-empty, in
`engine_accounts`; it looks on every poll and replaces the set when it changes. The project's page
shows the account as chips, one per account on offer, and applies a pick at once with a toast and
Undo; the chips stay focusable while it saves, and a pick made then is ignored. Add project asks for
one, picks it for you only when the host has one, and says so with Try again when the accounts could
not be read. Projects shows each
project's account, and an account with no sign-in shows "no sign-in" there and a danger notice on
the project's page, because none of its runs start. Limits shows each account's usage
([limits-page.md](limits-page.md)).

The command `engine.project.account` with `{ "name": "financy", "value": "neatsoft", "expected":
"personal" }` sets it, with an idempotency key, the administrator role and the second factor,
like the lead limit. The answers, in order:

| Answer | Code                    | When                                                                     |
| ------ | ----------------------- | ------------------------------------------------------------------------ |
| 400    | `ACCOUNT_INVALID`       | The payload is not an object.                                            |
| 404    |                         | `name` is no project name, or no project with a page has it.             |
| 400    | `ACCOUNT_INVALID`       | Besides `name`, the payload is not exactly `{ value, expected }` with `value` an account name. |
| 200    |                         | `value` is the account now: `previous` equals `account`, nothing written. |
| 409    | `ACCOUNT_CHANGED`       | The account now is not `expected`; `details.current` holds it.           |
| 400    | `ACCOUNT_NOT_SIGNED_IN` | The host has no sign-in for `value`.                                     |
| 200    |                         | `{ name, account, previous }`.                                           |

A change writes the `project_accounts` row, an `audit_events` row of kind `project.account_set`
with `{ project, old, new }`, and an engine change notification, in one transaction. Runs going
now keep the account they started on (`runs.account`); the next one signs in as the new one.

## Set a project live

Each project's "Live" switch on [Limits](limits-page.md#what-it-shows) sends this command after a
confirmation. A project in shadow mode only has its decisions recorded; a live project gets real
runs, and while any project is live the whole pass reads the new engine's own settings
([engine-queue.md](engine-queue.md#what-it-reads)). The command `engine.project.live` with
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

## Stop a project

A stop keeps one project from starting anything while the rest of the engine runs on, for example
while its CI is broken. The command `engine.project.stop` with
`{ "name": "financy", "value": "broken CI", "expected": null }` stops a project: `value` is the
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
([engine-queue.md](engine-queue.md#what-it-reads)); the old engine has no such stop, so with no
project live a stop does nothing. A stopped project's queue items are skipped with
`its project is stopped: <reason>`, its parked runs stay parked, it plans nothing, and merge on
green starts no lead run for its red PRs. Every other project in the same pass starts as before.
A stop never ends runs already going and never holds a merge. No page sets it yet, so the command
is sent over the socket or `POST /api/call/engine.project.stop`.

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

The ceiling now is the row set here (`engine_ceiling`) when there is one, else the old engine's
mirrored `max_leads`, else 0. A `value` equal to it writes nothing, whatever `expected` says, so a
retry of a change that landed answers 200 again. Undo is the same command with the two numbers
swapped. A change writes the `engine_ceiling` row (the ceiling, who set it and when), an
`audit_events` row of kind `engine.ceiling_set` with `{ old, new }` in `details`, and an engine
change notification. Two sets at once take one lock, so the second answers 409, or 200 unchanged.

While any project is live, the tick and the dispatcher stop starting runs once the lead runs going
reach this ceiling; with no row here they keep the mirrored one. With no project live they read
only the mirrored ceiling, like every other setting. The set never writes the mirrored `engine_meta`
nor the old engine's file. Limits shows and sets it; no CLI sets limits, so outside that page the
command is sent over the socket or `POST /api/call/engine.ceiling.set`.

## Next

- [Now](engine-overview.md): where the new project shows.
- [Mirror the old engine's data](engine-mirror.md#checkouts): how the checkouts are recorded.
