import { type } from "arktype"

/** The audit kind of a pause set from the API; its details are `{ old, new }`. */
export const PAUSE_SET_EVENT = `engine.pause_set`

/** The longest reason a pause can carry, counted after the trim. */
export const PAUSE_REASON_MAX = 300

/** Text Postgres stores as it was sent: no NUL, which it refuses, and no broken surrogate pair. */
const storable = (text: string) => !text.includes(`\0`) && text.isWellFormed()

/**
 * The payload of `engine.pause.set` (docs/engine-pause.md): `value` is the reason to pause for,
 * trimmed to 1 to {@link PAUSE_REASON_MAX} characters, or `null` to resume. `expected` is the reason
 * the caller last saw, `null` for none, compared exactly. Any other key is refused.
 */
export const PauseBody = type({
  "+": `reject`,
  value: type(`string.trim`)
    .to(type(`string`).atLeastLength(1).atMostLength(PAUSE_REASON_MAX).narrow(storable))
    .or(`null`),
  expected: `string | null`,
})

/** What a pause set answers: the reason now and the one before, `null` when not paused. */
export interface PauseChange {
  /** Why the engine is paused now; `null` when it runs. */
  reason: string | null
  /** The reason before this call; the same as `reason` when the call changed nothing. */
  previous: string | null
}

/**
 * Why a pause set was refused: a body that is no {@link PauseBody}, or a reason that is not the
 * `expected` one any more (`details.current` holds it, `null` when the engine is not paused).
 */
export type PauseErrorCode = `PAUSE_INVALID` | `PAUSE_CHANGED`
