import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * Priorities (`/priorities`, spy4x/ringmaster-next#338): Limits' last row opens it, a project moves
 * by its handle's keyboard and by its Move menu, the footer counts the draft, a focus switch
 * flips, a weight, the share mode and the longest wait change by the keyboard (spy4x/ringmaster-next#407), Save lands
 * with a toast, a reload shows all of it saved, and the page passes axe-core at 390 px without
 * sideways scrolling, with every control at least 44 px tall.
 */

// Double quotes: `e2e-local.sh` adds the port to this URL only when it ends in a double quote.
const appBase = "http://app.localhost"
const password = `Passw0rd!`

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = [`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`]

interface Priorities {
  order: string[]
  weights: Record<string, number>
  focus: string[]
  mode: string
  waitHours: number
}

async function cleanup(request: APIRequestContext, email: string): Promise<void> {
  const response = await request.post(`${appBase}/api/test/cleanup-user`, {
    data: { login: email },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** Adds the project `name` on `account` through the form, as a person does. */
async function addProject(page: Page, name: string, account: string): Promise<void> {
  await gotoApp(page, `/projects/new`, page.locator(`[data-e2e=project-add-name]`))
  await page.locator(`[data-e2e=project-add-name]`).fill(name)
  await page.locator(`[data-e2e=project-add-account-${account}]`).check()
  await page.locator(`[data-e2e=project-add-submit]`).click()
  await expect(page).toHaveURL(`/projects/${name}`)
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

/**
 * The height of each icon-only button, the − and + beside every stepper and each Move menu button, in
 * whole pixels, so a spec can say both that there are some and that none is under 44 px.
 */
const iconButtonHeights = (page: Page) =>
  page.evaluate(() =>
    [
      ...[...document.querySelectorAll(`main [role=spinbutton]`)].flatMap((spin) => [
        ...spin.parentElement!.querySelectorAll(`button`),
      ]),
      ...document.querySelectorAll(`main button[aria-label^="Move "]`),
    ].map((button) => Math.round(button.getBoundingClientRect().height))
  )

/** The Move menu buttons that cover part of their row's weight stepper or "Focus today" switch. */
const coveredByMove = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(`main button[aria-label^="Move "]`)].filter((button) => {
      const menu = button.getBoundingClientRect()
      return [...button.closest(`li`)!.querySelectorAll(`[role=spinbutton] ~ button, label`)]
        .some((control) => {
          const box = control.getBoundingClientRect()
          return box.right > menu.left && box.left < menu.right && box.bottom > menu.top &&
            box.top < menu.bottom
        })
    }).map((button) => button.getAttribute(`aria-label`))
  )

/** Moves the project `name` one place up through its Move menu. */
const moveUp = async (page: Page, name: string) => {
  await page.getByRole(`button`, { name: `Move ${name}`, exact: true }).click()
  await page.getByRole(`menu`, { name: `Move ${name}` }).getByRole(`menuitem`, { name: `Move up` })
    .click()
}

/** The page's project names, first first. */
const names = (page: Page) => page.locator(`[data-e2e=priorities-name]`).allTextContents()

/** Whether `a` stands right above `b` on the page now. */
const directlyAbove = async (page: Page, a: string, b: string) => {
  const now = await names(page)
  return now.indexOf(a) === now.indexOf(b) - 1
}

test.describe(`the Priorities page`, () => {
  test(`opens from Limits, moves a project by keyboard and by menu, flips focus, sets a weight, the mode and the wait, saves, keeps it after a reload, and passes axe-core at 390 px`, async ({ page, request }) => {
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
      const gap = saved.indexOf(lower) - saved.indexOf(upper)

      // The handle's keyboard: Space picks the lower up, each ArrowUp passes one row, Space drops
      // it right above the upper.
      const handle = page.locator(`[data-sortable-item="${lower}"] [data-sortable-handle]`)
      await handle.focus()
      await page.keyboard.press(`Space`)
      for (let step = 0; step < gap; step++) await page.keyboard.press(`ArrowUp`)
      await page.keyboard.press(`Space`)
      await expect.poll(() => directlyAbove(page, lower, upper)).toBe(true)
      await expect(page.locator(`[data-e2e=priorities-unsaved]`)).toHaveText(`1 unsaved change`)
      await expect(page.locator(`[data-e2e=priorities-was]`).first()).toBeVisible()

      // Move up in the upper's menu takes it back above the lower.
      await moveUp(page, upper)
      await expect.poll(() => directlyAbove(page, upper, lower)).toBe(true)

      // The lower's Move up puts it first of the two again, and its focus switch flips on.
      await moveUp(page, lower)
      await expect.poll(() => directlyAbove(page, lower, upper)).toBe(true)
      const focus = page.getByRole(`switch`, { name: `Focus today: ${lower}` })
      await expect(focus).toHaveAttribute(`aria-checked`, `false`)
      await focus.click()
      await expect(focus).toHaveAttribute(`aria-checked`, `true`)
      await expect(page.locator(`[data-e2e=priorities-footer]`)).toBeVisible()

      // The lower's weight steps up by the keyboard, and the row says what it was.
      const weight = page.getByRole(`spinbutton`, { name: `Weight: ${lower}` })
      const weightBefore = Number(await weight.getAttribute(`aria-valuenow`))
      const weightAfter = weightBefore < 10 ? weightBefore + 1 : weightBefore - 1
      await weight.focus()
      await page.keyboard.press(weightBefore < 10 ? `ArrowUp` : `ArrowDown`)
      await expect(weight).toHaveAttribute(`aria-valuenow`, String(weightAfter))
      await expect(page.locator(`[data-sortable-item="${lower}"] [data-e2e=priorities-was]`))
        .toContainText(`weight was ${weightBefore}`)

      // The share mode flips by the arrow keys on its chosen segment.
      const modes = page.getByRole(`radiogroup`, { name: `Share mode` })
      const modeBefore = await modes.getByRole(`radio`, { checked: true }).textContent()
      const modeAfter = modeBefore === `Share` ? `Strict` : `Share`
      await modes.getByRole(`radio`, { checked: true }).focus()
      await page.keyboard.press(`ArrowRight`)
      await expect(modes.getByRole(`radio`, { checked: true })).toHaveText(modeAfter)

      // The longest wait goes to off by Home, then to 6 hours by PageUp.
      const wait = page.getByRole(`spinbutton`, { name: `Longest wait` })
      await wait.focus()
      await page.keyboard.press(`Home`)
      await expect(wait).toHaveAttribute(`aria-valuetext`, `Off`)
      await page.keyboard.press(`PageUp`)
      await expect(wait).toHaveAttribute(`aria-valuenow`, `6`)
      await expect(page.locator(`[data-e2e=priorities-wait-hint]`)).toContainText(`6 hours`)

      // Each weight's and the wait's − and +, and the Move menu buttons: two rows give at least 2 × 2
      // step buttons, the wait 2 more, and 2 Move menu buttons. Named before the general checks below.
      const icons = await iconButtonHeights(page)
      expect(icons.length, `icon buttons found at 390 px`).toBeGreaterThanOrEqual(8)
      expect(icons.filter((height) => height < 44), `icon buttons under 44 px at 390 px`)
        .toEqual([])
      expect(await coveredByMove(page)).toEqual([])
      for (const name of await page.locator(`[data-e2e=priorities-name]`).all()) {
        expect((await name.boundingBox())!.width).toBeGreaterThan(100)
      }
      expect(await violationsInMain(page)).toEqual([])
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      expect(await shortTargets(page)).toEqual([])

      // Save lands: a toast, and the footer goes.
      await page.locator(`[data-e2e=priorities-save]`).click()
      await expect(page.locator(`[data-e2e=priorities-toast]`)).toContainText(`Priorities saved.`)
      await expect(page.locator(`[data-e2e=priorities-footer]`)).toHaveCount(0)

      // A reload shows the saved order and focus, and the API holds them.
      await gotoApp(page, `/priorities`, page.locator(`[data-e2e=priorities-list]`))
      await expect.poll(() => directlyAbove(page, lower, upper)).toBe(true)
      await expect(page.getByRole(`switch`, { name: `Focus today: ${lower}` }))
        .toHaveAttribute(`aria-checked`, `true`)
      await expect(page.getByRole(`spinbutton`, { name: `Weight: ${lower}` }))
        .toHaveAttribute(`aria-valuenow`, String(weightAfter))
      await expect(page.getByRole(`radio`, { checked: true })).toHaveText(modeAfter)
      await expect(page.getByRole(`spinbutton`, { name: `Longest wait` }))
        .toHaveAttribute(`aria-valuenow`, `6`)
      const after = await prioritiesNow(page)
      expect(after.focus).toContain(lower)
      expect(after.weights[lower]).toBe(weightAfter)
      expect(after.mode).toBe(modeAfter.toLowerCase())
      expect(after.waitHours).toBe(6)
      expect(after.order.indexOf(lower)).toBe(after.order.indexOf(upper) - 1)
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
          focus: kept(before.focus),
          weights: Object.fromEntries(
            now.order.map((name) => [name, before!.weights[name] ?? now.weights[name]]),
          ),
          mode: before.mode,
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
