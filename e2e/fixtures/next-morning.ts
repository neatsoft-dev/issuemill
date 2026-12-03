/** How far the wall clock of `timeZone` is ahead of UTC at `instant`, in milliseconds. */
function offsetMs(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat(`en-US`, {
      timeZone,
      hourCycle: `h23`,
      year: `numeric`,
      month: `numeric`,
      day: `numeric`,
      hour: `numeric`,
      minute: `numeric`,
      second: `numeric`,
    }).formatToParts(instant).map((part) => [part.type, Number(part.value)]),
  )
  const wall = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
  return wall - Math.floor(instant.getTime() / 1000) * 1000
}

/** 07:00 in `timeZone` on the day `days` after `now`'s day there. */
function morning(now: Date, timeZone: string, days: number): Date {
  const local = new Date(now.getTime() + offsetMs(now, timeZone))
  const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + days, 7)
  // 07:00 is never inside a clock change, so the offset at a first guess is the offset at 07:00.
  const guess = new Date(wall - offsetMs(new Date(wall), timeZone))
  return new Date(wall - offsetMs(guess, timeZone))
}

/**
 * The first 07:00 in `timeZone` after `now`: a digest dated so reads as the next morning, and its
 * 24-hour window still holds whatever happened at `now`.
 */
export function nextMorning(now: Date, timeZone: string): Date {
  const today = morning(now, timeZone, 0)
  return today > now ? today : morning(now, timeZone, 1)
}
