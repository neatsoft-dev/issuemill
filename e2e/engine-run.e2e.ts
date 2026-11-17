import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * One run's page (`/runs/:id`, docs/engine-run-page.md): Now's row opens it without a
 * page load, it passes axe-core and fits a phone and a desktop, and the run's activity line
 * changes without a reload when the mirror rewrites the row, carried by the database notification
 * and the socket's hint. The rail marks Runs, a long title keeps one line on a phone, a retry puts
 * focus on the title, and the keyboard takes the person back to Now.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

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

/** An issue title too long for one line at any width the test uses. */
const title =
  "Keep the run page readable on a phone when the issue has a very long title that goes on and on past any line"

/** How many lines the run page's title takes. */
const lines = (page: Page) =>
  page.locator("[data-e2e=engine-run-title] span").evaluate((span) =>
    Math.round(span.getBoundingClientRect().height / parseFloat(getComputedStyle(span).lineHeight))
  )

/** Signs up `email` and makes it an operator, signed out again, so the page can sign it in. */
async function signUpOperator(request: APIRequestContext, email: string): Promise<void> {
  const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
    headers,
    data: { email, password },
  })
  expect(signedUp.ok(), await signedUp.text()).toBe(true)
  const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
  expect(signedOut.ok(), await signedOut.text()).toBe(true)
  const promoted = await request.post(`${appBase}/api/test/set-role`, {
    data: { login: email, role: OPERATOR },
  })
  expect(promoted.ok(), await promoted.text()).toBe(true)
}

/** Adds a run through the development route and answers its id. */
async function addRun(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}`, ...data },
  })
  expect(added.ok(), await added.text()).toBe(true)
  return (await added.json() as { id: string }).id
}

/** Adds progress notes to run `id`, as a mirror pass does, which hints the open page. */
async function addNotes(request: APIRequestContext, id: string, notes: string[]): Promise<void> {
  const added = await request.post(`${appBase}/api/test/engine-run/notes`, { data: { id, notes } })
  expect(added.ok(), await added.text()).toBe(true)
}

/** Where the e2e run saves its screenshots: beside its report, which git ignores. */
const shot = (name: string) => `e2e/report/engine-run-${name}.png`

/** Whether the page is still the document the test marked: no reload happened since. */
const stayedOpen = (page: Page) =>
  page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen === true)

test.describe("a run's page", () => {
  test("opens from Now, passes axe-core at 390 and 1440 px, and its activity line changes live", async ({ page, request }) => {
    // Two widths through axe-core on the dev server, then a live update, outgrow the default 30 s.
    test.setTimeout(90_000)
    const email = `e2e-run-page-${uuidV7().slice(-8)}@example.com`
    try {
      const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signedUp.ok(), await signedUp.text()).toBe(true)
      const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
      expect(signedOut.ok(), await signedOut.text()).toBe(true)
      const promoted = await request.post(`${appBase}/api/test/set-role`, {
        data: { login: email, role: OPERATOR },
      })
      expect(promoted.ok(), await promoted.text()).toBe(true)
      // An issue number of its own (at most seven digits), so no other spec renames its queue item.
      const issue = `spy4x/seed#${1_000_000 + Number.parseInt(uuidV7().slice(-6), 16) % 9_000_000}`
      const added = await request.post(`${appBase}/api/test/engine-run`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, activity: "Claiming the issue.", issue, title },
      })
      expect(added.ok(), await added.text()).toBe(true)
      const { id } = await added.json() as { id: string }

      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")

      // The row's link opens the page inside the app: the document stays the same.
      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      await page.locator(`[data-e2e=now-running-row] a[href="/runs/${id}"]`).click()
      await expect(page).toHaveURL(`/runs/${id}`)
      const activity = page.locator("[data-e2e=engine-run-activity]")
      await expect(activity).toHaveText("Now: Claiming the issue.")
      const heading = page.locator("[data-e2e=engine-run-title]")
      await expect(heading).toContainText(title)
      expect(await stayedOpen(page)).toBe(true)

      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size).
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        await gotoApp(page, `/runs/${id}`, activity)
        expect(await violationsInMain(page), `/runs/:id at ${width} px`).toEqual([])
        expect(await overflow(page), `/runs/:id scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
        // The page sits in the Runs section: the rail, or the phone's tab bar, marks Runs.
        const nav = width === 390 ? "rail-shell-tabbar" : "rail-shell-rail"
        await expect(page.locator(`[data-e2e=${nav}] a[href="/runs"]`))
          .toHaveAttribute("aria-current", "true")
        // On a phone the long title keeps one line; from `sm` up it wraps.
        const titleLines = await lines(page)
        if (width === 390) expect(titleLines, `title lines at 390 px`).toBe(1)
        else expect(titleLines, `title lines at 1440 px`).toBeGreaterThan(1)
      }
      await page.setViewportSize({ width: 390, height: 2400 })
      await expect(page.locator("[data-e2e=engine-run-issue]")).toContainText(title)

      // A failed read shows "Run" and Try again; once a retry brings the run, focus is on its title.
      // Every read fails until the socket is up, so a read the page starts on its own fails too and
      // only Try again can bring the run.
      const read = `**/api/engine/runs/${id}`
      await page.route(read, (route) => route.abort())
      await page.goto(`/runs/${id}`)
      await expect(page.locator("[data-e2e=engine-run-error]")).toBeVisible()
      await expect(heading).toHaveText("Run")
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      await page.unroute(read)
      await page.getByRole("button", { name: "Try again" }).focus()
      await page.keyboard.press("Enter")
      await expect(heading).toContainText(title)
      await expect(heading).toBeFocused()

      // The mirror rewrites the row and hints: the line follows without a reload.
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      const changed = await request.post(`${appBase}/api/test/engine-run/activity`, {
        data: { id, activity: "Opening the pull request." },
      })
      expect(changed.ok(), await changed.text()).toBe(true)
      await expect(activity).toHaveText("Now: Opening the pull request.")
      expect(await stayedOpen(page)).toBe(true)

      // The keyboard reaches the link back, and Enter follows it inside the app.
      const back = page.getByRole("link", { name: "Back to Now" })
      await back.focus()
      await expect(back).toBeFocused()
      await page.keyboard.press("Enter")
      await expect(page).toHaveURL(`/`)
      expect(await stayedOpen(page)).toBe(true)
    } finally {
      await cleanup(request, email)
    }
  })

  test("shows a finished run's parts that have content, its pull request first, clean at 390 px", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-run-done-${uuidV7().slice(-8)}@example.com`
    const pr = "https://github.com/spy4x/seed/pull/3"
    try {
      await signUpOperator(request, email)
      const issue = `spy4x/seed#${1_000_000 + Number.parseInt(uuidV7().slice(-6), 16) % 9_000_000}`
      const id = await addRun(request, {
        issue,
        title: "Fix the sync",
        status: "done",
        startedMinutesAgo: 30,
        minutes: 20,
        summary: "Fixed the sync and opened a pull request.",
        prs: [pr],
      })
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 2400 })
      const action = page.locator("[data-e2e=engine-run-open-pr]")
      await gotoApp(page, `/runs/${id}`, action)
      await expect(action).toHaveAttribute("href", pr)
      await expect(page.locator("[data-e2e=engine-run-meaning]"))
        .toHaveText("Finished. Its pull request merged.")
      const sections = await page.locator("main h2").allTextContents()
      expect(sections.slice(0, 2)).toEqual(["What happened", "Pull requests"])
      for (const empty of ["Needs you", "Handoff for the next run", "Lessons recorded"]) {
        expect(sections, `an empty "${empty}" section`).not.toContain(empty)
      }
      expect(sections, `a timeline with no entries`).not.toContain("Progress notes")
      const text = await page.locator("main").innerText()
      expect(text).not.toContain("–")
      expect(text).not.toMatch(/No lessons|No pull requests|Nothing noticed/)
      expect(await violationsInMain(page), `a finished run at 390 px`).toEqual([])
      expect(await overflow(page), `a finished run scrolls sideways at 390 px`)
        .toBeLessThanOrEqual(0)
      await page.screenshot({ path: shot("done-390"), fullPage: true })
    } finally {
      await cleanup(request, email)
    }
  })

  test("follows a live run's timeline, counts new events after scrolling up, and . pauses it", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-run-live-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpOperator(request, email)
      const id = await addRun(request, { activity: "Working on it." })
      await addNotes(request, id, Array.from({ length: 30 }, (_, i) => `Step ${i + 1} done.`))
      await signIn(page, email, password)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      await page.setViewportSize({ width: 390, height: 844 })
      const state = page.locator("[data-timeline-state]")
      await gotoApp(page, `/runs/${id}`, state)
      await expect(state).toHaveAttribute("data-timeline-state", "following")
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")

      // Scrolled back to the top, the timeline's end is off screen: what arrives is counted.
      await page.mouse.move(195, 400)
      await page.mouse.wheel(0, -20_000)
      await page.locator("[data-e2e=engine-run-title]").scrollIntoViewIfNeeded()
      await expect(page.locator("[data-timeline-end]")).not.toBeInViewport()
      await addNotes(request, id, ["Step 31 done.", "Step 32 done.", "Step 33 done."])
      const jump = page.locator("[data-timeline-jump]")
      await expect(jump).toHaveText("3 new events")
      // In view is not enough: the phone tab bar can cover it. Each corner of the button must be
      // the topmost element there, so nothing lies over any edge of it.
      const covered = await jump.evaluate((button) => {
        const box = button.getBoundingClientRect()
        const points = [
          [box.left + 2, box.top + 2],
          [box.right - 2, box.top + 2],
          [box.left + 2, box.bottom - 2],
          [box.right - 2, box.bottom - 2],
        ]
        return points.filter(([x, y]) => !button.contains(document.elementFromPoint(x, y)))
      })
      expect(covered, `the "3 new events" button is covered at these points`).toEqual([])
      await page.screenshot({ path: shot("live-390") })
      await jump.click()
      await expect(page.locator("[data-timeline-end]")).toBeInViewport()
      await expect(jump).toBeHidden()

      // `.` pauses following, and pressed again resumes it.
      await page.keyboard.press(".")
      await expect(state).toHaveAttribute("data-timeline-state", "paused")
      await page.keyboard.press(".")
      await expect(state).toHaveAttribute("data-timeline-state", "following")
      expect(await overflow(page), `a live run scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
    } finally {
      await cleanup(request, email)
    }
  })

  test("says a run is not found when the mirror holds none", async ({ page, request }) => {
    const email = `e2e-run-missing-${uuidV7().slice(-8)}@example.com`
    try {
      const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signedUp.ok(), await signedUp.text()).toBe(true)
      const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
      expect(signedOut.ok(), await signedOut.text()).toBe(true)
      const promoted = await request.post(`${appBase}/api/test/set-role`, {
        data: { login: email, role: OPERATOR },
      })
      expect(promoted.ok(), await promoted.text()).toBe(true)
      await signIn(page, email, password)
      const missing = page.locator("[data-e2e=engine-run-missing]")
      await gotoApp(page, `/runs/${uuidV7()}`, missing)
      await expect(page.locator("[data-e2e=engine-run-title]")).toHaveText("Run not found")
    } finally {
      await cleanup(request, email)
    }
  })
})
