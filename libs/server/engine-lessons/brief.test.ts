/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { leadBrief, retroBrief } from "./brief.ts"
import { FULL_ITEM, KINDS, OLD_PLACES, PLAIN_ITEM, TEMPLATE } from "./testing/facts.ts"
import { LEAD_EMPTY, LEAD_FULL, LEAD_PLAIN, RETRO_EMPTY, RETRO_FULL } from "./testing/golden.ts"

Deno.test(`a lead brief with every optional line is the old engine's, byte for byte`, () => {
  expect(leadBrief(TEMPLATE, FULL_ITEM, KINDS)).toBe(LEAD_FULL)
})

Deno.test(`a lead brief with no reason, handoff or stale claim is the old engine's`, () => {
  expect(leadBrief(TEMPLATE, PLAIN_ITEM, KINDS)).toBe(LEAD_PLAIN)
})

Deno.test(`a lead brief with no open lessons says None yet, as the old engine's`, () => {
  expect(leadBrief(TEMPLATE, PLAIN_ITEM, [])).toBe(LEAD_EMPTY)
})

Deno.test(`a lead brief carries the five kinds with the most minutes and no more`, () => {
  const brief = leadBrief(TEMPLATE, PLAIN_ITEM, KINDS)
  expect(brief).toContain(`- docs:`)
  expect(brief).not.toContain(`- sixth:`)
})

Deno.test(`an empty reason or handoff adds no line, as in the old engine`, () => {
  expect(leadBrief(TEMPLATE, { ...PLAIN_ITEM, reason: ``, handoff: `` }, [])).toBe(LEAD_EMPTY)
})

Deno.test(`a retro brief fills its places and carries every kind, as the old engine's`, () => {
  expect(retroBrief(TEMPLATE, OLD_PLACES, KINDS)).toBe(RETRO_FULL)
})

Deno.test(`a retro brief with no open lessons says None yet, as the old engine's`, () => {
  expect(retroBrief(TEMPLATE, OLD_PLACES, [])).toBe(RETRO_EMPTY)
})
