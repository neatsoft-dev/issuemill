/**
 * The website's own numbers: Ringmaster's real runs on the owner's machine, counts only, never a
 * project, repository or issue name. `deno task website:numbers` rewrites `numbers.json` from the
 * product's records, and a weekly issue asks for that refresh (docs/website-numbers.md). Costs are
 * at API prices in whole cents; the owner pays by subscription.
 *
 * Every number is optional: a page shows one only through {@link websiteNumber}, which gives it
 * with the dates it covers, or nothing.
 *
 * @module
 */
import { type } from "arktype"
import data from "./numbers.json" with { type: "json" }

/** An engine day, `YYYY-MM-DD`. */
const Day = /^\d{4}-\d{2}-\d{2}$/
const Count = `number.integer >= 0`

/** The shape of `numbers.json`. Unknown keys are refused, so no name slips into the file. */
export const WebsiteNumbers = type({
  "+": `reject`,
  "period?": { "+": `reject`, from: Day, to: Day, days: `number.integer > 0` },
  "runs?": {
    "+": `reject`,
    "total?": Count,
    "done?": Count,
    "parked?": Count,
    "waiting?": Count,
    "blocked?": Count,
    "failed?": Count,
  },
  "projects?": Count,
  "mergedPrs?": {
    "+": `reject`,
    "total?": Count,
    "reviewed?": Count,
    "firstRoundPasses?": Count,
  },
  "costPerMergedPr?": { "+": `reject`, "medianCents?": Count, "p90Cents?": Count },
})
export type WebsiteNumbers = typeof WebsiteNumbers.infer

/** The committed numbers, unchecked here: `numbers.test.ts` checks the file against the shape. */
export const websiteNumbers: WebsiteNumbers = data

/** A number as a page shows it: the value and the engine days it covers, both counted. */
export interface WebsiteNumber {
  value: number
  from: string
  to: string
}

/**
 * The number `pick` takes from the numbers, with its dates, or `undefined` when the file lacks the
 * number or its dates: a page never shows a number without the period it covers.
 *
 * @example
 * ```ts
 * const merged = websiteNumber((n) => n.mergedPrs?.total)
 * // { value: 910, from: "2026-11-06", to: "2026-12-01" } or undefined
 * ```
 */
export function websiteNumber(
  pick: (numbers: WebsiteNumbers) => number | undefined,
  numbers: WebsiteNumbers = websiteNumbers,
): WebsiteNumber | undefined {
  const value = pick(numbers)
  const period = numbers.period
  if (value === undefined || !period) return undefined
  return { value, from: period.from, to: period.to }
}
