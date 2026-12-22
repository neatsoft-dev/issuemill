/**
 * The website's own numbers: Issuemill's real runs on the owner's machine, counts only, never a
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
import type { Formatters } from "@spy4x/time/format"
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

/**
 * A formatted amount of money, kept in reading order. Arabic money starts with a right-to-left
 * mark (U+200F), which draws "$US 1,500"; a left-to-right isolate in its place draws "1,500 US$".
 */
function ltrAmount(text: string): string {
  return text.startsWith(`\u200f`) ? `\u2066${text.slice(1)}\u2069` : text
}

/**
 * One amount of `currency`, given in cents, as the page's language writes it: a whole amount
 * without decimals (`$1,500`), any other with two (`$5.01`).
 */
export function money(format: Formatters, cents: number, currency: `USD` | `EUR` = `USD`): string {
  return ltrAmount(format.number(cents / 100, {
    style: `currency`,
    currency,
    // Brazilian Portuguese writes "US$ 1.500", as its hand-written prices do, never "$ 1.500".
    currencyDisplay: format.locale === `pt-BR` ? `symbol` : `narrowSymbol`,
    trailingZeroDisplay: `stripIfInteger`,
  }))
}

/**
 * Every number a page quotes in its text, written by `format` in the page's language, with `from`
 * and `to` for the days they cover. Empty when any number is missing, so a page leaves out the
 * lines that quote them instead of showing a number without its period.
 */
export function websiteValues(
  format: Formatters,
  numbers: WebsiteNumbers = websiteNumbers,
): Record<string, string> {
  const { runs, mergedPrs, costPerMergedPr: cost } = numbers
  const counts = {
    runs: runs?.total,
    done: runs?.done,
    parked: runs?.parked,
    waiting: runs?.waiting,
    blocked: runs?.blocked,
    failed: runs?.failed,
    projects: numbers.projects,
    merged: mergedPrs?.total,
  }
  const cents = { median: cost?.medianCents, p90: cost?.p90Cents }
  const period = numbers.period
  const all = [...Object.values(counts), ...Object.values(cents)]
  if (!period || all.some((value) => value === undefined)) return {}
  return {
    ...Object.fromEntries(
      Object.entries(counts).map(([key, value]) => [key, format.number(value ?? 0)]),
    ),
    median: money(format, cents.median ?? 0),
    p90: money(format, cents.p90 ?? 0),
    from: format.utc().date(period.from),
    to: format.utc().date(period.to),
  }
}
