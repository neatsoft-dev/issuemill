/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { type } from "arktype"
import { websiteNumber, WebsiteNumbers, websiteNumbers } from "./numbers.ts"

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
