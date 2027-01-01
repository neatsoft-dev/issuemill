import { expect, type Locator, type Page, test } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"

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
  await expect(video).toHaveAttribute("aria-label", /^Issuemill at work, a video of \d+ seconds/)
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
    // The header is an island too: its language menu's button says whether it is open once awake.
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

test("a direct link to the Arabic home FAQ lands on its heading (#2978)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 })
  await page.goto("/ar#faq")
  await expect(page.locator("#faq-title")).toBeInViewport()
})

for (const path of ["/", "/ar", "/ru", "/ja"]) {
  test(`a phone defers offscreen content on ${path} until the visitor scrolls near it (#2978)`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)

    const closing = page.locator("#close-title")
    const rendered = () =>
      closing.evaluate((heading) => heading.checkVisibility({ contentVisibilityAuto: true }))
    await expect.poll(rendered).toBe(false)
    await page.locator("#close").scrollIntoViewIfNeeded()
    await expect(closing).toBeInViewport()
    expect(await rendered()).toBe(true)
  })

  for (const width of [390, 360]) {
    test(`on a ${width} px phone ${path} shows the header's menu button, and every control in the header is at least 44 px and inside the screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(path)

      const header = page.getByRole("banner")
      await expect(header.locator("[data-e2e=site-header-menu-button]")).toBeVisible()
      await expect(header.locator("[data-e2e=site-contact]")).toBeVisible()
      const targets = await header.locator("a, button, summary").filter({ visible: true })
        .evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect()
            const name = element.textContent?.trim() || element.getAttribute("aria-label")
            return {
              name,
              width: Math.round(box.width),
              height: Math.round(box.height),
              left: box.left,
              right: box.right,
            }
          })
        )
      expect(targets.length).toBeGreaterThanOrEqual(3)
      for (const target of targets) {
        expect(target.width, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
        expect(target.height, JSON.stringify(target)).toBeGreaterThanOrEqual(44)
        expect(target.left, JSON.stringify(target)).toBeGreaterThanOrEqual(0)
        expect(target.right, JSON.stringify(target)).toBeLessThanOrEqual(width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    })
  }
}

test("a phone visitor without JavaScript opens the header's menu, finds How it works, Pricing and Developers, and follows Pricing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  const panel = page.locator("[data-e2e=site-header-panel]")
  await expect(panel).toBeHidden()

  await page.locator("[data-e2e=site-header-menu-button]").click()

  const menu = panel.getByRole("navigation", { name: "Main navigation" })
  // The blog's link follows them once a post is live.
  await expect(menu.getByRole("link")).toContainText(["How it works", "Pricing", "Developers"])
  await expect(panel.locator("[data-e2e=site-phone-github]")).toBeVisible()
  for (const link of await menu.getByRole("link").all()) {
    const box = (await link.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  }
  await menu.getByRole("link", { name: "Pricing" }).click()
  await expect(page).toHaveURL("/pricing")
})

test("on a 390 px phone the header stays at the top of the screen after scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/how-it-works")

  await page.mouse.wheel(0, 1500)
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(1000)
  const header = (await page.getByRole("banner").boundingBox())!
  expect(header.y).toBe(0)
  await expect(page.locator("[data-e2e=site-header-menu-button]")).toBeInViewport()
})

test("on a 390 px phone Shift+Tab up the pricing page never leaves focus hidden under the sticky header", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/pricing")
  await page.getByRole("contentinfo").getByRole("link").first().focus()

  const header = (await page.getByRole("banner").boundingBox())!
  for (let step = 0; step < 25; step++) {
    await page.keyboard.press("Shift+Tab")
    const focused = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement
      const box = element.getBoundingClientRect()
      return { inMain: !!element.closest("main"), top: box.top, text: element.textContent?.trim() }
    })
    if (focused.inMain) {
      expect(focused.top, JSON.stringify(focused)).toBeGreaterThanOrEqual(header.height - 1)
    }
  }
})

test("on a 360 px phone Write to me stays on one line", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto("/")

  const contact = (await page.locator("[data-e2e=site-contact]").boundingBox())!
  expect(contact.height).toBeLessThanOrEqual(44)
})

test("on a 390 px phone a keyboard user sees the focus ring on a footer link and a language link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  const footer = page.getByRole("contentinfo")

  for (
    const link of [
      footer.getByRole("link", { name: "Pricing" }),
      footer.locator("[data-e2e=site-languages] a").first(),
    ]
  ) {
    // Tab away and back, so the browser shows focus as a keyboard user's.
    await link.focus()
    await page.keyboard.press("Tab")
    await page.keyboard.press("Shift+Tab")
    await expect(link).toBeFocused()
    const ring = await link.evaluate((element) => {
      const style = getComputedStyle(element)
      return { outline: style.outlineStyle, width: style.outlineWidth, shadow: style.boxShadow }
    })
    const outlined = ring.outline !== "none" && parseFloat(ring.width) >= 2
    expect(outlined || ring.shadow !== "none", JSON.stringify(ring)).toBe(true)
  }
})

test.describe("the phone menu with JavaScript", () => {
  test.use({ javaScriptEnabled: true })

  /** Opens `path` at 390 px and waits until the header's island has woken. */
  async function openWoken(page: Page, path: string): Promise<void> {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(path)
    // The language menu wakes with the header: its button then says whether it is open.
    await expect(page.locator("[data-e2e=site-header-languages] [data-e2e=language-menu]"))
      .toHaveAttribute("aria-expanded", "false")
  }

  test("a keyboard user opens the phone menu, closes it with Escape and is back on its button", async ({ page }) => {
    await openWoken(page, "/")
    const button = page.locator("[data-e2e=site-header-menu-button]")
    const panel = page.locator("[data-e2e=site-header-panel]")

    await button.focus()
    await page.keyboard.press("Enter")
    await expect(panel).toBeVisible()
    await expect(button).toHaveAttribute("aria-expanded", "true")
    await page.keyboard.press("Tab")
    await expect(panel.getByRole("link", { name: "How it works" })).toBeFocused()
    await page.keyboard.press("Escape")

    await expect(panel).toBeHidden()
    await expect(button).toBeFocused()
    await expect(button).toHaveAttribute("aria-expanded", "false")
  })

  for (const path of ["/", "/ar", "/ru", "/ja"]) {
    for (const colorScheme of ["light", "dark"] as const) {
      test(`the open phone menu on ${path} has no accessibility violations in the ${colorScheme} theme`, async ({ page }) => {
        await page.emulateMedia({ colorScheme })
        await openWoken(page, path)
        if (colorScheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/)
        else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/)
        await page.locator("[data-e2e=site-header-menu-button]").click()
        await expect(page.locator("[data-e2e=site-header-panel]")).toBeVisible()

        const { violations } = await new AxeBuilder({ page }).include("header").analyze()
        expect(violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")}`)))
          .toEqual([])
      })
    }
  }
})

test("on a 1440 × 900 screen the hero's words and the video beside them stay in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")

  await expect(page.locator("[data-e2e=home-contact]")).toBeInViewport()
  await expect(page.locator("[data-e2e=home-video]")).toBeInViewport()
})

// English only: German and Arabic titles, descriptions and prices wrap onto more lines.
test("on a 1440 × 900 screen the three Ask buttons on /pricing are fully in view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/pricing")

  for (const service of ["setup", "managed", "team-workflow"]) {
    await expect(page.locator(`[data-e2e=pricing-offer-${service}]`)).toBeInViewport({ ratio: 1 })
  }
})

for (const path of ["/ar", "/ar/pricing"]) {
  test(`on ${path} a dollar price draws as the digits, then US, then $`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(path)

    // Where each part of every price is painted, read from the characters' own boxes.
    const prices = await page.evaluate(() => {
      const found: { text: string; digits: number; us: number; usLeft: number; dollar: number }[] =
        []
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const match of node.textContent!.matchAll(/(\d[\d.,]*)\u00a0US\$/g)) {
          const box = (from: number, to: number) => {
            const range = document.createRange()
            range.setStart(node!, match.index + from)
            range.setEnd(node!, match.index + to)
            return range.getBoundingClientRect()
          }
          const digits = match[1].length
          const us = box(digits + 1, digits + 3)
          if (us.width === 0) continue
          found.push({
            text: match[0],
            digits: box(0, digits).right,
            us: us.right,
            usLeft: us.left,
            dollar: box(digits + 3, digits + 4).left,
          })
        }
      }
      return found
    })

    expect(prices.length, "no dollar price found on the page").toBeGreaterThan(0)
    for (const { text, digits, us, usLeft, dollar } of prices) {
      expect(usLeft, `"US" is left of the digits in "${text}"`).toBeGreaterThanOrEqual(digits - 0.5)
      expect(dollar, `"$" is left of "US" in "${text}"`).toBeGreaterThanOrEqual(us - 0.5)
    }
  })
}

for (const [path, row] of [["/", "home-offers"], ["/pricing", "pricing-offers"]]) {
  test(`on a 1440 × 900 screen the offer titles on ${path} start at the same height`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(path)
    const titles = page.locator(`[data-e2e=${row}] h3`)

    await expect(titles).not.toHaveCount(0)
    const tops = await titles.evaluateAll((all) => all.map((h) => h.getBoundingClientRect().top))
    const first = tops[0]
    for (const top of tops) expect(Math.abs(top - first)).toBeLessThanOrEqual(1)
  })
}

test("a phone visitor without JavaScript sees the Now screen under How it works, within the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")

  const shots = page.locator("[data-e2e=home-how-shot]")
  await expect(shots).toHaveCount(1)
  for (const shot of await shots.all()) {
    await shot.scrollIntoViewIfNeeded()
    await expect(shot).toHaveAttribute("alt", /Issuemill/)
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
