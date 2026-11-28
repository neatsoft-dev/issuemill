# Set the daily budget

Set the lead's daily budget in this instance through the API, as Spend and Limits do.

**You need:** an account with the administrator role and its second factor. Anyone else signed in
gets 403 `ENGINE_ADMIN_ONLY`, before the payload is read.

## The call

The command `engine.budget.set` with `{ "value": 150, "expected": 200 }` sets the daily budget in
whole dollars: `value` is the new budget, `expected` the budget the page showed. It goes over the
socket or `POST /api/call/engine.budget.set`, with an idempotency key: a retry with the same key
sets once and answers the first answer again. It sits behind the same-origin check, as every
engine write. Spend sets it in place ([spend-page.md](spend-page.md#change-the-daily-budget)), and
so does [Limits](limits-page.md). A body over the call route's 64 KiB cap is refused with 413
before the command runs. The answers, in order:

| Answer | Code             | When                                                                                                                                                                         |
| ------ | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `BUDGET_INVALID` | The payload is not exactly `{ value, expected }` with `value` a whole number from 0 to 1000 and `expected` a whole number from 0.                                             |
| 409    | `BUDGET_CHANGED` | The budget now is not `expected`; `details.current` holds it, and the message says it.                                                                                       |
| 200    |                  | `{ budgetUsd, previous, todayMicros }`: the budget now, the one before, and today's spend in micros (millionths of a dollar).                                                                           |

The budget is checked against `expected` first. When both `value` and `expected` equal the budget
now, the command answers 200 with `previous` equal to `budgetUsd` and writes nothing. A retry under
the same key replays the first answer; a retry under a new key of a change that landed still sends
the old `expected`, so it answers 409 `BUDGET_CHANGED` and writes nothing, and the change is logged
once. Undo is the same command, a new key, with the two numbers swapped. A
budget today's spend has already reached (`todayMicros` at or above `budgetUsd` × 1,000,000)
stops no run: the runs already going finish, and the pages show the over-budget alarm. The maximum, 1000, is the old engine's (`MAX_DAILY_BUDGET_USD` in
`libs/domain/engine`).

## What a change writes

In one transaction, a change writes:

- the one row of `daily_budget`: the dollars, who set it and when;
- an `audit_events` row of kind `engine.budget_set`, with `{ old, new }` in `details`, the actor
  and the request id;
- an engine change notification.

Two sets take one lock, so the second reads the first's budget and answers 409.

## Who reads it

Now, a project's page, Spend and the daily report read the budget set here when there is one. Without
one they show $300 while any project is live, else the mirrored `engine_meta.daily_budget_usd`
(`readBudget` in `libs/server/engine-overview/read-budget.ts`). The set itself is `setBudget` in
`libs/server/engine-settings/budget.ts`.

The set never writes `engine_meta` nor the old engine's file.
A tick with a live project stops at the budget the pages show. A tick with none reads only the
mirrored budget, so the shadow tick keeps comparing with the old engine honestly
([engine-queue.md](engine-queue.md#what-it-reads)).

## A group's daily limit

Each group ([Groups](engine-projects.md#groups)) has its own daily limit in whole dollars, set on
[Limits](limits-page.md#what-it-shows) with the command `engine.group.limit` and
`{ "group": "<id>", "value": 50, "expected": 150 }`. It takes the same route, idempotency key,
administrator role and second factor as the budget. The group must be one the administrator is
a member of (`group_members`), else 404 `GROUP_NOT_FOUND`, as for any group outside your scope.

| Answer | Code                  | When                                                                                       |
| ------ | --------------------- | ------------------------------------------------------------------------------------------ |
| 400    | `GROUP_LIMIT_INVALID` | The payload is not exactly `{ group, value, expected }` with `value` a whole number 0–1000. |
| 404    | `GROUP_NOT_FOUND`     | The group does not exist or is not one of yours.                                           |
| 409    | `GROUP_LIMIT_CHANGED` | The limit now is not `expected`; `details.current` holds it.                               |
| 200    |                       | `{ group, limitUsd, previous, todayMicros }`: the limit now, the one before, today's spend. |

A change writes the group's `group_daily_limits` row, an `audit_events` row of kind
`group.limit_set` with `{ group, old, new }`, and an engine change notification, in one
transaction under one lock. Undo is the same command with the numbers swapped.

A group's spend today is what the runs of its projects cost since the start of the owner's day
(`engine_local_day`), counted as the daily budget counts it. A group at or over its limit starts no
new run until the next day: each of its projects records `its group is held: group <name> spent
$X today, its $Y daily limit`, while other groups keep running. A run already going finishes. A
limit of 0 starts nothing: `its group is held: group <name> has no daily limit set yet`. The
engine-wide budget above still stops every group. No usage percentage stops anything; only a
refusal at the usage limit holds its account ([engine-queue.md](engine-queue.md#a-refusal-at-the-usage-limit)).

The migration `t_2026_11_28_005316_group_daily_limits.sql` gives every existing group the
engine-wide budget in force when it runs (the one set here, else $300 with a live project, else
the mirrored budget, else $300), so nothing stops that ran before. A group made later starts at 0,
and Limits says nothing runs in it until a limit is set. The code is `setGroupLimit` and
`readGroupHolds` in `libs/server/engine-settings/groups.ts`.

## Next

- [Limits](limits-page.md): the page that sets the budget beside each project's lead limit.
- [Spend](spend-page.md#change-the-daily-budget): changing the budget in place.
