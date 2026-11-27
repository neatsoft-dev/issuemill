/**
 * Why the old engine's tick would start nothing at all now, from the mirror's inputs alone: its
 * `loopStop`, ceiling and `usageStop` checks, in its order. Pure. The load hold comes after them
 * and still lets finishing runs through: `load-hold.ts`.
 *
 * @module
 */
import {
  limitHold,
  noSignIn,
  overBudget,
  SESSION_STOP,
  USAGE_ACCOUNT,
  WEEKLY_STOP,
} from "@domain/engine"
import type { Inputs, Usage } from "./mirror.ts"

export { SESSION_STOP, WEEKLY_STOP }

/** Why nothing starts when no registered project has a lead limit above 0. */
export const NO_FOCUS = `no registered project has a lead limit above 0; set one on the dashboard`

/** Why nothing of {@link USAGE_ACCOUNT} starts in a live pass while its usage cannot be read. */
export const USAGE_UNKNOWN =
  `usage of ${USAGE_ACCOUNT} is unknown, so its projects start nothing until it can be read`

/**
 * Why nothing of Claude account `account` starts in a pass with a live project at `now`, or
 * `null`, in this order: the host has no sign-in for it (`signedIn` false); a limit refusal holds
 * it until `holdUntil`, still ahead (docs/engine-queue.md, "A refusal at the usage limit"); its
 * usage is unknown (`usage` null:
 * missing, stale or ahead), which holds {@link USAGE_ACCOUNT} only, as the old engine stopped on
 * it; its session or weekly usage is high. A high window holds until its reset time, even once the
 * reading is 15 minutes old, since a held account starts no run to report again (`ownUsage` in
 * `own-settings.ts`). Another account's usage comes from its runs alone, so before its first run
 * reports, or 15 minutes after its last with no window held, it is unknown and holds nothing
 * (docs/engine-queue.md, "Accounts"). Pure when `now` is passed; it defaults to the clock.
 */
export function accountStop(
  account: string,
  signedIn: boolean,
  usage: Usage | null,
  holdUntil: Date | null = null,
  now: Date = new Date(),
): string | null {
  if (!signedIn) return noSignIn(account)
  if (holdUntil && holdUntil > now) return limitHold(account, holdUntil.toISOString())
  if (!usage) return account === USAGE_ACCOUNT ? USAGE_UNKNOWN : null
  if (usage.session >= SESSION_STOP) return `session usage of ${account} at ${usage.session}%`
  if (usage.weekly >= WEEKLY_STOP) return `weekly usage of ${account} at ${usage.weekly}%`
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
 * budget; the overall ceiling is reached; session or weekly usage is high. A `live` pass, one with
 * a project off shadow mode, skips the usage checks: it holds each account's projects on that
 * account's sign-in and usage ({@link accountStop}, `Inputs.accountHolds`). So a usage hold on
 * `personal` holds only its own projects, and the other accounts' projects go on.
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
  if (live) return null
  const usage = inputs.usage
  if (usage && usage.session >= SESSION_STOP) return `session usage at ${usage.session}%`
  if (usage && usage.weekly >= WEEKLY_STOP) return `weekly usage at ${usage.weekly}%`
  return null
}
