import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Stopping a run from its page (spy4x/ringmaster#347): Stop run sits in More actions, and `s` opens
 * the Stop dialog, which passes
 * axe-core at 390 px and keeps the run going on Escape; Wrap up and stop calls the API and the page
 * shows the countdown at once; Stop now from the countdown ends it, and a reload still shows it
 * stopped. The run is one of the new engine, the only kind the page can stop.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
// Only an administrator may stop a run.
const ADMIN = 4

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Every axe-core violation in the page's `<main>` and the open dialog, as `rule: target` lines. */
async function violations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").include("dialog[open]")
    .withTags(WCAG_TAGS).analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Where the screenshots go: beside `engine-run.e2e.ts`'s, outside the HTML report's folder. */
const shot = (name: string) => `e2e/results/shots/engine-run-stop-${name}.png`

/** Signs up `email` and makes it an administrator, signed out again, so the page can sign it in. */
async function signUpAdmin(request: APIRequestContext, email: string): Promise<void> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Adds a run of the new engine that is still going, through the development route. */
async function addNewRun(request: APIRequestContext): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-new-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}` },
  })
  expect(added.ok(), await added.text()).toBe(true)
  return (await added.json() as { id: string }).id
}

test.describe("stopping a run from its page", () => {
  test("s opens the dialog, Wrap up and stop shows the countdown, and Stop now ends the run", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-run-stop-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      const id = await addNewRun(request)
      await signIn(page, email, password)
      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
      await page.setViewportSize({ width: 390, height: 2400 })
      // Messaging is the page's primary action (spy4x/ringmaster#512); Stop run is in More actions.
      const stopRun = page.locator("[data-e2e=engine-run-stop]")
      const more = page.getByRole("button", { name: "More actions" })
      await gotoApp(page, `/runs/${id}`, page.locator("[data-e2e=engine-run-message]"))
      await more.click()
      await expect(stopRun).toHaveAccessibleName("Stop run")
      await page.keyboard.press("Escape")
      await expect(stopRun).toBeHidden()

      // `s` asks first, with the menu closed; Escape keeps the run going and gives focus back.
      const dialog = page.locator("[data-e2e=engine-run-stop-dialog]")
      await more.focus()
      await page.keyboard.press("s")
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText("Stop this run?")
      await expect(dialog).toContainText(
        "Wrap up and stop asks it to push its work and park. It's stopped anyway after 10 minutes.",
      )
      expect(await violations(page), `the Stop dialog at 390 px`).toEqual([])
      expect(await overflow(page), `the Stop dialog scrolls sideways at 390 px`)
        .toBeLessThanOrEqual(0)
      await page.screenshot({ path: shot("dialog-390") })
      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      await expect(more).toBeFocused()

      // Wrap up and stop: the API takes it and the page shows the countdown without a reload.
      await more.click()
      await stopRun.click()
      await page.locator("[data-e2e=engine-run-stop-dialog-wrap]").click()
      const toast = page.locator("[data-e2e=engine-run-stop-toast]")
      await expect(toast).toContainText(/Asked to wrap up\. This run pushes its work and parks by /)
      const countdown = page.locator("[data-e2e=engine-run-wrapping-up]")
      await expect(countdown).toContainText(/Asked to wrap up at .+\. It stops by itself by .+\./)
      await expect(dialog).toBeHidden()
      await expect(stopRun).toBeHidden()
      const left = countdown.locator("time")
      const first = await left.textContent()
      expect(first).toMatch(/^(09:5\d|10:00)$/)
      await expect.poll(() => left.textContent(), { timeout: 5_000 }).not.toBe(first)
      expect(await violations(page), `the countdown at 390 px`).toEqual([])
      expect(await overflow(page), `the countdown scrolls sideways at 390 px`)
        .toBeLessThanOrEqual(0)
      await page.screenshot({ path: shot("countdown-390") })

      // Stop now from the countdown ends the run at once.
      await page.locator("[data-e2e=engine-run-stop-now]").click()
      await expect(toast).toContainText("Stopped. Anything it hadn't pushed isn't on GitHub.")
      await expect(countdown).toBeHidden()

      // The stop is the API's, not only the page's: a fresh read shows neither Stop nor countdown.
      await gotoApp(page, `/runs/${id}`, page.locator("[data-e2e=engine-run-status]"))
      await expect(countdown).toBeHidden()
      await expect(stopRun).toBeHidden()
    } finally {
      await cleanup(request, email)
    }
  })
})
