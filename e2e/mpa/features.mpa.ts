import { expect, type Page, test } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"

/** The rules axe-core checks a page against, as in `docs.mpa.ts`: WCAG A and AA, best practices. */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]

/** Every axe-core violation on the page, as `rule: target` lines a failure message can show. */
async function accessibilityViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

// /ar/features is the right-to-left layout of the cards and the flow.
const PAGES = ["/features", "/features/issue-queue", "/ar/features", "/ar/features/cost-tracking"]

for (const path of PAGES) {
  test(`${path} fits a 390 px phone without sideways scrolling`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })

  // The dark theme needs the theme script, so these run with JavaScript, in both colour schemes.
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [390, 1440]) {
      test(`${path} has no accessibility violations in the ${colorScheme} theme at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        await page.emulateMedia({ colorScheme })
        await page.goto(path)
        if (colorScheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/)
        else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)

        expect(await accessibilityViolations(page)).toEqual([])
      })
    }
  }
}

test.describe("with JavaScript off", () => {
  test.use({ javaScriptEnabled: false })

  test("a visitor opens Features from the header, then a feature's page, then goes back to every feature", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/")
    const nav = page.getByRole("navigation", { name: "Main navigation" }).filter({ visible: true })
    await nav.getByRole("link", { name: "Features", exact: true }).click()

    await expect(page).toHaveURL(/\/features$/)
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "while you are not watching",
    )
    await expect(page.locator("[data-e2e=features-list] h2")).toHaveCount(7)
    await page.locator("[data-e2e=features-list]").getByRole("link", { name: /How it works/ })
      .first().click()

    await expect(page).toHaveURL(/\/features\/issue-queue$/)
    await expect(page.locator("[data-e2e=feature-page-answer]")).toBeVisible()
    await page.locator("[data-e2e=feature-page-all]").click()
    await expect(page).toHaveURL(/\/features$/)
  })

  test("an unknown feature answers 404 with the way to every feature", async ({ page }) => {
    const response = await page.goto("/features/no-such-feature")

    expect(response?.status()).toBe(404)
    await page.getByRole("link", { name: "See every feature" }).click()
    await expect(page).toHaveURL(/\/features$/)
  })
})
