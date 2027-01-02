import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * Projects (`/projects`, spy4x/ringmaster#237): a project added here is listed with its lead limit
 * Unlimited; its name and Enter open its page; `c` opens Add project; the page passes axe-core and fits a
 * phone without scrolling sideways. Names and activity wrap inside their rows in English and
 * Arabic, and the table's own box does not scroll sideways; a phone row's second line starts on the
 * name's side (spy4x/issuemill#2108, spy4x/issuemill#2155).
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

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

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

/** A row's name link against the table's scroll box, in px. */
function nameFit(page: Page, name: string) {
  return page.locator(`[data-e2e=projects-row-link][href="/projects/${name}"]`).evaluate((link) => {
    const box = link.closest("table")!.parentElement!
    const outer = box.getBoundingClientRect()
    const inner = link.getBoundingClientRect()
    const text = link.querySelector("bdi")!.firstChild!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 1)
    const first = range.getBoundingClientRect()
    range.selectNodeContents(text)
    const all = range.getBoundingClientRect()
    const rtl = getComputedStyle(document.documentElement).direction === "rtl"
    // The second line's load text, drawn on a phone only: its visible part, not its element's box.
    const load = link.parentElement!.querySelector('[data-e2e="projects-row-meta"] > bdi')!
    const loadBox = load.getBoundingClientRect()
    const loadRange = document.createRange()
    loadRange.selectNodeContents(load)
    const words = loadRange.getBoundingClientRect()
    return {
      loadOffStart: rtl
        ? Math.abs(inner.right - Math.min(words.right, loadBox.right))
        : Math.abs(Math.max(words.left, loadBox.left) - inner.left),
      startHidden: Math.max(inner.left - first.left, first.right - inner.right),
      // How far the name sits from the side its row starts on.
      offStart: rtl ? Math.abs(inner.right - all.right) : Math.abs(all.left - inner.left),
      cut: link.scrollWidth - link.clientWidth,
      outside: Math.max(outer.left - inner.left, inner.right - outer.right),
      tableScroll: box.scrollWidth - box.clientWidth,
    }
  })
}

/**
 * At both phone widths and on a desktop: the long name wraps inside its column, the short one is whole, on the side its row starts; on a phone each second line starts on
 * that side too.
 */
async function expectNamesFit(
  page: Page,
  language: string,
  dir: string,
  names: { long: string; short: string },
): Promise<void> {
  for (const width of [390, 360, 1440]) {
    const at = `${language} at ${width} px`
    await page.setViewportSize({ width, height: 900 })
    await gotoApp(page, `/projects`, page.locator(`a[href="/projects/${names.long}"]`))
    await expect(page.locator("html")).toHaveAttribute("dir", dir)
    const fit = await nameFit(page, names.long)
    expect(fit.tableScroll, `${at}: the table scrolls sideways`).toBeLessThanOrEqual(0)
    expect(fit.cut, `${at}: the long name overflows`).toBeLessThanOrEqual(0)
    expect(fit.outside, `${at}: the long name's end is off screen`).toBeLessThanOrEqual(0)
    expect(fit.startHidden, `${at}: the long name's start is cut off`).toBeLessThanOrEqual(0)
    const short = await nameFit(page, names.short)
    expect(short.cut, `${at}: the short name is cut`).toBeLessThanOrEqual(0)
    expect(short.offStart, `${at}: the short name left its row's side`).toBeLessThanOrEqual(1)
    if (width === 1440) continue
    for (const [row, { loadOffStart }] of Object.entries({ long: fit, short })) {
      expect(loadOffStart, `${at}: the ${row} name's second line left its row's side`)
        .toBeLessThanOrEqual(1)
    }
  }
}

test.describe("Projects", () => {
  test("wraps a long name on a phone and a desktop, in English and Arabic, without the table scrolling", async ({ page, browser, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-projects-long-${uuidV7().slice(-8)}@example.com`
    const long = `probe-en-a-project-with-a-name-that-is-too-long-for-one-line-of-a-phone-screen-${
      uuidV7().slice(-8)
    }`
    const short = `p-${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      const account = `e2e-${uuidV7().slice(-8)}`
      for (const name of [long, short]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      await signIn(page, email, password)
      for (const name of [long, short]) {
        const added = await callOperation(page, appBase, `engine.project.add`, { name, account })
        expect(added.status(), await added.text()).toBe(200)
      }

      const names = { long, short }
      await expectNamesFit(page, `English`, `ltr`, names)

      // Arabic last: signing in with it may change the account's language for the pages above.
      const context = await browser.newContext({ locale: `ar-EG` })
      try {
        await context.addInitScript(() => localStorage.setItem("language", "ar"))
        const arabic = await context.newPage()
        await signIn(arabic, email, password)
        await expectNamesFit(arabic, `Arabic`, `rtl`, names)
      } finally {
        await context.close()
      }
    } finally {
      await cleanup(request, email)
    }
  })

  test("lists an added project, opens it by name and by Enter, opens Add project with c, passes axe-core and fits a phone", async ({ page, request }) => {
    // Two widths through axe-core on the dev server and the keyboard outgrow 30 s.
    test.setTimeout(90_000)
    const email = `e2e-projects-${uuidV7().slice(-8)}@example.com`
    // Long enough that a phone needs multiple lines.
    const name = `e2e-a-project-with-a-long-name-${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      // An account of its own, in this admin's group, so another spec's group never holds it.
      const account = `e2e-${uuidV7().slice(-8)}`
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      await signIn(page, email, password)
      // Added as the page's own Add project does, at lead limit 0.
      const added = await callOperation(page, appBase, `engine.project.add`, {
        name,
        account,
      })
      expect(added.status(), await added.text()).toBe(200)

      const rows = page.locator("[data-e2e=projects-row]")
      const mine = rows.filter({ has: page.locator(`a[href="/projects/${name}"]`) })
      await gotoApp(page, `/projects`, mine)
      await expect(page.locator("[data-e2e=page-title]")).toHaveText("Projects")
      await expect(mine).toHaveCount(1)
      // The group the project joined, without its account name.
      const groupCell = mine.locator("td").nth(1)
      await expect(groupCell).toHaveText(/\S/)
      await expect(groupCell).not.toContainText(account)
      await expect(groupCell).not.toContainText(" · ")
      await expect(groupCell.locator("[data-e2e=projects-row-group]")).toHaveAttribute(
        "translate",
        "no",
      )
      await expect(mine.locator("td").nth(2)).toHaveText("0 running")
      await expect(mine.getByRole("spinbutton")).toHaveText("Unlimited")

      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        await gotoApp(page, `/projects`, mine)
        expect(await violationsInMain(page), `/projects at ${width} px`).toEqual([])
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
        expect(overflow, `/projects scrolls sideways at ${width} px`).toBeLessThanOrEqual(0)
        if (width === 390) {
          await expect(mine.getByRole("switch")).toBeVisible()
          await expect(mine.getByRole("spinbutton")).toBeVisible()
        }
      }

      // The name opens the project's page inside the app.
      await mine.locator("[data-e2e=projects-row-link]").click()
      await expect(page).toHaveURL(`/projects/${name}`)
      await page.goBack()
      await expect(mine).toHaveCount(1)

      // The keyboard alone: j down to this project's row, Enter opens it.
      const at = await rows.evaluateAll(
        (els, href) => els.findIndex((el) => el.querySelector(`a[href="${href}"]`)),
        `/projects/${name}`,
      )
      for (let i = 0; i <= at; i++) await press(page, "j")
      await expect(mine).toHaveAttribute("aria-current", "true")
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/projects/${name}`)

      // c opens Add project from the list.
      await gotoApp(page, `/projects`, mine)
      await press(page, "c")
      await expect(page).toHaveURL(`/projects/new`)

      // A full phone row: every fact present and large. The read is served here, so the
      // shared stack keeps no running run, queued item or "Needs you" row of this spec.
      const worst = {
        name,
        running: 12,
        leadLimit: 0,
        queued: 1234,
        needsYou: 987,
        spend7Micros: 123_456_780_000,
        live: false,
        group: null,
      }
      const longGroup = {
        id: "01a1cc62-8ac8-75b4-ba95-0229c4530d01",
        name: "GroupWithAVeryLongUnbrokenNameToVerifyPhoneWrappingWithoutOverflowing12345",
      }
      await page.route(
        (url) => url.pathname === `/api/engine/projects`,
        (route) =>
          route.fulfill({
            json: { projects: [worst, { ...worst, name: "b", leadLimit: 10, group: longGroup }] },
          }),
      )
      await page.setViewportSize({ width: 390, height: 2400 })
      await gotoApp(page, `/projects`, mine)
      await expect(mine.locator("[data-e2e=projects-row-meta]")).toContainText("1,234 queued")
      await expect(mine.locator("[data-e2e=projects-row-meta]")).toContainText(
        "No active group. New runs can’t start.",
      )
      await expect(
        mine.locator("[data-e2e=projects-row-meta] [data-e2e=projects-row-group]"),
      ).not.toHaveAttribute("translate", "no")
      for (const meta of await page.locator("[data-e2e=projects-row-meta]").all()) {
        expect(await meta.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      }
      const worstOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
      expect(worstOverflow, `/projects scrolls sideways with the worst rows`).toBeLessThanOrEqual(0)
    } finally {
      await cleanup(request, email)
    }
  })
})
