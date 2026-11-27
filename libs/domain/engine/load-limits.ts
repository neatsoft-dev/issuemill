import { type } from "arktype"

/** The audit kind of load limits set from the API; its details are `{ old, new }`. */
export const LOAD_LIMITS_SET_EVENT = `engine.load_limits_set`

/** The highest CPU pressure limit in percent, as the old engine's Limits page takes it. */
export const MAX_PRESSURE_PERCENT = 100
/** The highest CI backlog limit and finishing-run cap, as the old engine's Limits page takes them. */
export const MAX_LOAD_COUNT = 99

/** The CPU pressure limit without a valid setting. */
export const DEFAULT_PRESSURE_PERCENT = 40
/** The CI backlog limit without a valid setting: the agents' CI slots. */
export const DEFAULT_CI_PENDING = 4
/** The finishing-run cap without a valid setting. */
export const DEFAULT_FINISH_CAP = 2

/** The limits of the load hold, as the old engine's Limits page sets them. */
export interface LoadLimits {
  /** CPU pressure in percent, 0 for off. */
  pressure: number
  /** Pending CI workflows, 0 for off. */
  ci: number
  /** The CPU pressure in percent above which only the focus starts, 0 for off. */
  pressureOther: number
  /** The pending CI workflows above which only the focus starts, 0 for off. */
  ciOther: number
  /** Finishing runs active at once in a held pass, 0 for none through. */
  finishCap: number
}

const percent = type(`number.integer`).atLeast(0).atMost(MAX_PRESSURE_PERCENT)
const count = type(`number.integer`).atLeast(0).atMost(MAX_LOAD_COUNT)
const seen = type(`number.integer`).atLeast(0)

/**
 * The payload of `engine.load_limits.set` (docs/engine-queue.md, "Set the load limits"): the new
 * limits as `value`, CPU pressure from 0 to {@link MAX_PRESSURE_PERCENT} and the rest from 0 to
 * {@link MAX_LOAD_COUNT}, and the limits the caller last saw as `expected`, any whole numbers from
 * 0. Every key is required; any other key, at either level, is refused.
 */
export const LoadLimitsBody = type({
  "+": `reject`,
  value: {
    "+": `reject`,
    pressure: percent,
    ci: count,
    pressureOther: percent,
    ciOther: count,
    finishCap: count,
  },
  expected: {
    "+": `reject`,
    pressure: seen,
    ci: seen,
    pressureOther: seen,
    ciOther: seen,
    finishCap: seen,
  },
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
