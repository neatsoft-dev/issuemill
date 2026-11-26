/**
 * Why the old engine's tick would start nothing at all now, from the mirror's inputs alone: its
 * `loopStop`, ceiling and `usageStop` checks, in its order. Pure. The load hold comes after them
 * and still lets finishing runs through: `load-hold.ts`.
 *
 * @module
 */
import { overBudget } from "@domain/engine"
import type { Inputs } from "./mirror.ts"

/** Session usage at or above this percent stops every start. */
export const SESSION_STOP = 90
/** Weekly usage at or above this percent stops every start. */
export const WEEKLY_STOP = 95

/** Why nothing starts when no registered project has a lead limit above 0. */
export const NO_FOCUS = `no registered project has a lead limit above 0; set one on the dashboard`

/** The end of a pass whose queue held no queued item, only waiting or no items. */
export const NO_QUEUED_ITEM = `no queued item`

/** The end of a pass that skipped `skipped` queued items and started none. */
export const noneStarted = (skipped: number) => `${skipped} queued item(s) skipped, none started`

/** Why a pass with a live project starts nothing while its usage cannot be read. */
export const USAGE_UNKNOWN = `usage is unknown, so nothing starts until it can be read`

/** `$12.34` from millionths of a dollar. */
const dollars = (micros: number) => `$${(micros / 1e6).toFixed(2)}`

/**
 * Why no lead may start, or `null`, checked in this order: paused; today's spend reached the daily
 * budget; the overall ceiling is reached; session or weekly usage is high. An unreadable usage
 * stops a `live` pass, one with a project off shadow mode, and no other, as in the old engine.
 * {@link NO_FOCUS} is the tick's, after the parked runs, as in the old engine.
 */
export function stopReason(inputs: Inputs, live = false): string | null {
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
  return live && !usage ? USAGE_UNKNOWN : null
}
