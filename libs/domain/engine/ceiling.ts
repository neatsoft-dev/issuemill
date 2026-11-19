import { type } from "arktype"

/** The audit kind of a lead ceiling set from the API; its details are `{ old, new }`. */
export const CEILING_SET_EVENT = `engine.ceiling_set`

/** The highest lead ceiling, the old engine's: its Limits form takes 0 to 99. */
export const MAX_LEAD_CEILING = 99

/**
 * The payload of `engine.ceiling.set` (docs/engine-projects.md): the new `value`, a whole number
 * from 0 to {@link MAX_LEAD_CEILING} where 0 is no ceiling, as in the old engine, and the ceiling
 * the caller last saw as `expected`, any whole number from 0. Any other key is refused.
 */
export const CeilingBody = type({
  "+": `reject`,
  value: type(`number.integer`).atLeast(0).atMost(MAX_LEAD_CEILING),
  expected: type(`number.integer`).atLeast(0),
})

/** What a ceiling set answers: the ceiling now and the one before, 0 for none. */
export interface CeilingChange {
  /** The most lead runs at once across all projects; 0 is no ceiling. */
  ceiling: number
  /** The ceiling before this call; the same as `ceiling` when the call changed nothing. */
  previous: number
}

/**
 * Why a ceiling set was refused: a body that is no {@link CeilingBody}, or a ceiling that is
 * neither `expected` nor `value` any more (`details.current` holds it).
 */
export type CeilingErrorCode = `CEILING_INVALID` | `CEILING_CHANGED`
