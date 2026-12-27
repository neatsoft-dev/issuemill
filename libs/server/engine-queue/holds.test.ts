import { expect } from "@std/expect"
import { accountHeld, groupHeld, projectHold, projectStopped } from "./holds.ts"
import { inputs } from "./testing/inputs.ts"

Deno.test(`a project is held by its stop first, then its account, then its group's limit`, () => {
  const accounts = new Map([[`shop`, `work`], [`seed`, `home`]])
  const accountHolds = new Map([[`work`, `limit reached`]])
  const groupHolds = new Map([[`shop`, `spent today`], [`seed`, `spent today`]])
  const stops = new Map([[`shop`, `broken CI`]])
  const held = inputs({ accounts, accountHolds, groupHolds })
  expect(projectHold({ ...held, stops }, `shop`)).toBe(projectStopped(`broken CI`))
  expect(projectHold(held, `shop`)).toBe(accountHeld(`limit reached`))
  expect(projectHold(held, `seed`)).toBe(groupHeld(`spent today`))
  expect(projectHold(inputs({ accounts }), `shop`)).toBe(null)
})
