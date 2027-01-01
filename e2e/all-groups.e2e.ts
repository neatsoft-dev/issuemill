import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import { createGroup, openGroups } from "./fixtures/groups.ts"
import { newAccount } from "./fixtures/approval.ts"

/**
 * All groups (`/limits/groups`, spy4x/ringmaster#442): the palette and Limits' "View all groups"
 * open it, it lists the accounts of every group the person is in whatever the rail's picker
 * holds, Enter on a row opens Limits with that row's group chosen in the picker, and the page
 * passes axe-core on a phone and desktop without sideways scrolling.
 */

// Double quotes: `e2e-local.sh` adds the port to this URL only when it ends in a double quote.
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
  const { violations } = await new AxeBuilder({ page }).include(`main`).withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** The group the rail's picker holds now, as the server stored it. */
async function selectedGroup(page: Page): Promise<string> {
  const response = await page.request.get(`${appBase}/api/groups/selected`)
  expect(response.ok(), await response.text()).toBe(true)
  return (await response.json()).groupId as string
}

test.describe("the All groups page", () => {
  test("the palette and Limits open it, and Enter on a row opens Limits with that row's group chosen", async ({ page, request, browser }) => {
    test.setTimeout(120_000)
    const email = `e2e-all-groups-${uuidV7().slice(-8)}@example.com`
    const mine = `e2e-${uuidV7().replaceAll(`-`, ``)}main`
    const theirs = `e2e-${uuidV7().slice(-8)}t`
    const clientName = `Client ${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      // `mine` goes to the admin's first group; `theirs` to a second one, made below.
      for (const [account, login] of [[mine, email], [theirs, undefined]]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name: `e2e-${uuidV7().slice(-8)}`, account, login },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
        const usage = await request.post(`${appBase}/api/test/engine-usage`, {
          data: { account, session: 10, weekly: 50, weeklyResetsInHours: login ? 42 : 126 },
        })
        expect(usage.ok(), await usage.text()).toBe(true)
      }
      await signIn(page, email, password)
      const first = await selectedGroup(page)
      await openGroups(page)
      await createGroup(page, clientName)
      const second = new URL(page.url()).pathname.replace(`/groups/`, ``)
      const assigned = await callOperation(page, appBase, `engine.account.group`, {
        account: theirs,
        group: second,
        expected: null,
      })
      expect(assigned.ok(), await assigned.text()).toBe(true)

      // Tall enough that no row sits under the phone's fixed tab bar (axe-core's target-size).
      await page.setViewportSize({ width: 390, height: 3600 })
      const row = (account: string) =>
        page.locator("[data-e2e=all-groups-row]").filter({ hasText: account })
      const picker = page.locator("[data-e2e=group-picker]")
      await gotoApp(page, `/`, page.getByRole("heading", { level: 1, name: "Now" }))
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await page.keyboard.press("Control+k")
      await expect(page.locator("[data-e2e=palette]")).toBeVisible()
      await page.keyboard.type("weekly usage")
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/limits/groups`)
      await expect(page.locator("[data-e2e=page-title]")).toHaveText(`All groups`)
      // Both groups' accounts, whichever group the picker holds.
      await expect(row(mine)).toHaveCount(1)
      await expect(row(theirs)).toHaveCount(1)
      await expect(row(mine).locator("a")).toHaveAccessibleDescription(
        /50% used.*75% of week elapsed.*25 percentage points behind pace.*Resets.*Updated/,
      )
      await expect(row(theirs).locator("[role=meter]")).toContainText(
        "25 percentage points ahead of pace",
      )
      await expect(row(theirs).locator("a")).toHaveAccessibleName(
        `${theirs}, ${clientName}: open ${clientName}'s limits`,
      )
      await expect(page.locator("[data-e2e=all-groups-verdict]")).toHaveText(
        /^(Nothing is held|\d+ of \d+ accounts? held)$/,
      )
      expect(await violationsInMain(page), `All groups at 390 px`).toEqual([])
      expect(await overflow(page)).toBeLessThanOrEqual(0)

      await row(mine).locator("a").focus()
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/limits`)
      await expect.poll(() => selectedGroup(page)).toBe(first)
      const limitsRow = (account: string) =>
        page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
      await expect(limitsRow(mine)).toHaveCount(1)
      await expect(limitsRow(theirs)).toHaveCount(0)

      // On a desktop, where the rail shows the picker.
      await page.setViewportSize({ width: 1440, height: 1600 })
      await page.locator("[data-e2e=limits-all-groups] a").click()
      await expect(page).toHaveURL(`/limits/groups`)
      await expect(row(mine).locator("[role=meter]")).toContainText(
        "25 percentage points behind pace",
      )
      expect(await violationsInMain(page), `All groups at 1440 px`).toEqual([])
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await row(theirs).locator("a").focus()
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/limits`)
      await expect.poll(() => selectedGroup(page)).toBe(second)
      await expect(picker).toHaveAccessibleName(`Group: ${clientName}`)
      await expect(limitsRow(theirs)).toHaveCount(1)
      await expect(limitsRow(mine)).toHaveCount(0)

      // A different operator owns only one group. The last row must be theirs, even in RTL.
      const operator = `e2e-operator-${uuidV7().slice(-8)}@example.com`
      const own = `e2e-${uuidV7().slice(-8)}`
      await newAccount(request, appBase, operator)
      try {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name: own, account: own, login: operator },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
        const usage = await request.post(`${appBase}/api/test/engine-usage`, {
          data: { account: own, session: 10, weekly: 50, weeklyResetsInHours: 84 },
        })
        expect(usage.ok(), await usage.text()).toBe(true)
        const context = await browser.newContext({ locale: "ar-EG", baseURL: appBase })
        try {
          const rtl = await context.newPage()
          await rtl.addInitScript(() => {
            localStorage.setItem("language", "ar")
            localStorage.setItem("theme", "dark")
          })
          await signIn(rtl, operator, password)
          const rows = rtl.locator("[data-e2e=all-groups-row]")
          await gotoApp(rtl, "/limits/groups", rows.first())
          await expect(rtl.locator("html")).toHaveAttribute("dir", "rtl")
          await expect(rows).toHaveCount(1)
          await expect(rows.last()).toContainText(own)
          await expect(rows.last().locator("[role=meter]")).toContainText("On pace")
          for (const width of [360, 390, 1440]) {
            await rtl.setViewportSize({ width, height: 1600 })
            expect(await overflow(rtl)).toBeLessThanOrEqual(0)
            expect(await violationsInMain(rtl), `All groups at ${width} px`).toEqual([])
          }
          await rows.last().locator("a").focus()
          await rtl.keyboard.press("Enter")
          await expect(rtl).toHaveURL("/limits")
        } finally {
          await context.close()
        }
      } finally {
        await cleanup(request, operator)
      }
    } finally {
      await cleanup(request, email)
    }
  })
})
