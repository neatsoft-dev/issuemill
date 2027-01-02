import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin, signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The operator's Now (`/`, docs/engine-overview.md): sign-in lands there, its first line counts what
 * "Needs you" lists, it passes axe-core in light and dark at 390 and 1440 px, 36 things that need
 * the owner fit one desktop screen, the keyboard walks its rows, and a run the mirror adds shows up
 * without a reload, carried by the database notification and the socket's hint. A project's page
 * (`/projects/:name`) does the same. A group that stands still shows with its cause until its
 * stretch ends. An operator below admin (role 2) lands on Now too, which lists
 * no waiting issue outside their groups and offers no answer on one. The old `/dashboard`
 * addresses redirect, and Projects, Runs, Spend and Limits open from the rail.
 */

const appBase = "http://app.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
/** Operator: below admin, so Now lists only its groups' projects. */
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

/**
 * Adds a lead run of the `seed` project to the mirror, as a mirror pass would: finished by default,
 * still going with an `activity`, and with `blocked` its issue waits for the owner. Answers its id.
 */
async function addSeedRun(
  request: APIRequestContext,
  data: Record<string, unknown> = {},
): Promise<string> {
  const added = await request.post(`${appBase}/api/test/engine-run`, {
    data: { name: `e2e-${uuidV7().slice(-8)}`, ...data },
  })
  expect(added.ok(), await added.text()).toBe(true)
  if (data.blocked === true) blockedIssues.push(String(data.issue))
  return ((await added.json()) as { id: string }).id
}

/** Every issue this file blocked, marked done again after each test so Now shows other specs' rows. */
const blockedIssues: string[] = []

/** Marks the blocked queue items this file added done, so they leave "Needs you". */
async function unblock(request: APIRequestContext): Promise<void> {
  if (blockedIssues.length === 0) return
  const response = await request.post(`${appBase}/api/test/engine-queue/unblock`, {
    data: { issues: blockedIssues.splice(0) },
  })
  expect.soft(response.status(), await response.text()).toBe(200)
}

/** An issue number no other test of this run has used. */
let issueNumber = 1_000_000 + Math.floor(Math.random() * 8_000_000)
const nextIssue = () => `spy4x/seed#${issueNumber++}`

test.describe("the operator's Now", () => {
  test("an operator lands on it, its first line counts what needs them, it passes axe-core in light and dark at 390 and 1440 px, and a new run arrives live", async ({ page, request }) => {
    // Four views through axe-core on the dev server, then a live update, outgrow the default 30 s.
    test.setTimeout(150_000)
    const email = `e2e-dashboard-${uuidV7().slice(-8)}@example.com`
    const tag = uuidV7().slice(-8)
    try {
      await signUpAdmin(request, email)
      // A run going and an issue waiting, so both lists have rows when axe-core reads the page.
      await addSeedRun(request, { activity: `e2e`, issue: nextIssue(), title: `Going ${tag}` })
      await addSeedRun(request, { issue: nextIssue(), title: `Waiting ${tag}`, blocked: true })
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      // Now names the selected group, the new account's Personal one.
      await expect(page.locator("[data-e2e=now-title]")).toHaveText(/^Now · .*Personal/)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      const running = page.locator("[data-e2e=now-running-row]")
      const needs = page.locator("[data-e2e=now-needs-row]")
      await expect(running.filter({ hasText: `Going ${tag}` })).toBeVisible()
      await expect(needs.filter({ hasText: `Waiting ${tag}` })).toContainText(`Blocked`)

      // One count on the first line, the section's title and the rail's badge.
      const heading = page.locator("[data-e2e=now-needs-you]").getByRole("heading").first()
      await expect(heading).toHaveText(/^Needs you · \d+$/)
      const count = Number((await heading.textContent())!.split(` · `)[1])
      await expect(page.locator("[data-e2e=now-first-line]"))
        .toHaveText(new RegExp(`^${count} things? needs? you`))
      await expect(page.locator(`[data-e2e="rail-shell-rail"] a[href="/"]`)).toContainText(
        String(count),
      )
      await expect(page.locator("[data-e2e=now-today]")).toContainText(`Spent today`)

      // Tall enough that no row sits under the phone's fixed tab bar (axe-core's target-size).
      for (const scheme of [`light`, `dark`] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 2400 })
          await gotoApp(page, `/`, running.first())
          const view = `Now at ${width} px, ${scheme}`
          expect(await violationsInMain(page), view).toEqual([])
          // The keyboard cursor's row has its own background, which muted text must also clear.
          for (let i = 0; i <= (await running.count()); i++) await page.keyboard.press(`j`)
          await expect(needs.first(), `${view}: the first row is selected`).toHaveAttribute(
            `aria-current`,
            `true`,
          )
          expect(await violationsInMain(page), `${view} selected`).toEqual([])
          expect(await overflow(page), `${view} scrolls sideways`).toBeLessThanOrEqual(0)
        }
      }
      await expect(
        page.locator(`[data-e2e="rail-shell-rail"] a[href="/"]`),
      ).toHaveAttribute("aria-current", "page")

      // The page stays the same document: the new run comes over the socket, not by a reload.
      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      await addSeedRun(request, { activity: `e2e`, issue: nextIssue(), title: `Later ${tag}` })
      await expect(running.filter({ hasText: `Later ${tag}` })).toBeVisible()
      expect(await page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen)).toBe(true)
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("36 things that need the owner fit one 1440 px screen, Show more reveals the rest, and j, k, Enter and o walk the rows", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-now-keys-${uuidV7().slice(-8)}@example.com`
    const tag = uuidV7().slice(-8)
    try {
      await signUpAdmin(request, email)
      await addSeedRun(request, { activity: `e2e`, issue: nextIssue(), title: `Going ${tag}` })
      for (let i = 0; i < 36; i++) {
        await addSeedRun(request, {
          issue: nextIssue(),
          title: `Waiting ${tag} ${i}`,
          blocked: true,
        })
      }
      // The run page's GitHub links open on a stub, so the test never leaves this machine.
      await page.context().route(
        `https://github.com/**`,
        (route) => route.fulfill({ contentType: `text/plain`, body: `GitHub` }),
      )
      await page.setViewportSize({ width: 1440, height: 900 })
      await signIn(page, email, password)
      const needs = page.locator("[data-e2e=now-needs-row]")
      await gotoApp(page, `/`, needs.first())
      await expect(needs).toHaveCount(10)
      // Until the server answers, the page shows the device's copy under a "Not live" notice, which
      // is taller than the room a live page has left (run 9306 in spy4x/issuemill#1820).
      await expect(page.locator("[data-e2e=now-offline]")).toHaveCount(0)
      // Other tests on this stack leave runs going; the page must fit with this test's one run, so
      // the rows beyond the first, and any alarm from another test's failed run, do not count.
      const extra = await page.evaluate(() => {
        const alarms = document.querySelector(`[data-e2e=now-alarms]`)
        const gap = alarms ? parseFloat(getComputedStyle(alarms.parentElement!).rowGap) || 0 : 0
        // From the first running row's bottom to the last one's, so the lines between rows count.
        const running = [...document.querySelectorAll(`[data-e2e=now-running-row]`)]
        const rows = running.length < 2 ? 0 : running.at(-1)!.getBoundingClientRect().bottom -
          running[0].getBoundingClientRect().bottom
        return rows + (alarms ? alarms.getBoundingClientRect().height + gap : 0)
      })
      const scroll = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)
      expect(
        scroll - extra,
        `Now with 36 things that need the owner and one run going scrolls at 1440 × 900 ` +
          `(${scroll} px, of which ${extra} px are other tests' rows)`,
      ).toBeLessThanOrEqual(0)

      const more = page.locator("[data-e2e=now-show-more]")
      await expect(more).toHaveText(/^Show \d+ more$/)
      await more.click()
      await expect(more).toHaveCount(0)
      expect(await needs.count()).toBeGreaterThanOrEqual(36)
      await expect(page.locator(`[data-e2e=now-needs-row]:nth-child(11) :is(a, button)`))
        .toBeFocused()

      // Focus landing on the 11th row moved the highlight there, so j and k go on from it over
      // both lists, up to the first running row; Enter opens the run's page.
      const rows = page.locator("[data-e2e=now-running-row], [data-e2e=now-needs-row]")
      // Only the rows: the group picker's sheet marks its current group with `aria-current` too.
      const current = rows.and(page.locator(`[aria-current="true"]`))
      await expect(needs.nth(10)).toHaveAttribute(`aria-current`, `true`)
      await page.locator("body").click({ position: { x: 1, y: 1 } })
      await page.keyboard.press(`j`)
      await expect(needs.nth(11)).toHaveAttribute(`aria-current`, `true`)
      const above = (await rows.count()) - (await needs.count()) + 11
      for (let i = 0; i < above; i++) await page.keyboard.press(`k`)
      await expect(rows.first()).toHaveAttribute(`aria-current`, `true`)
      await expect(current).toHaveCount(1)
      const github = page.context().waitForEvent(`page`)
      await page.keyboard.press(`o`)
      const tab = await github
      await expect(tab).toHaveURL(/^https:\/\/github\.com\//)
      await tab.close()
      await page.keyboard.press(`Enter`)
      await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/)
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("a project's page passes axe-core at 390 and 1440 px, and a new run arrives live", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-project-${uuidV7().slice(-8)}@example.com`
    const tag = uuidV7().slice(-8)
    try {
      await signUpAdmin(request, email)
      // A full Recent list, four runs going and one issue waiting: a page taller than 2400 px at
      // 390 px with the dock shown, as the runs other tests leave behind make it.
      for (let i = 0; i < 10; i++) await addSeedRun(request)
      for (let i = 0; i < 4; i++) {
        await addSeedRun(request, {
          activity: `e2e`,
          issue: nextIssue(),
          title: `Going ${tag} ${i}`,
        })
      }
      await addSeedRun(request, { issue: nextIssue(), title: `Waiting ${tag}`, blocked: true })
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")

      const title = page.locator("[data-e2e=project-title]")
      const kpis = page.locator("[data-e2e=project-lead-limit]")
      await gotoApp(page, `/projects/seed`, kpis)
      await expect(title).toHaveText("seed")

      const runs = page.locator("[data-e2e=project-recent-row]")
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 2400 })
        await gotoApp(page, `/projects/seed`, kpis)
        await expect(runs).toHaveCount(10)
        await expect(page.locator("[data-e2e=dock]")).toBeVisible()
        // The dock and the phone's tab bar float over the bottom of the viewport, and axe-core's
        // target-size fails a row that lies half under one. Runs other tests leave going make the
        // page as tall as they like, so the viewport takes the page's whole height.
        const height = await page.evaluate(() => document.documentElement.scrollHeight)
        await page.setViewportSize({ width, height })
        expect(await violationsInMain(page), `the seed page at ${width} px`).toEqual([])
        expect(await overflow(page), `the seed page scrolls sideways at ${width} px`)
          .toBeLessThanOrEqual(0)
      }

      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      await addSeedRun(request, { issue: nextIssue(), title: `Arrived ${tag}` })
      await expect(runs.filter({ hasText: `Arrived ${tag}` })).toBeVisible()
      expect(await page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen)).toBe(true)

      await gotoApp(page, `/projects/no-such-project`, title)
      await expect(title).toHaveText("Project not found")
      await expect(page.getByText(`No project is called "no-such-project".`)).toBeVisible()
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("a group that stands still shows with its cause, and leaves without a reload once the stretch ends", async ({ page, request }) => {
    const email = `e2e-standstill-${uuidV7().slice(-8)}@example.com`
    let stretch: string | undefined
    const end = () =>
      request.post(`${appBase}/api/test/engine-standstill/end`, { data: { id: stretch } })
    try {
      await signUpAdmin(request, email)
      // A run of `seed`, so Now has a project to show.
      await addSeedRun(request)
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      await expect(page.locator("[data-e2e=now-first-line]")).toBeVisible()
      const selected = await page.request.get(`${appBase}/api/groups/selected`)
      const { groupId } = await selected.json() as { groupId: string }
      // Another spec's group could stand still too on a shared stack: this one's cause is its own.
      const cause = `waits for ${nextIssue()} to merge`
      const line = page.locator("[data-e2e=now-standstill]").filter({ hasText: cause })
      await expect(line).toHaveCount(0)

      await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
      await page.evaluate(() => Object.assign(window, { stayedOpen: true }))
      const opened = await request.post(`${appBase}/api/test/engine-standstill`, {
        data: { group: groupId, hoursAgo: 4, cause },
      })
      expect(opened.ok(), await opened.text()).toBe(true)
      stretch = ((await opened.json()) as { id: string }).id
      await expect(line).toContainText("has started nothing for 4 h")

      const ended = await end()
      expect(ended.ok(), await ended.text()).toBe(true)
      await expect(line).toHaveCount(0)
      expect(await page.evaluate(() => (window as { stayedOpen?: boolean }).stayedOpen)).toBe(true)
    } finally {
      if (stretch) await end()
      await cleanup(request, email)
    }
  })

  test("the old dashboard addresses redirect, and the rail opens Projects, Runs, Spend, Limits and Chat with their titles", async ({ page, request }) => {
    test.setTimeout(60_000)
    const email = `e2e-rail-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      await addSeedRun(request)
      await signIn(page, email, password)
      await gotoApp(page, `/dashboard`, page.locator("[data-e2e=now-title]"))
      await expect(page).toHaveURL(`/`)
      const title = page.locator("[data-e2e=project-title]")
      await gotoApp(page, `/dashboard/projects/seed`, title)
      await expect(page).toHaveURL(`/projects/seed`)
      await expect(title).toHaveText("seed")

      const rail = page.locator(`[data-e2e="rail-shell-rail"] a[data-e2e="rail-shell-entry"]`)
      // Now carries the count of what needs the owner after its name.
      await expect(rail).toHaveText([/^Now\d*$/, "Projects", "Runs", "Spend", "Limits", "Chat"])
      const heading = page.locator("[data-e2e=page-title]")
      for (
        const [name, path, pageTitle = heading] of [
          ["Projects", `/projects`],
          ["Runs", `/runs`],
          ["Spend", `/spend`],
          ["Limits", `/limits`],
          ["Chat", `/chat`, page.locator("[data-e2e=chat-title]")],
        ] as const
      ) {
        await rail.filter({ hasText: name }).click()
        await expect(page).toHaveURL(path)
        await expect(pageTitle).toHaveText(name)
        await expect(page.locator(`[data-e2e="rail-shell-rail"] a[href="${path}"]`))
          .toHaveAttribute("aria-current", "page")
      }
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("an operator below admin lands on Now, which shows no waiting issue outside their groups and offers no answer", async ({ page, request }) => {
    const email = `e2e-operator-${uuidV7().slice(-8)}@example.com`
    const tag = uuidV7().slice(-8)
    try {
      const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signedUp.ok(), await signedUp.text()).toBe(true)
      const signedOut = await request.post(`${appBase}/api/auth/sign-out`, { headers })
      expect(signedOut.ok(), await signedOut.text()).toBe(true)
      const operator = await request.post(`${appBase}/api/test/set-role`, {
        data: { login: email, role: OPERATOR },
      })
      expect(operator.ok(), await operator.text()).toBe(true)
      // Waits on the owner, but in no group, so only an admin's Now lists it.
      await addSeedRun(request, { issue: nextIssue(), title: `Waiting ${tag}`, blocked: true })
      await signIn(page, email, password)
      await expect(page).toHaveURL(`/`)
      await expect(page.locator("[data-e2e=now-title]")).toHaveText(/^Now · .*Personal/)
      await expect(page.locator("[data-e2e=now-first-line]")).toBeVisible()
      await expect(page.locator("[data-e2e=now-needs-row]").filter({ hasText: tag })).toHaveCount(0)
      await expect(page.locator("[data-e2e=now-answer-next]")).toHaveCount(0)
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("Running now aligns titles and costs across short, long and no-issue rows at 1440 and 390 px, and omits Running", async ({ page, request }) => {
    const email = `e2e-align-${uuidV7().slice(-8)}@example.com`
    const tag = uuidV7().slice(-8)
    const ids: string[] = []
    try {
      await signUpAdmin(request, email)
      const shortId = await addSeedRun(request, {
        project: `s`,
        activity: `e2e`,
        issue: `acme/s#${issueNumber++}`,
        title: `Short ${tag}`,
        costMicros: 420_000,
      })
      const longId = await addSeedRun(request, {
        project: `very-long-repository-name-that-overflows`,
        activity: `e2e`,
        issue: `acme/very-long-repository-name-that-overflows#${issueNumber++}`,
        title: `Long ${tag}`,
        costMicros: 12_340_000,
      })
      const noIssueId = await addSeedRun(request, {
        project: `seed`,
        activity: `e2e`,
        costMicros: 1_500_000,
      })
      ids.push(shortId, longId, noIssueId)
      const notes = await request.post(`${appBase}/api/test/engine-run/notes`, {
        data: { id: longId, notes: [`started ${tag}`, `waiting for CI ${tag}`] },
      })
      expect(notes.ok(), await notes.text()).toBe(true)

      await signIn(page, email, password)
      const shortRow = page.locator(`[data-e2e=now-running-row]`).filter({
        hasText: `Short ${tag}`,
      })
      const longRow = page.locator(`[data-e2e=now-running-row]`).filter({ hasText: `Long ${tag}` })
      const noIssueRow = page.locator(`[data-e2e=now-running-row]`).filter({ hasText: `$1.50` })
      await gotoApp(page, `/`, longRow)
      await expect(shortRow).toBeVisible()
      await expect(noIssueRow).toBeVisible()
      await expect(longRow).not.toContainText(`Running`)
      await expect(longRow).toContainText(`waiting for CI ${tag}`)
      await expect(longRow.locator(`[title="very-long-repository-name-that-overflows"]`))
        .toHaveCount(1)

      // Desktop 1440 px: titles share left edge, costs share right edge.
      await page.setViewportSize({ width: 1440, height: 900 })
      const measureDesktop = () =>
        page.evaluate((t) => {
          const rows = [...document.querySelectorAll(`[data-e2e=now-running-row]`)]
          const find = (needle: string) => rows.find((r) => r.textContent?.includes(needle))!
          const titleOf = (row: Element) => {
            const spans = [...row.querySelectorAll(`span`)]
            return spans.find((s) =>
              s.textContent?.includes(`Short ${t}`) ||
              s.textContent?.includes(`Long ${t}`) ||
              s.textContent?.includes(`Lead run`)
            )!.getBoundingClientRect()
          }
          const costOf = (row: Element) => {
            const spans = [...row.querySelectorAll(`span`)]
            return spans.find((s) => /^\$\d+\.\d{2}$/.test(s.textContent?.trim() ?? ``))!
              .getBoundingClientRect()
          }
          const longName = [...find(`Long ${t}`).querySelectorAll(`span`)]
            .find((s) =>
              s.children.length === 0 &&
              s.textContent === `very-long-repository-name-that-overflows`
            )!
          return {
            titles: [
              titleOf(find(`Short ${t}`)).left,
              titleOf(find(`Long ${t}`)).left,
              titleOf(find(`$1.50`)).left,
            ],
            costs: [
              costOf(find(`Short ${t}`)).right,
              costOf(find(`Long ${t}`)).right,
              costOf(find(`$1.50`)).right,
            ],
            longTruncated: longName.scrollWidth > longName.clientWidth &&
              longName.clientWidth <= 161,
          }
        }, tag)
      const desktop = await measureDesktop()
      expect(desktop.longTruncated).toBe(true)
      expect(Math.abs(desktop.titles[0] - desktop.titles[1])).toBeLessThanOrEqual(1)
      expect(Math.abs(desktop.titles[0] - desktop.titles[2])).toBeLessThanOrEqual(1)
      expect(Math.abs(desktop.costs[0] - desktop.costs[1])).toBeLessThanOrEqual(1)
      expect(Math.abs(desktop.costs[0] - desktop.costs[2])).toBeLessThanOrEqual(1)

      // Phone 390 px: no sideways scroll, long name truncated, costs share right edge.
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      const phone = await page.evaluate((t) => {
        const rows = [...document.querySelectorAll(`[data-e2e=now-running-row]`)]
        const find = (needle: string) => rows.find((r) => r.textContent?.includes(needle))!
        const costOf = (row: Element) => {
          const spans = [...row.querySelectorAll(`span`)]
          return spans.find((s) => /^\$\d+\.\d{2}$/.test(s.textContent?.trim() ?? ``))!
            .getBoundingClientRect().right
        }
        const longName = [...find(`Long ${t}`).querySelectorAll(`span`)]
          .find((s) =>
            s.children.length === 0 && s.textContent === `very-long-repository-name-that-overflows`
          )!
        return {
          costs: [
            costOf(find(`Short ${t}`)),
            costOf(find(`Long ${t}`)),
            costOf(find(`$1.50`)),
          ],
          longTruncated: longName.scrollWidth > longName.clientWidth && longName.clientWidth <= 105,
        }
      }, tag)
      expect(phone.longTruncated).toBe(true)
      expect(Math.abs(phone.costs[0] - phone.costs[1])).toBeLessThanOrEqual(1)
      expect(Math.abs(phone.costs[0] - phone.costs[2])).toBeLessThanOrEqual(1)

      // Project page omits the project name.
      await gotoApp(
        page,
        `/projects/very-long-repository-name-that-overflows`,
        page.locator(`[data-e2e=now-running-row]`).first(),
      )
      await expect(
        page.locator(`[data-e2e=now-running-row]`).first().locator(
          `[title="very-long-repository-name-that-overflows"]`,
        ),
      ).toHaveCount(0)
    } finally {
      for (const id of ids) {
        await request.post(`${appBase}/api/test/engine-run/finish`, {
          data: { id, status: `done` },
        })
      }
      await unblock(request)
      await cleanup(request, email)
    }
  })

  test("a person below operator who opens Projects, Runs, Spend or Limits goes to Seed's home instead", async ({ page, request }) => {
    const email = `e2e-member-${uuidV7().slice(-8)}@example.com`
    try {
      const signedUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signedUp.ok(), await signedUp.text()).toBe(true)
      await signIn(page, email, password)
      for (const path of [`/projects`, `/runs`, `/spend`, `/limits`]) {
        await gotoApp(page, path, page.locator("[data-e2e=shell-ws-status]"))
        await expect(page).toHaveURL(/\/notes$/)
      }
    } finally {
      await unblock(request)
      await cleanup(request, email)
    }
  })
})
