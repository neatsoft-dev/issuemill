import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expectFitsInLanguages, expectNotCovered } from "@jsr/spy4x__preact-playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { signUpWithCode } from "./fixtures/sign-up.ts"
import { stubSlack } from "./fixtures/slack.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"

/**
 * Slack in Profile, Notifications, with the API's Slack routes answered in the browser: a person
 * adds a workspace, comes back from Slack, picks a channel and disconnects. The routes themselves
 * are covered by `apps/api/routes/slack.test.ts` and the Slack integration test.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

/** Runs `use` with a new account, which is removed afterwards. */
async function withAccount(request: APIRequestContext, use: (email: string) => Promise<void>) {
  const email = `e2e-slack-${uuidV7().slice(-8)}@example.com`
  try {
    const response = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
      headers,
      data: { email, password },
    })
    expect(response.ok(), await response.text()).toBe(true)
    await use(email)
  } finally {
    const response = await request.post(`${appBase}/api/test/cleanup-user`, {
      data: { login: email },
    })
    expect.soft(response.status(), await response.text()).toBe(200)
  }
}

const card = (page: Page) => page.locator("[data-e2e=slack]")
const picker = (page: Page) => card(page).getByRole("combobox")
const line = (page: Page) => page.locator("[data-e2e=slack-line]")

/** The card fits, the page does not scroll sideways, and every control is 44 px tall. */
async function expectFits(page: Page, language: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 })
  await expectFitsInLanguages(page, {
    languages: [language],
    width,
    open: () => Promise.resolve(),
    target: card,
  })
  const problems = await card(page).evaluate((element) => {
    const found: string[] = []
    const page = document.documentElement
    if (page.scrollWidth > page.clientWidth) found.push(`the page scrolls sideways`)
    const controls = [...element.querySelectorAll(`a, button, input`)]
    if (controls.length === 0) found.push(`no control in the card`)
    for (const control of controls) {
      const { height, width } = control.getBoundingClientRect()
      if (width > 0 && height < 44) found.push(`${control.outerHTML.slice(0, 80)}: ${height} px`)
    }
    return found
  })
  expect(problems, `${language} at ${width} px`).toEqual([])
}

async function expectAccessible(page: Page): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include("[data-e2e=slack]")
    .withTags(WCAG_TAGS).analyze()
  expect(violations.flatMap(({ id, nodes }) => nodes.map((node) => `${id}: ${node.target}`)))
    .toEqual([])
}

test("a person back from Slack picks a channel by keyboard, and it is kept after a reload", async ({ page, request }) => {
  await withAccount(request, async (email) => {
    await signIn(page, email, password)
    const stub = await stubSlack(page, false)
    await page.setViewportSize({ width: 390, height: 844 })
    await gotoApp(page, "/profile/notifications", card(page))
    await expect(card(page)).toContainText("Not connected")
    await expect(page.locator("[data-e2e=slack-add]")).toHaveAttribute("href", "/api/slack/install")
    await expectFits(page, "en", 390)
    await expectAccessible(page)

    stub.installs = [{ id: uuidV7(), teamName: "Acme", channelId: null }]
    await gotoApp(page, "/profile?slack=installed", card(page))
    await expect(page).toHaveURL(/\/profile\/notifications$/)
    await expect(picker(page)).toBeFocused()
    await expect(picker(page)).toBeInViewport()
    await expect(line(page)).toHaveText("Only public channels are listed.")

    await picker(page).press("ArrowDown")
    const options = page.getByRole("option")
    await expect(options.first()).toBeVisible()
    // The list ends below the card, which must not cut it off.
    await expectNotCovered(options.nth(3))
    await picker(page).pressSequentially("#gen")
    await expect(options).toHaveCount(1)
    await picker(page).press("ArrowDown")
    await picker(page).press("Enter")
    await expect(line(page)).toContainText("Issuemill can post in")
    await expect(picker(page)).toHaveValue(/#general/)
    await expectFits(page, "en", 390)
    await expectAccessible(page)

    await gotoApp(page, "/profile/notifications", card(page))
    await expect(picker(page)).toHaveValue(/#general/)
  })
})

test("in a workspace with 150 channels a person finds one past the 100 the list draws", async ({ page, request }) => {
  await withAccount(request, async (email) => {
    await signIn(page, email, password)
    await stubSlack(page, true, 150)
    await page.setViewportSize({ width: 390, height: 844 })
    await gotoApp(page, "/profile/notifications", card(page))
    const capped = page.locator("[data-e2e=slack-capped]")
    const options = page.getByRole("option")

    await expectNotCovered(capped)
    await picker(page).click()
    await expect(options).toHaveCount(100)
    await options.last().scrollIntoViewIfNeeded()
    await expect(options.last()).toBeInViewport()
    await expect(capped).toHaveText(
      "The list shows up to 100 channels at a time. Type to find others.",
    )

    await picker(page).pressSequentially("project-147")
    await options.first().click()
    await expect(picker(page)).toHaveValue(/#project-147/)
    await expect(line(page)).toContainText("#project-147")
  })
})

test("a cancelled and a failed install each say so on the card, which takes focus", async ({ page, request }) => {
  await withAccount(request, async (email) => {
    await signIn(page, email, password)
    await stubSlack(page, false)
    await page.setViewportSize({ width: 390, height: 844 })
    const outcome = page.locator("[data-e2e=slack-outcome]")
    for (
      const [value, title] of [
        ["cancelled", "Slack was not connected"],
        ["failed", "Could not connect Slack"],
      ]
    ) {
      await gotoApp(page, `/profile?slack=${value}`, card(page))
      await expect(page).toHaveURL(/\/profile\/notifications$/)
      await expect(outcome).toContainText(title)
      await expect(outcome).toBeFocused()
      await expect(outcome).toBeInViewport()
      await expectAccessible(page)
    }
    await page.reload()
    await expect(card(page)).toContainText("Not connected")
    await expect(outcome).toHaveCount(0)
  })
})

test("disconnecting asks first, stays open on a failure, and ends at Add to Slack", async ({ page, request }) => {
  await withAccount(request, async (email) => {
    await signIn(page, email, password)
    const stub = await stubSlack(page, true)
    await gotoApp(page, "/profile/notifications", card(page))
    const dialog = page.getByRole("alertdialog", { name: "Disconnect Slack?" })
    const confirm = page.locator("[data-e2e=slack-disconnect-confirm]")

    await page.locator("[data-e2e=slack-disconnect]").click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    expect(stub.installs).toHaveLength(1)

    stub.disconnectStatus = 500
    await page.locator("[data-e2e=slack-disconnect]").click()
    await confirm.click()
    await expect(dialog).toContainText("Could not disconnect Slack.")

    stub.disconnectStatus = 409
    await confirm.click()
    await expect(dialog).toBeHidden()
    const disconnect = page.locator("[data-e2e=slack-disconnect]")
    await expect(disconnect).toHaveAccessibleDescription(/The Slack connection changed/)
    await expect(disconnect).toBeFocused()
    await disconnect.press("Enter")
    await expect(dialog).toBeVisible()
    stub.disconnectStatus = 200
    await confirm.click()
    await expect(dialog).toBeHidden()
    await expect(card(page)).toContainText("Not connected")
    await expect(page.locator("[data-e2e=slack-add]")).toBeFocused()
  })
})

for (const moved of [false, true]) {
  test(`disabled Slack after retry ${moved ? "keeps outside focus" : "returns to notifications"}`, async ({ page, request }) => {
    await withAccount(request, async (email) => {
      await signIn(page, email, password)
      const reply = Promise.withResolvers<void>()
      let failed = false
      await page.route("**/api/slack", async (route) => {
        if (!failed) {
          failed = true
          return route.fulfill({
            status: 500,
            json: { error: { code: "internal", message: "No" } },
          })
        }
        await reply.promise
        return route.fulfill({ json: { enabled: false, installs: [] } })
      })
      await gotoApp(page, "/profile/notifications", card(page))
      const push = page.locator("[data-e2e=push-devices] [data-e2e=push-register]")
      const digest = page.locator("[data-e2e=digest-on] [role=switch]")
      await expect(push).toBeVisible()
      await page.locator("[data-e2e=slack-status-failed] button").press("Enter")
      if (moved) await digest.focus()
      reply.resolve()
      await expect(card(page)).toHaveCount(0)
      await expect(moved ? digest : push).toBeFocused()
    })
  })
}

test("the Arabic card fits a phone at 390 and 360 px, connected and not", async ({ browser, request }) => {
  await withAccount(request, async (email) => {
    const context = await browser.newContext({ locale: "ar-EG" })
    try {
      await context.addInitScript(() => localStorage.setItem("language", "ar"))
      const page = await context.newPage()
      await signIn(page, email, password)
      for (const connected of [false, true]) {
        await page.unrouteAll()
        // Enough channels for every line the card can show under the picker.
        await stubSlack(page, connected, 150)
        await gotoApp(page, "/profile/notifications", card(page))
        await expect(page.locator("html")).toHaveAttribute("dir", "rtl")
        await expect(connected ? picker(page) : page.locator("[data-e2e=slack-add]")).toBeVisible()
        if (connected) {
          await picker(page).click()
          await page.getByRole("option").nth(2).click()
          await expect(picker(page)).toHaveValue(/issuemill-notifications/)
        }
        for (const width of [390, 360]) await expectFits(page, "ar", width)
        await expectAccessible(page)
      }
    } finally {
      await context.close()
    }
  })
})
