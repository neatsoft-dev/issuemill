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

// /ar is the right-to-left layout of the steps and the topic page; reviewer, needs-you, limits
// and digest are topics with a video. /security plays a video in the same slot, and no other
// spec walks it.
const PAGES = [
  "/how-it-works",
  "/how-it-works/queue",
  "/how-it-works/reviewer",
  "/how-it-works/needs-you",
  "/how-it-works/limits",
  "/how-it-works/digest",
  "/ar/how-it-works",
  "/ar/how-it-works/limits",
  "/ar/how-it-works/reviewer",
  "/ar/how-it-works/needs-you",
  "/ar/how-it-works/digest",
  "/security",
  "/ar/security",
]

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

  test("a visitor opens How it works from the header, then a step's topic, then goes back to every step", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto("/")
    const nav = page.getByRole("navigation", { name: "Main navigation" }).filter({ visible: true })
    await nav.getByRole("link", { name: "How it works", exact: true }).click()

    await expect(page).toHaveURL(/\/how-it-works$/)
    await expect(page.locator("main h2")).not.toHaveCount(0)
    await page.locator("[data-e2e=how-it-works-topic]").first().click()

    await expect(page).toHaveURL(/\/how-it-works\/queue$/)
    await expect(page.getByRole("heading", { level: 1 })).toContainText("picks the next task")
    await page.locator("[data-e2e=inner-read-next]").getByRole("link", { name: /Every step/ })
      .click()
    await expect(page).toHaveURL(/\/how-it-works$/)
  })

  test("an unknown topic answers 404 with the way to every step", async ({ page }) => {
    const response = await page.goto("/how-it-works/no-such-topic")

    expect(response?.status()).toBe(404)
    await page.getByRole("link", { name: "See every step" }).click()
    await expect(page).toHaveURL(/\/how-it-works$/)
  })

  for (const path of ["/how-it-works/reviewer", "/ar/how-it-works/reviewer"]) {
    test(`${path} shows the reviewer's video and its transcript on a 360 px phone without sideways scrolling`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 })
      await page.goto(path)

      const video = page.locator("[data-e2e=inner-video]")
      await expect(video.locator("img[src*='reviewer-poster']")).toBeVisible()
      await video.locator("summary").click()
      await expect(video.locator("details li").first()).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        360,
      )
    })
  }
})
