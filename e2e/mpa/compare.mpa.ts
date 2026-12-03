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

/** The English table's caption, which also names the region it scrolls in. */
const CAPTION = /^Ringmaster and three other options, checked on /

// /ar/compare is the right-to-left layout of the table and the cards; the hiring page has the
// most kinds of parts: lists, sourced facts and the hero's contact button.
const PAGES = ["/compare", "/ar/compare", "/compare/hire-a-developer"]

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

test("on a 390 px phone only the table scrolls sideways, inside a region named by its caption", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/compare")

  const region = page.getByRole("region", { name: CAPTION })
  await expect(region).toHaveAttribute("tabindex", "0")
  const box = await region.evaluate((scroller) => ({
    client: scroller.clientWidth,
    scroll: scroller.scrollWidth,
  }))
  expect(box.scroll).toBeGreaterThan(box.client)
})

test.describe("with JavaScript off", () => {
  test.use({ javaScriptEnabled: false })

  test("a visitor opens How it works from the header, then the comparison, and reads its table", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/")
    const nav = page.getByRole("navigation", { name: "Main navigation" }).filter({ visible: true })
    await nav.getByRole("link", { name: "How it works", exact: true }).click()
    await expect(page).toHaveURL(/\/how-it-works$/)
    await page.locator("[data-e2e=inner-read-next]")
      .getByRole("link", { name: /Compare it with other ways/ }).click()

    await expect(page).toHaveURL(/\/compare$/)
    const table = page.getByRole("table", { name: CAPTION })
    for (const product of ["Ringmaster", "Claude Code on its own", "A developer you hire"]) {
      await expect(table.getByRole("columnheader", { name: product })).toBeVisible()
    }
    await expect(page.locator("[data-e2e=compare-card]")).toHaveCount(3)
    await page.locator("[data-e2e=compare-card]").filter({ hasText: "Hosted coding agents" })
      .getByRole("link", { name: "Read the comparison" }).click()
    await expect(page).toHaveURL(/\/compare\/hosted-agents$/)
  })
})
