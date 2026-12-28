import { expect } from "@std/expect"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import { designRefusal, type DesignState } from "./design-approval.ts"

const STATES: DesignState[] = [`none`, `unanswered`, `approved`, `changes`, `note`]

Deno.test(`a run that did not end done is never refused`, () => {
  for (const status of [RunStatus.Blocked, RunStatus.Failed, RunStatus.Parked]) {
    for (const state of STATES) expect(designRefusal(status, true, state)).toBeNull()
  }
})

Deno.test(`a done run on an issue without the design label is never refused`, () => {
  for (const state of STATES) expect(designRefusal(RunStatus.Done, false, state)).toBeNull()
})

Deno.test(`a done design run is refused unless its current decision is approved`, () => {
  const refusal = (state: DesignState) => designRefusal(RunStatus.Done, true, state)
  expect(refusal(`none`)).toBeNull()
  expect(refusal(`approved`)).toBeNull()
  expect(refusal(`unanswered`)).toBe(`design not approved: the decision has no answer`)
  expect(refusal(`changes`)).toBe(`design not approved: the owner asked for changes`)
  expect(refusal(`note`)).toBe(
    `design not approved: the owner answered with a note, not Approve`,
  )
})
