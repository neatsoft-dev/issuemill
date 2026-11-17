import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { canOpenAdmin, canSteerEngine, UserRole } from "./+lib.ts"

describe("canSteerEngine", () => {
  it("lets only an administrator change the engine", () => {
    expect(canSteerEngine(UserRole.VIEWER)).toBe(false)
    expect(canSteerEngine(UserRole.OPERATOR)).toBe(false)
    expect(canSteerEngine(UserRole.SUPERVISOR)).toBe(false)
    expect(canSteerEngine(UserRole.ADMIN)).toBe(true)
  })

  it("refuses a missing role", () => {
    expect(canSteerEngine(undefined)).toBe(false)
    expect(canSteerEngine(null)).toBe(false)
  })
})

describe("canOpenAdmin", () => {
  it("lets an operator and every role above it read the operator area", () => {
    expect(canOpenAdmin(UserRole.VIEWER)).toBe(false)
    expect(canOpenAdmin(UserRole.OPERATOR)).toBe(true)
    expect(canOpenAdmin(UserRole.SUPERVISOR)).toBe(true)
    expect(canOpenAdmin(UserRole.ADMIN)).toBe(true)
  })
})
