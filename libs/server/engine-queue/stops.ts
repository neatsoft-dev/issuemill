/**
 * Why the tick would start nothing at all now: the old engine's `loopStop` and ceiling checks, in
 * its order. Pure. Usage percentages stop nothing: the owner limits spend in dollars. The load
 * hold comes after them and still lets finishing runs through: `load-hold.ts`.
 *
 * @module
 */
import { failureHold, limitHold, noSignIn, pauseHold, signInHold } from "@domain/engine"
import type { AccountPause } from "@server/engine-settings/account-pause.ts"
import type { Inputs } from "./mirror.ts"

/** An account's hold row (`engine_account_holds`): its end, and whether failed leads set it. */
export interface AccountHold {
  until: Date
  /** A hold after two failed lead runs; else a limit refusal's. */
  failures: boolean
  /** The provider refused the account's sign-in; else a limit refusal's. */
  signIn: boolean
}

/** Why nothing starts when no registered project has a lead limit above 0. */
export const NO_FOCUS = `no registered project has a lead limit above 0; set one on the dashboard`

/**
 * Why nothing of account `account` starts in a pass with a live project at `now`, or
 * `null`, in this order: the host has no sign-in for it (`signedIn` false); the owner's `pause` of
 * it with no end or an end still ahead (docs/engine-pause.md, "Pause one account"); `hold` still
 * ahead, after a limit refusal (docs/queue-dispatch.md, "A refusal at the usage limit") or two failed
 * lead runs (docs/engine-pause.md, "A failing account is held"), each with its own text. Its usage
 * percentages hold nothing (docs/queue-dispatch.md, "Accounts"). Pure when `now` is passed; it
 * defaults to the clock.
 */
export function accountStop(
  account: string,
  signedIn: boolean,
  hold: AccountHold | null = null,
  now: Date = new Date(),
  pause: AccountPause | null = null,
): string | null {
  if (!signedIn) return noSignIn(account)
  if (pause && (!pause.until || pause.until > now)) {
    return pauseHold(account, pause.reason, pause.until?.toISOString() ?? null)
  }
  if (!hold || hold.until <= now) return null
  const until = hold.until.toISOString()
  if (hold.signIn) return signInHold(account, until)
  return hold.failures ? failureHold(account, until) : limitHold(account, until)
}

/** The end of a pass whose queue held no queued item, only waiting or no items. */
export const NO_QUEUED_ITEM = `no queued item`

/** The end of a pass that skipped `skipped` queued items and started none. */
export const noneStarted = (skipped: number) => `${skipped} queued item(s) skipped, none started`

/**
 * Why no lead may start, or `null`, checked in this order: paused; the overall ceiling is reached.
 * Money stops no whole pass: a pass with a live project holds each group's projects at that
 * group's daily limit (`Inputs.groupHolds`), and each account's on its sign-in, pause and hold
 * ({@link accountStop}, `Inputs.accountHolds`). {@link NO_FOCUS} is the tick's, after the parked runs, as in the old
 * engine.
 */
export function stopReason(inputs: Inputs): string | null {
  if (inputs.paused) return `paused: ${inputs.paused}`
  const leads = inputs.running.filter((run) => run.lead).length
  if (inputs.ceiling !== null && leads >= inputs.ceiling) {
    return leads === 1 ? `a lead run is active` : `${leads} lead runs are active`
  }
  return null
}
