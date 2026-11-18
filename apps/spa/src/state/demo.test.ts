import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { signInEntries, siteOriginOf } from "./demo.ts"

describe("signInEntries", () => {
  it("offers no guest entry on an invitation-only instance, even when guest is unset", () => {
    expect(signInEntries({ signUp: false })).toEqual({ guestMode: false, signUpOpen: false })
    expect(signInEntries({ signUp: false, guest: true }).guestMode).toBe(false)
  })

  it("keeps guests off when sign-up is open but guest accounts are off", () => {
    expect(signInEntries({ signUp: true, guest: false })).toEqual({
      guestMode: false,
      signUpOpen: true,
    })
  })

  it("offers both entries when the file says nothing", () => {
    expect(signInEntries({})).toEqual({ guestMode: true, signUpOpen: true })
  })
})

describe("siteOriginOf", () => {
  it("is the website's HTTPS origin, plain HTTP only in development, and nothing without a host", () => {
    expect(siteOriginOf("www.example.com", "prod")).toBe("https://www.example.com")
    expect(siteOriginOf("seed.localhost", "dev")).toBe("http://seed.localhost")
    expect(siteOriginOf("", "prod")).toBe(null)
    expect(siteOriginOf(undefined, "prod")).toBe(null)
    expect(siteOriginOf("https://www.example.com", "prod")).toBe(null)
  })
})
