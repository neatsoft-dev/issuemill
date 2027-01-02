# Pause the engine

Pause or resume the new engine in this instance from [Limits](limits-page.md#what-it-shows), which
sends the command below after a confirmation, or through the API directly. Failed lead runs pause
nothing: two in a row that fail by a fault of one account or its agent hold only that account for a
while ([below](#a-failing-account-is-held)). One account can also be paused alone
([Pause one account](#pause-one-account)).

**You need:** an account with the administrator role and its second factor. Anyone else signed in
gets 403 `ENGINE_ADMIN_ONLY`, before the payload is read.

## The call

The command `engine.pause.set` with `{ "value": "Deploying the host", "expected": null }` pauses
the engine: `value` is the reason, and `expected` is the reason the caller last saw, `null` for
none.
An optional `until`, such as `"2026-11-21T09:00:00+07:00"`, ends the pause at that time
([below](#a-pause-until-a-time)):
an ISO 8601 date-time with `Z` or an offset, after the server's clock and at most 366 days after
it. Absent or `null`, the pause has no end.
An optional `expectedUntil` is the end the caller last saw, in the same form as `until`, absent or
`null` for none.
`{ "value": null, "expected": "Deploying the host" }` resumes it. It goes over the socket or
`POST /api/call/engine.pause.set`, with an idempotency key: a retry with the same key sets once and
answers the first answer again. It sits behind the same-origin check, as every engine write. A body
over the call route's 64 KiB cap is refused with 413 before the command runs. The answers, in order:

| Answer | Code            | When                                                                                                                                                                  |
| ------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `PAUSE_INVALID` | The payload is not exactly `{ value, expected }` with an optional `until` and `expectedUntil`, with `value` `null` or a text of 1 to 300 characters after the trim that holds no NUL or broken surrogate pair, `expected` a text or `null`, and `until` `null` or a date-time with a zone. A resume (`value` `null`) with an `until`, and an `until` at or before the server's clock or more than 366 days after it, are refused too. So is an `expectedUntil` that is not `null` or a date-time with a zone, or that comes with `expected` `null`; no clock is checked on it. |
| 409    | `PAUSE_CHANGED` | The reason or end now is not the one expected; `details.current` holds the reason, `null` when the engine is not paused, and the message says it.                      |
| 200    |                 | `{ reason, previous, until }`: the reason now and the one before, each `null` when the engine is not paused, and when the pause now ends (ISO, UTC), `null` when not paused or with no end. |

The reason is checked against `expected` and the end against `expectedUntil` first, as instants.
When `value` and `expected` both equal the reason
now and `until` names the same instant as the end now (or both are none), the command answers 200
with `previous` equal to `reason` and writes nothing. The same
reason with another end is a change. A retry under the
same key replays the first answer; a retry under a new key of a change that landed still sends the
old `expected` and `expectedUntil`, so it answers 409 `PAUSE_CHANGED` and writes nothing, and the
change is logged once.

## What a change writes

In one transaction, a change writes:

- the one row of `engine_pause`: the reason, its end (`until`, `NULL` for none) and when it was
  set. A new reason replaces the end too. Resuming deletes the row;
- an `audit_events` row of kind `engine.pause_set`, with `{ old, new, oldUntil, until }` in
  `details` (the reasons, and the ends as ISO times or `null`; `oldUntil` is the end of the pause
  in force before the call), the actor and the request id;
- an engine change notification.

Two sets take one lock, so the second reads the first's reason and answers 409.

## A pause until a time

A pause with an `until` ends by itself: a pass whose clock is at or past that time reads no pause
and starts work again, with no one resuming it. Nothing deletes the row or writes an audit row when
the time passes; the row stays until the next set. That set treats it as no pause: its `expected`
must be `null` and it takes no `expectedUntil`, a resume answers 200 and writes nothing, and a new
pause overwrites the old reason
and end. Now, the admin overview and the daily report show the pause only while it is in force.

Limits sets an end by default: its pause dialog offers 30 minutes, 1, 2, 4 or 8 hours (1 hour
checked), tomorrow 09:00, "In hours and minutes", "At a date and time" (both dates use the
device's time zone), or "Until I resume", which sends no end
([limits-page.md](limits-page.md#what-it-shows)). Both reads carry the end, as an ISO time in UTC:
the projects read's `pauseUntil` (`readProjectList`) for the own pause, and the overview's
`banner.pausedUntil` for the pause a pass obeys, `null` for the mirrored one, which has no end
(`readPassActivePause` in `libs/server/engine-queue/own-settings.ts`). The server sends no hint
when an end passes, so the SPA's stores for Limits and Now read again one second after it
(`watchPauseEnd` in `apps/spa/src/state/pause-end.ts`), showing the pause ended at once. The
overview the server keeps in memory may be older than the end, so each answer drops a pause whose
end has come (`withoutEndedPause` in `libs/server/engine-overview/read-overview.ts`).

## Pause one account

To keep one account's quota for manual work, pause that account from
[Limits](limits-page.md#what-it-shows) (`engine.account_pause.set`) or from a shell on the host. The
other accounts go on.

```sh
deno task engine:settings set account-pause "Manual work" --account personal
deno task engine:settings set account-pause "Manual work" --account personal --until 2026-12-28T08:00:00Z
deno task engine:settings set account-pause off --account personal
```

The reason and `--until` follow the rules of the engine's pause above, and an end that passed
resumes the account the same way. Setting another reason or end replaces both, so a set without
`--until` removes the end. The account must be signed in on the host, or paused already, so an
account that lost its sign-in can still be resumed.

`engine.account_pause.set` takes `expected` and `expectedUntil` as the engine's command does, and
answers 409 `PAUSE_CHANGED` when the account's reason or end changed. The CLI sends what it read.

While the pause lasts, `start` refuses every new run on the account, whatever its mode. Runs already
going finish. New work of the account's projects goes to the other accounts of their group
([group pools](engine-providers.md#group-pools)). While none of them can take a run, the tick skips
those projects, whose items stay in the queue and record
`its account is held: <account> is paused: <reason>; it waits until <time>`, or
`…; it waits until it is resumed` without an end.

The pause is the account's row in `engine_account_pauses`, apart from the holds below, so no hold
overwrites or ends it. A change writes an `audit_events` row of kind `account.pause_set`, with
`{ account, old, new, oldUntil, until }` in `details`, and an engine change notification
(`setAccountPause` in `libs/server/engine-settings/account-pause.ts`).

A run cannot call a paused account in its group either. Its `codex`, `agy` and
`claude-as` refuse with the pause's reason
([engine-runs.md](engine-runs.md#inside-a-run)), and a lead's brief names the paused accounts of its
group. Both do the same for an account held at its usage limit
([engine-runs.md](engine-runs.md#a-refusal-at-the-usage-limit)), except the run's own account. A
pause wins over such a hold. The holds after failed leads or a refused sign-in do neither.

What does not go through `start` or those commands still uses a paused account: the usage
reading's ping ([queue-dispatch.md](queue-dispatch.md#accounts)), a dry run of the daily or weekly
review, a person's own shell, and a run that starts the real program by its full path or a bare
`claude` pointed at that account's sign-in.

## Pause a group

To pause every project and account of one group without pausing each account separately, send
`engine.group_pause.set` or use `engine:settings` on the host. Other groups keep running, and
individual account pauses stay separate.

```sh
deno task engine:settings set group-pause "Evening break" --group Personal
deno task engine:settings set group-pause "Evening break" --group Personal --until 2026-12-28T08:00:00Z
deno task engine:settings set group-pause off --group Personal
```

`engine.group_pause.set` takes `{ group, value, expected, expectedUntil?, until? }` and follows
the same validation, expiry, conflict (`PAUSE_CHANGED`), administrator, and group-scope rules as
`engine.account_pause.set`. A group outside the caller's scope, deleted, or unknown answers 404
`GROUP_NOT_FOUND` before checking `expected`.

The pause is stored in `engine_group_pauses` (removed with the group via `ON DELETE CASCADE`).
Each change writes an `audit_events` row of kind `group.pause_set`, with
`{ group, old, new, oldUntil, until }` in `details`, and an engine change notification
(`setGroupPause` in `libs/server/engine-settings/group-pause.ts`).

While a group is paused:

- No new run starts for its projects or on its accounts, including manual runs and runs started
  with `hasRoom`.
- Queued items wait and record
  `its group is held: group <name> is paused: <reason>; it waits until <time>` (or
  `…; it waits until it is resumed` without an end). Project stops take precedence over a group
  pause; a group pause takes precedence over account holds and the group's daily limit.
- Runs already going finish, and finished work still merges and releases. Only the engine's pause
  stops merges and releases.
- Calls to `codex`, `agy` and `claude-as` inside a run of the group are refused naming the group's
  pause.
- Codex hold rechecks skip accounts of the paused group.
- Standstill checks treat the group as held, so no standstill push is sent and any open standstill
  stretch closes.
- Paused groups are excluded from `readHeldGroups` ("Needs you").
- An account or project moved into a paused group is paused; moved out, it is not. An account's own
  pause moves with it. Resuming a group leaves individually paused accounts paused.

## A failing account is held

A lead run is a fault when it ends `failed` with no valid answer: none stored, an error, or a
broken answer. When a lead run is a fault, and the lead run of the same account that ended before it
was one too, the engine holds that account, so a broken sign-in, adapter or checkout does not spend
its budget one failed run after another. The other accounts go on
(https://github.com/spy4x/issuemill/issues/937). A `timeout`, `budget` or `turns` end, and a valid
answer that says `failed`, are no fault: the account works, so such a run ends well. It breaks the
streak and clears a failure hold that ran out. Stopped runs (a stop, a shutdown, a reboot) and runs
refused at the usage limit or the sign-in are skipped: they judge no work. Read, write and planning
runs never count. The hold is the account's row in `engine_account_holds`, the table a refusal at
the usage limit writes too ([engine-runs.md](engine-runs.md#a-refusal-at-the-usage-limit)), with
`failures_wait_ms` set to the wait. The other accounts of its group take its projects' new runs.
While none can, the tick skips those projects with
`its account is held: two lead runs of <account> failed in a row; it waits until <time>`, and
Limits and All groups say "Two lead runs failed in a row. Its projects wait until <time>." under
the account. The engine's pause is not touched.

The hold ends by itself. The first one lasts 15 minutes. When the account's next lead run is a fault
too, the engine holds it again for twice as long: 30 minutes, 1 hour, 2 hours, then 4 hours each
time. So a fault that passes, such as a network outage, costs minutes, and one that stays costs
one failed lead run per wait. The wait starts at 15 minutes again after a lead run of that account
that ends well once the hold ran out, which deletes the row, and after a refusal that ends later,
which turns the row into the refusal's hold (`holdOnTwoFailures` in
`libs/server/engine-runs/failure-pause.ts`, `holdAccount` in `limit-refusal.ts`). A lead run that
ends well while the hold is still in force, because it started before the hold, leaves the wait
as it is: it says little about the fault. No call lifts a hold early.

A hold of 15 or 30 minutes sends no push. From 1 hour on, each hold sends one urgent push titled
`Issuemill held <account>`, which names the reason, both runs with their issues, and when the
account's leads start again. A push that fails is not sent again; the next hold sends its own.
While the account is held already, for either reason, nothing is written and no push goes out.
`finish` checks this after every run it closes, and so does `status` for a run whose unit died; a
check that fails leaves the run closed, records an error event (or a log line) and is made again
later ([closing steps](engine-runs.md#closing-steps)).

The engine's pause stops merges; a pause of one account does not
([queue-merge.md](queue-merge.md#merge-on-green)).

The engine's pause also holds releases, and a pause of one account does not: no bump PR opens and no
release tag is
pushed, because a published version cannot be taken back. Each pass logs
`dispatcher: release steps wait: the engine is paused: <reason>`
([queue-releases.md](queue-releases.md#the-releases-bump-pr)).

## Who reads it

A pass with a live project obeys this pause and ignores the mirrored one
([queue-inputs.md](queue-inputs.md#what-it-reads)). Now, the admin overview and the daily report
show the same pause a pass obeys: this one while any project is live, else the mirrored
`engine_meta.paused`, where an empty value means not paused (`readPassPause` in
`libs/server/engine-queue/own-settings.ts`). The dispatcher's
[CPU budget](engine-runs.md#shared-cpu-budget) reads the same one, to keep the last percentage while
paused. The set itself is `setPause` in
`libs/server/engine-settings/pause.ts`.

The set never writes `engine_meta` nor the old engine's file, so a pass with no live project keeps
comparing with the old engine honestly.

## Next

- [Now](engine-overview.md): the banner that shows the pause, its reason and when it resumes.
- [The daily report](engine-report.md): the line that says whether the loop is paused.
