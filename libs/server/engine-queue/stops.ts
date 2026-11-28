/**
 * Why the tick would start nothing at all now: the old engine's `loopStop` and ceiling checks, in
 * its order. Pure. Usage percentages stop nothing: the owner limits spend in dollars. The load
 * hold comes after them and still lets finishing runs through: `load-hold.ts`.
 *
 * @module
 */
import { limitHold, noSignIn, overBudget } from "@domain/engine"
import type { Inputs } from "./mirror.ts"

/** Why nothing starts when no registered project has a lead limit above 0. */
export const NO_FOCUS = `no registered project has a lead limit above 0; set one on the dashboard`

/**
 * Why nothing of Claude account `account` starts in a pass with a live project at `now`, or
 * `null`, in this order: the host has no sign-in for it (`signedIn` false); a limit refusal holds
 * it until `holdUntil`, still ahead (docs/engine-queue.md, "A refusal at the usage limit"). Its
 * usage percentages hold nothing (docs/engine-queue.md, "Accounts"). Pure when `now` is passed; it
 * defaults to the clock.
 */
export function accountStop(
  account: string,
  signedIn: boolean,
  holdUntil: Date | null = null,
  now: Date = new Date(),
): string | null {
  if (!signedIn) return noSignIn(account)
  if (holdUntil && holdUntil > now) return limitHold(account, holdUntil.toISOString())
  return null
}

/** The end of a pass whose queue held no queued item, only waiting or no items. */
export const NO_QUEUED_ITEM = `no queued item`

/** The end of a pass that skipped `skipped` queued items and started none. */
export const noneStarted = (skipped: number) => `${skipped} queued item(s) skipped, none started`

/** `$12.34` from millionths of a dollar. */
const dollars = (micros: number) => `$${(micros / 1e6).toFixed(2)}`

/**
 * Why no lead may start, or `null`, checked in this order: paused; today's spend reached the daily
 * budget; the overall ceiling is reached. A pass with a live project also holds each account's
 * projects on that account's sign-in and refusal hold ({@link accountStop},
 * `Inputs.accountHolds`). {@link NO_FOCUS} is the tick's, after the parked runs, as in the old
 * engine.
 */
export function stopReason(inputs: Inputs): string | null {
  if (inputs.paused) return `paused: ${inputs.paused}`
  if (overBudget(inputs.spentMicros, inputs.budgetUsd)) {
    return `today's ${dollars(inputs.spentMicros)} reached the $${inputs.budgetUsd} budget`
  }
  const leads = inputs.running.filter((run) => run.lead).length
  if (inputs.ceiling !== null && leads >= inputs.ceiling) {
    return leads === 1 ? `a lead run is active` : `${leads} lead runs are active`
  }
  return null
}
