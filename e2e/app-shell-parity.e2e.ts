import type { APIRequestContext, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"
import { PRODUCT_NAME } from "../libs/ui/shell/brand.ts"

/**
 * The SPA and the admin draw the same frame, the library's `AppShell`: at 1440 px the same
 * 72 px rail of 48 px cells with the page centred in the rest of the window, and at 390 px the same
 * tab bar in place of the rail. Measured in a real browser, because happy-dom lays nothing out.
 */

const appBase = "http://app.localhost"
const adminBase = "http://admin.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

async function cleanup(request: APIRequestContext, email: string) {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

interface Layout {
  /** The rail's own width, without the border that divides it from the page. */
  rail: number
  cell: { width: number; height: number }
  /** The gap between the rail and the page's column, and between the column and the window. */
  gaps: { left: number; right: number }
  /** How far the rail starts from the window's left edge. */
  railX: number
}

/**
 * Where the page's column and its header start from the top of the window. The header's box, not
 * its `h1`: `PageHeader` moves the title down to centre it on its buttons, so a page with
 * buttons in its header has a lower title than one without, in the same frame.
 */
interface Tops {
  column: number
  header: number
}

/** The rail's width, its first navigation cell, and where the page's column sits beside it. */
async function measure(page: Page): Promise<Layout> {
  const column = page.locator("[data-e2e=rail-shell-column]")
  const cell = page.locator("[data-e2e=rail-shell-rail] [data-e2e=rail-shell-entry]").first()
  const content = page.locator("[data-e2e=app-shell-content]")
  await expect(column).toBeVisible()
  const [railBox, cellBox, contentBox] = await Promise.all([
    column.boundingBox(),
    cell.boundingBox(),
    content.boundingBox(),
  ])
  if (!railBox || !cellBox || !contentBox) throw new Error("The shell drew no rail or no page.")
  const windowWidth = await page.evaluate(() => document.documentElement.clientWidth)
  return {
    // Inside its 1 px border, which `boundingBox` would count.
    rail: await column.evaluate((element) => element.clientWidth),
    cell: { width: cellBox.width, height: cellBox.height },
    gaps: {
      left: contentBox.x - (railBox.x + railBox.width),
      right: windowWidth - (contentBox.x + contentBox.width),
    },
    railX: railBox.x,
  }
}

/** The top of the page's column and of its first page header, at the current window size. */
async function tops(page: Page): Promise<Tops> {
  const header = page.locator("[data-e2e=app-shell-content] [data-e2e=page-header]").first()
  await expect(header.locator("h1")).toBeVisible()
  const [columnBox, headerBox] = await Promise.all([
    page.locator("[data-e2e=app-shell-content]").boundingBox(),
    header.boundingBox(),
  ])
  if (!columnBox || !headerBox) throw new Error("The shell drew no page or no page header.")
  return { column: columnBox.y, header: headerBox.y }
}

/**
 * Checks the 1440 px frame, then the 390 px one, on the page as it is, and returns where its column
 * and header start at each width, so the two apps can be compared.
 */
async function expectSharedFrame(page: Page): Promise<{ wide: Tops; narrow: Tops }> {
  await page.setViewportSize({ width: 1440, height: 900 })
  const wide = await measure(page)
  const wideTops = await tops(page)
  expect(wide.railX).toBe(0)
  expect(wide.rail).toBe(72)
  expect(wide.cell).toEqual({ width: 48, height: 48 })
  expect(wide.gaps.left).toBeGreaterThan(0)
  expect(Math.abs(wide.gaps.left - wide.gaps.right)).toBeLessThanOrEqual(1)
  await expect(page.locator("[data-e2e=rail-shell-tabbar]")).toBeHidden()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator("[data-e2e=rail-shell-tabbar]")).toBeVisible()
  await expect(page.locator("[data-e2e=rail-shell-column]")).toBeHidden()
  expect(
    await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    ),
  ).toBeLessThanOrEqual(0)
  return { wide: wideTops, narrow: await tops(page) }
}

test.describe("one frame for the SPA and the admin", () => {
  test("both draw a 72 px rail at the window's edge, 48 px cells and a centred page at the same height at 1440 px, and a tab bar at 390 px; the SPA's rail holds Now, Projects, Runs, Spend, Limits and Chat only", async ({ browser, page, request }) => {
    const email = `e2e-shell-${uuidV7().slice(-8)}@example.com`
    const admin = await browser.newContext({ baseURL: adminBase })
    try {
      const response = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(response.ok(), await response.text()).toBe(true)
      const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
      expect(signedOut.ok(), await signedOut.text()).toBe(true)
      const promoted = await request.post(`${appBase}/api/test/set-role`, {
        data: { login: email, role: OPERATOR },
      })
      expect(promoted.ok(), await promoted.text()).toBe(true)

      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      await expect(page).toHaveURL("/")
      await expect(page.locator("[data-e2e=rail-shell-column]")).toBeVisible()
      // Issuemill's six pages, the group picker and the account; none of Seed's hidden features,
      // so the picker's menu lists the groups, then My groups and New group.
      await expect(page.locator(`[data-e2e="rail-shell-rail"] a[data-e2e="rail-shell-entry"]`))
        .toHaveText(["Now", "Projects", "Runs", "Spend", "Limits", "Chat"])
      await page.locator("[data-e2e=group-picker]").click()
      await expect(page.getByRole("menuitemradio")).not.toHaveCount(0)
      const all = page.locator("[data-e2e=group-picker-all]")
      await expect(all).toHaveText("My groups")
      await expect(all).toHaveAttribute("href", "/groups")
      await expect(page.locator("[data-e2e=group-picker-new]")).toHaveAttribute(
        "href",
        "/groups/new",
      )
      await page.keyboard.press("Escape")
      await expect(page.locator("[data-e2e=group-picker]")).toBeFocused()
      // The picker's menu sits in the column, so its two links are the only `/groups` ones allowed.
      for (const hidden of ["/notes", "/tags", "/groups", "/notifications", "/overview"]) {
        await expect(
          page.locator(
            `[data-e2e=rail-shell-column] a[href^="${hidden}"]:not([data-e2e=group-picker-all]):not([data-e2e=group-picker-new])`,
          ),
        ).toHaveCount(0)
      }
      const product = await expectSharedFrame(page)

      const ops = await admin.newPage()
      await ops.setViewportSize({ width: 1440, height: 900 })
      await ops.goto(`${adminBase}/sign-in`)
      await ops.locator("[data-e2e=auth-form-login]").fill(email)
      await ops.locator("[data-e2e=auth-form-password]").fill(password)
      await ops.locator("[data-e2e=auth-form-submit]").click()
      await expect(ops.locator("[data-e2e=admin-dashboard-title]")).toBeVisible()
      await expect(ops).toHaveTitle(`Dashboard · Admin · ${PRODUCT_NAME}`)
      // A verified person sees no banner, so nothing may push the product's page below the admin's.
      expect(product).toEqual(await expectSharedFrame(ops))
    } finally {
      await admin.close()
      await cleanup(request, email)
    }
  })
})
