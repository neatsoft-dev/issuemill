# Pause the engine

Pause or resume the new engine in this instance from [Limits](limits-page.md#what-it-shows), which
sends the command below after a confirmation, or through the API directly. The engine
also pauses itself for a while after two failed lead runs in a row
([below](#the-engine-pauses-itself)).

**You need:** an account with the administrator role and its second factor. Anyone else signed in
gets 403 `ENGINE_ADMIN_ONLY`, before the payload is read.

## The call

The command `engine.pause.set` with `{ "value": "Deploying the host", "expected": null }` pauses
the engine: `value` is the reason, and `expected` is the reason the caller last saw, `null` for none.
An optional `until`, such as `"2026-11-21T09:00:00+07:00"`, ends the pause at that time ([below](#a-pause-until-a-time)):
an ISO 8601 date-time with `Z` or an offset, after the server's clock and at most 366 days after
it. Absent or `null`, the pause has no end.
`{ "value": null, "expected": "Deploying the host" }` resumes it. It goes over the socket or
`POST /api/call/engine.pause.set`, with an idempotency key: a retry with the same key sets once and
answers the first answer again. It sits behind the same-origin check, as every engine write. A body
over the call route's 64 KiB cap is refused with 413 before the command runs. The answers, in order:

| Answer | Code            | When                                                                                                                                                                  |
| ------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `PAUSE_INVALID` | The payload is not exactly `{ value, expected }` with an optional `until`, with `value` `null` or a text of 1 to 300 characters after the trim that holds no NUL or broken surrogate pair, `expected` a text or `null`, and `until` `null` or a date-time with a zone. A resume (`value` `null`) with an `until`, and an `until` at or before the server's clock or more than 366 days after it, are refused too. |
| 409    | `PAUSE_CHANGED` | The reason now is not exactly `expected`; `details.current` holds it, `null` when the engine is not paused, and the message says it.                                   |
| 200    |                 | `{ reason, previous, until }`: the reason now and the one before, each `null` when the engine is not paused, and when the pause now ends (ISO, UTC), `null` when not paused or with no end. |

The reason is checked against `expected` first. When `value` and `expected` both equal the reason
now and `until` names the same instant as the end now (or both are none), the command answers 200
with `previous` equal to `reason` and writes nothing, except that a resume (`value` `null`) always
ends every idle hold that still lasts ([engine-queue.md](engine-queue.md#idle-holds)). The same
reason with another end is a change. A retry under the
same key replays the first answer; a retry under a new key of a change that landed still sends the
old `expected`, so it answers 409 `PAUSE_CHANGED` and writes nothing, and the change is logged once.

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
must be `null`, a resume answers 200 and writes nothing, and a new pause overwrites the old reason
and end. The one exception: a lead run that ends well removes the engine's own pause once it ran
out ([below](#the-engine-pauses-itself)). Now, the admin overview and the daily report show the
pause only while it is in force.

Limits sets an end by default: its pause dialog offers 30 minutes, 1, 2, 4 or 8 hours (1 hour
checked), tomorrow 09:00 in the browser's time zone, or "Until I resume", which sends no end
([limits-page.md](limits-page.md#what-it-shows)). Both reads carry the end, as an ISO time in UTC:
the projects read's `pauseUntil` (`readProjectList`) for the own pause, and the overview's
`banner.pausedUntil` for the pause a pass obeys, `null` for the mirrored one, which has no end
(`readPassActivePause` in `libs/server/engine-queue/own-settings.ts`). The server sends no hint
when an end passes, so the SPA's stores for Limits and Now read again one second after it
(`watchPauseEnd` in `apps/spa/src/state/pause-end.ts`), showing the pause ended at once.

## The engine pauses itself

When a lead run ends `failed`, `timeout`, `budget` or `turns`, and the lead run that ended before
it did too, the engine sets this pause itself, so a broken brief, token or checkout does not spend
the night's budget one failed run after another. Stopped runs (a stop, a shutdown, a reboot) are
skipped: they cost no attempt. Read, write and planning runs never count. The reason is
`two lead runs failed in a row, the last <run id>`, and the audit row's actor is empty (the engine,
not a person).

The pause ends by itself, and the engine then starts leads again
([above](#a-pause-until-a-time)). The first one lasts 15 minutes. When the next lead run fails
too, the engine pauses again for twice as long: 30 minutes, 1 hour, 2 hours, then 4 hours each
time. So a fault that passes, such as a network outage, costs minutes, and one that stays costs
one failed lead run per wait. The wait starts at 15 minutes again after a lead run that ends well
once the pause ran out, after a resume, and after any pause you set: each removes or replaces the
row the engine reads the last wait from (`pauseOnTwoFailures` in
`libs/server/engine-runs/failure-pause.ts`).

A pause of 15 or 30 minutes sends no push. From 1 hour on, each pause sends one urgent push titled
`Issuemill paused`, which names the reason, both runs with their issues, when leads start again
and how to resume before that: the call above, with `value` `null` and `expected` the reason. A
push that fails is not sent again; the next pause sends its own. When the engine is paused already,
for any reason and until any time ahead, nothing is written and no push goes out. `finish` checks
this after every run it closes, and so does `status` for a run
whose unit died; a check that fails leaves the run closed and records an error event (or a log
line). A pass with a live project then stops with `paused: <reason>` as its decision.

What this pause still does: merge on green keeps merging gate-passed PRs whose checks are green,
and drops `[WIP]` from their titles first, because a merge spends no budget. Everything that starts
work waits until you resume: lead runs, pipeline restarts, merges of main into a branch and the
red-main step ([engine-queue.md](engine-queue.md#merge-on-green)). The engine tells its own pause
from yours by the reason text (`isFailurePause` in `libs/server/engine-runs/failure-pause.ts`). Any
pause you set stops merges too.

Any pause, yours or the engine's own, also holds releases: no bump PR opens and no release tag is
pushed, because a published version cannot be taken back. Each pass logs
`dispatcher: release steps wait: the engine is paused: <reason>`
([engine-queue.md](engine-queue.md#the-releases-bump-pr)).

## Who reads it

A pass with a live project obeys this pause and ignores the mirrored one
([engine-queue.md](engine-queue.md#what-it-reads)). Now, the admin overview and the daily report
show the same pause a pass obeys: this one while any project is live, else the mirrored
`engine_meta.paused`, where an empty value means not paused (`readPassPause` in
`libs/server/engine-queue/own-settings.ts`). The set itself is `setPause` in
`libs/server/engine-settings/pause.ts`.

The set never writes `engine_meta` nor the old engine's file, so a pass with no live project keeps
comparing with the old engine honestly.

## Next

- [Now](engine-overview.md): the banner that shows the pause, its reason and when it resumes.
- [The daily report](engine-report.md): the line that says whether the loop is paused.
