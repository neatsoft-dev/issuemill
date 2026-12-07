import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * "Add project" (`/projects/new`, docs/engine-projects.md): Projects opens it with its primary
 * action and with `c`, a bad name is refused as it is typed with the message tied to the field,
 * an add lands on the project's page with focus on its heading, and the page passes axe-core
 * without sideways scrolling at 390 px.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const ADMIN = 4

/** The WCAG A and AA rules axe-core checks a page against. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

const INVALID =
  "Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters."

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

/**
 * Records a checkout of `acme/<name>` on the host, as the mirror's pass would, and a sign-in for
 * a Claude account named after it, as the dispatcher records one when it finds its token file, in
 * the group of the admin `email`. Each spec's own account keeps another spec's group out of it.
 * Answers the account.
 */
async function addCheckout(
  request: APIRequestContext,
  name: string,
  email: string,
): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-checkout`, {
    data: { name, account: name, login: email },
  })
  expect(added.ok(), await added.text()).toBe(true)
  return name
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

/** The text of every element that describes `field`, as a screen reader reads its description. */
const descriptionOf = (page: Page, selector: string) =>
  page.locator(selector).evaluate((field) =>
    (field.getAttribute("aria-describedby") ?? "").split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
  )

test.describe("Add project", () => {
  test("refuses a bad name as it is typed, adds a repository with a checkout and lands on its page with focus on the heading", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-add-project-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}`
    const field = "[data-e2e=project-add-name]"
    try {
      await signUpAdmin(request, email)
      const account = await addCheckout(request, name, email)
      await signIn(page, email, password)
      await gotoApp(page, `/projects`, page.locator("[data-e2e=page-title]"))

      // Projects' primary action opens the page, and so does `c`.
      await page.locator("[data-e2e=project-add-open]").click()
      await expect(page).toHaveURL(`/projects/new`)
      await expect(page.locator("[data-e2e=page-title]")).toHaveText("Add project")
      await page.goBack()
      await expect(page).toHaveURL(`/projects`)
      await page.locator("body").press("c")
      await expect(page).toHaveURL(`/projects/new`)

      await page.locator(field).fill("acme/shop")
      await expect(page.locator(field)).toHaveAttribute("aria-invalid", "true")
      expect(await descriptionOf(page, field)).toContain(INVALID)
      await page.locator("[data-e2e=project-add-submit]").click()
      await expect(page.locator(field)).toBeFocused()

      await page.locator(field).fill(name)
      await expect(page.locator(field)).not.toHaveAttribute("aria-invalid", "true")
      // The account its runs sign in as: one with a sign-in on the host.
      await page.locator(`[data-e2e=project-add-account-${account}]`).check()
      await page.locator("[data-e2e=project-add-submit]").click()

      await expect(page).toHaveURL(`/projects/${name}`)
      const heading = page.locator("[data-e2e=project-title]")
      await expect(heading).toHaveText(name)
      await expect(page.locator("h1")).toBeFocused()
      await expect(page.locator("[data-e2e=project-added]")).toContainText(
        `Added ${name}. The lead starts no runs here until you raise its lead limit.`,
      )

      // The same name again: nothing changed, said on the field.
      await gotoApp(page, `/projects/new`, page.locator(field))
      await page.locator(field).fill(name)
      await expect(page.locator(field)).toHaveAttribute("aria-invalid", "true")
      expect(await descriptionOf(page, field)).toContain(
        `${name} is already a project. Nothing changed.`,
      )
    } finally {
      await cleanup(request, email)
    }
  })

  test("says when the accounts were not read, and reads them again on Try again", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-add-project-read-${uuidV7().slice(-8)}@example.com`
    let failRead = true
    try {
      await signUpAdmin(request, email)
      const account = await addCheckout(request, `e2e-${uuidV7().slice(-8)}`, email)
      await signIn(page, email, password)
      await page.route(
        (url) => url.pathname === `/api/engine/projects`,
        (route) =>
          failRead
            ? route.fulfill({ status: 500, json: { error: { message: "down" } } })
            : route.continue(),
      )
      const failed = page.locator("[data-e2e=project-add-accounts-error]")
      await gotoApp(page, `/projects/new`, failed)
      // A 500 is no refusal (`isRefusal` of `@spy4x/realtime/read-cache`), and the page is online.
      await expect(failed).toContainText(
        "The accounts on this machine were not read: the server could not be reached, or it failed.",
      )
      await expect(page.getByText("Reading the accounts on this machine")).toHaveCount(0)
      // "Try again" once, on the button: the message above it does not say it too.
      const said = (await failed.innerText()).split("Try again").length - 1
      expect(said, await failed.innerText()).toBe(1)
      failRead = false
      await page.locator("[data-e2e=project-add-accounts-retry]").press("Enter")
      await expect(page.locator(`[data-e2e=project-add-account-${account}]`)).toBeVisible()
      await expect(failed).toHaveCount(0)
      // The button that was pressed is gone: focus lands on a chip, not on the page.
      await expect.poll(() =>
        page.evaluate(() => {
          const active = document.activeElement as HTMLInputElement | null
          return active?.name === "account" ? "chip" : active?.tagName
        })
      ).toBe("chip")
    } finally {
      await cleanup(request, email)
    }
  })

  test("passes axe-core in light and dark at 390 and 1440 px and never scrolls sideways", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-add-project-axe-${uuidV7().slice(-8)}@example.com`
    const field = page.locator("[data-e2e=project-add-name]")
    try {
      await signUpAdmin(request, email)
      // A signed-in account, so its chips are checked too.
      await addCheckout(request, `e2e-${uuidV7().slice(-8)}`, email)
      await signIn(page, email, password)
      for (const scheme of [`light`, `dark`] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 })
          await gotoApp(page, `/projects/new`, field)
          // With a refusal on screen too, so its message is checked as well.
          await field.fill("a b")
          await expect(field).toHaveAttribute("aria-invalid", "true")
          const view = `Add project at ${width} px, ${scheme}`
          expect(await violationsInMain(page), view).toEqual([])
          expect(await overflow(page), `${view} scrolls sideways`).toBeLessThanOrEqual(0)
        }
      }
    } finally {
      await cleanup(request, email)
    }
  })
})
