import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { projectParam } from "./EngineOverviewView.tsx"

describe(`projectParam`, () => {
  it(`decodes what the router leaves encoded`, () => {
    expect(projectParam(`my%2Frepo`)).toBe(`my/repo`)
    expect(projectParam(`seed`)).toBe(`seed`)
  })

  it(`keeps an address that is not valid encoding as written`, () => {
    expect(projectParam(`%E0%A4%A`)).toBe(`%E0%A4%A`)
  })
})
