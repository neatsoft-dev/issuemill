/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { followUpCause } from "./follow-up.ts"

Deno.test(`a fresh item without a merge or a handoff has no cause`, () => {
  expect(followUpCause(undefined, undefined)).toBe(null)
})

Deno.test(`an item carrying a handoff is a handoff follow-up`, () => {
  expect(followUpCause(undefined, `Next: merge.`)).toBe(`handoff`)
})

Deno.test(`a merge whose watch passed with steps after it is a merge follow-up, before its handoff`, () => {
  expect(followUpCause({ after: true }, `Next: release.`)).toBe(`merge`)
})

Deno.test(`a merge whose watch stopped is a stopped-merge follow-up, before its handoff`, () => {
  expect(followUpCause({ after: false }, `Next: fix CI.`)).toBe(`merge-stopped`)
})
