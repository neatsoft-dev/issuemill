/**
 * The hold on a Claude account after Anthropic refused one of its runs at the usage limit
 * (spy4x/ringmaster-next#365): only that account waits, until the reset the refusal names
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

/**
 * When a refusal at the usage limit at `now` stops holding its account: the reset the refusal
 * names, when it is ahead; else the account's next weekly reset, when it is known; else one hour.
 * Never later than one week after `now`, since no window lasts longer: a malformed reset cannot
 * hold an account for longer than that.
 */
export function limitHoldUntil(named: Date | null, weeklyReset: Date | null, now: Date): Date {
  const latest = now.getTime() + WEEK_MS
  const until = named && named > now
    ? named
    : nextWeeklyReset(weeklyReset, now) ?? new Date(now.getTime() + LIMIT_HOLD_MS)
  return until.getTime() > latest ? new Date(latest) : until
}

/** Why an account's projects wait while a limit refusal holds it, ISO `until`. */
export const limitHold = (account: string, until: string): string =>
  `Anthropic refused a run of ${account} at its usage limit; it waits until ${until}`
