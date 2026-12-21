import type { APIRequestContext, BrowserContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { ADMIN, signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The admin app's Engine pages (`/engine` and `/engine/runs/:id`): an operator finds a mirrored
 * run on the overview, its link opens the run's page without a page load, both pages pass
 * axe-core and fit a phone and a desktop, and an unknown run says it is not found.
 */

const appBase = "http://app.localhost"
const adminBase = "http://admin.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Signs up a new operator and returns a page signed in to the admin app as them. */
async function signInOperator(
  admin: BrowserContext,
  request: APIRequestContext,
  email: string,
): Promise<Page> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  // An administrator also sees the projects of no group, which the run's project `seed` is.
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
  const ops = await admin.newPage()
  await gotoApp(ops, `${adminBase}/sign-in`, ops.locator("[data-e2e=auth-form-login]"))
  await ops.locator("[data-e2e=auth-form-login]").fill(email)
  await ops.locator("[data-e2e=auth-form-password]").fill(password)
  await ops.locator("[data-e2e=auth-form-submit]").click()
  await expect(ops.locator("[data-e2e=admin-dashboard-title]")).toBeVisible()
  return ops
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Whether the page is still the document the test marked: no reload happened since. */
const stayedOpen = (page: Page) =>
  page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen === true)

test.describe("the admin Engine pages", () => {
  test("an operator opens a run from Engine, and both pages pass axe-core at 390 and 1440 px", async ({ browser, request }) => {
    // Two pages at two widths through axe-core outgrow the default 30 s.
    test.setTimeout(90_000)
    const email = `e2e-admin-engine-${uuidV7().slice(-8)}@example.com`
    let admin: BrowserContext | null = null
    try {
      // An issue number of its own (at most seven digits), so no other spec renames its queue item.
      const issue = `spy4x/seed#${1_000_000 + Number.parseInt(uuidV7().slice(-6), 16) % 9_000_000}`
      const title = `Admin engine run ${uuidV7().slice(-8)}`
      const added = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, activity: "Claiming the issue.", issue, title },
      })
      expect(added.ok(), await added.text()).toBe(true)
      const { id } = await added.json() as { id: string }

      admin = await browser.newContext({ baseURL: adminBase })
      const ops = await signInOperator(admin, request, email)

      const overviewTitle = ops.locator("[data-e2e=engine-overview-title]")
      const runLink = ops.locator(`[data-e2e=engine-run-link][href="/engine/runs/${id}"]`)
      const runTitle = ops.locator("[data-e2e=engine-run-title]")
      // Tall enough that nothing sits under a fixed bar (axe-core's target-size).
      for (const width of [390, 1440]) {
        await ops.setViewportSize({ width, height: 2400 })
        await gotoApp(ops, `${adminBase}/engine`, overviewTitle)
        await expect(overviewTitle).toHaveText("Engine")
        await expect(runLink).toHaveText(title)
        expect(await violationsInMain(ops), `/engine at ${width} px`).toEqual([])
        expect(await overflow(ops), `/engine scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)

        // The run's link opens its page inside the app: the document stays the same.
        await ops.evaluate(() => Object.assign(window, { stayedOpen: true }))
        await runLink.click()
        await expect(ops).toHaveURL(`${adminBase}/engine/runs/${id}`)
        await expect(runTitle).toContainText(title)
        await expect(ops.locator("[data-e2e=engine-run-activity]"))
          .toHaveText("Now: Claiming the issue.")
        expect(await stayedOpen(ops)).toBe(true)
        expect(await violationsInMain(ops), `/engine/runs/:id at ${width} px`).toEqual([])
        expect(await overflow(ops), `/engine/runs/:id scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
      }
    } finally {
      await admin?.close()
      await cleanup(request, email)
    }
  })

  test("says a run is not found when the mirror holds none", async ({ browser, request }) => {
    const email = `e2e-admin-engine-missing-${uuidV7().slice(-8)}@example.com`
    let admin: BrowserContext | null = null
    try {
      admin = await browser.newContext({ baseURL: adminBase })
      const ops = await signInOperator(admin, request, email)
      const missing = ops.locator("[data-e2e=engine-run-missing]")
      await gotoApp(ops, `${adminBase}/engine/runs/${uuidV7()}`, missing)
      await expect(ops.locator("[data-e2e=engine-run-title]")).toHaveText("Run not found")
    } finally {
      await admin?.close()
      await cleanup(request, email)
    }
  })
})
