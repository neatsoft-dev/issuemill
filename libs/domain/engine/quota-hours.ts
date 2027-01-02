/**
 * Pure per-local-hour observation recovery from compact {@link QuotaStretch} rows
 * (docs/queue-dispatch.md, "Quota history"). Uses only `Intl.DateTimeFormat` so it handles
 * fractional timezone offsets (`:15`, `:30`, `:45`) and DST fall-back repeated hours without
 * external libraries.
 *
 * @module
 */
import type { QuotaStretch } from "./quota-week.ts"

/** Length of one UTC bucket for which a stretch records its last accepted observation time. */
export const QUOTA_BUCKET_MS = 15 * 60_000

/** One recorded observation or transition inside a local hour. */
export interface LocalHourEvent {
  at: string
  percent: number
  resetsAt: string | null
  refill: boolean
}

/** Recovered observations for one distinct local hour in a requested time zone. */
export interface LocalHourObservation {
  /** UTC ISO start of this local hour, keeping DST fall-back repeated hours distinct. */
  hourStart: string
  /** Local calendar date (`YYYY-MM-DD`) in the requested time zone. */
  localDate: string
  /** Local hour (`0..23`) in the requested time zone. */
  localHour: number
  /** Short offset label from `Intl.DateTimeFormat` (`timeZoneName: "shortOffset"`). */
  offset: string
  /** Exact ISO time of the last accepted observation in this local hour. */
  lastObservedAt: string
  /** Percent used at `lastObservedAt`. */
  percent: number
  /** Reset deadline at `lastObservedAt`, or `null` when unknown. */
  resetsAt: string | null
  /** Ordered observations and transitions inside this local hour. */
  events: LocalHourEvent[]
}

/**
 * Recovers the exact observation timestamps carried by `stretch`.
 *
 * When `quarterEnds` is present, returns `[...quarterEnds, lastAt]` with `complete: true`.
 * When `firstAt` and `lastAt` fall in the same 15-minute UTC bucket, returns `[lastAt]` with
 * `complete: true`. Otherwise (a pre-migration stretch with `quarter_ends IS NULL` spanning
 * multiple buckets), returns only the two exact endpoints `[firstAt, lastAt]` with
 * `complete: false`, never inventing intervening timestamps.
 */
export function stretchObservationTimes(
  stretch: Pick<QuotaStretch, "firstAt" | "lastAt" | "quarterEnds">,
): { times: string[]; complete: boolean } {
  const { firstAt, lastAt, quarterEnds } = stretch
  if (quarterEnds && quarterEnds.length > 0) {
    return { times: [...quarterEnds, lastAt], complete: true }
  }
  const sameBucket = Math.floor(Date.parse(firstAt) / QUOTA_BUCKET_MS) ===
    Math.floor(Date.parse(lastAt) / QUOTA_BUCKET_MS)
  if (sameBucket) {
    return { times: [lastAt], complete: true }
  }
  return { times: [firstAt, lastAt], complete: false }
}

/** Formats an instant into local date/hour/sub-hour parts for `timeZone`. */
function localParts(
  formatter: Intl.DateTimeFormat,
  iso: string,
): {
  hourStart: string
  hourStartMs: number
  localDate: string
  localHour: number
  offset: string
} {
  const ms = Date.parse(iso)
  const parts = formatter.formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ``
  const year = get(`year`)
  const month = get(`month`)
  const day = get(`day`)
  const hour = Number(get(`hour`))
  const minute = Number(get(`minute`))
  const second = Number(get(`second`))
  const offset = get(`timeZoneName`)
  const subMs = ((ms % 1000) + 1000) % 1000
  const hourStartMs = ms - (minute * 60 + second) * 1000 - subMs
  return {
    hourStart: new Date(hourStartMs).toISOString(),
    hourStartMs,
    localDate: `${year}-${month}-${day}`,
    localHour: hour,
    offset,
  }
}

/**
 * Projects `history` stretches onto distinct local hours in `timeZone`, sorted chronologically.
 * Never fabricates entries for hours with no recorded observation, and never invents intervening
 * hours for pre-migration stretches whose `quarterEnds` are missing.
 */
export function recoverLocalHourObservations(
  history: readonly QuotaStretch[],
  timeZone: string,
): LocalHourObservation[] {
  const formatter = new Intl.DateTimeFormat(`en-US`, {
    timeZone,
    year: `numeric`,
    month: `2-digit`,
    day: `2-digit`,
    hour: `2-digit`,
    minute: `2-digit`,
    second: `2-digit`,
    hourCycle: `h23`,
    timeZoneName: `shortOffset`,
  })
  const byHour = new Map<string, LocalHourObservation & { hourStartMs: number }>()
  for (const stretch of history) {
    const { times } = stretchObservationTimes(stretch)
    const eventTimes = stretch.refill && times[0] !== stretch.firstAt
      ? [stretch.firstAt, ...times]
      : times
    for (const at of eventTimes) {
      const { hourStart, hourStartMs, localDate, localHour, offset } = localParts(formatter, at)
      const event: LocalHourEvent = {
        at,
        percent: stretch.percent,
        resetsAt: stretch.resetsAt,
        refill: stretch.refill && at === stretch.firstAt,
      }
      const existing = byHour.get(hourStart)
      if (existing) {
        existing.events.push(event)
        if (Date.parse(at) >= Date.parse(existing.lastObservedAt)) {
          existing.lastObservedAt = at
          existing.percent = stretch.percent
          existing.resetsAt = stretch.resetsAt
        }
      } else {
        byHour.set(hourStart, {
          hourStart,
          hourStartMs,
          localDate,
          localHour,
          offset,
          lastObservedAt: at,
          percent: stretch.percent,
          resetsAt: stretch.resetsAt,
          events: [event],
        })
      }
    }
  }
  return [...byHour.values()]
    .sort((a, b) => a.hourStartMs - b.hourStartMs)
    .map(({ hourStartMs: _, ...rest }) => rest)
}
