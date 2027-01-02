/**
 * Structured, group-scoped calendar-day digest records computed without an AI model call.
 * Both the visual Day page and trend views read these records.
 *
 * @module
 */
import { type } from "arktype"
import type { Provider } from "./provider.ts"

/** How many days one page of the list holds. */
export const DAILY_DIGEST_PAGE_SIZE = 30

/** One coding agent provider's totals inside a group's calendar day. */
export interface DailyDigestProvider {
  provider: Provider
  connected: boolean
  /** Estimated API value in millionths of a dollar for runs started in the day. */
  spendMicros: number
  /** Billed cash spend when tracked separately; `null` when unknown. */
  billedCashMicros: number | null
  /** Number of started runs whose final cost is still pending (using estimate). */
  pendingEstimateCount: number
  /** Sum of estimates for started runs whose final cost is still pending. */
  pendingEstimateMicros: number
  /** Runs started on this provider in the group during the day. */
  runCount: number
  /** Distinct issues closed in this group whose finished lead run used this provider. */
  closedIssueCount: number
  /** Accounts in this group on this provider that share a quota cap. */
  sharedCapAccounts: string[]
}

/** One finished run listed on a project inside a calendar day. */
export interface DailyDigestRun {
  id: string
  issue: string | null
  title: string | null
  status: string
  provider: Provider | null
  costMicros: number | null
  costIsEstimate: boolean
  durationSec: number | null
  startedAt: string
  endedAt: string
}

/** One project worked on inside a group's calendar day. */
export interface DailyDigestProject {
  project: string
  /** Distinct issues (excluding PRs) closed in this project during the day. */
  closedCount: number
  /** Open issues remaining at the day boundary; `null` when historical snapshot is unknown. */
  remainingCount: number | null
  /** Runs for this project that finished within `[windowStart, windowEnd)`. */
  runs: DailyDigestRun[]
}

/** One group's stored structured record for one engine calendar day (`daily_digests.record`). */
export interface DailyDigestRecord {
  date: string
  groupId: string
  groupName: string
  windowStart: string
  windowEnd: string
  spendMicros: number
  billedCashMicros: number | null
  pendingEstimateCount: number
  pendingEstimateMicros: number
  limitUsd: number
  heldAt: string | null
  previousDaySpendMicros: number | null
  providers: DailyDigestProvider[]
  projects: DailyDigestProject[]
}

/** One calendar day in the list endpoint (`GET /api/engine/days`). */
export interface DailyDigestListRow {
  date: string
  windowStart: string
  windowEnd: string
  spendMicros: number
  billedCashMicros: number | null
  pendingEstimateCount: number
  closedIssueCount: number
  runCount: number
  groupCount: number
}

/** One page of the days list (`GET /api/engine/days`). */
export interface DailyDigestList {
  days: DailyDigestListRow[]
  next: string | null
}

/** Per-group spend summary included on a Day page. */
export interface DailyDigestPageGroup {
  id: string
  name: string
  spendMicros: number
  limitUsd: number
  heldAt: string | null
}

/** One Day page payload (`GET /api/engine/days/:date`), strictly filtered to the viewer's scope. */
export interface DailyDigestPage {
  date: string
  windowStart: string
  windowEnd: string
  previousDate: string | null
  nextDate: string | null
  empty: boolean
  spend: {
    spendMicros: number
    billedCashMicros: number | null
    pendingEstimateCount: number
    pendingEstimateMicros: number
    limitUsd: number
    heldAt: string | null
    previousDaySpendMicros: number | null
  }
  providers: DailyDigestProvider[]
  projects: DailyDigestProject[]
  groups: DailyDigestPageGroup[]
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Whether `value` is a valid `YYYY-MM-DD` calendar date (rejects e.g. `2026-02-30`). */
export function isIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false
  const [y, m, d] = value.split(`-`).map(Number)
  const parsed = new Date(Date.UTC(y, m - 1, d))
  return parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
}

/** Path parameter validator for `/days/:date`. */
export const DailyDigestDateParam = type(`string`).narrow((value, ctx) =>
  isIsoCalendarDate(value) ? true : ctx.mustBe(`a valid YYYY-MM-DD calendar date`)
)

/** Query validator for `GET /days`. */
export const DailyDigestListQuery = type({
  "group?": `string.uuid`,
  "before?": type(`string`).narrow((value, ctx) =>
    isIsoCalendarDate(value) ? true : ctx.mustBe(`a valid YYYY-MM-DD calendar date`)
  ),
})

/** Query validator for `GET /days/:date`. */
export const DailyDigestPageQuery = type({
  "group?": `string.uuid`,
})
