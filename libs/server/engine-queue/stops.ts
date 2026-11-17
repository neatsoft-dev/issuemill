/**
 * Why the old engine's tick would start nothing at all now, from the mirror's inputs alone: its
 * `loopStop`, ceiling, `usageStop` and `loadStop` checks, in its order. Pure.
 *
 * @module
 */
import { overBudget } from "@domain/engine"
import type { Inputs } from "./mirror.ts"

/** Session usage at or above this percent stops every start. */
export const SESSION_STOP = 90
/** Weekly usage at or above this percent stops every start. */
export const WEEKLY_STOP = 95

/** The machine's 1-minute load average and its CPU count. */
export interface Load {
  average: number
  cpus: number
}

/**
 * The load `/proc/loadavg`'s text holds (its first number) with `cpus`, or `null` when there is no
 * such text or number: an unreadable load never stops a tick, as in the old engine.
 */
export function loadOf(text: string | null, cpus: number): Load | null {
  const average = parseFloat(text ?? ``)
  return Number.isNaN(average) ? null : { average, cpus }
}

/** Why nothing starts when no registered project has a lead limit above 0. */
export const NO_FOCUS = `no registered project has a lead limit above 0; set one on the dashboard`

/** `$12.34` from millionths of a dollar. */
const dollars = (micros: number) => `$${(micros / 1e6).toFixed(2)}`

/**
 * Why no lead may start, or `null`, checked in this order: paused; today's spend reached the daily
 * budget; the overall ceiling is reached; session or weekly usage is high (an unreadable usage
 * stops nothing); the 1-minute load average is above the CPU count (an unreadable `load` stops
 * nothing). {@link NO_FOCUS} is the tick's, after the parked runs, as in the old engine.
 */
export function stopReason(inputs: Inputs, load: Load | null): string | null {
  if (inputs.paused) return `paused: ${inputs.paused}`
  if (overBudget(inputs.spentMicros, inputs.budgetUsd)) {
    return `today's ${dollars(inputs.spentMicros)} reached the $${inputs.budgetUsd} budget`
  }
  const leads = inputs.running.filter((run) => run.lead).length
  if (inputs.ceiling !== null && leads >= inputs.ceiling) {
    return leads === 1 ? `a lead run is active` : `${leads} lead runs are active`
  }
  const usage = inputs.usage
  if (usage && usage.session >= SESSION_STOP) return `session usage at ${usage.session}%`
  if (usage && usage.weekly >= WEEKLY_STOP) return `weekly usage at ${usage.weekly}%`
  if (load && load.average > load.cpus) return `load average ${load.average} over ${load.cpus} CPUs`
  return null
}
