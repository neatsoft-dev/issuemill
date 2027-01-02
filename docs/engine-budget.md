# Daily dollar limits

Each group's daily limit is the only dollar limit of the engine. Each account has a group
of its own, so the limit caps the work done on one account. There is no engine-wide daily budget:
one group's spend never stops another group.

**You need:** an account with the administrator role and its second factor. Anyone else signed in
gets 403 `ENGINE_ADMIN_ONLY`, before the payload is read.

## A group's daily limit

Each group ([Groups](engine-projects.md#groups)) has its own daily limit in whole dollars, set on
[Limits](limits-page.md#what-it-shows) or with `engine:settings set group-limit <dollars> --group
<name>`. Both send the command `engine.group.limit` with
`{ "group": "<id>", "value": 50, "expected": 150 }`: `value` is the new limit, `expected` the limit
the page showed. It goes over the socket or `POST /api/call/engine.group.limit`, with an
idempotency key: a retry with the same key sets once and answers the first answer again. It sits
behind the same-origin check, as every engine write. The group must be one the administrator is a
member of (`group_members`), else 404 `GROUP_NOT_FOUND`, as for any group outside your scope.

| Answer | Code                  | When                                                                                       |
| ------ | --------------------- | ------------------------------------------------------------------------------------------ |
| 400    | `GROUP_LIMIT_INVALID` | The payload is not exactly `{ group, value, expected }` with `value` a whole number, 0 or more. |
| 404    | `GROUP_NOT_FOUND`     | The group does not exist or is not one of yours.                                           |
| 409    | `GROUP_LIMIT_CHANGED` | The limit now is not `expected`; `details.current` holds it.                               |
| 200    |                       | `{ group, limitUsd, previous, todayMicros }`: the limit now, the one before, today's spend. |

A change writes the group's `group_daily_limits` row, an `audit_events` row of kind
`group.limit_set` with `{ group, old, new }`, and an engine change notification, in one
transaction under one lock. Undo is the same command with the numbers swapped.

`engine:settings set budget` is refused with exit 1 and a message that points to
`set group-limit`.

## What a limit stops

A group's spend today is what its runs cost since the start of the owner's day
(`engine_local_day`): both engines' runs, each at its cost or, without one, at its estimate. A
run's group is the group of its project (`projectOf` of its issue and folder) now, so a project
moved to another group mid-day takes its earlier spend with it: the new group counts it, the old
one no longer does. A new engine's run
of no project, such as the daily retro or a run in the code folder itself, counts for the group of
the account it ran on, so no run escapes every limit. An old engine's run of no project
counts for none: its table names no account.

A group at or over its limit starts no new run until the next day: each of its projects records
`its group is held: group <name> spent $X today, its $Y daily limit`, while other groups keep
running. A run already going finishes, and merge on green still merges finished work. A tick reads
the holds once per pass, so one pass can start several runs of a group that was under its limit when
the pass began, and the group can end the day above its limit by what those runs cost. A limit of 0
starts nothing: `its group is held: group <name> has no daily limit set yet`. A deleted group's
projects and accounts start nothing either, since no limit counts for them any more, and merge on
green holds those projects' PRs: each of the projects records `its project is stopped: group <name>
was deleted`. They show no group, and their page names the deleted one. They run again once the
group is restored or an administrator moves them to a live group; projects and accounts move
independently between groups ([engine-projects.md](engine-projects.md#groups)). The daily retro
checks the group of the account it would run on the same way, and stops with `group <name> was
deleted` or the limit's own line. No usage percentage stops anything; only a refusal at the usage
limit holds its account ([queue-dispatch.md](queue-dispatch.md#a-refusal-at-the-usage-limit)).

A group made after the migration `t_2026_11_28_005316_group_daily_limits.sql` starts at 0, and
Limits says nothing runs in it until a limit is set. The code is `setGroupLimit`,
`readGroupSpendToday` and `readGroupHolds` in `libs/server/engine-settings/groups.ts`.

## A fresh installation

An installation with no account in any group yet starts carefully. When the first account
joins a group (`engine:settings group move-account`, or `engine.account.group` from Limits), the
same transaction gives that group a daily limit of $10 unless it has one, and sets the lead
ceiling to one lead run at a time unless one is set
([Set the lead ceiling](engine-projects.md#set-the-lead-ceiling)).
Each gets its own `audit_events` row, as if the person had set it, and Limits shows both. Raise
them there or with `engine:settings set group-limit` and `set ceiling` once the first night went
well. An installation that has an account in a group already never gets these defaults, so one
that runs keeps its limits and ceiling. The code is `firstRunDefaults` in
`libs/server/engine-settings/groups.ts`.

## What the pages show

Now, Spend and the daily report show today's spend against the sum of the daily
limits of the live groups that own an account (`readLimitsSum`). The sum is a scale for the
bar and the chart's line only: nothing stops at it. The bar on Now, Spend and the admin overview
turns red only while a group is held by its own limit, and Now raises one alarm per held group,
counted in the rail's badge ([engine-overview.md](engine-overview.md)).

## Next

- [Limits](limits-page.md): the page that sets each group's limit beside each project's lead limit.
- [Spend](spend-page.md): what the lead's work costs.
