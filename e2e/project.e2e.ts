import type { APIRequestContext, Locator, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import { LEAD_LIMIT_RAISED } from "../libs/ui/lead-limit-text.ts"

/**
 * A project's page (`/projects/:name`, docs/engine-project-page.md): `l` focuses the lead limit, an
 * arrow sets it at once with a toast that offers Undo, the page passes axe-core without sideways
 * scrolling at 390 px, Relations shows the blocker to finish first and opens its list from the
 * keyboard, and "Stop all runs" asks first, then says which runs it could not stop. Focus stays on
 * the checked account chip after two fast arrows, after Undo, and after a refused change.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"

/** A blocker's title long enough to be cut in its graph box. */
const BLOCKER_TITLE = `An open issue that blocks the queue, with a title far longer than its box`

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

/** How far the page scrolls sideways; 0 or less when it does not. */
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/**
 * The link a tap near a row's right end lands on, through any stretched `::after`, and whether the
 * row is at least 44 px tall.
 */
const rowTap = (row: Locator) =>
  row.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint(box.right - 8, box.top + box.height / 2)
    return { href: hit?.closest("a")?.href ?? null, tall: box.height >= 44 }
  })

/** How many lines of text an element takes. */
const lineCount = (element: Locator) =>
  element.evaluate((node) =>
    Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight))
  )

test.describe("a project's page", () => {
  test("l focuses the lead limit, an arrow sets it with Undo, Relations names the blocker to finish first, Stop all runs asks first, and it passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-page-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}`
    const blockedIssue = `acme/${name}#97`
    const blockerIssue = `acme/${name}#96`
    try {
      await signUpAdmin(request, email)
      // A checkout and a sign-in for an account of this admin's group, so the project can be added
      // on that account, and a run of it still going in the old engine.
      const account = `e2e-${uuidV7().slice(-8)}`
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      const run = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, project: name, activity: `e2e` },
      })
      expect(run.ok(), await run.text()).toBe(true)
      // An ended run whose issue is blocked: a queue row, and a recent run with a long title.
      const blocked = await request.post(`${appBase}/api/test/engine-run`, {
        data: {
          name: `e2e-${uuidV7().slice(-8)}`,
          project: name,
          issue: blockedIssue,
          title: `A queue item whose title is far too long to fit on one line of a phone screen`,
          blocked: true,
          blockedBy: [{ issue: blockerIssue, title: BLOCKER_TITLE }],
        },
      })
      expect(blocked.ok(), await blocked.text()).toBe(true)
      await signIn(page, email, password)
      await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
      await page.locator("[data-e2e=project-add-name]").fill(name)
      // Picked, as other specs may have signed in more accounts, which leaves none picked.
      await page.locator(`[data-e2e=project-add-account-${account}]`).check()
      await page.locator("[data-e2e=project-add-submit]").click()
      await expect(page).toHaveURL(`/projects/${name}`)
      await expect(page.locator("[data-e2e=project-title]")).toHaveText(name)
      // The project joined the account's group, and is offered only that group's accounts.
      await expect(page.getByText(/In group .+\. Only its accounts are offered\./)).toBeVisible()

      // A new project starts at lead limit 0, which reads Off.
      const stepper = page.getByRole("spinbutton", { name: "Lead limit" })
      await expect(stepper).toHaveText("Off")
      await page.locator("[data-e2e=project-title]").click()
      await page.keyboard.press("l")
      await expect(stepper).toBeFocused()
      await page.keyboard.press("ArrowUp")
      await expect(stepper).toHaveText("1")
      const toast = page.locator("[data-e2e=lead-limit-toast]")
      await expect(toast).toContainText("Lead limit set to 1.")
      await expect(toast).toContainText(LEAD_LIMIT_RAISED)
      await page.locator("[data-e2e=lead-limit-undo]").click()
      await expect(stepper).toHaveText("Off")
      await expect(toast).toContainText("Lead limit set to 0.")

      await page.setViewportSize({ width: 390, height: 1200 })
      await expect(page.locator("[data-e2e=now-running-row]")).toHaveCount(1)
      // Relations: the open blocker outside the queue is the one to finish first, a link to GitHub.
      const relations = page.locator("[data-e2e=project-relations]")
      await expect(relations).toBeVisible()
      await expect(page.locator("[data-e2e=project-relations-first]")).toHaveText(
        "Finish #96 first: it holds up 1 issue.",
      )
      const blockerUrl = `https://github.com/${blockerIssue.replace(`#`, `/issues/`)}`
      const graph = relations.getByRole("group", { name: "Which issues block which" })
      await expect(graph.locator(`a[href="${blockerUrl}"]`)).toHaveCount(1)
      // The list says the same for the keyboard: Enter on its summary opens it.
      const summary = relations.getByText("Show as a list")
      await expect(summary).toBeVisible()
      await summary.focus()
      await page.keyboard.press("Enter")
      const listRow = page.locator("[data-e2e=project-relations-row]")
      await expect(listRow).toBeVisible()
      await expect(listRow).toContainText("#97")
      await expect(listRow).toContainText("waits on #96")
      expect(await violationsInMain(page), `the project's page at 390 px`).toEqual([])
      expect(await overflow(page), `the project's page scrolls sideways at 390 px`)
        .toBeLessThanOrEqual(0)
      // A finger anywhere on a queue row opens its issue, and the row is at least 44 px tall.
      const queueRow = page.locator("[data-e2e=project-queue-row]").first()
      expect.soft(await rowTap(queueRow), `what a tap at a queue row's far end hits`).toEqual({
        href: `https://github.com/${blockedIssue.replace(`#`, `/issues/`)}`,
        tall: true,
      })
      // A recent run's long title wraps to two lines on a phone, as every list's title does.
      const longTitle = page.locator("[data-e2e=project-recent-title]", { hasText: `far too long` })
      expect.soft(await lineCount(longTitle), `lines of a long recent run title at 390 px`).toBe(2)
      await page.screenshot({ path: test.info().outputPath(`project-390.png`), fullPage: true })

      // The old engine's runs cannot be stopped from here until the handover: the page says so.
      await page.locator("[data-e2e=project-more]").click()
      await page.locator("[data-e2e=project-stop-all]").click()
      const dialog = page.locator("[data-e2e=project-stop-dialog]")
      await expect(dialog).toContainText(`Stop all runs in ${name}?`)
      await page.locator("[data-e2e=project-stop-confirm]").click()
      await expect(dialog).toHaveCount(0)
      await expect(page.locator("[data-e2e=project-stop-toast]")).toContainText(
        "Couldn't stop 1 of 1 run: No such run. That run keeps going.",
      )

      // A full load of a name no project has says so and offers to add it.
      await gotoApp(page, `/projects/${name}x`, page.locator("[data-e2e=project-missing]"))
      await expect(page.locator("[data-e2e=project-title]")).toHaveText("Project not found")
      await expect(page.locator("[data-e2e=project-missing]")).toContainText(`"${name}x"`)
    } finally {
      // Off "Needs you", so a later spec on Now does not see this blocked item.
      await request.post(`${appBase}/api/test/engine-queue/unblock`, {
        data: { issues: [blockedIssue] },
      })
      await cleanup(request, email)
    }
  })

  // spy4x/issuemill#1045
  test("focus stays on the checked account chip after two fast arrows, after Undo and after a conflict", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-account-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}`
    // Sorted, so the arrow keys walk them in this order.
    const id = uuidV7().slice(-8)
    const [first, second, third] = [`a`, `b`, `c`].map((end) => `e2e-${id}-${end}`)
    try {
      await signUpAdmin(request, email)
      // Each account goes to this admin's oldest group, so the project is offered all three.
      for (const account of [first, second, third]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      // The first account command is held until `release`. With `conflict` set, the next one plays
      // a change made in another tab: the server gets the same command for `current` instead, and
      // once it lands, the page gets the server's 409 frame, so a later read agrees with it.
      let hold = false
      let release: (() => void) | null = null
      let conflict: { message: string; current: string } | null = null
      let elsewhere: { id: string; answer: string } | null = null
      // The kind of the server's answer to the other tab's change: `server.result` once it landed.
      let otherTab: string | null = null
      await page.routeWebSocket(/\/api\/ws$/, (route) => {
        const server = route.connectToServer()
        server.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (elsewhere === null || message.requestId !== elsewhere.id) return route.send(frame)
          otherTab = message.kind
          route.send(elsewhere.answer)
          elsewhere = null
        })
        route.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (message.kind !== "client.command" || message.name !== "engine.project.account") {
            server.send(frame)
          } else if (conflict !== null) {
            const other = {
              ...message,
              id: uuidV7(),
              idempotencyKey: uuidV7(),
              payload: { ...message.payload, value: conflict.current },
            }
            elsewhere = {
              id: other.id,
              answer: JSON.stringify({
                kind: "server.error",
                requestId: message.id,
                code: "conflict",
                message: conflict.message,
                details: { code: "ACCOUNT_CHANGED", current: conflict.current },
                reason: "ACCOUNT_CHANGED",
              }),
            }
            conflict = null
            server.send(JSON.stringify(other))
          } else if (hold) {
            hold = false
            release = () => server.send(frame)
          } else {
            server.send(frame)
          }
        })
      })
      await signIn(page, email, password)
      await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
      await page.locator("[data-e2e=project-add-name]").fill(name)
      // The chip's label covers its input, so a click would land on the label; Space picks it.
      await page.locator(`[data-e2e=project-add-account-${first}]`).focus()
      await page.keyboard.press("Space")
      await expect(page.locator(`[data-e2e=project-add-account-${first}]`)).toBeChecked()
      await page.locator("[data-e2e=project-add-submit]").click()
      await expect(page).toHaveURL(`/projects/${name}`)
      const chip = (account: string) => page.locator(`[data-e2e=project-account-${account}]`)
      const checked = page.locator(`[data-e2e=project-account] input:checked`)
      await expect(chip(third)).toBeVisible()
      await expect(chip(first)).toBeChecked()

      // Two fast arrows: the second lands while the first save is on its way, which refuses it.
      hold = true
      await chip(first).focus()
      await page.keyboard.press("ArrowRight")
      await expect.poll(() => release !== null).toBe(true)
      await page.keyboard.press("ArrowRight")
      await expect(chip(third)).toBeFocused()
      release!()
      const toast = page.locator("[data-e2e=account-toast]")
      await expect(toast).toContainText(`Account set to ${second}`)
      await expect(chip(second)).toBeChecked()
      await expect(checked).toBeFocused()

      // Undo with the mouse: the toast hands focus back to the chip it came from, which the save
      // leaves unchecked, so it moves on to the checked one.
      await page.locator("[data-e2e=account-undo]").click()
      await expect(toast).toContainText(`Account set to ${first}`)
      await expect(chip(first)).toBeChecked()
      await expect(chip(first)).toBeFocused()

      // Undo from the keyboard.
      await page.keyboard.press("ArrowRight")
      await expect(toast).toContainText(`Account set to ${second}`)
      await page.locator("[data-e2e=account-undo]").focus()
      await page.keyboard.press("Enter")
      await expect(toast).toContainText(`Account set to ${first}`)
      await expect(chip(first)).toBeChecked()
      await expect(chip(first)).toBeFocused()

      // A 409, in the server's frame: the account changed elsewhere meanwhile, so the page checks
      // the account now and says why, in the words of the refusal's reason (`errorText`).
      conflict = {
        message:
          `The account changed since you opened this page. It's now ${third}. Nothing was saved.`,
        current: third,
      }
      await page.keyboard.press("ArrowRight")
      await expect(page.locator("[data-e2e=account-message]")).toHaveText(
        "The account changed since you opened this page. Nothing was saved.",
      )
      expect(otherTab, `the other tab's change`).toBe("server.result")
      await expect(chip(third)).toBeChecked()
      await expect(chip(third)).toBeFocused()
    } finally {
      await cleanup(request, email)
    }
  })
})
