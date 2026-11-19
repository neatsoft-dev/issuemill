# Pause the engine

Pause or resume the new engine in this instance through the API. No page sets it yet.

**You need:** an account with the administrator role and its second factor. Anyone else signed in
gets 403 `ENGINE_ADMIN_ONLY`, before the payload is read.

## The call

The command `engine.pause.set` with `{ "value": "Deploying the homelab", "expected": null }` pauses
the engine: `value` is the reason, and `expected` is the reason the caller last saw, `null` for none.
`{ "value": null, "expected": "Deploying the homelab" }` resumes it. It goes over the socket or
`POST /api/call/engine.pause.set`, with an idempotency key: a retry with the same key sets once and
answers the first answer again. It sits behind the same-origin check, as every engine write. A body
over the call route's 64 KiB cap is refused with 413 before the command runs. The answers, in order:

| Answer | Code            | When                                                                                                                                                                  |
| ------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `PAUSE_INVALID` | The payload is not exactly `{ value, expected }`, with `value` `null` or a text of 1 to 300 characters after the trim that holds no NUL or broken surrogate pair, and `expected` a text or `null`. |
| 409    | `PAUSE_CHANGED` | The reason now is not exactly `expected`; `details.current` holds it, `null` when the engine is not paused, and the message says it.                                   |
| 200    |                 | `{ reason, previous }`: the reason now and the one before, each `null` when the engine is not paused.                                                                   |

The reason is checked against `expected` first. When `value` and `expected` both equal the reason
now, the command answers 200 with `previous` equal to `reason` and writes nothing. A retry under the
same key replays the first answer; a retry under a new key of a change that landed still sends the
old `expected`, so it answers 409 `PAUSE_CHANGED` and writes nothing, and the change is logged once.

## What a change writes

In one transaction, a change writes:

- the one row of `engine_pause`: the reason and when it was set. Resuming deletes the row;
- an `audit_events` row of kind `engine.pause_set`, with `{ old, new }` in `details`, the actor and
  the request id;
- an engine change notification.

Two sets take one lock, so the second reads the first's reason and answers 409.

## Who reads it

A pass with a live project obeys this pause and ignores the mirrored one
([engine-queue.md](engine-queue.md#what-it-reads)). Now, the admin overview and the daily report
show the same pause a pass obeys: this one while any project is live, else the mirrored
`engine_meta.paused`, where an empty value means not paused (`readPassPause` in
`libs/server/engine-queue/own-settings.ts`). The set itself is `setPause` in
`libs/server/engine-settings/pause.ts`.

The set never writes `engine_meta` nor the old engine's file, so the old engine keeps its own pause
until the handover, and a pass with no live project keeps comparing with the old engine honestly.

## Next

- [Now](engine-overview.md): the banner that shows the pause and its reason.
- [The daily report](engine-report.md): the line that says whether the loop is paused.
