/**
 * The hold on an account after its agent's provider refused one of its runs at the usage limit
 * (spy4x/ringmaster#365): only that account waits, until the reset the refusal names
 * (docs/engine-queue.md, "A refusal at the usage limit"). Pure.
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
