import type { APIRequestContext, Page, Route } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Spend (`/spend`, spy4x/ringmaster#199): the operator's read answers, the figures and the month's
 * chart show with the chart named for its month and its numbers in a closed table, `[` and `t`
 * step the month in the address, and the page passes axe-core in light and dark and fits a phone
 * without scrolling sideways. The daily budget changes in place with a toast whose Undo puts it
 * back, against the real operation `engine.budget.set`.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Signs up `email`, then makes them an administrator, who may open Spend and change the engine; signed out after. */
async function signUpAdmin(request: APIRequestContext, email: string): Promise<void> {
  const response = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

/**
 * The read for the asked month, served here so the shared stack needs no engine data: three days
 * of every kind, long project and step names, and both time-lost rows, with `budgetUsd`.
 */
async function serveSpend(route: Route, budgetUsd = 200): Promise<void> {
  const url = new URL(route.request().url())
  const from = url.searchParams.get("from")!
  const to = url.searchParams.get("to")!
  const days = [1, 2, 3].map((d) => `${from.slice(0, 8)}0${d}`)
  const now = new Date().toISOString()
  await route.fulfill({
    json: {
      now,
      range: { from, to },
      empty: false,
      todayMicros: 42_000_000,
      budgetUsd,
      lastImport: now,
      kpis: {
        merged7: 8,
        cost7Micros: 250_000_000,
        merged30: 31,
        cost30Micros: 1_234_560_000,
        runsToday: 3,
        runningNow: 1,
        failed7: 2,
      },
      daily: {
        days,
        kinds: {
          interactive: [12_500_000, 40_000_000, 3_000_000],
          headless: [150_000_000, 210_250_000, 90_000_000],
          subagent: [5_000_000, 0, 1_000_000],
        },
      },
      byProject: [
        {
          project: "an-unusually-long-project-name-for-a-phone",
          micros: 1_234_560_000,
          sessions: 120,
        },
        { project: "seed", micros: 12_000_000, sessions: 2 },
      ],
      slowSteps: [{
        tool: "Bash",
        project: "an-unusually-long-project-name-for-a-phone",
        run: "run #4321",
        sec: 3725,
        failed: true,
      }],
      timeLost: [
        {
          label: "CI wait",
          note: "Waited on CI. (and 12 more)",
          minutes: 95,
          tokens: 123456,
          micros: 12_340_000,
        },
        {
          label: "Docs",
          note: "an-unbroken-agent-written-detail-".repeat(3),
          minutes: 4,
          tokens: null,
          micros: null,
        },
      ],
    },
  })
}

test.describe("Spend", () => {
  test("shows the month's spend, names its chart, steps months with [ and t, passes axe-core in light and dark and fits a phone", async ({ page, request }) => {
    // Four passes through axe-core on the dev server outgrow 30 s.
    test.setTimeout(120_000)
    const email = `e2e-spend-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      const title = page.locator("[data-e2e=page-title]")

      // The real read answers on the shared stack: figures, or the empty state, never an error.
      const settled = page.locator("[data-e2e=spend-figures], [data-e2e=spend-empty]")
      await gotoApp(page, `/spend`, settled)
      await expect(title).toHaveText("Spend")
      await expect(page.locator("[data-e2e=spend-error]")).toHaveCount(0)

      const asked: string[] = []
      await page.route("**/api/engine/spend?*", (route) => {
        asked.push(new URL(route.request().url()).search)
        return serveSpend(route)
      })
      const figures = page.locator("[data-e2e=spend-figures]")
      await gotoApp(page, `/spend`, figures)
      await expect(figures).toContainText("$42 of $200")
      await expect(figures).toContainText("8 issues for $250")
      const chart = page.locator("[data-e2e=spend-daily] [aria-label^='Spend per day in']")
      await expect(chart).toHaveAttribute(
        "aria-label",
        /^Spend per day in [A-Z][a-z]+ \d{4}, by kind of session/,
      )
      const numbers = page.locator("[data-e2e=spend-daily-numbers]")
      await expect(numbers.locator("table")).toBeHidden()
      await numbers.locator("summary").click()
      await expect(numbers.locator("tbody tr")).toHaveCount(3)
      await expect(numbers.locator("thead th")).toHaveText([
        "Day",
        "Interactive",
        "Headless",
        "Subagents",
      ])

      // [ steps back a month into the address and reads it; t comes back to /spend.
      await press(page, "[")
      await expect(page).toHaveURL(/\/spend\?month=\d{4}-\d{2}$/)
      const month = new URL(page.url()).searchParams.get("month")!
      await expect.poll(() => asked.at(-1)).toContain(`from=${month}-01`)
      await press(page, "t")
      await expect(page).toHaveURL(/\/spend$/)

      // All limits, under the budget editor, opens Limits.
      await page.locator("[data-e2e=spend-limits-link]").click()
      await expect(page).toHaveURL(/\/limits$/)

      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 2400 })
          await gotoApp(page, `/spend`, figures)
          await page.locator("[data-e2e=spend-daily-numbers] summary").click()
          await page.locator("[data-e2e=spend-time-lost] summary").click()
          await expect(page.locator("[data-e2e=spend-time-lost] tbody tr")).toHaveCount(2)
          expect(await violationsInMain(page), `/spend, ${scheme}, ${width} px`).toEqual([])
          const overflow = await page.evaluate(() =>
            document.documentElement.scrollWidth - document.documentElement.clientWidth
          )
          expect(overflow, `/spend scrolls sideways, ${scheme}, ${width} px`)
            .toBeLessThanOrEqual(0)
          if (scheme === "light" && width === 390) {
            await page.screenshot({ path: test.info().outputPath(`spend-390.png`), fullPage: true })
          }
        }
      }
    } finally {
      await cleanup(request, email)
    }
  })

  test("changes the daily budget in place, and Undo puts it back", async ({ page, request }) => {
    const email = `e2e-budget-${uuidV7().slice(-8)}@example.com`
    let original: number | null = null
    /** The budget the API holds now, read through the signed-in page. */
    const budgetNow = async () => {
      const response = await page.request.get(`${appBase}/api/engine/spend`)
      expect(response.ok(), await response.text()).toBe(true)
      return ((await response.json()) as { budgetUsd: number }).budgetUsd
    }
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      original = await budgetNow()
      const next = original === 150 ? 151 : 150
      // The figures come from the fake read; the budget is the real one, so the save's `expected`
      // matches and a refresh after it shows what the API holds.
      await page.route("**/api/engine/spend?*", async (route) => {
        const real = await route.fetch()
        await serveSpend(route, ((await real.json()) as { budgetUsd: number }).budgetUsd)
      })
      await page.setViewportSize({ width: 390, height: 1400 })
      const figures = page.locator("[data-e2e=spend-figures]")
      await gotoApp(page, `/spend`, figures)
      const edit = page.locator("[data-e2e=spend-budget-edit]")
      const button = edit.getByRole("button", { name: `Change daily budget, now $${original}` })
      await expect(button).toBeVisible()
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      await page.screenshot({ path: test.info().outputPath("budget-closed-390.png") })

      await button.click()
      const field = edit.getByRole("textbox", { name: "Daily budget in dollars" })
      await field.fill("12.5")
      await field.press("Enter")
      await expect(edit).toContainText("Choose a whole number of dollars from 0 to 1000.")
      await page.screenshot({ path: test.info().outputPath("budget-open-390.png") })
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
      expect(overflow, `/spend scrolls sideways with the budget field open`).toBeLessThanOrEqual(0)

      await field.fill(String(next))
      await field.press("Enter")
      const toast = page.locator("[data-e2e=budget-toast]")
      await expect(toast).toContainText(`Daily budget set to $${next}.`)
      await expect(figures).toContainText(`$42 of $${next}`)
      expect(await budgetNow()).toBe(next)

      await page.locator("[data-e2e=budget-undo]").click()
      await expect(toast).toContainText(`Daily budget set to $${original}.`)
      await expect(figures).toContainText(`$42 of $${original}`)
      expect(await budgetNow()).toBe(original)
    } finally {
      // A failure halfway leaves the stack's budget as it found it.
      if (original !== null) {
        const before = original
        const current = await budgetNow().catch(() => before)
        if (current !== before) {
          await callOperation(page, appBase, `engine.budget.set`, {
            value: before,
            expected: current,
          })
        }
      }
      await cleanup(request, email)
    }
  })
})
