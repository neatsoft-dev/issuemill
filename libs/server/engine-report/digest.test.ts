/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { digestText, QUOTE_MAX, quoted } from "./digest.ts"
import { FULL, QUIET } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

Deno.test(`a day with every section gives the old engine's text`, () => {
  expect(digestText(FULL)).toBe(FULL_TEXT)
})

Deno.test(`an empty day says none, the loop is running and gh could not be read`, () => {
  expect(digestText(QUIET)).toBe(QUIET_TEXT)
})

Deno.test(`good news alone fills the achievements without a none line`, () => {
  const text = digestText({ ...FULL, done: [] })
  expect(text).toContain(`Achievements\n- run ${FULL.runs[1].id} wrote "Budgets ship today"\n`)
  expect(text).not.toContain(`- none`)
})

Deno.test(`an empty obstacle list leaves the section out`, () => {
  expect(digestText({ ...QUIET, obstacles: [] })).not.toContain(`Obstacles`)
})

Deno.test(`quoted text stays on one line and within the quote limit`, () => {
  const text = quoted(`r1`, `a\n- fake line "x"\t${`y`.repeat(QUOTE_MAX * 2)}`)
  expect(text).not.toContain(`\n`)
  expect(text.startsWith(`run r1 wrote "a - fake line \\"x\\" y`)).toBe(true)
  expect(JSON.parse(text.slice(`run r1 wrote `.length))).toHaveLength(QUOTE_MAX)
})
