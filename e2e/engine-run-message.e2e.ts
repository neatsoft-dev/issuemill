import type { APIRequestContext, Browser, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import arApp from "../i18n/app/ar.ts"
import arErrors from "../i18n/errors/ar.ts"

/**
 * Messaging a running run from its page (spy4x/ringmaster#512): `m` opens the form with focus in
 * it, Ctrl+Enter sends, and the message shows in the timeline waiting for the run's next tool
 * call, with the form empty again. The open form passes axe-core and does not scroll sideways at
 * 390 and 360 px, in English and Arabic, light and dark. This stack runs no engine, so a
 * development route (`POST /api/test/engine-new-run/deliver`) stands in for the run's supervisor
 * and its hook: the open page shows the message delivered without a reload, its form's live region
 * says so, and a reload still shows it delivered. On a page that has not learned its run ended, a
 * send's error offers Copy and a stop says the run had ended, both in Arabic.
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

/** Every axe-core violation in the page's `<main>`, as `rule: target` lines. */
async function violations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Where the screenshots go: beside `engine-run.e2e.ts`'s, outside the HTML report's folder. */
const shot = (name: string) => `e2e/results/shots/engine-run-message-${name}.png`

/** Adds a run of the new engine that is still going, through the development route. */
async function addNewRun(request: APIRequestContext): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-new-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}` },
  })
  expect(added.ok(), await added.text()).toBe(true)
  return (await added.json() as { id: string }).id
}

/** A signed-in device in `language` and `scheme`, on the run's page. */
async function device(
  browser: Browser,
  email: string,
  id: string,
  language: `en` | `ar`,
  scheme: `light` | `dark`,
) {
  const context = await browser.newContext({
    locale: language === `ar` ? `ar-EG` : `en-GB`,
    colorScheme: scheme,
  })
  await context.addInitScript((lang) => localStorage.setItem("language", lang), language)
  const page = await context.newPage()
  await signIn(page, email, password)
  await gotoApp(page, `/runs/${id}`, page.locator("[data-e2e=engine-run-message]"))
  return { context, page }
}

test.describe("messaging a run from its page", () => {
  test("m opens the form with focus, Ctrl+Enter sends, and the message waits in the timeline", async ({ browser, request }) => {
    test.setTimeout(180_000)
    const email = `e2e-run-message-${uuidV7().slice(-8)}@example.com`
    // The account keeps the language its first device used, so Arabic gets an account of its own.
    const arabic = `e2e-run-message-ar-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      await signUpAdmin(request, arabic)
      const id = await addNewRun(request)
      const { context, page } = await device(browser, email, id, `en`, `light`)
      try {
        // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
        await page.setViewportSize({ width: 390, height: 2400 })
        const action = page.locator("[data-e2e=engine-run-message]")
        // The run the development route adds writes code, so it is a run, not a lead.
        await expect(action).toHaveAccessibleName("Give instructions")

        const input = page.locator("[data-e2e=engine-run-message-input]")
        await page.keyboard.press("m")
        await expect(input).toBeFocused()
        await expect(page.locator("label[for=run-message]")).toHaveText("Your instructions")

        await input.fill("Skip the docs step")
        await page.keyboard.press("Control+Enter")
        const entry = page.locator("[data-e2e=engine-run-message-entry]")
        await expect(entry).toContainText("Skip the docs step")
        await expect(entry.locator("[data-e2e=engine-run-message-status]"))
          .toHaveText("Not queued yet")
        await expect(input).toHaveValue("")

        // The run reaches a tool call: the page shows the delivery live and the form says so.
        const status = entry.locator("[data-e2e=engine-run-message-status]")
        const delivered = await request.post(`${appBase}/api/test/engine-new-run/deliver`, {
          data: { id },
        })
        expect(delivered.ok(), await delivered.text()).toBe(true)
        expect(await delivered.json()).toEqual({ delivered: 1 })
        await expect(status).toHaveText(/^Queued for the agent /)
        await expect(page.locator("[data-e2e=engine-run-message-form] > p[aria-live]"))
          .toHaveText("Queued for the agent.")

        // The message and its delivery are the API's, not only the page's: a fresh read still
        // shows both.
        await page.reload()
        await expect(entry).toContainText("Skip the docs step")
        await expect(status).toHaveText(/^Queued for the agent /)
      } finally {
        await context.close()
      }

      // The open form with a draft, in both languages and both themes, at both phone widths.
      for (
        const [language, scheme] of [[`en`, `light`], [`en`, `dark`], [`ar`, `light`], [
          `ar`,
          `dark`,
        ]] as const
      ) {
        const who = language === `ar` ? arabic : email
        const { context, page } = await device(browser, who, id, language, scheme)
        try {
          if (language === `ar`) await expect(page.locator("html")).toHaveAttribute("dir", "rtl")
          await page.locator("[data-e2e=engine-run-message]").click()
          await page.locator("[data-e2e=engine-run-message-input]").fill(
            language === `ar` ? `تخطَّ خطوة التوثيق` : `Then open the PR as a draft`,
          )
          for (const width of [390, 360]) {
            const name = `${language}-${scheme}-${width}`
            await page.setViewportSize({ width, height: 2400 })
            expect(await violations(page), `the message form, ${name}`).toEqual([])
            expect(await overflow(page), `the message form scrolls sideways, ${name}`)
              .toBeLessThanOrEqual(0)
            await page.setViewportSize({ width, height: 844 })
            await page.locator("[data-e2e=engine-run-message-form]").scrollIntoViewIfNeeded()
            await page.screenshot({ path: shot(name) })
          }
        } finally {
          await context.close()
        }
      }
    } finally {
      await cleanup(request, email)
      await cleanup(request, arabic)
    }
  })

  // spy4x/ringmaster#599 and #558: the page has not learned yet that the run ended, so the send is
  // refused and its error offers Copy; Stop on the same page is refused too, both in Arabic.
  test("in Arabic, a send to a run that ended offers Copy, and a stop says the run had ended", async ({ browser, request }) => {
    test.setTimeout(180_000)
    const email = `e2e-run-ended-ar-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      for (const scheme of [`light`, `dark`] as const) {
        const id = await addNewRun(request)
        const { context, page } = await device(browser, email, id, `ar`, scheme)
        try {
          await expect(page.locator("html")).toHaveAttribute("dir", "rtl")
          await page.locator("[data-e2e=engine-run-message]").click()
          await page.locator("[data-e2e=engine-run-message-input]").fill(`تخطَّ خطوة التوثيق`)
          // Every read of the run from now on stays unanswered, so the page keeps the run going.
          await page.route(`**/api/engine/runs/${id}`, () => {})
          const finished = await request.post(`${appBase}/api/test/engine-new-run/end`, {
            data: { id },
          })
          expect(finished.ok(), await finished.text()).toBe(true)

          await page.locator("[data-e2e=engine-run-message-send]").click()
          await expect(page.locator("[data-e2e=engine-run-message-error]"))
            .toHaveText(arApp[`RunMessage.ended`])
          const copy = page.locator("[data-e2e=engine-run-message-error-copy]")
          await expect(copy).toBeVisible()
          await expect(copy).toHaveText(arApp[`RunMessage.copy`])
          for (const width of [390, 360]) {
            const name = `ar-ended-${scheme}-${width}`
            await page.setViewportSize({ width, height: 844 })
            expect(await overflow(page), `the refused send scrolls sideways, ${name}`)
              .toBeLessThanOrEqual(0)
            // Centred, so the phone's fixed tab bar does not cover Copy.
            await copy.evaluate((button) => button.scrollIntoView({ block: `center` }))
            await page.screenshot({ path: shot(name) })
          }

          if (scheme === `light`) {
            await page.locator("[data-e2e=engine-run-message-input]").blur()
            await page.keyboard.press("s")
            await page.locator("[data-e2e=engine-run-stop-dialog-wrap]").click()
            await expect(page.locator("[data-e2e=engine-run-stop-toast]"))
              .toContainText(arErrors[`Reason.RUN_ENDED`])
          }
        } finally {
          await context.close()
        }
      }
    } finally {
      await cleanup(request, email)
    }
  })
})
