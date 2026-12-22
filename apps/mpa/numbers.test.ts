import { expect } from "@std/expect"
import { type } from "arktype"
import { websiteNumber, WebsiteNumbers, websiteNumbers, websiteValues } from "./numbers.ts"
import { createFormatters } from "@spy4x/time/format"

/** Every string in `value`, however deep. */
function strings(value: unknown): string[] {
  if (typeof value === `string`) return [value]
  if (value === null || typeof value !== `object`) return []
  return Object.values(value).flatMap(strings)
}

Deno.test(`the committed numbers fit the website's shape`, () => {
  const checked = WebsiteNumbers(websiteNumbers)
  if (checked instanceof type.errors) throw new Error(checked.summary)
  expect(websiteNumbers.period).toBeDefined()
})

Deno.test(`the committed numbers hold no name, only counts and dates`, () => {
  for (const text of strings(websiteNumbers)) expect(text).toMatch(/^\d{4}-\d{2}-\d{2}$/)
})

Deno.test(`the shape refuses a key it does not know, so no name slips in`, () => {
  expect(WebsiteNumbers({ projects: 3, repos: [`spy4x/seed`] })).toBeInstanceOf(type.errors)
  expect(WebsiteNumbers({ runs: { done: 1, byProject: { seed: 1 } } })).toBeInstanceOf(type.errors)
  expect(WebsiteNumbers({ costPerMergedPr: { medianCents: 5.03 } })).toBeInstanceOf(type.errors)
  expect(WebsiteNumbers({ period: { from: `last week`, to: `2026-12-01`, days: 1 } }))
    .toBeInstanceOf(type.errors)
})

Deno.test(`a number comes with the dates it covers`, () => {
  const numbers = { period: { from: `2026-11-06`, to: `2026-12-01`, days: 26 }, projects: 12 }
  expect(websiteNumber((n) => n.projects, numbers)).toEqual({
    value: 12,
    from: `2026-11-06`,
    to: `2026-12-01`,
  })
})

Deno.test(`a number the file lacks, or one without dates, is not shown`, () => {
  const period = { from: `2026-11-06`, to: `2026-12-01`, days: 26 }
  expect(websiteNumber((n) => n.mergedPrs?.total, { period })).toBeUndefined()
  expect(websiteNumber((n) => n.projects, { projects: 12 })).toBeUndefined()
})

const german = createFormatters({ locale: `de`, timeZone: `America/Los_Angeles` })

Deno.test(`a page's values write every number in its language, with the days in UTC`, () => {
  const values = websiteValues(german)
  expect(values.runs).toBe(new Intl.NumberFormat(`de`).format(websiteNumbers.runs?.total ?? -1))
  expect(values.from).toBe(german.utc().date(websiteNumbers.period?.from ?? ``))
  expect(values.from).not.toBe(german.date(websiteNumbers.period?.from ?? ``))
  expect(values.median).toMatch(/\$/)
})

Deno.test(`the median and p90 costs keep their reading order in Arabic only`, () => {
  const arabic = createFormatters({ locale: `ar`, timeZone: `UTC` })
  const { median, p90 } = websiteValues(arabic)
  for (const amount of [median, p90]) {
    expect(amount).toMatch(/^\u2066\d[\d.,]*\u00a0US\$\u2069$/)
    expect(amount).not.toContain(`\u200f`)
  }
  expect(websiteValues(german).median).toBe(
    new Intl.NumberFormat(`de`, { style: `currency`, currency: `USD` })
      .format((websiteNumbers.costPerMergedPr?.medianCents ?? NaN) / 100),
  )
  const english = createFormatters({ locale: `en`, timeZone: `UTC` })
  expect(websiteValues(english).p90).toBe(
    new Intl.NumberFormat(`en`, { style: `currency`, currency: `USD` })
      .format((websiteNumbers.costPerMergedPr?.p90Cents ?? NaN) / 100),
  )
})

Deno.test(`a page's values are empty when any number is missing`, () => {
  const { projects: _, ...rest } = websiteNumbers
  expect(websiteValues(german, rest)).toEqual({})
})
