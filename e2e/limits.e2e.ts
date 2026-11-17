import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * Limits (`/limits`, spy4x/ringmaster#288): `g l` opens it, j and k walk its controls, an arrow
 * sets a project's lead limit with Undo, the budget's field saves a new budget with Undo, a limit
 * changed elsewhere after the page loaded survives the page's stale step, and the page passes
 * axe-core at 390 px without sideways scrolling, with every link at least 44 px tall.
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

/** Signs up `email` as a person, then makes them an administrator, who may change the engine; signed out after. */
async function signUpAdmin(request: APIRequestContext, email: string): Promise<void> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: ADMIN },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Adds the project `name` through the form, as a person does. */
async function addProject(page: Page, name: string): Promise<void> {
  await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
  await page.locator("[data-e2e=project-add-name]").fill(name)
  await page.locator("[data-e2e=project-add-submit]").click()
  await expect(page).toHaveURL(`/projects/${name}`)
}

/** The daily budget now, read with the page's own session. */
async function budgetNow(page: Page): Promise<number> {
  const response = await page.request.get(`${appBase}/api/engine/overview`)
  expect(response.ok(), await response.text()).toBe(true)
  return (await response.json()).banner.budgetUsd
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Each link and button shown in `<main>` that is shorter than 44 px, by its name or text. */
const shortTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(`main a, main button, main [role=spinbutton]`)]
      .filter((element) => element.checkVisibility() && element.getBoundingClientRect().height < 44)
      .map((element) => element.getAttribute(`aria-label`) ?? element.textContent?.trim() ?? ``)
  )

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

test.describe("the Limits page", () => {
  test("g l opens it, j and k walk it, a lead limit and the budget save with Undo, a change made elsewhere survives, and it passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-${uuidV7().slice(-8)}@example.com`
    const first = `e2e-${uuidV7().slice(-8)}a`
    const second = `e2e-${uuidV7().slice(-8)}b`
    let original: number | null = null
    try {
      await signUpAdmin(request, email)
      for (const name of [first, second]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      await signIn(page, email, password)
      for (const name of [first, second]) await addProject(page, name)
      original = await budgetNow(page)

      // g l from any page opens Limits.
      await press(page, "g")
      await page.keyboard.press("l")
      await expect(page).toHaveURL(`/limits`)
      await expect(page.locator("[data-e2e=page-title]")).toHaveText("Limits")
      const firstStepper = page.getByRole("spinbutton", { name: `Lead limit of ${first}` })
      const secondStepper = page.getByRole("spinbutton", { name: `Lead limit of ${second}` })
      await expect(firstStepper).toHaveText("Off")
      await expect(secondStepper).toHaveText("Off")

      // j starts at the budget, then each row's stepper in the list's order; k goes back. Other
      // specs' projects may sort before these, so the steps are counted by place in the list.
      const budgetButton = page.locator("[data-e2e=limits-budget-edit] button")
      const steppers = page.getByRole("spinbutton")
      await expect(budgetButton).toHaveAccessibleName(/^Change daily budget, now \$/)
      await press(page, "j")
      await expect(budgetButton).toBeFocused()
      await page.keyboard.press("j")
      await expect(steppers.nth(0)).toBeFocused()
      await page.keyboard.press("j")
      await expect(steppers.nth(1)).toBeFocused()
      await page.keyboard.press("k")
      await expect(steppers.nth(0)).toBeFocused()
      await page.keyboard.press("k")
      await expect(budgetButton).toBeFocused()
      await firstStepper.focus()

      // An arrow sets the focused row's lead limit at once, with a toast that offers Undo.
      await page.keyboard.press("ArrowUp")
      await expect(firstStepper).toHaveText("1")
      const leadToast = page.locator("[data-e2e=limits-lead-toast]")
      await expect(leadToast).toContainText(`${first}: lead limit set to 1.`)
      await page.locator("[data-e2e=limits-lead-undo]").click()
      await expect(firstStepper).toHaveText("Off")
      await expect(firstStepper).toBeFocused()
      await expect(leadToast).toContainText(`${first}: lead limit set to Off.`)

      // The budget's field saves a new budget on Enter; Undo puts the old one back.
      const next = original >= 1000 ? original - 1 : original + 1
      await budgetButton.click()
      const field = page.locator("[data-e2e=limits-budget-edit] input")
      await expect(field).toBeFocused()
      await field.fill(String(next))
      await field.press("Enter")
      const budgetToast = page.locator("[data-e2e=budget-toast]")
      await expect(budgetToast).toContainText(`Daily budget set to $${next}.`)
      await expect(budgetButton).toBeFocused()
      expect(await budgetNow(page)).toBe(next)
      await page.locator("[data-e2e=budget-undo]").click()
      await expect(budgetToast).toContainText(`Daily budget set to $${original}.`)
      await expect(budgetButton).toBeFocused()
      expect(await budgetNow(page)).toBe(original)

      // Another tab sets the first project's limit to 2, and this page does not hear of it: the
      // reads its hint asks for get the old list. The page's next step is refused, reads the
      // projects again, shows the 2 and the API's words under that row only, and the 2 stays.
      const stale = await (await page.request.get(`${appBase}/api/engine/projects`)).json()
      let serveStale = true
      await page.route(
        (url) => url.pathname === `/api/engine/projects`,
        (route) => serveStale ? route.fulfill({ json: stale }) : route.continue(),
      )
      const elsewhere = await page.request.put(
        `${appBase}/api/engine/projects/${first}/lead-limit`,
        { headers, data: { value: 2, expected: 0 } },
      )
      expect(elsewhere.ok(), await elsewhere.text()).toBe(true)
      await expect(firstStepper).toHaveText("Off")
      // A stale read still on its way is older than the read the refusal starts, so it is dropped.
      serveStale = false
      await firstStepper.focus()
      await page.keyboard.press("ArrowUp")
      const rows = page.locator("[data-e2e=limits-row]")
      const firstMessage = rows.filter({ hasText: first }).locator(
        "[data-e2e=limits-lead-message]",
      )
      await expect(firstMessage).toContainText("The lead limit changed since you opened this page.")
      await expect(firstStepper).toHaveText("2")
      await expect(rows.filter({ hasText: second }).locator("[data-e2e=limits-lead-message]"))
        .toHaveCount(0)
      await page.unrouteAll()
      const read = await page.request.get(`${appBase}/api/engine/projects`)
      const { projects } = (await read.json()) as {
        projects: { name: string; leadLimit: number }[]
      }
      expect(projects.find((row) => row.name === first)?.leadLimit).toBe(2)

      await page.setViewportSize({ width: 390, height: 1200 })
      await page.reload()
      await expect(firstStepper).toHaveText("2")
      expect(await violationsInMain(page), `Limits at 390 px`).toEqual([])
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      expect(await shortTargets(page), `targets under 44 px on Limits at 390 px`).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`limits-390.png`), fullPage: true })
    } finally {
      // The budget is the whole stack's: put it back for the specs after this one.
      if (original !== null) {
        const now = await budgetNow(page)
        if (now !== original) {
          await page.request.put(`${appBase}/api/engine/budget`, {
            headers,
            data: { value: original, expected: now },
          })
        }
      }
      await cleanup(request, email)
    }
  })
})
