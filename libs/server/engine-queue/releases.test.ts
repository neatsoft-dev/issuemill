import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { KINDS } from "./cli.ts"
import { DecisionKind } from "./queue.ts"

Deno.test(`historical release decisions keep their numbers and output names`, () => {
  expect(DecisionKind.WouldHoldRelease).toBe(12)
  expect(DecisionKind.WouldReleaseStep).toBe(13)
  expect(KINDS[DecisionKind.WouldHoldRelease]).toBe(`would_hold_release`)
  expect(KINDS[DecisionKind.WouldReleaseStep]).toBe(`would_release_step`)
})
