/**
 * The hold on an account after its agent's provider refused one of its runs at the usage limit
 * (spy4x/ringmaster#365): only that account waits, until the reset the refusal names
 * (docs/queue-dispatch.md, "A refusal at the usage limit"). Pure.
 *
 * @module
 */

/** The length of the weekly window. */
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000
/** How long a refusal holds its account when it names no reset and the weekly reset is unknown. */
export const LIMIT_HOLD_MS = 60 * 60 * 1000

/**
 * The next weekly reset after `now`, from any reset `known` of the same account: a reset in the
 * past is moved on by whole weeks, since the window repeats every seven days. `null` stays `null`.
 */
export function nextWeeklyReset(known: Date | null, now: Date): Date | null {
  if (!known) return null
  const behind = now.getTime() - known.getTime()
  if (behind < 0) return known
  return new Date(known.getTime() + (Math.floor(behind / WEEK_MS) + 1) * WEEK_MS)
}

/** Weekly usage, in percent, at which the weekly window is full and may be the one that refused. */
export const WEEKLY_FULL = 100

/** What a refusal and its account's last usage reading tell about when the refusal ends. */
export interface LimitClues {
  /** The reset the refusal names, `null` when it names none. */
  named: Date | null
  /** The reading's weekly usage in percent, `null` without a reading. */
  weekly: number | null
  /** The reading's session reset, `null` when unknown. */
  sessionReset: Date | null
  /** A weekly reset of the account: the reading's, else one an earlier event named. */
  weeklyReset: Date | null
}

/**
 * When a refusal at the usage limit settled at `now` stops holding its account, or `null` for no
 * hold. A named reset holds until it, and holds nothing once past: that window has reset. With no
 * named reset, the window that is not full tells which one refused: when the reading shows the
 * weekly window under {@link WEEKLY_FULL} and a session reset ahead, the session refused, and the
 * hold lasts until that reset, whatever the session's own percent; else the account's next weekly
 * reset, when known; else one hour. Never later than one week after `now`, since no window lasts
 * longer: a malformed reset cannot hold an account for longer than that.
 */
export function limitHoldUntil(clues: LimitClues, now: Date): Date | null {
  const { named, weekly, sessionReset, weeklyReset } = clues
  if (named) return named > now ? capped(named, now) : null
  if (weekly !== null && weekly < WEEKLY_FULL && sessionReset && sessionReset > now) {
    return capped(sessionReset, now)
  }
  return capped(
    nextWeeklyReset(weeklyReset, now) ?? new Date(now.getTime() + LIMIT_HOLD_MS),
    now,
  )
}

/** `until`, or one week after `now` when that is earlier. */
const capped = (until: Date, now: Date): Date =>
  until.getTime() > now.getTime() + WEEK_MS ? new Date(now.getTime() + WEEK_MS) : until

/** Why an account's projects wait while a limit refusal holds it, ISO `until`. */
export const limitHold = (account: string, until: string): string =>
  `A run of ${account} hit its usage limit; it waits until ${until}`

/** Why an account's projects wait while a sign-in refusal holds it, ISO `until`. */
export const signInHold = (account: string, until: string): string =>
  `${account} needs a sign-in: its provider refused access; it waits until ${until}`

/**
 * Why an account's projects wait after two of its lead runs failed in a row (spy4x/issuemill#937),
 * ISO `until`.
 */
export const failureHold = (account: string, until: string): string =>
  `two lead runs of ${account} failed in a row; it waits until ${until}`

/** Why an account's projects wait while the owner pauses it, ISO `until`, `null` for no end. */
export const pauseHold = (account: string, reason: string, until: string | null): string =>
  `${account} is paused: ${reason}; it waits until ${until ?? `it is resumed`}`

/** Why a group's projects and accounts wait while the owner pauses it, ISO `until`, `null` for no end. */
export const groupPauseStop = (name: string, reason: string, until: string | null): string =>
  `group ${name} is paused: ${reason}; it waits until ${until ?? `it is resumed`}`

/** The length of the weekly window in minutes, as providers report it. */
export const WEEKLY_MINUTES = WEEK_MS / 60_000
/** How far a window's reset may sit from a hold's end and still be the same reset. */
const RESET_TOLERANCE_MS = 2 * 60 * 1000

/** One window of a plan limit; `null` is what the provider did not say. */
export interface LimitWindow {
  percent: number
  durationMins: number | null
  resetsAt: Date | null
}

/** One limit of a plan: its windows, and whether the provider says it is used up. */
export interface LimitSnapshot {
  windows: LimitWindow[]
  limitReached: boolean
  spendControlReached: boolean
}

/** A plan's limits as read now: the main one, and every other the provider lists. */
export interface PlanLimits {
  ordinaryUsageAllowed: boolean | null
  main: LimitSnapshot
  others: LimitSnapshot[]
}

/**
 * Whether `limits` report an allowed plan with no limit or spend control reached in any snapshot.
 * Codex requires `ordinaryUsageAllowed === true` before a lower weekly reading counts as a refill.
 */
export function codexRefillAllowed(limits: PlanLimits): boolean {
  return limits.ordinaryUsageAllowed === true &&
    [limits.main, ...limits.others].every((snapshot) =>
      !snapshot.limitReached && !snapshot.spendControlReached
    )
}

/**
 * Whether `limits`, read at `now`, end the wait of a hold until `until` early. The provider must say
 * ordinary use is allowed: Codex's source says an unknown answer must not be read as a recovery from
 * percentages or resets. The main limit must have a weekly window that resets after `until`, and
 * every window room and a reset ahead that is not the hold's end. A hold that waits for the session
 * window also ends when the provider allows use and no longer lists that window.
 */
export function holdRefilled(limits: PlanLimits, until: Date, now: Date): boolean {
  if (!codexRefillAllowed(limits)) return false
  const open = [limits.main, ...limits.others].every((snapshot) =>
    snapshot.windows.every(({ percent, resetsAt }) =>
      percent < WEEKLY_FULL && resetsAt !== null && resetsAt > now &&
      // A window ending with the hold is still the one that refused.
      Math.abs(resetsAt.getTime() - until.getTime()) > RESET_TOLERANCE_MS
    )
  )
  return open &&
    limits.main.windows.some(({ durationMins, resetsAt }) =>
      durationMins === WEEKLY_MINUTES && resetsAt !== null && resetsAt > until
    )
}
