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

The set never writes `engine_meta` nor the old engine's file, so the old engine keeps its own
budget until the handover ([spy4x/ringmaster#60](https://github.com/spy4x/ringmaster/issues/60)).
A tick with a live project stops at the budget the pages show. A tick with none reads only the
mirrored budget, so the shadow tick keeps comparing with the old engine honestly
([engine-queue.md](engine-queue.md#what-it-reads)).

## Next

- [Limits](limits-page.md): the page that sets the budget beside each project's lead limit.
- [Spend](spend-page.md#change-the-daily-budget): changing the budget in place.
