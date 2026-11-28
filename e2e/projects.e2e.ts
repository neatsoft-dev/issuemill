import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Projects (`/projects`, spy4x/ringmaster#237): a project added here is listed with its lead limit
 * Off; a row and Enter open its page; `c` opens Add project; the page passes axe-core and fits a
 * phone without scrolling sideways, each row's second line on one line even with every fact large.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Signs up `email`, then makes them an administrator, who may open Projects and change the engine; signed out after. */
async function signUpAdmin(request: APIRequestContext, email: string): Promise<void> {
  const response = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(response.ok(), await response.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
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

test.describe("Projects", () => {
  test("lists an added project, opens it by row and by Enter, opens Add project with c, passes axe-core and fits a phone", async ({ page, request }) => {
    // Two widths through axe-core on the dev server and the keyboard outgrow 30 s.
    test.setTimeout(90_000)
    const email = `e2e-projects-${uuidV7().slice(-8)}@example.com`
    // Long enough that the phone's second line would wrap if it could.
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
      // The account, then the group the project joined with it.
      await expect(mine.locator("td").nth(1)).toHaveText(new RegExp(`^${account} · \\S`))
      await expect(mine.locator("td").nth(2)).toHaveText("Lead limit Off")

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
          // A phone row is two lines: the name, then the rest on one line.
          const metaLines = await page.locator("[data-e2e=projects-row-meta]").evaluateAll((els) =>
            els.map((el) => Math.round(el.getBoundingClientRect().height / 24))
          )
          expect(metaLines.every((lines) => lines === 1), `${metaLines}`).toBe(true)
        }
      }

      // The row opens the project's page inside the app.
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

      // The worst phone row: every fact present and large. The read is served here, so the
      // shared stack keeps no running run, queued item or "Needs you" row of this spec.
      const worst = {
        name,
        running: 12,
        leadLimit: 0,
        queued: 1234,
        needsYou: 987,
        spend7Micros: 123_456_780_000,
      }
      await page.route(
        (url) => url.pathname === `/api/engine/projects`,
        (route) =>
          route.fulfill({ json: { projects: [worst, { ...worst, name: "b", leadLimit: 10 }] } }),
      )
      await page.setViewportSize({ width: 390, height: 2400 })
      await gotoApp(page, `/projects`, mine)
      await expect(mine.locator("[data-e2e=projects-row-meta]")).toContainText("1,234 queued")
      const worstLines = await page.locator("[data-e2e=projects-row-meta]").evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().height / 24))
      )
      expect(worstLines, `the worst rows' second lines at 390 px`).toEqual([1, 1])
      const worstOverflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
      expect(worstOverflow, `/projects scrolls sideways with the worst rows`).toBeLessThanOrEqual(0)
    } finally {
      await cleanup(request, email)
    }
  })
})
