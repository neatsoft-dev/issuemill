import { type } from "arktype"

/**
 * Whether the engine's pushes are on, as the dispatcher on the host recorded it on its last poll
 * (docs/engine-pushes.md, "Push state and test pushes"). It never holds the token or the server's
 * full URL.
 */
export interface EnginePushState {
  /** Whether a push can go out now. */
  on: boolean
  /** The ntfy server's host, with its port when it names one; `null` when off. */
  host: string | null
  /** `ENGINE_NTFY_TOPIC`; `null` when off. */
  topic: string | null
  /** Whether pushes go to the live topic (`ENGINE_PUSHES_LIVE=true`). */
  live: boolean
  /** Why no push can go out; `null` when on. */
  reason: string | null
  /** When the dispatcher last recorded it, as an ISO time. */
  recordedAt: string
}

/** One "send a test push" request and, once the dispatcher sent it, what came of it. */
export interface TestPushRequest {
  id: string
  /** When it was asked for, as an ISO time. */
  requestedAt: string
  /** When a dispatcher took it to send, as an ISO time; `null` while it waits. */
  doneAt: string | null
  /** Whether ntfy took the push; `null` until the outcome is recorded. */
  sent: boolean | null
  /** Why it was or was not sent, in the guard's or the sender's words; `null` until recorded. */
  detail: string | null
}

/**
 * What `GET /api/engine/pushes` answers: the recorded state, `null` when no dispatcher has recorded
 * one yet, and the latest test push request, `null` when none was asked for.
 */
export interface EnginePushStatus {
  state: EnginePushState | null
  test: TestPushRequest | null
}

/** The payload of `engine.push.test`: an empty object. Any key is refused. */
export const PushTestBody = type(`object`).narrow((body) =>
  !Array.isArray(body) && Object.keys(body).length === 0
)

/** Why `engine.push.test` was refused: a payload that is no {@link PushTestBody}. */
export type PushTestErrorCode = `PUSH_TEST_INVALID`
