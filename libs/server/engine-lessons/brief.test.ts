/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { retroBrief } from "./brief.ts"
import { KINDS, OLD_PLACES, TEMPLATE } from "./testing/facts.ts"
import { RETRO_EMPTY, RETRO_FULL } from "./testing/golden.ts"

Deno.test(`a retro brief fills its places and carries every kind, as the old engine's`, () => {
  expect(retroBrief(TEMPLATE, OLD_PLACES, KINDS)).toBe(RETRO_FULL)
})

Deno.test(`a retro brief with no open lessons says None yet, as the old engine's`, () => {
  expect(retroBrief(TEMPLATE, OLD_PLACES, [])).toBe(RETRO_EMPTY)
})
