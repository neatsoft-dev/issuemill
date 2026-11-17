import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineRunPage } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { stopFor } from "./RunView.tsx"

const RUN = { stoppable: true, stop: null } as EngineRunPage

describe(`stopFor`, () => {
  it(`offers Stop run to an administrator only, since the API refuses anyone else`, () => {
    expect(stopFor(UserRole.ADMIN, RUN)).toBe(true)
    expect(stopFor(UserRole.SUPERVISOR, RUN)).toBe(false)
    expect(stopFor(UserRole.OPERATOR, RUN)).toBe(false)
    expect(stopFor(undefined, RUN)).toBe(false)
  })

  it(`offers it only on a run that goes and was not asked to stop yet`, () => {
    const asked = { askedAt: `2026-11-12T10:00:00.000Z`, deadline: null, now: true }
    expect(stopFor(UserRole.ADMIN, { ...RUN, stoppable: false })).toBe(false)
    expect(stopFor(UserRole.ADMIN, { ...RUN, stop: asked })).toBe(false)
  })
})
