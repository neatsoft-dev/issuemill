import { expect, type Locator, type Page, test } from "@playwright/test"

// The public website is plain links: a visitor needs no script to get through it.
test.use({ javaScriptEnabled: false })

test("a visitor without JavaScript finds no sign-in and follows the header's Write to me to the contact page", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator("a[href*='sign-in']")).toHaveCount(0)
  await page.locator("[data-e2e=site-contact]").click()
  await expect(page).toHaveURL(/\/contact$/)
})

test("a visitor without JavaScript goes from the home page to pricing and asks about the setup on the contact page", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("navigation", { name: "Main navigation" }).first()
    .getByRole("link", { name: "Pricing" }).click()

  await expect(page).toHaveURL("/pricing")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "What it costs to have AI agents build your software",
  )
  await expect(page.locator("main a[href*='sign-up']")).toHaveCount(0)
  await page.locator("[data-e2e=pricing-offer-setup]").click()
  await expect(page).toHaveURL("/contact?service=setup")
})

/** Waits until the top edge of `target` sits at or below the bottom of the page's header. */
async function expectBelowHeader(page: Page, target: Locator): Promise<void> {
  const header = (await page.getByRole("banner").boundingBox())!
  await expect.poll(async () => (await target.boundingBox())!.y).toBeGreaterThanOrEqual(
    header.y + header.height,
  )
}

test("a visitor without JavaScript follows Watch how it works to the video's poster, a player with both files and its name, clear of the sticky header", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")
  const video = page.locator("[data-e2e=home-video]")

  await page.locator("[data-e2e=home-watch]").click()
  await expect(page).toHaveURL(/#watch$/)
  await expect(video).toBeInViewport()
  await expectBelowHeader(page, video)
  await expect(video).toHaveAttribute("aria-label", /^Ringmaster at work, a video of \d+ seconds/)
  await expect(video).toHaveAttribute("preload", "none")
  await expect(video.locator("source")).toHaveCount(2)
  const poster = await video.getAttribute("poster")
  const image = await page.request.get(poster!)
  expect(image.headers()["content-type"]).toBe("image/webp")
  expect((await image.body()).byteLength).toBeGreaterThan(10_000)
  for (const source of await video.locator("source").all()) {
    const file = await page.request.get((await source.getAttribute("src"))!, {
      headers: { range: "bytes=0-99" },
    })
    expect(file.status()).toBe(206)
  }
  // Nothing played or loaded the clip before a press.
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused && v.readyState === 0)).toBe(true)
})

test.describe("with JavaScript", () => {
  test.use({ javaScriptEnabled: true, viewport: { width: 1440, height: 900 } })

  test("at 1440 px a press on Watch how it works plays the video, its top edge below the sticky header", async ({ page }) => {
    await page.goto("/")
    // The header's language menu is an island too: its button says whether it is open once awake.
    await expect(page.locator("[data-e2e=language-menu]").first()).toHaveAttribute(
      "aria-expanded",
      "false",
    )
    const video = page.locator("[data-e2e=home-video]")

    await page.locator("[data-e2e=home-watch]").click()

    await expect(page).toHaveURL(/#watch$/)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true)
    await expect(video).toBeFocused()
    await expectBelowHeader(page, video)
  })

  test("at 1440 px the four number tiles show their values on one line", async ({ page }) => {
    await page.goto("/")
    const values = page.locator("[data-e2e=home-numbers] dd")
    await expect(values).toHaveCount(4)

    const tops = await values.evaluateAll((all) => all.map((dd) => dd.getBoundingClientRect().top))
    expect(new Set(tops).size, `the values' tops: ${tops.join(", ")}`).toBe(1)
  })
})

test("robots.txt points crawlers at the sitemaps, and the video sitemap lists the home page's video", async ({ request, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const robots = await request.get("/robots.txt")
  expect(await robots.text()).toContain(`Sitemap: ${origin}/video-sitemap.xml`)
  const videos = await (await request.get("/video-sitemap.xml")).text()
  expect(videos).toContain(`<url><loc>${origin}/</loc><video:video>`)
  expect(videos).toContain(`<video:content_loc>${origin}/video/demo.mp4</video:content_loc>`)
})

test("robots.txt points crawlers at a sitemap that lists the home page and pricing", async ({ request, baseURL }) => {
  const robots = await request.get("/robots.txt")
  expect(robots.ok()).toBe(true)
  expect(await robots.text()).toContain(`Sitemap: ${new URL(baseURL!).origin}/sitemap.xml`)

  const sitemap = await request.get("/sitemap.xml")
  expect(sitemap.ok()).toBe(true)
  expect(await sitemap.text()).toContain(`<loc>${new URL(baseURL!).origin}/</loc>`)
  expect(await sitemap.text()).toContain(`<loc>${new URL(baseURL!).origin}/pricing</loc>`)
})

test("the home page fits a 375 px phone without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto("/")

  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth)
  expect(pageWidth).toBeLessThanOrEqual(375)
})

test("on a 390 px phone Write to me is in the first screen, before any scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  await expect(page.locator("[data-e2e=home-contact]")).toBeInViewport()
})

test("on a 390 px phone the header has no menu and every control in it is at least 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  const header = page.getByRole("banner")
  await expect(header.locator("[data-e2e=site-header-menu-button]")).toHaveCount(0)
  await expect(header.locator("[data-e2e=site-contact]")).toBeVisible()
  const targets = await header.locator("a, button, summary").filter({ visible: true }).evaluateAll(
    (elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect()
        const name = element.textContent?.trim() || element.getAttribute("aria-label")
        return {
          name,
          width: Math.round(box.width),
          height: Math.round(box.height),
          right: box.right,
        }
      }),
  )
  expect(targets.length).toBeGreaterThanOrEqual(2)
  for (const target of targets) {
    expect(target.width, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
    expect(target.height, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
    expect(target.right, JSON.stringify(target)).toBeLessThanOrEqual(390)
  }
})

test("on a 1440 × 900 screen the hero's words and the video beside them stay in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")

  await expect(page.locator("[data-e2e=home-contact]")).toBeInViewport()
  await expect(page.locator("[data-e2e=home-video]")).toBeInViewport()
})

test("a phone visitor without JavaScript sees the Now screen under How it works, within the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  const shots = page.locator("#how img")
  await expect(shots).toHaveCount(1)
  for (const shot of await shots.all()) {
    await shot.scrollIntoViewIfNeeded()
    await expect(shot).toHaveAttribute("alt", /Ringmaster/)
    // Loaded, and the smallest file: a phone at scale 1 never fetches a wider one.
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(
      true,
    )
    expect(await shot.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(
      /now-desktop-light-720\.webp/,
    )
    const box = await shot.boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  }
})

test("a keyboard user skips the header: the first Tab shows the skip link and Enter lands on the content", async ({ page }) => {
  await page.goto("/")

  await page.keyboard.press("Tab")
  const skip = page.getByRole("link", { name: "Skip to content" })
  await expect(skip).toBeFocused()
  await expect(skip).toBeInViewport()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/#main$/)
  await expect(page.getByRole("main")).toBeFocused()
})
