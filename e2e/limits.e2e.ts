import type { APIRequestContext, Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"
import { createGroup, openGroups } from "./fixtures/groups.ts"
import { addProject } from "./fixtures/add-project.ts"

/**
 * Limits (`/limits`, spy4x/ringmaster#288 and spy4x/ringmaster-next#274): `g l` opens it, j and k
 * walk its controls, a group's daily limit typed into its field saves and survives a reload, an
 * arrow sets a project's lead limit with Undo and its row names who changed
 * it, a limit changed elsewhere after the page loaded survives the page's stale step,
 * the engine pauses with a reason and resumes through dialogs, the lead ceiling steps with Undo, a
 * live switch asks before it changes, the CPU limit changes from its dialog with Undo, and the page passes axe-core at 390 px without sideways
 * scrolling, with every link at least 44 px tall.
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
 * Each link and button shown in `<main>` that is shorter than 44 px, by its name or text. A control
 * inside a `<label>` is measured by the label, since a tap anywhere on it works the control: the
 * automation switch and its label.
 */
const shortTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(`main a, main button, main [role=spinbutton]`)]
      .filter((element) =>
        element.checkVisibility() &&
        (element.closest(`label`) ?? element).getBoundingClientRect().height < 44
      )
      .map((element) => element.getAttribute(`aria-label`) ?? element.textContent?.trim() ?? ``)
  )

/**
 * The height of the − and + beside every stepper in `<main>`, in whole pixels, so a spec can say
 * both that there are some and that none is under 44 px.
 */
const stepButtonHeights = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(`main [role=spinbutton]`)]
      .flatMap((spin) => [...spin.parentElement!.querySelectorAll(`button`)])
      .map((button) => Math.round(button.getBoundingClientRect().height))
  )

/** Presses a key on the page itself, with nothing focused, as a person who clicked the page. */
async function press(page: Page, key: string): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press(key)
}

test.describe("the Limits page", () => {
  test("g l opens it, j and k walk it, a lead limit saves with Undo, a change made elsewhere survives, and it passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-${uuidV7().slice(-8)}@example.com`
    const first = `e2e-${uuidV7().slice(-8)}a`
    const second = `e2e-${uuidV7().slice(-8)}b`
    try {
      await signUpAdmin(request, email)
      // An account of this admin's group, so another spec's group never holds it.
      const account = `e2e-${uuidV7().slice(-8)}`
      for (const name of [first, second]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      // Hold the second project's real reply while the first Undo takes keyboard focus.
      const held: (() => void)[] = []
      await page.routeWebSocket(/\/api\/ws$/, (route) => {
        const server = route.connectToServer()
        let pending: string | null = null
        route.onMessage((frame) => {
          const message = JSON.parse(String(frame))
          if (
            message.kind === "client.command" && message.name === "engine.project.lead-limit" &&
            message.payload.name === second
          ) pending = message.id
          server.send(frame)
        })
        server.onMessage((frame) => {
          const reply = JSON.parse(String(frame))
          if (reply.kind === "server.result" && reply.requestId === pending) {
            held.push(() => route.send(frame))
          } else route.send(frame)
        })
      })
      await signIn(page, email, password)
      for (const name of [first, second]) await addProject(page, name, account)

      // g l from any page opens Limits.
      await press(page, "g")
      await page.keyboard.press("l")
      await expect(page).toHaveURL(`/limits`)
      await expect(page.locator("[data-e2e=page-title]")).toHaveText("Limits")
      const firstStepper = page.getByRole("spinbutton", { name: `Lead limit of ${first}` })
      const secondStepper = page.getByRole("spinbutton", { name: `Lead limit of ${second}` })
      await expect(firstStepper).toHaveCount(0)
      // j starts at the pause button and ends at the group's limit.
      const pauseButton = page.locator("[data-e2e=limits-pause]")
      const accountPauseButtons = page.locator("button[data-e2e^=limits-account-pause-]")
      const accountPauseBtn = page.locator(`[data-e2e=limits-account-pause-${account}]`)
      // The admin's group owns the account the projects run on, so its limit is listed.
      const groupLimitButton = page.locator("[data-e2e^=limits-group-limit-] button")
      const steppers = page.getByRole("spinbutton")
      await expect(groupLimitButton).toHaveCount(1)
      // The page's saved copy disables the pause and load buttons, and j skips a disabled button.
      await expect(pauseButton).toBeEnabled()
      await press(page, "j")
      await expect(pauseButton).toBeFocused()
      await page.keyboard.press("j")
      await expect(steppers.nth(0)).toBeFocused()
      await page.keyboard.press("j")
      await expect(page.locator("[data-e2e=limits-load-change]")).toBeFocused()
      const pauseCount = await accountPauseButtons.count()
      expect(pauseCount).toBeGreaterThanOrEqual(1)
      let sawAccount = false
      for (let i = 0; i < pauseCount; i++) {
        await page.keyboard.press("j")
        if (await accountPauseBtn.evaluate((el) => el === document.activeElement)) {
          sawAccount = true
        }
      }
      expect(sawAccount, `j stepped through ${account}'s pause button`).toBe(true)
      await page.keyboard.press("j")
      await expect(groupLimitButton).toBeFocused()
      await page.keyboard.press("j")
      await expect(groupLimitButton).toBeFocused()
      await page.keyboard.press("k")
      await expect(accountPauseButtons.last()).toBeFocused()
      await page.keyboard.press("j")
      await expect(groupLimitButton).toBeFocused()

      // Enter opens the group's limit field; Escape cancels it and puts focus back on its edit
      // button, with a visible focus ring (spy4x/ringmaster#525).
      await page.keyboard.press("Enter")
      const groupLimitField = page.locator("[data-e2e^=limits-group-limit-] input")
      await expect(groupLimitField).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(groupLimitField).toHaveCount(0)
      await expect(groupLimitButton).toBeFocused()
      const ring = await groupLimitButton.evaluate((button) => {
        const style = getComputedStyle(button)
        return {
          focusVisible: button.matches(":focus-visible"),
          outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
          shadow: style.boxShadow !== "none",
        }
      })
      expect(ring.focusVisible, "the edit button matches :focus-visible after Escape").toBe(true)
      expect(ring.outline || ring.shadow, "the edit button draws a focus ring after Escape")
        .toBe(true)

      // A new limit typed into the group's field saves on Enter and survives a reload; the old
      // one, read from the page, goes back the same way (spy4x/issuemill#1013).
      const groupSpent = page.locator("[data-e2e=limits-group-spent]")
      const oldLimitText = (await groupLimitButton.textContent())?.trim() ?? ""
      const oldSpentText = (await groupSpent.textContent())?.trim() ?? ""
      const oldLimit = Number(oldLimitText.replace(/[$,]/g, ""))
      expect(Number.isInteger(oldLimit), `the group limit "${oldLimitText}" is whole dollars`)
        .toBe(true)
      const newLimit = oldLimit === 37 ? 38 : 37
      const setGroupLimit = async (value: string) => {
        await groupLimitButton.focus()
        await page.keyboard.press("Enter")
        await expect(groupLimitField).toBeFocused()
        await groupLimitField.fill(value)
        await page.keyboard.press("Enter")
        await expect(groupLimitField).toHaveCount(0)
      }
      await setGroupLimit(String(newLimit))
      await expect(groupLimitButton).toHaveText(`$${newLimit}`)
      await expect(groupSpent).toContainText(`of $${newLimit} spent today`)
      await gotoApp(page, `/limits`, groupLimitButton, () => page.reload())
      await expect(groupLimitButton).toHaveText(`$${newLimit}`)
      await expect(groupSpent).toContainText(`of $${newLimit} spent today`)
      await setGroupLimit(String(oldLimit))
      await expect(groupLimitButton).toHaveText(oldLimitText)
      await expect(groupSpent).toHaveText(oldSpentText)
      await page.setViewportSize({ width: 390, height: 1200 })
      await page.getByRole("link", { name: "Open projects" }).click()
      await expect(firstStepper).toHaveText("Unlimited")
      await expect(secondStepper).toHaveText("Unlimited")
      await firstStepper.focus()

      // An arrow sets the focused row's lead limit at once, with a toast that offers Undo.
      await page.keyboard.press("ArrowUp")
      await expect(firstStepper).toHaveText("1")
      const confirmations = page.locator("[data-e2e=limits-lead-toast]")
      const leadToast = confirmations.filter({ hasText: first })
      await expect(leadToast).toContainText(`${first}: lead limit set to 1.`)
      await expect(
        page.locator("[data-e2e=projects-row]").filter({ hasText: second })
          .locator("[data-e2e=limits-lead-changed]"),
      ).toHaveCount(0)
      await secondStepper.press("ArrowUp")
      await expect.poll(() => held.length).toBe(1)
      await page.keyboard.press("Alt+t")
      const undo = leadToast.locator("[data-e2e=limits-lead-undo]")
      await expect(undo).toBeFocused()
      held[0]()
      await expect(confirmations.filter({ hasText: second })).toContainText(
        `${second}: lead limit set to 1.`,
      )
      await expect(undo).toBeFocused()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.keyboard.press("Enter")
      await expect(firstStepper).toHaveText("Unlimited")
      await expect(firstStepper).toBeFocused()
      await expect(leadToast).toContainText(`${first}: lead limit set to Unlimited.`)
      // The row names who changed it last: this person, who signed up with no name, by their
      // address, which a translator leaves alone.
      const changed = page.locator("[data-e2e=projects-row]").filter({ hasText: first })
        .locator("[data-e2e=limits-lead-changed]")
      await expect(changed).toHaveText(new RegExp(`^Lead limit changed by ${email}, `))
      await expect(changed.locator("bdi")).toHaveAttribute("translate", "no")
      await expect(changed.locator("time")).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/)
      await expect(secondStepper).toHaveText("1")

      // Another tab sets the first project's limit to 2, and this page does not hear of it: the
      // reads its hint asks for get the old list. The page's next step is refused, reads the
      // projects again, shows the 2 and the API's words under that row only, and the 2 stays.
      const stale = await (await page.request.get(`${appBase}/api/engine/projects`)).json()
      let serveStale = true
      await page.route(
        (url) => url.pathname === `/api/engine/projects`,
        (route) => serveStale ? route.fulfill({ json: stale }) : route.continue(),
      )
      const elsewhere = await callOperation(page, appBase, `engine.project.lead-limit`, {
        name: first,
        value: 2,
        expected: 0,
      })
      expect(elsewhere.ok(), await elsewhere.text()).toBe(true)
      await expect(firstStepper).toHaveText("Unlimited")
      // A stale read still on its way is older than the read the refusal starts, so it is dropped.
      serveStale = false
      await firstStepper.focus()
      await page.keyboard.press("ArrowUp")
      const rows = page.locator("[data-e2e=projects-row]")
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

      // Tall enough that nothing sits under the phone's fixed tab bar (axe-core's target-size), now
      // that the accounts section lists every account of the admin's group and its projects.
      await page.setViewportSize({ width: 390, height: 3200 })
      await page.reload()
      await expect(firstStepper).toHaveText("2")
      // Both projects' − and +, named before the general checks below.
      const steps = await stepButtonHeights(page)
      expect(steps.length, `step buttons found at 390 px`).toBeGreaterThanOrEqual(4)
      expect(steps.filter((height) => height < 44), `step buttons under 44 px at 390 px`)
        .toEqual([])
      expect(await violationsInMain(page), `Projects at 390 px`).toEqual([])
      await gotoApp(page, `/limits`, groupLimitButton)
      expect(await violationsInMain(page), `Limits at 390 px`).toEqual([])
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      expect(await shortTargets(page), `targets under 44 px on Limits at 390 px`).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`limits-390.png`), fullPage: true })
      // Each account's numbers lines wrap at 360 px, never pushing the page sideways.
      await expect(page.locator("[data-e2e=limits-account-stats]").first()).toHaveText(/^Today: /)
      await page.setViewportSize({ width: 360, height: 3200 })
      expect(await overflow(page), `Limits scrolls sideways at 360 px`).toBeLessThanOrEqual(0)
      await page.screenshot({ path: test.info().outputPath(`limits-360.png`), fullPage: true })
    } finally {
      await cleanup(request, email)
    }
  })

  test("the engine pauses with a reason and resumes, the lead ceiling steps with Undo, a live switch asks first, and it passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-engine-${uuidV7().slice(-8)}@example.com`
    const name = `e2e-${uuidV7().slice(-8)}c`
    let before: EngineNow | null = null
    try {
      await signUpAdmin(request, email)
      const account = `e2e-${uuidV7().slice(-8)}`
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      await signIn(page, email, password)
      await addProject(page, name, account)
      before = await engineNow(page, name)
      expect(before.pause, `the engine starts running`).toBeNull()
      await page.setViewportSize({ width: 390, height: 1200 })
      await gotoApp(page, `/limits`, page.locator("[data-e2e=limits-pause]"))

      // Pause: the dialog refuses an empty reason, sends a trimmed one, and focus comes back.
      const pauseButton = page.locator("[data-e2e=limits-pause]")
      const status = page.locator("[data-e2e=limits-pause-status]")
      await expect(status).toHaveText("Running")
      await expect(pauseButton).toHaveText("Pause…")
      await pauseButton.click()
      const pauseDialog = page.locator("[data-e2e=limits-pause-dialog]")
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole("heading")).toHaveText("Pause the engine?")
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(pauseDialog).toContainText("Say why you pause the engine.")
      await expect(page.locator("[data-e2e=limits-pause-reason]")).toBeFocused()
      expect(await violationsInMain(page), `Limits' pause dialog at 390 px`).toEqual([])
      await page.locator("[data-e2e=limits-pause-reason]").fill("  e2e: checking the pause  ")
      // The end: In 1 hour is checked; Tab reaches it and the arrow keys move between the chips.
      const chip = (value: string) => page.locator(`[data-e2e=limits-pause-end-${value}]`)
      await expect(chip("60")).toBeChecked()
      await page.keyboard.press("Tab")
      await expect(chip("60")).toBeFocused()
      await page.keyboard.press("ArrowRight")
      await expect(chip("120")).toBeChecked()
      await expect(chip("120")).toBeFocused()
      for (const value of ["240", "480", "tomorrow", "duration", "date"]) {
        await page.keyboard.press("ArrowRight")
        await expect(chip(value)).toBeFocused()
        await expect(chip(value)).toBeChecked()
      }
      await page.keyboard.press("Tab")
      await expect(pauseDialog.locator("input[type=datetime-local]")).toBeFocused()
      await chip("date").focus()
      await page.keyboard.press("ArrowLeft")
      await expect(chip("duration")).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(pauseDialog.getByLabel("Hours", { exact: true })).toBeFocused()
      await page.keyboard.press("Tab")
      const minutes = pauseDialog.getByLabel("Minutes", { exact: true })
      await expect(minutes).toBeFocused()
      await minutes.fill("")
      await minutes.press("-")
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(minutes).toBeFocused()
      await expect(pauseDialog).toContainText("Use whole numbers, 0 or more.")
      await page.keyboard.press("Escape")
      await expect(pauseButton).toBeFocused()
      await pauseButton.click()
      await page.locator("[data-e2e=limits-pause-reason]").fill("  e2e: checking the pause  ")
      await chip("120").locator("xpath=..").click()
      for (const value of ["30", "duration", "date", "never"]) {
        const box = await chip(value).locator("xpath=..").boundingBox()
        expect(box?.height, `the ${value} chip is finger-sized`).toBeGreaterThanOrEqual(44)
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `the dialog's chips wrap without sideways scroll`,
      ).toBe(true)
      const sent = Date.now()
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(pauseDialog).toBeHidden()
      await expect(page.locator("[data-e2e=limits-pause-toast]")).toContainText("Engine paused.")
      await expect(status).toHaveText(/^Paused until .+: e2e: checking the pause$/)
      await expect(status.locator("time")).toHaveAttribute("datetime", /Z$/)
      await expect(pauseButton).toHaveText("Resume")
      await expect(pauseButton).toBeFocused()
      const paused = await engineNow(page, name)
      expect(paused.pause).toBe("e2e: checking the pause")
      // Two hours from the confirm, give or take the round trip.
      const end = Date.parse(paused.pauseUntil ?? ``) - sent
      expect(end).toBeGreaterThan(2 * 60 * 60_000 - 60_000)
      expect(end).toBeLessThan(2 * 60 * 60_000 + 60_000)

      // Resume: Escape closes the dialog and changes nothing; confirming resumes.
      await pauseButton.click()
      const resumeDialog = page.locator("[data-e2e=limits-resume-dialog]")
      await expect(resumeDialog).toBeVisible()
      await expect(resumeDialog).toContainText("New runs start again.")
      await page.keyboard.press("Escape")
      await expect(resumeDialog).toBeHidden()
      await expect(pauseButton).toBeFocused()
      await expect(status).toHaveText(/^Paused until .+: e2e: checking the pause$/)
      await pauseButton.click()
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(page.locator("[data-e2e=limits-pause-toast]")).toContainText("Engine resumed.")
      await expect(status).toHaveText("Running")
      await expect(pauseButton).toBeFocused()
      expect((await engineNow(page, name)).pause).toBeNull()

      // The lead ceiling saves at each step, with a toast whose Undo puts the old value back.
      const ceiling = page.getByRole("spinbutton", { name: "Lead ceiling" })
      // On a phone the stepper sits under the ceiling's help text; from `sm` up, beside it.
      const help = page.locator("[data-e2e=limits-ceiling-help]")
      const ceilingBelowHelp = async () => {
        const [text, stepper] = [await help.boundingBox(), await ceiling.boundingBox()]
        return stepper!.y >= text!.y + text!.height
      }
      expect(await ceilingBelowHelp(), `the ceiling stepper is under its text at 390 px`).toBe(true)
      await page.setViewportSize({ width: 1024, height: 1200 })
      expect(await ceilingBelowHelp(), `the ceiling stepper is beside its text at 1024 px`).toBe(
        false,
      )
      await page.setViewportSize({ width: 390, height: 1200 })
      const from = before.ceiling
      const to = from >= 99 ? from - 1 : from + 1
      await ceiling.focus()
      await page.keyboard.press(from >= 99 ? "ArrowDown" : "ArrowUp")
      const ceilingToast = page.locator("[data-e2e=limits-ceiling-toast]")
      await expect(ceilingToast).toContainText(`Lead ceiling set to ${to}.`)
      await expect(ceiling).toHaveText(String(to))
      expect((await engineNow(page, name)).ceiling).toBe(to)
      await page.locator("[data-e2e=limits-ceiling-undo]").click()
      // The stepper shows the old value before the server has it. The toast comes after the save.
      await expect(ceilingToast).toContainText(`Lead ceiling set to ${from || "Off"}.`)
      await expect(ceiling).toHaveText(from === 0 ? "Off" : String(from))
      await expect(ceiling).toBeFocused()
      expect((await engineNow(page, name)).ceiling).toBe(from)

      // A live switch asks first: Cancel leaves it off, confirming sets it live, and the switch
      // asks again before turning Automation off. Space works it, as for a keyboard user: at 390 px the
      // ceiling's toast sits over the last row.
      await page.getByRole("link", { name: "Open projects" }).click()
      const live = page.getByRole("switch", { name: `Automation: ${name}` })
      const liveDialog = page.locator("[data-e2e=limits-live-dialog]")
      await expect(live).not.toBeChecked()
      await live.press("Space")
      await expect(liveDialog.getByRole("heading")).toHaveText(`Turn on Automation for ${name}?`)
      await page.locator("[data-e2e=limits-dialog-cancel]").click()
      await expect(liveDialog).toBeHidden()
      await expect(live).not.toBeChecked()
      await expect(live).toBeFocused()
      expect((await engineNow(page, name)).live).toBe(false)
      await live.press("Space")
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      const liveToast = page.locator("[data-e2e=limits-live-toast]")
      await expect(liveToast).toContainText(`Automation is on for ${name}.`)
      await expect(live).toBeChecked()
      expect((await engineNow(page, name)).live).toBe(true)
      await live.press("Space")
      await expect(liveDialog.getByRole("heading")).toHaveText(`Turn off Automation for ${name}?`)
      await liveDialog.getByRole("button", { name: "Turn off Automation" }).press("Enter")
      await expect(liveToast).toContainText(`Automation is off for ${name}.`)
      await expect(live).not.toBeChecked()
      expect((await engineNow(page, name)).live).toBe(false)

      // Pushes, for this administrator: no dispatcher runs in the e2e stack, so the engine never
      // recorded the push state, and there is no test push to send.
      const pushes = page.locator("[data-e2e=limits-pushes]")
      await gotoApp(page, `/limits`, pushes)
      await expect(pushes.getByRole("heading", { name: "Pushes" })).toBeVisible()
      await expect(page.locator("[data-e2e=limits-pushes-status]")).toHaveText(
        "The engine has not checked pushes yet.",
      )
      await expect(pushes.getByRole("button", { name: "Send a test push" })).toHaveCount(0)

      expect(await violationsInMain(page), `Limits' engine group at 390 px`).toEqual([])
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      expect(await shortTargets(page), `targets under 44 px on Limits at 390 px`).toEqual([])
      await page.screenshot({
        path: test.info().outputPath(`limits-engine-390.png`),
        fullPage: true,
      })
    } finally {
      // The pause, the ceiling and the live switch are the whole stack's: put them back.
      if (before !== null) {
        const now = await engineNow(page, name)
        if (now.pause !== before.pause) {
          await callOperation(page, appBase, `engine.pause.set`, {
            value: before.pause,
            expected: now.pause,
            expectedUntil: now.pauseUntil,
          })
        }
        if (now.ceiling !== before.ceiling) {
          await callOperation(page, appBase, `engine.ceiling.set`, {
            value: before.ceiling,
            expected: now.ceiling,
          })
        }
        if (now.live) {
          await callOperation(page, appBase, `engine.project.live`, { name, live: false })
        }
      }
      await cleanup(request, email)
    }
  })

  test("an account's long project list wraps between names at 390 px, not inside a name that fits", async ({ page, request }) => {
    test.setTimeout(150_000)
    const email = `e2e-limits-names-${uuidV7().slice(-8)}@example.com`
    // An account of this admin's group, so another spec's group never holds it.
    const account = `e2e-${uuidV7().slice(-8)}`
    const names = [0, 1, 2, 3, 4].map((index) =>
      `e2e-${uuidV7().slice(-8)}-a-long-project-name-${index}`
    )
    try {
      await signUpAdmin(request, email)
      for (const name of names) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name, account, login: email },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      await signIn(page, email, password)
      // Added as the page's own Add project does: this test is about the Limits row, not the form.
      for (const name of names) {
        const added = await callOperation(page, appBase, `engine.project.add`, { name, account })
        expect(added.status(), await added.text()).toBe(200)
      }
      await page.setViewportSize({ width: 390, height: 2400 })
      const row = page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
      await gotoApp(page, `/limits`, row)
      const spans = row.locator("[data-e2e=limits-account-project]")
      await expect(spans).toHaveCount(5)
      // One line box per name: a name split over two lines would draw two.
      const boxes = await spans.evaluateAll((spans) =>
        spans.map((span) => span.querySelector("bdi")?.getClientRects().length)
      )
      expect(boxes).toEqual([1, 1, 1, 1, 1])
      // The list itself does wrap: the five names take more than one line.
      const tops = await spans.evaluateAll((spans) =>
        new Set(spans.map((span) => Math.round(span.getBoundingClientRect().top))).size
      )
      expect(tops).toBeGreaterThan(1)
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      await row.screenshot({ path: test.info().outputPath(`limits-account-projects-390.png`) })
    } finally {
      await cleanup(request, email)
    }
  })

  test("an account in no group says so, its menu sits under its lines at 390 px, its reset time shows on focus, and the admin assigns it to their group from its row", async ({ page, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-limits-group-${uuidV7().slice(-8)}@example.com`
    // A sign-in the dispatcher found, which no group owns yet.
    const account = `e2e-${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, account },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      // A usage reading, so the row has a pace line with a reset time.
      const usage = await request.post(`${appBase}/api/test/engine-usage`, {
        data: { account, session: 10, weekly: 40, weeklyResetsInHours: 30 },
      })
      expect(usage.ok(), await usage.text()).toBe(true)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 844 })
      const row = page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
      await gotoApp(page, `/limits`, row)
      await expect(row.locator("[data-e2e=limits-account-no-group]")).toHaveText(
        "No group: it is offered to no project until you assign it.",
      )
      // Put the bottom edge across the account buttons, where the phone tabs covered them.
      await expect(page.locator("[data-e2e=limits-pushes-status]")).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      const trigger = page.locator(`[data-e2e=limits-account-assign-${account}]`)
      const button = await trigger.boundingBox()
      const height = Math.round(button!.y + button!.height * 0.75)
      await page.setViewportSize({ width: 390, height })
      expect(await violationsInMain(page), `Limits account actions by the phone tabs`).toEqual([])
      await row.scrollIntoViewIfNeeded()
      expect(await violationsInMain(page), `Limits with an unassigned account`).toEqual([])

      await expect(trigger).toHaveAccessibleName(`Assign to group: ${account}`)
      // At 390 px the menu sits under the account's lines, never beside its "7 days" line.
      const stats = await row.locator("[data-e2e=limits-account-stats]").last().boundingBox()
      const menu = await trigger.boundingBox()
      expect(menu!.y).toBeGreaterThanOrEqual(stats!.y + stats!.height)
      await row.screenshot({ path: test.info().outputPath(`limits-account-assign-390.png`) })

      // The reset time is a button: keyboard focus shows its exact time in a tooltip.
      const reset = row.locator("[data-e2e=limits-account-pace] button")
      const tip = reset.getByRole("tooltip")
      await expect(tip).toBeHidden()
      // A finger's target, and its hidden tooltip never makes the page scroll sideways.
      expect((await reset.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      await reset.focus()
      await expect(reset).toBeFocused()
      await expect(tip).toBeVisible()
      await expect(tip).toHaveText(/\d/)
      await row.screenshot({ path: test.info().outputPath(`limits-reset-tooltip-390.png`) })
      await reset.blur()
      await trigger.click()
      // Other specs' accounts of no group have menus too: count only the one that opened.
      const choices = page.locator("[data-e2e=limits-account-assign-group]").filter({
        visible: true,
      })
      await expect(choices).toHaveCount(1)
      await choices.first().click()
      await expect(page.locator("[data-e2e=limits-account-toast]")).toContainText(
        `${account} assigned to`,
      )
      await expect(row.locator("[data-e2e=limits-account-group]")).toHaveText(/^Group: \S/)
      // The trigger is gone, so focus moves to the line that replaced it, not to the page.
      await expect(row.locator("[data-e2e=limits-account-group]")).toBeFocused()
      await expect(trigger).toHaveCount(0)
    } finally {
      await cleanup(request, email)
    }
  })

  test("an Arabic page with an account on pace and one whose week reset does not scroll sideways at 390 or 360 px", async ({ browser, request }) => {
    test.setTimeout(90_000)
    const email = `e2e-limits-ar-${uuidV7().slice(-8)}@example.com`
    const onPace = `e2e-${uuidV7().slice(-8)}`
    const reset = `e2e-${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      // Accounts in no group, which an administrator sees. Pace lines: "On pace · week resets in
      // 3 days", and, once the page's clock is two hours ahead, "Week reset 1 hour ago".
      for (
        const [account, weekly, weeklyResetsInHours] of [[onPace, 80, 72], [reset, 10, 1]] as const
      ) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name: `e2e-${uuidV7().slice(-8)}`, account },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
        const usage = await request.post(`${appBase}/api/test/engine-usage`, {
          data: { account, session: 10, weekly, weeklyResetsInHours },
        })
        expect(usage.ok(), await usage.text()).toBe(true)
      }
      const context = await browser.newContext({ locale: `ar-EG` })
      try {
        await context.addInitScript(() => localStorage.setItem("language", "ar"))
        const page = await context.newPage()
        await page.clock.setFixedTime(Date.now() + 2 * 60 * 60 * 1000)
        await signIn(page, email, password)
        await page.setViewportSize({ width: 390, height: 3600 })
        const pace = (account: string) =>
          page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
            .locator("[data-e2e=limits-account-pace]")
        await gotoApp(page, `/limits`, pace(reset))
        await expect(page.locator("html")).toHaveAttribute("dir", "rtl")
        await expect(pace(onPace)).toHaveAttribute("data-state", "on")
        await expect(pace(reset)).toHaveAttribute("data-state", "reset")
        expect(await overflow(page), `Arabic Limits scrolls sideways at 390 px`)
          .toBeLessThanOrEqual(0)
        await page.setViewportSize({ width: 360, height: 3600 })
        expect(await overflow(page), `Arabic Limits scrolls sideways at 360 px`)
          .toBeLessThanOrEqual(0)
      } finally {
        await context.close()
      }
    } finally {
      await cleanup(request, email)
    }
  })

  test("choosing a group in the rail lists that group's accounts only, and focus returns to the picker", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-picker-${uuidV7().slice(-8)}@example.com`
    const mine = `e2e-${uuidV7().slice(-8)}m`
    const theirs = `e2e-${uuidV7().slice(-8)}t`
    try {
      await signUpAdmin(request, email)
      // `mine` goes to the admin's first group; `theirs` to a second one, made below.
      for (const [account, login] of [[mine, email], [theirs, undefined]]) {
        const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
          data: { name: `e2e-${uuidV7().slice(-8)}`, account, login },
        })
        expect(checkout.ok(), await checkout.text()).toBe(true)
      }
      await signIn(page, email, password)
      const selected = await page.request.get(`${appBase}/api/groups/selected`)
      expect(selected.ok(), await selected.text()).toBe(true)
      const first = (await selected.json()).groupId as string
      await openGroups(page)
      await createGroup(page, `Client ${uuidV7().slice(-8)}`)
      const second = new URL(page.url()).pathname.replace(`/groups/`, ``)
      const assigned = await callOperation(page, appBase, `engine.account.group`, {
        account: theirs,
        group: second,
        expected: null,
      })
      expect(assigned.ok(), await assigned.text()).toBe(true)

      await page.setViewportSize({ width: 1440, height: 1600 })
      const row = (account: string) =>
        page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
      await gotoApp(page, `/limits`, page.locator("[data-e2e=page-title]"))
      const picker = page.locator("[data-e2e=group-picker]")
      for (const [group, shown, hidden] of [[first, mine, theirs], [second, theirs, mine]]) {
        await picker.click()
        await page.locator(`[data-e2e=group-picker-${group}]`).click()
        await expect(picker).toBeFocused()
        await expect(row(shown)).toHaveCount(1)
        await expect(row(hidden)).toHaveCount(0)
      }
    } finally {
      await cleanup(request, email)
    }
  })

  test("the CPU limit changes from its dialog by keyboard, Undo puts it back, and it passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-load-${uuidV7().slice(-8)}@example.com`
    let before: LoadLimits | null = null
    try {
      await signUpAdmin(request, email)
      // The first CPU limit command is held until released, so a second Enter meets a save
      // that is still on its way.
      let sent = 0
      const held: (() => void)[] = []
      await page.routeWebSocket(/\/api\/ws$/, (route) => {
        const server = route.connectToServer()
        route.onMessage((frame) => {
          const { kind, name } = JSON.parse(String(frame))
          if (kind !== "client.command" || name !== "engine.load_limits.set") {
            server.send(frame)
          } else if (++sent === 1) {
            held.push(() => server.send(frame))
          } else {
            server.send(frame)
          }
        })
      })
      await signIn(page, email, password)
      before = await loadNow(page)
      await page.setViewportSize({ width: 390, height: 1200 })
      const change = page.locator("[data-e2e=limits-load-change]")
      await gotoApp(page, `/limits`, change)

      // j walks to it after the pause button and the ceiling; Enter opens the dialog on its field.
      await expect(page.locator("[data-e2e=limits-pause]")).toBeEnabled()
      await press(page, "j")
      await page.keyboard.press("j")
      await page.keyboard.press("j")
      await expect(change).toBeFocused()
      await page.keyboard.press("Enter")
      const dialog = page.locator("[data-e2e=limits-load-dialog]")
      await expect(dialog.getByRole("heading")).toHaveText("Change the CPU limit")
      const field = page.getByRole("textbox", { name: "CPU pressure above", exact: true })
      await expect(field).toBeFocused()
      expect(await violationsInMain(page), `Limits' load dialog at 390 px`).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`limits-load-dialog-390.png`) })

      const from = before.pressure
      const to = from >= 100 ? from - 1 : from + 1
      await field.fill(String(to))
      await field.press("Enter")
      await expect(dialog.locator("[data-e2e=limits-dialog-confirm]"))
        .toHaveAttribute("aria-busy", "true")
      await page.keyboard.press("Enter")
      await expect.poll(() => held.length).toBe(1)
      held[0]()
      await expect(dialog).toBeHidden()
      expect(sent, "CPU limit commands sent for one save").toBe(1)
      await expect(change).toBeFocused()
      const toast = page.locator("[data-e2e=limits-load-toast]")
      await expect(toast).toContainText("CPU limit set.")
      await expect(toast).toContainText(`CPU: ${from ? `${from}%` : "off"} → ${to}%.`)
      expect(await loadNow(page)).toEqual({ pressure: to })

      await page.locator("[data-e2e=limits-load-undo]").click()
      await expect(change).toBeFocused()
      await expect.poll(() => loadNow(page)).toEqual(before)

      expect(await violationsInMain(page), `Limits' load hold at 390 px`).toEqual([])
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)
      expect(await shortTargets(page), `targets under 44 px on Limits at 390 px`).toEqual([])
      await page.screenshot({ path: test.info().outputPath(`limits-load-390.png`), fullPage: true })
    } finally {
      // The CPU limit is the whole stack's: put it back.
      if (before !== null) {
        const now = await loadNow(page)
        if (JSON.stringify(now) !== JSON.stringify(before)) {
          await callOperation(page, appBase, `engine.load_limits.set`, {
            value: before,
            expected: now,
          })
        }
      }
      await cleanup(request, email)
    }
  })

  test("an account pauses with a reason and weekly reset, survives reload, resumes, and passes axe-core at 390 px", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-limits-acct-pause-${uuidV7().slice(-8)}@example.com`
    const account = `e2e-${uuidV7().slice(-8)}`
    try {
      await signUpAdmin(request, email)
      const checkout = await request.post(`${appBase}/api/test/engine-checkout`, {
        data: { name: `e2e-${uuidV7().slice(-8)}`, account, login: email },
      })
      expect(checkout.ok(), await checkout.text()).toBe(true)
      const usage = await request.post(`${appBase}/api/test/engine-usage`, {
        data: { account, session: 10, weekly: 40, weeklyResetsInHours: 30 },
      })
      expect(usage.ok(), await usage.text()).toBe(true)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1200 })
      await gotoApp(page, `/limits`, page.locator(`[data-e2e=limits-account-pause-${account}]`))

      const row = page.locator("[data-e2e=limits-account-row]").filter({ hasText: account })
      const pauseBtn = page.locator(`[data-e2e=limits-account-pause-${account}]`)
      await expect(pauseBtn).toHaveText("Pause…")
      await pauseBtn.click()
      const dialog = page.locator("[data-e2e=limits-pause-dialog]")
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole("heading")).toHaveText(`Pause ${account}?`)
      const resetChip = page.locator("[data-e2e=limits-pause-end-reset]")
      await expect(resetChip).toBeVisible()
      await page.locator("[data-e2e=limits-pause-reason]").fill("  e2e: manual work  ")
      // A choice chip hides its radio, so the chip's label takes the click.
      await dialog.locator("label", { has: resetChip }).click()
      await expect(resetChip).toBeChecked()
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(dialog).toBeHidden()
      await expect(page.locator("[data-e2e=limits-account-pause-toast]")).toContainText(
        `${account} paused.`,
      )
      await expect(row.locator("[data-e2e=limits-account-pause]")).toHaveText(
        /^Paused until .+: e2e: manual work$/,
      )
      await expect(pauseBtn).toHaveText("Resume")
      expect(await violationsInMain(page), `Limits paused account at 390 px`).toEqual([])
      expect(await overflow(page), `Limits scrolls sideways at 390 px`).toBeLessThanOrEqual(0)

      await page.reload()
      await expect(row.locator("[data-e2e=limits-account-pause]")).toHaveText(
        /^Paused until .+: e2e: manual work$/,
      )

      await pauseBtn.click()
      const resumeDialog = page.locator("[data-e2e=limits-account-resume-dialog]")
      await expect(resumeDialog).toBeVisible()
      await page.locator("[data-e2e=limits-dialog-confirm]").click()
      await expect(resumeDialog).toBeHidden()
      await expect(page.locator("[data-e2e=limits-account-pause-toast]")).toContainText(
        `${account} resumed.`,
      )
      await expect(row.locator("[data-e2e=limits-account-pause]")).toHaveCount(0)
      await expect(pauseBtn).toHaveText("Pause…")
    } finally {
      await cleanup(request, email)
    }
  })
})

/** The CPU limit in force, as the projects read gives them. */
interface LoadLimits {
  pressure: number
}

/** Reads {@link LoadLimits} with the page's own session. */
async function loadNow(page: Page): Promise<LoadLimits> {
  const response = await page.request.get(`${appBase}/api/engine/projects`)
  expect(response.ok(), await response.text()).toBe(true)
  const { loadLimits } = (await response.json()) as { loadLimits?: LoadLimits }
  if (!loadLimits) throw new Error(`the projects read carries no CPU limit`)
  return loadLimits
}

/** The engine's own pause and lead ceiling, and whether `name` is live, as the API reads them. */
interface EngineNow {
  pause: string | null
  pauseUntil: string | null
  ceiling: number
  live: boolean
}

/** Reads {@link EngineNow} with the page's own session. */
async function engineNow(page: Page, name: string): Promise<EngineNow> {
  const response = await page.request.get(`${appBase}/api/engine/projects`)
  expect(response.ok(), await response.text()).toBe(true)
  const read = (await response.json()) as {
    pause: string | null
    pauseUntil?: string | null
    ceiling: number
    projects: { name: string; live: boolean }[]
  }
  return {
    pause: read.pause,
    pauseUntil: read.pauseUntil ?? null,
    ceiling: read.ceiling,
    live: read.projects.find((row) => row.name === name)?.live ?? false,
  }
}
