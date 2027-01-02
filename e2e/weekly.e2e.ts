import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * The weekly messages (`/weekly`, spy4x/issuemill#3462): Now's Today strip opens the list, a week's
 * page shows its ideas and what shipped, and Approve, Skip and Undo work from the keyboard and
 * survive a reload. Both pages and the empty list pass axe-core and fit a phone without scrolling
 * sideways. The specs share the `weekly_messages` table, so they run one after the other.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

test.describe.configure({ mode: "serial" })

/** Posts to a test route and answers its body. */
async function post(request: APIRequestContext, path: string, data = {}): Promise<{ id: string }> {
  const response = await request.post(`${appBase}/api/test/${path}`, { data })
  expect(response.ok(), await response.text()).toBe(true)
  return await response.json()
}

/** Signs up an administrator who sees every group, with no weekly message stored. */
async function start(request: APIRequestContext, email: string): Promise<void> {
  await signUpAdmin(request, email)
  await post(request, "engine-digests/join-groups", { login: email })
  await post(request, "engine-weekly/clear")
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

const fits = (page: Page): Promise<boolean> =>
  page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth)

test.describe("Weekly messages", () => {
  test("says there is no message yet, and passes axe-core on a phone and a desktop", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-weekly-empty-${uuidV7().slice(-8)}@example.com`
    try {
      await start(request, email)
      await signIn(page, email, password)
      const empty = page.locator("[data-e2e=weekly-list-empty]")
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1200 })
        await gotoApp(page, "/weekly", empty)
        await expect(empty).toContainText("No weekly messages yet")
        expect(await violationsInMain(page), `empty /weekly at ${width} px`).toEqual([])
      }
    } finally {
      await post(request, "cleanup-user", { login: email })
    }
  })

  test("opens from Now, and approves, skips and undoes ideas from the keyboard", async ({ page, request }) => {
    // Two widths through axe-core on both pages, and the answers, outgrow 30 s.
    test.setTimeout(90_000)
    const email = `e2e-weekly-${uuidV7().slice(-8)}@example.com`
    try {
      await start(request, email)
      // A run gives Now a project, so it shows its Today strip.
      await post(request, "engine-run", { name: `e2e-${uuidV7().slice(-8)}` })
      await post(request, "engine-weekly", { weekStart: "2026-12-14" })
      const { id } = await post(request, "engine-weekly", {
        weekStart: "2026-12-21",
        ideas: 3,
        features: 2,
        others: 4,
        checkTimes: [
          {
            project: "alpha",
            status: "ok",
            runCount: 8,
            medianMs: 600_000,
            p90Ms: 780_000,
            waitMs: 30_000,
            baselineMedianMs: 420_000,
            deltaMs: 180_000,
            deltaPct: 43,
            slower: true,
            grewMost: { job: "unit", deltaMs: 90_000 },
          },
          {
            project: "broken",
            status: "not_measured",
            runCount: 0,
            medianMs: null,
            p90Ms: null,
            waitMs: null,
            baselineMedianMs: null,
            deltaMs: null,
            deltaPct: null,
            slower: false,
            grewMost: null,
            error: "HTTP 502",
          },
        ],
      })

      await signIn(page, email, password)
      await page.locator("[data-e2e=now-weekly]").click()
      await expect(page).toHaveURL(`/weekly`)
      const rows = page.locator("[data-e2e=weekly-list-row]")
      await expect(rows).toHaveCount(2)
      await expect(rows.first()).toContainText("6 shipped · 3 ideas to answer")

      const ideas = page.locator("[data-e2e=weekly-idea]")
      const links = page.locator("[data-e2e=weekly-idea-title], [data-e2e=weekly-feature-title]")
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 1200 })
        await gotoApp(page, "/weekly", rows.first())
        expect(await violationsInMain(page), `/weekly at ${width} px`).toEqual([])
        expect(await fits(page), `/weekly scrolls sideways at ${width} px`).toBe(true)
        await gotoApp(page, `/weekly/${id}`, ideas.first())
        expect(await violationsInMain(page), `a week at ${width} px`).toEqual([])
        expect(await fits(page), `a week scrolls sideways at ${width} px`).toBe(true)
        if (width > 390) continue
        // A thumb needs 44 px (docs/design/ui-layout.md, rule 8).
        const heights = await links.evaluateAll((all) =>
          all.map((link) => link.getBoundingClientRect().height)
        )
        expect(heights.length, "issue links of the week").toBe(5)
        expect(Math.min(...heights), "the lowest issue link").toBeGreaterThanOrEqual(44)
      }
      await expect(ideas).toHaveCount(3)
      await expect(ideas.first()).toContainText("<script>alert(1)</script>")
      await expect(page.locator("[data-e2e=weekly-check-project]")).toHaveText(["alpha", "broken"])
      await expect(page.locator("[data-e2e=weekly-check-job]")).toHaveText("unit")
      await expect(page.locator("[data-e2e=weekly-check-reason]")).toHaveText("Reason: HTTP 502")
      await expect(page.locator("[data-e2e=weekly-other]")).toHaveText("4 others merged")

      const status = (n: number) => ideas.nth(n).locator("[data-e2e=weekly-idea-status]")
      const undo = (n: number) => ideas.nth(n).locator("[data-e2e=weekly-undo]")
      await ideas.nth(0).locator("[data-e2e=weekly-approve]").focus()
      await page.keyboard.press("Enter")
      await expect(status(0)).toContainText("Approved")
      await expect(undo(0)).toBeFocused()
      await ideas.nth(1).locator("[data-e2e=weekly-skip]").focus()
      await page.keyboard.press("Enter")
      await expect(status(1)).toContainText("Skipped until")
      expect(await violationsInMain(page), `a week with answers`).toEqual([])

      await page.reload()
      await expect(status(0)).toContainText("Approved")
      await expect(status(1)).toContainText("Skipped until")
      await undo(1).focus()
      await page.keyboard.press("Enter")
      await expect(ideas.nth(1).locator("[data-e2e=weekly-approve]")).toBeFocused()
      await expect(status(1)).toHaveText("")
    } finally {
      await post(request, "cleanup-user", { login: email })
    }
  })
})
