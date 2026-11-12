import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The operator's dashboard (`/dashboard`, docs/engine-overview.md): sign-in lands there, it passes
 * axe-core and fits a phone and a desktop with "Run outcomes" filled in, and a run the mirror adds
 * shows up without a reload, carried by the database notification and the socket's hint. A project's page
 * (`/dashboard/projects/:name`) opens from the overview and does the same.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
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

/** Signs up `email` as a person, then makes them an operator; they are signed out after. */
async function signUpOperator(request: APIRequestContext, email: string): Promise<void> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: OPERATOR },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Adds a finished run of the `seed` project to the mirror, as a mirror pass would. */
async function addSeedRun(request: APIRequestContext): Promise<void> {
  const added = await request.post(`${appBase}/api/test/engine-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}` },
  })
  expect(added.ok(), await added.text()).toBe(true)
}

test.describe("the operator's dashboard", () => {
  test("an operator lands on it, it passes axe-core at 390 and 1440 px, and a new run arrives live", async ({ page, request }) => {
    // Two widths through axe-core on the dev server, then a live update, outgrow the default 30 s.
    test.setTimeout(90_000)
    const email = `e2e-dashboard-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpOperator(request, email)
      // A finished run, so "Run outcomes" has a row when axe-core reads the page.
      await addSeedRun(request)
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/dashboard`)
      const title = page.locator("[data-e2e=engine-overview-title]")
      await expect(title).toHaveText("Dashboard")
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      const today = page.locator("[data-e2e=engine-today-usd]")
      await expect(today).toBeVisible()
      const outcomes = page.locator("[data-e2e=engine-outcomes]")
      await expect(outcomes.getByRole("rowheader", { name: "Done" })).toBeVisible()
      await expect(outcomes.getByRole("table", { name: "How the runs of the last 7 days ended" }))
        .toBeVisible()

      // Tall enough that no row sits under the phone's fixed tab bar (axe-core's target-size).
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        await gotoApp(page, `/dashboard`, today)
        await expect(outcomes.getByRole("rowheader", { name: "Done" })).toBeVisible()
        expect(await violationsInMain(page), `/dashboard at ${width} px`).toEqual([])
        expect(await overflow(page), `/dashboard scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
      }
      await expect(
        page.locator(`[data-e2e="rail-shell-rail"] a[href="/dashboard"]`),
      ).toHaveAttribute("aria-current", "page")

      // The page stays the same document: the new run comes over the socket, not by a reload.
      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      const before = await today.textContent()
      const runs = page.locator("[data-e2e=engine-run]")
      const rowsBefore = await runs.count()
      await addSeedRun(request)
      await expect(today).not.toHaveText(before ?? ``)
      await expect(runs).toHaveCount(Math.min(rowsBefore + 1, 20))
      expect(await page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen)).toBe(true)
    } finally {
      await cleanup(request, email)
    }
  })

  test("a project's page opens from the overview, passes axe-core at 390 and 1440 px, and a new run arrives live", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpOperator(request, email)
      // A run of `seed`, so the project has a page.
      await addSeedRun(request)
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/dashboard`)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")

      await page.locator("[data-e2e=engine-projects]").getByRole("link", { name: "seed" }).click()
      await expect(page).toHaveURL(`/dashboard/projects/seed`)
      const title = page.locator("[data-e2e=engine-overview-title]")
      await expect(title).toHaveText("seed")
      const kpis = page.locator("[data-e2e=engine-kpis]")
      await expect(kpis).toBeVisible()
      await expect(page.locator("[data-e2e=engine-today]")).toHaveCount(0)
      await expect(page.locator("[data-e2e=engine-outcomes]")).toHaveCount(0)

      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        await gotoApp(page, `/dashboard/projects/seed`, kpis)
        expect(await violationsInMain(page), `the seed page at ${width} px`).toEqual([])
        expect(await overflow(page), `the seed page scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
      }

      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      const runs = page.locator("[data-e2e=engine-run]")
      await expect(runs.first()).toBeVisible()
      const rowsBefore = await runs.count()
      await addSeedRun(request)
      await expect(runs).toHaveCount(Math.min(rowsBefore + 1, 20))
      expect(await page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen)).toBe(true)

      await page.locator("[data-e2e=page-back]").click()
      await expect(page).toHaveURL(`/dashboard`)
      await gotoApp(page, `/dashboard/projects/no-such-project`, title)
      await expect(title).toHaveText("Project not found")
      await expect(page.getByText(`No project is called "no-such-project".`)).toBeVisible()
    } finally {
      await cleanup(request, email)
    }
  })
})
