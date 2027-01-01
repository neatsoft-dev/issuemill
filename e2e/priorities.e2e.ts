import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import { addProject } from "./fixtures/add-project.ts"

/**
 * Change a project's weight and the global wait from the keyboard. Saving reorders the display
 * while the API keeps its tie order. Check the draft at both widths in both palettes.
 */

// Double quotes: `e2e-local.sh` adds the port to this URL only when it ends in a double quote.
const appBase = "http://app.localhost"
const password = `Passw0rd!`

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = [`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`]

interface Priorities {
  order: string[]
  weights: Record<string, number>
  waitHours: number
}

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** The priorities in force, read with the page's own session. */
async function prioritiesNow(page: Page): Promise<Priorities> {
  const response = await page.request.get(`${appBase}/api/engine/projects`)
  expect(response.ok(), await response.text()).toBe(true)
  return (await response.json()).priorities
}

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include(`main`).withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(` `)}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/**
 * Each link and button shown in `<main>` that is shorter than 44 px, by its name or text. A control
 * inside a `<label>` is measured by the label, since a tap anywhere on it works the control.
 */
const shortTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(`main a, main button, main [role=switch]`)]
      .filter((element) =>
        element.checkVisibility() &&
        (element.closest(`label`) ?? element).getBoundingClientRect().height < 44
      )
      .map((element) => element.getAttribute(`aria-label`) ?? element.textContent?.trim() ?? ``)
  )

/** The page's project names, first first. */
const names = (page: Page) => page.locator(`[data-e2e=priorities-name]`).allTextContents()

test.describe(`the Priorities page`, () => {
  test(`opens from Limits, saves weights and wait without changing tie order, and supports Undo`, async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-priorities-${uuidV7().slice(-8)}@example.com`
    const one = `e2e-${uuidV7().slice(-8)}a`
    const two = `e2e-${uuidV7().slice(-8)}b`
    let before: Priorities | null = null
    try {
      await signUpAdmin(request, email)
      // An account of this admin's group, so another spec's group never holds it.
      const account = `e2e-${uuidV7().slice(-8)}`
      for (const name of [one, two]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      await page.setViewportSize({ width: 390, height: 844 })
      await signIn(page, email, password)
      for (const name of [one, two]) await addProject(page, name, account)
      before = await prioritiesNow(page)

      // Limits' last row opens the page.
      await gotoApp(page, `/limits`, page.locator(`[data-e2e=limits-priorities]`))
      await page.locator(`[data-e2e=limits-priorities] a`).click()
      await expect(page).toHaveURL(`/priorities`)
      await expect(page.locator(`[data-e2e=page-title]`)).toHaveText(`Priorities`)
      await expect(page.locator(`[data-e2e=priorities-footer]`)).toHaveCount(0)

      // Other specs' projects may stand between or around these two, and the engine orders new
      // projects its own way, so the order is compared by the two names' places.
      await expect(page.locator(`[data-e2e=priorities-name]`, { hasText: two })).toBeVisible()
      const saved = await names(page)
      expect(saved).toEqual(expect.arrayContaining([one, two]))
      const [upper, lower] = saved.indexOf(one) < saved.indexOf(two) ? [one, two] : [two, one]
      await expect(page.locator(`[data-sortable-handle], [data-sortable-move]`)).toHaveCount(0)

      // The lower's weight steps up by the keyboard, and the row says what it was.
      const weight = page.getByRole(`spinbutton`, { name: `Weight: ${lower}` })
      const weightBefore = Number(await weight.getAttribute(`aria-valuenow`))
      const weightAfter = weightBefore + 1
      await weight.press(`ArrowUp`)
      await expect(weight).toHaveAttribute(`aria-valuenow`, String(weightAfter))
      await expect(page.locator(`[data-e2e=priorities-unsaved]`)).toHaveText(`1 unsaved change`)
      await expect(page.locator(`[data-e2e=priorities-was]`)).toHaveText(
        `weight was ${weightBefore}`,
      )
      expect(await names(page)).toEqual(saved)
      await page.locator(`[data-e2e=priorities-discard]`).press(`Enter`)
      await expect(weight).toBeFocused()
      await expect(weight).toHaveAttribute(`aria-valuenow`, String(weightBefore))

      // The longest wait goes to off by Home, then to 6 hours by PageUp.
      const wait = page.getByRole(`spinbutton`, { name: `Longest wait` })
      await wait.focus()
      await page.keyboard.press(`Home`)
      await expect(wait).toHaveAttribute(`aria-valuetext`, `Off`)
      await page.keyboard.press(`PageUp`)
      await expect(wait).toHaveAttribute(`aria-valuenow`, `6`)
      await expect(page.locator(`[data-e2e=priorities-wait-hint]`)).toContainText(`6 hours`)

      await weight.press(`ArrowUp`)
      await expect(weight).toHaveAttribute(`aria-valuenow`, String(weightAfter))
      for (const colorScheme of [`light`, `dark`] as const) {
        await page.emulateMedia({ colorScheme })
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 1200 })
          // Axe can catch the button labels and fills halfway between palettes.
          await page.waitForFunction(
            (dark) =>
              document.documentElement.classList.contains(`dark`) === dark &&
              document.getAnimations().every((animation) =>
                animation.playState !== `running` ||
                animation.effect?.getComputedTiming().endTime === Infinity
              ),
            colorScheme === `dark`,
          )
          expect(await violationsInMain(page), `${colorScheme}, ${width} px`).toEqual([])
          expect(await overflow(page)).toBeLessThanOrEqual(0)
          if (width === 390) {
            expect(await page.locator(`[data-e2e=priorities-row] button`).count()).toBe(
              saved.length * 2,
            )
            expect(await shortTargets(page)).toEqual([])
            for (const name of await page.locator(`[data-e2e=priorities-name]`).all()) {
              // The name itself fits its text. Measure the space available for longer names.
              expect((await name.locator(`..`).boundingBox())!.width).toBeGreaterThan(100)
            }
          }
        }
      }

      // Save lands: a toast, and the footer goes.
      await page.locator(`[data-e2e=priorities-save]`).click()
      await expect(page.locator(`[data-e2e=priorities-toast]`)).toContainText(`Priorities saved.`)
      await expect(page.locator(`[data-e2e=priorities-footer]`)).toHaveCount(0)

      await expect(weight).toBeFocused()
      const pair = async () =>
        (await names(page)).filter((name) => name === lower || name === upper)
      expect(await pair()).toEqual([lower, upper])
      await page.locator(`[data-e2e=priorities-undo]`).press(`Enter`)
      await expect.poll(pair).toEqual([upper, lower])
      await expect(weight).toHaveAttribute(`aria-valuenow`, String(weightBefore))

      // Undo the Undo and reload to verify persistence.
      await page.locator(`[data-e2e=priorities-undo]`).press(`Enter`)
      await expect.poll(pair).toEqual([lower, upper])
      await gotoApp(page, `/priorities`, page.locator(`[data-e2e=priorities-list]`))
      await expect.poll(pair).toEqual([lower, upper])
      await expect(page.getByRole(`spinbutton`, { name: `Weight: ${lower}` }))
        .toHaveAttribute(`aria-valuenow`, String(weightAfter))
      await expect(page.getByRole(`spinbutton`, { name: `Longest wait` }))
        .toHaveAttribute(`aria-valuenow`, `6`)
      const after = await prioritiesNow(page)
      expect(after.weights[lower]).toBe(weightAfter)
      expect(after.waitHours).toBe(6)
      expect(after.order.filter((name) => name === lower || name === upper)).toEqual([upper, lower])
    } finally {
      // The priorities are the whole stack's: put them back for the specs after.
      if (before !== null) {
        const now = await prioritiesNow(page)
        const kept = (names: string[]) => names.filter((name) => now.order.includes(name))
        const value = {
          ...now,
          order: [
            ...kept(before.order),
            ...now.order.filter((name) => !before!.order.includes(name)),
          ],
          weights: Object.fromEntries(
            now.order.map((name) => [name, before!.weights[name] ?? now.weights[name]]),
          ),
          waitHours: before.waitHours,
        }
        const put = await callOperation(page, appBase, `engine.priorities.set`, {
          value,
          expected: now,
        })
        expect.soft(put.ok(), await put.text()).toBe(true)
      }
      await cleanup(request, email)
    }
  })
})
