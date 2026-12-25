import { describe, it } from "@std/testing/bdd"
import { expect } from "@std/expect"
import { appApprovedMail } from "./app-approved-mail.ts"
import { ENGLISH_READER } from "./mail.ts"

describe("appApprovedMail", () => {
  const mail = () =>
    appApprovedMail({ webAppUrl: "https://app.example.com" }, {
      to: "ann@example.com",
      app: "client.example.org",
      at: new Date("2027-01-02T10:00:00Z"),
      expiresAt: new Date("2027-04-02T10:00:00Z"),
      reader: ENGLISH_READER,
    })

  it("names the app, when it was approved, and what it can read", () => {
    expect(mail().subject).toBe("An app was approved to use your account")
    expect(mail().text).toMatch(
      /client\.example\.org\S? was approved for your account at app\.example\.com on January 2, 2027/,
    )
    expect(mail().text).toContain(
      "It can read the runs, queue and spend of all your groups until April 2, 2027. It can't change anything.",
    )
  })

  it("says where the data goes and how to end the access", () => {
    expect(mail().text).toContain("What it reads is sent to the company behind it.")
    expect(mail().text).toContain("If this wasn't you, revoke its access in your profile")
    expect(mail().text).toContain("Changing it revokes every API token and app.")
    expect(mail().text).toContain("https://app.example.com/profile/api-tokens")
  })
})
