import type { APIRequestContext, Page, Route } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Spend (`/spend`, spy4x/ringmaster#199): the operator's read answers, the figures and the month's
 * chart show with the chart named for its month and its numbers in a closed table, `[` and `t`
 * step the month in the address, and the page passes axe-core in light and dark and fits a phone
 * without scrolling sideways. Today's spend reads against the sum of the group limits, which the
 * page only shows: each group's limit changes on Limits.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4

/** The Spend read, with a query for a named month or none for the current one. */
const SPEND_READ = (url: URL) => url.pathname === "/api/engine/spend"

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
 * of every kind, long project and step names, and both time-lost rows, with `limitsUsd`.
 */
async function serveSpend(route: Route, limitsUsd = 200): Promise<void> {
  const url = new URL(route.request().url())
  // No query asks for the current month, which the engine picks; here, the UTC one.
  const today = new Date()
  const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
  const last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0))
  const from = url.searchParams.get("from") ?? first.toISOString().slice(0, 10)
  const to = url.searchParams.get("to") ?? last.toISOString().slice(0, 10)
  const days = [1, 2, 3].map((d) => `${from.slice(0, 8)}0${d}`)
  const now = new Date().toISOString()
  await route.fulfill({
    json: {
      now,
      range: { from, to },
      empty: false,
      todayMicros: 42_000_000,
      limitsUsd,
      held: [],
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
      await page.route(SPEND_READ, (route) => {
        asked.push(new URL(route.request().url()).search)
        return serveSpend(route)
      })
      const figures = page.locator("[data-e2e=spend-figures]")
      await gotoApp(page, `/spend`, figures)
      // The current month is one read that names no day: the engine picks it in its own zone.
      expect(asked).toEqual([""])
      await expect(figures).toContainText("$42 of $200")
      await expect(page.locator("[data-e2e=spend-group-limits]")).toHaveText("Group limits $200")
      await expect(page.locator("[data-e2e=spend-daily] [data-chart-reference]")).toHaveCount(1)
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
      await expect.poll(() => asked.at(-1)).toBe("")

      // All limits, beside the group limits, opens Limits.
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

      // On a 375 px phone the month's name sits on one line beside its arrows (spy4x/ringmaster#861).
      await page.emulateMedia({ colorScheme: "light" })
      await page.setViewportSize({ width: 375, height: 2400 })
      await gotoApp(page, `/spend`, figures)
      const stepper = page.getByRole("group", { name: "Month" })
      const arrows = await stepper.getByRole("button", { name: "Previous month" }).boundingBox()
      const name = await stepper.locator("[aria-live=polite]").boundingBox()
      expect(arrows, `the previous-month arrow has a box`).not.toBeNull()
      expect(name, `the month's name has a box`).not.toBeNull()
      const nameMiddle = name!.y + name!.height / 2
      expect(nameMiddle, `the month's name sits beside its arrows, 375 px`)
        .toBeGreaterThan(arrows!.y)
      expect(nameMiddle, `the month's name sits beside its arrows, 375 px`)
        .toBeLessThan(arrows!.y + arrows!.height)
      expect(name!.height, `the month's name fits on one line, 375 px`)
        .toBeLessThan(arrows!.height)
    } finally {
      await cleanup(request, email)
    }
  })

  test("with no group limit shows today's spend alone and draws no limit line on the chart", async ({ page, request }) => {
    const email = `e2e-spend-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      await page.route(SPEND_READ, (route) => serveSpend(route, 0))
      const figures = page.locator("[data-e2e=spend-figures]")
      await gotoApp(page, `/spend`, figures)
      await expect(figures).toContainText("Spent today")
      await expect(figures).toContainText("$42")
      await expect(figures).not.toContainText(" of ")
      await expect(page.locator("[data-e2e=spend-group-limits]")).toHaveCount(0)
      const daily = page.locator("[data-e2e=spend-daily]")
      await expect(daily.locator("svg path").first()).toBeVisible()
      await expect(daily.locator("[data-chart-reference]")).toHaveCount(0)
      await expect(daily).not.toContainText("Group limits")
      // On a wide screen the amount still sits right after its label, not at the column's far edge.
      await page.setViewportSize({ width: 1440, height: 2400 })
      const row = figures.locator("p", { hasText: "Spent today" }).first()
      const [label, amount] = await Promise.all(
        [0, 1].map((n) => row.locator(":scope > span").nth(n).boundingBox()),
      )
      expect(label && amount, `Spent today's label or amount is not laid out`).toBeTruthy()
      expect(amount!.x - (label!.x + label!.width), `Spent today's amount drifts from its label`)
        .toBeLessThanOrEqual(24)
      for (const width of [390, 360]) {
        await page.setViewportSize({ width, height: 2400 })
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(overflow, `/spend with no limit scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
        await page.screenshot({
          path: test.info().outputPath(`spend-no-limit-${width}.png`),
          fullPage: true,
        })
      }
    } finally {
      await cleanup(request, email)
    }
  })
})
