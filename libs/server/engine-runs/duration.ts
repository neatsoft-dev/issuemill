/**
 * Durations as the CLI takes them: `90`, `90s`, `30m`, `2h` or `1d`.
 *
 * @module
 */

/** The longest deadline a run may have: one week. */
export const MAX_DURATION_SEC = 7 * 86_400

const UNIT_SEC: Record<string, number> = { "": 1, s: 1, m: 60, h: 3_600, d: 86_400 }

/** Seconds from `90`, `90s`, `30m`, `2h` or `1d`; throws on anything else, zero, or over a week. */
export function parseDuration(text: string): number {
  const match = /^(\d{1,7})([smhd]?)$/.exec(text)
  if (!match) throw new Error(`not a duration: ${text.slice(0, 40)}`)
  const seconds = Number(match[1]) * UNIT_SEC[match[2]]
  if (seconds < 1 || seconds > MAX_DURATION_SEC) {
    throw new Error(`a duration is 1 second to 7 days: ${text}`)
  }
  return seconds
}
