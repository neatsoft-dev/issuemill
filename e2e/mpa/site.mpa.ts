import { expect, test } from "@playwright/test"

// The public website is plain links: a visitor needs no script to get through it.
test.use({ javaScriptEnabled: false })

test("a visitor without JavaScript reads what Ringmaster is and follows Sign in to the app", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Every headless Claude Code run, live in one panel",
  )
  await page.locator("[data-e2e=home-sign-in]").click()
  await expect(page).toHaveURL(/\/sign-in$/)
})

test("a visitor without JavaScript goes from the home page to pricing and reads that nothing is open yet", async ({ page }) => {
  await page.goto("/")
  await page.getByRole("navigation", { name: "Main navigation" }).first()
    .getByRole("link", { name: "Pricing" }).click()

  await expect(page).toHaveURL("/pricing")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Free to run yourself, once the source opens",
  )
  await expect(page.locator("main").getByText("Not open yet", { exact: true })).toHaveCount(2)
  await expect(page.locator("main a[href*='sign-up'], main a[href*='/docs/deploy']")).toHaveCount(0)
})

test("a visitor without JavaScript sees the demo video's poster, a player with both files and its name, and opens its transcript", async ({ page }) => {
  await page.goto("/")
  const video = page.locator("[data-e2e=home-demo-video]")

  await expect(video).toBeVisible()
  await expect(video).toHaveAttribute("aria-label", /^Ringmaster's panel, a video of \d+ seconds/)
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

  const transcript = page.locator("[data-e2e=home-demo-transcript]")
  await expect(transcript.locator("ol li").first()).toBeHidden()
  await transcript.getByText("What the video shows").click()
  await expect(transcript.locator("ol li").first()).toBeVisible()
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

  // The transcript's toggle is a touch target too.
  const toggle = await page.locator("[data-e2e=home-demo-transcript] summary").boundingBox()
  expect(toggle!.height).toBeGreaterThanOrEqual(44)
})

test("on a 390 px phone the header has no menu and every control in it is at least 44 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  const header = page.getByRole("banner")
  await expect(header.locator("[data-e2e=site-header-menu-button]")).toHaveCount(0)
  await expect(header.getByRole("link", { name: "GitHub" })).toBeVisible()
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
  expect(targets.length).toBeGreaterThanOrEqual(4)
  for (const target of targets) {
    expect(target.width, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
    expect(target.height, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
    expect(target.right, JSON.stringify(target)).toBeLessThanOrEqual(390)
  }
})

test("on a 1440 × 900 screen the hero and the top of the demo video stay in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")

  await expect(page.locator("[data-e2e=home-demo-video]")).toBeInViewport()
})

test("a phone visitor without JavaScript sees the dashboard, a project and a run, each within the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  const shots = page.locator("[data-e2e=home-shots] img")
  await expect(shots).toHaveCount(3)
  for (const shot of await shots.all()) {
    await shot.scrollIntoViewIfNeeded()
    await expect(shot).toHaveAttribute("alt", /Ringmaster/)
    // Loaded, and the smallest file: a phone at scale 1 never fetches the 1280 px one.
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(
      true,
    )
    expect(await shot.evaluate((img: HTMLImageElement) => img.currentSrc)).toMatch(
      /-light-640\.webp/,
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
