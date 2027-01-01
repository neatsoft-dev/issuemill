import { expect } from "@std/expect"
import { accountHeld, groupHeld, projectHold, projectStopped } from "./holds.ts"
import { inputs } from "./testing/inputs.ts"

Deno.test(`a project is held by its stop first, then its group's accounts, then its group's limit`, () => {
  const accountHolds = new Map([[`shop`, `limit reached`]])
  const groupHolds = new Map([[`shop`, `spent today`], [`seed`, `spent today`]])
  const stops = new Map([[`shop`, `broken CI`]])
  const held = inputs({ accountHolds, groupHolds })
  expect(projectHold({ ...held, stops }, `shop`)).toBe(projectStopped(`broken CI`))
  expect(projectHold(held, `shop`)).toBe(accountHeld(`limit reached`))
  expect(projectHold(held, `seed`)).toBe(groupHeld(`spent today`))
  expect(projectHold(inputs(), `shop`)).toBe(null)
})
