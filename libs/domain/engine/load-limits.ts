import { type } from "arktype"

/** The audit kind of a CPU limit set from the API; its details are `{ old, new }`. */
export const LOAD_LIMITS_SET_EVENT = `engine.load_limits_set`

/** The highest CPU pressure limit in percent, as the old engine's Limits page takes it. */
export const MAX_PRESSURE_PERCENT = 100

/** The CPU pressure limit without a valid setting. */
export const DEFAULT_PRESSURE_PERCENT = 40

/** The limit of the load hold: over it a pass starts no new work. */
export interface LoadLimits {
  /** CPU pressure in percent, 0 for off. */
  pressure: number
}

const percent = type(`number.integer`).atLeast(0).atMost(MAX_PRESSURE_PERCENT)
const seen = type(`number.integer`).atLeast(0)

/**
 * The payload of `engine.load_limits.set` (docs/queue-limits.md, "Set the CPU limit"): the new
 * limit as `value`, a CPU pressure from 0 to {@link MAX_PRESSURE_PERCENT}, and the one the caller last
 * saw as `expected`, any whole number from 0. Both are required; any other key, at either level, is
 * refused.
 */
export const LoadLimitsBody = type({
  "+": `reject`,
  value: { "+": `reject`, pressure: percent },
  expected: { "+": `reject`, pressure: seen },
})

/** What a load-limits set answers: the limits now and the ones before. */
export interface LoadLimitsChange {
  /** The limits in force after this call. */
  limits: LoadLimits
  /** The limits before this call; the same as `limits` when the call changed nothing. */
  previous: LoadLimits
}

/**
 * Why a load-limits set was refused: a body that is no {@link LoadLimitsBody}, or limits that are
 * neither `expected` nor `value` any more (`details.current` holds them).
 */
export type LoadLimitsErrorCode = `LOAD_LIMITS_INVALID` | `LOAD_LIMITS_CHANGED`
