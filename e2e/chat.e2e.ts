import { Buffer } from "node:buffer"
import { expectFitsInLanguages, expectNotCovered } from "@jsr/spy4x__preact-playwright"
import type { Page } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { signUpAdmin } from "./fixtures/sign-up.ts"

/**
 * The chat (docs/engine-runs.md, "Chat questions"): from a run's page, "Ask about this run" opens a
 * new chat about that run; a question asked there opens the chat's own page, where it waits for a
 * run; the answer arrives without a reload with its cost, a link to the run that answered and its
 * tool calls collapsed, and the form takes a follow-up again. axe-core checks the page at 390 px
 * while the question waits and once it is answered.
 */

const appBase = "http://app.localhost"
const password = "Passw0rd!"
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

/** Every axe-core violation inside the page's `<main>`, as `rule: target` lines. */
async function violationsInMain(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).include("main").withTags(WCAG_TAGS)
    .analyze()
  return violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${node.target.join(" ")}`)
  )
}

test.describe("the chat", () => {
  test("dictates without sending and keeps the draft after denial or a spent budget", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-chat-mic-${uuidV7().slice(-8)}@example.com`
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1200 })
      await page.addInitScript(() => {
        let deniedLanguage: string | undefined
        Object.defineProperty(navigator, "mediaDevices", {
          value: {
            getUserMedia() {
              const language = document.documentElement.lang
              if (deniedLanguage !== language) {
                deniedLanguage = language
                return Promise.reject(new DOMException("", "NotAllowedError"))
              }
              document.body.dataset.mic = "on"
              return Promise.resolve({
                getTracks: () => [{ stop: () => document.body.dataset.mic = "off" }],
              })
            },
          },
        })
        class Recorder extends EventTarget {
          static isTypeSupported(type: string) {
            return type === "audio/webm;codecs=opus"
          }
          start() {}
          stop() {
            const data = new Blob(["clip"], { type: "audio/webm;codecs=opus" })
            this.dispatchEvent(new BlobEvent("dataavailable", { data }))
            this.dispatchEvent(new Event("stop"))
          }
        }
        Object.assign(globalThis, { MediaRecorder: Recorder })
      })
      let uploads = 0
      await page.route("**/api/engine/chat-dictation", async (route) => {
        expect(route.request().method()).toBe("POST")
        expect(route.request().postDataBuffer()?.toString()).toBe("clip")
        uploads++
        await route.fulfill(
          uploads === 1
            ? {
              status: 429,
              json: {
                error: { code: "rate_limited", reason: "CHAT_DICTATION_BUDGET", message: "Budget" },
              },
            }
            : { json: { text: "Hello.", raw: "hello" } },
        )
      })
      const input = page.locator("[data-e2e=chat-input]")
      const mic = page.locator("[data-e2e=chat-mic]")
      const stop = page.locator("[data-e2e=chat-stop]")
      const cancel = page.locator("[data-e2e=chat-cancel-recording]")
      const error = page.locator("[data-e2e=chat-dictation-error]")
      await gotoApp(page, "/chat", input)
      await input.fill("Keep me")
      await expect(mic).toHaveAccessibleName("Dictate question")
      await mic.press("Enter")
      await expect(error).toContainText("Allow microphone access")
      await expect(mic).toBeFocused()
      await expect(input).toHaveValue("Keep me")
      await mic.press("Space")
      await expect(cancel).toBeFocused()
      await expect(page.locator("[data-e2e=chat-dictation-status]")).toHaveText("Recording")
      await expect(page.locator("[data-e2e=chat-ask]")).toBeDisabled()
      await input.press("Control+Enter")
      await cancel.press("Enter")
      await expect(mic).toBeFocused()
      await expect(page.locator("body")).toHaveAttribute("data-mic", "off")
      expect(uploads).toBe(0)
      await mic.click()
      await stop.click()
      await expect(error).toContainText("this hour")
      await expect(mic).toBeFocused()
      await expect(input).toHaveValue("Keep me")
      await page.screenshot({ path: "e2e/results/shots/chat-budget.png" })
      await mic.click()
      await stop.press("Enter")
      await expect(input).toHaveValue("Keep me Hello.")
      await expect(input).toBeFocused()
      await page.getByRole("button", { name: "Restore original transcript" }).click()
      await expect(input).toHaveValue("Keep me hello")
      expect(uploads).toBe(2)

      await expectFitsInLanguages(page, {
        languages: ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "ru", "zh-CN"],
        open: async (language) => {
          if (language !== "en") {
            await cancel.click()
            await page.locator("[data-e2e=rail-shell-more]").click()
            await page.locator("[data-e2e=app-shell-sheet-language]").click()
            const dialog = page.locator("[data-e2e=language-dialog]")
            await dialog.locator(`[role=option] [lang="${language}"]`).last().click()
            await expect(page.locator("html")).toHaveAttribute("lang", language)
            await dialog.locator("[data-e2e=language-dialog-done]").click()
            await expect(dialog).toBeHidden()
            await expect(error).toBeHidden()
            await mic.click()
            await expect(error).toBeVisible()
          }
          await expect(page.locator("html")).toHaveAttribute("lang", language)
          await input.fill("Long question ".repeat(280))
          await mic.click()
          await expect(stop).toBeVisible()
          await expectNotCovered(cancel)
          await expectNotCovered(stop)
          if (language === "en" || language === "ar") {
            for (const width of [360, 390]) {
              await page.setViewportSize({ width, height: 1200 })
              expect(await violationsInMain(page)).toEqual([])
              await page.screenshot({ path: `e2e/results/shots/chat-mic-${language}-${width}.png` })
            }
          }
        },
        target: () => stop,
      })
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })

  test("asks about a run from its page and shows the answer with its cost, run and tool calls", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-chat-${tag}@example.com`
    try {
      await signUpAdmin(request, email)
      const added = await request.post(`${appBase}/api/test/engine-new-run`, {
        data: { name: `e2e-chat-${tag}` },
      })
      expect(added.ok(), await added.text()).toBe(true)
      const runId = (await added.json() as { id: string }).id
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1600 })

      // The run's "More actions" ends with "Ask about this run"; it opens a new chat about it.
      const more = page.getByRole(`button`, { name: `More actions` })
      await gotoApp(page, `/runs/${runId}`, more)
      await more.click()
      await page.locator("[data-e2e=engine-run-chat]").click()
      await expect(page).toHaveURL(new RegExp(`/chat\\?run=${runId}$`))
      await expect(page.locator("[data-e2e=chat-about]")).toContainText(`e2e-chat-${tag}`)
      const input = page.locator("[data-e2e=chat-input]")
      await expect(input).toBeFocused()

      // An empty question is refused in place, with its error under the field.
      await page.locator("[data-e2e=chat-ask]").click()
      await expect(page.getByText(`Write a question first.`)).toBeVisible()
      await expect(input).toBeFocused()

      // A question opens the chat's own page, where it waits for a run and the form steps aside.
      await input.fill(`Why did ${tag} take so long?`)
      await input.press(`Control+Enter`)
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      const chatId = page.url().split(`/`).pop()!
      const turn = page.locator("[data-e2e=chat-turn]")
      await expect(turn).toHaveCount(1)
      await expect(turn.locator("[data-e2e=chat-question]")).toContainText(`Why did ${tag}`)
      await expect(turn.locator("[data-e2e=chat-answer]")).toContainText(`Waiting for a run`)
      await expect(page.locator("[data-e2e=chat-busy]")).toBeVisible()
      await expect(page.locator("[data-e2e=chat-form]")).toHaveCount(0)
      expect(await violationsInMain(page), `a waiting question at 390 px`).toEqual([])

      // The answering run finishes; its answer arrives without a reload.
      const turnId = await page.evaluate(async (id) => {
        const response = await fetch(`/api/engine/chats/${id}`)
        const chat = await response.json() as { turns: { id: string }[] }
        return chat.turns[0].id
      }, chatId)
      const answered = await request.post(`${appBase}/api/test/engine-chat/answer`, {
        data: {
          turnId,
          summary: `It waited on CI for 40 minutes.\n\n**Two** causes:\n\n` +
            `- a slow \`deno task check\`\n- a flaky test\n\n` +
            `Log: https://example.com/${`a`.repeat(150)}`,
          costMicros: 420_000,
          tool: `Read the runs table`,
        },
      })
      expect(answered.ok(), await answered.text()).toBe(true)
      await expect(turn.locator("[data-e2e=chat-answer-text]")).toContainText(
        `It waited on CI for 40 minutes.`,
      )
      const answerText = turn.locator("[data-e2e=chat-answer-text]")
      await expect(answerText.locator(`strong`)).toBeVisible()
      await expect(answerText.locator(`li`).first()).toBeVisible()
      await expect(answerText.locator(`code`)).toBeVisible()
      expect(
        await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        ),
        `a formatted answer scrolls sideways at 390 px`,
      ).toBeLessThanOrEqual(0)
      await expect(turn.locator("[data-e2e=chat-answer-cost]")).toHaveText(`$0.42`)
      const tools = turn.locator("[data-e2e=chat-tools]")
      await expect(tools).not.toHaveAttribute(`open`)
      await expect(tools.locator(`summary`)).toHaveText(`1 tool call`)
      await expect(tools.getByText(`Read the runs table`)).toBeHidden()
      await tools.locator(`summary`).click()
      await expect(tools.getByText(`Read the runs table`)).toBeVisible()
      // The follow-up form is back once the answer is in.
      await expect(page.locator("[data-e2e=chat-form]")).toBeVisible()
      expect(await violationsInMain(page), `an answered question at 390 px`).toEqual([])

      // "Open run" leads to the run that answered.
      await turn.locator("[data-e2e=chat-answer-run]").click()
      await expect(page).toHaveURL(new RegExp(`/runs/${turnId}$`))
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })

  test("shows no provider with its reason, retries the turn once and answers it with a new run", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-chat-retry-${tag}@example.com`
    const question = `Why did ${tag} fail?`
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1600 })
      const input = page.locator("[data-e2e=chat-input]")
      await gotoApp(page, `/chat`, input)
      await input.fill(question)
      await input.press(`Control+Enter`)
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      const chatId = page.url().split(`/`).pop()!
      const turn = page.locator("[data-e2e=chat-turn]")
      const retry = page.locator("[data-e2e=chat-retry]")
      const answerTurn = async (data: Record<string, unknown>) => {
        const turnId = await page.evaluate(async (id) => {
          const response = await fetch(`/api/engine/chats/${id}`)
          const chat = await response.json() as { turns: { id: string }[] }
          return chat.turns[0].id
        }, chatId)
        const answered = await request.post(`${appBase}/api/test/engine-chat/answer`, {
          data: { turnId, costMicros: 0, ...data },
        })
        expect(answered.ok(), await answered.text()).toBe(true)
      }

      // No provider could take the turn: the reason shows, the question stays, Retry is offered.
      await expect(retry).toHaveCount(0)
      await answerTurn({ failed: { error: `No Claude account is signed in.` } })
      await expect(turn.locator("[data-e2e=chat-answer-unavailable]")).toHaveText(
        `No provider available: No Claude account is signed in.`,
      )
      await expect(turn.locator("[data-e2e=chat-question]")).toContainText(question)
      await expect(retry).toBeVisible()
      expect(await violationsInMain(page), `an unavailable turn at 390 px`).toEqual([])
      const firstRun = await turn.locator("[data-e2e=chat-answer-run]").getAttribute(`href`)

      // Retry asks the same turn again: one turn, a waiting answer, no Retry, the text kept.
      await retry.click()
      await expect(turn.locator("[data-e2e=chat-answer]")).toContainText(`Waiting for a run`)
      await expect(retry).toHaveCount(0)
      await expect(turn).toHaveCount(1)
      await expect(turn.locator("[data-e2e=chat-question]")).toContainText(question)

      // The retry's run starts and fails: the failed text shows, with Retry again.
      await answerTurn({ failed: { error: `Out of turns`, launched: true } })
      await expect(turn.locator("[data-e2e=chat-answer-failed]")).toHaveText(
        `The run couldn't answer: Out of turns`,
      )
      await expect(retry).toBeVisible()

      // The second retry is answered by a run of its own.
      await retry.click()
      await expect(retry).toHaveCount(0)
      await answerTurn({ summary: `It ran out of turns.` })
      await expect(turn.locator("[data-e2e=chat-answer-text]")).toContainText(
        `It ran out of turns.`,
      )
      await expect(turn).toHaveCount(1)
      expect(await turn.locator("[data-e2e=chat-answer-run]").getAttribute(`href`)).not.toBe(
        firstRun,
      )
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })

  test("attaches an image by picker and by paste, refuses another file, and shows it on the asked turn", async ({ page, request }) => {
    test.setTimeout(90_000)
    const tag = uuidV7().slice(-8)
    const email = `e2e-chat-image-${tag}@example.com`
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 390, height: 1600 })
      const input = page.locator("[data-e2e=chat-input]")
      await gotoApp(page, `/chat`, input)
      const png = await page.evaluate(() => {
        const canvas = document.createElement(`canvas`)
        canvas.width = 640
        canvas.height = 400
        const context = canvas.getContext(`2d`)!
        context.fillStyle = `#2563eb`
        context.fillRect(0, 0, 640, 400)
        context.fillStyle = `#f59e0b`
        context.fillRect(80, 80, 240, 160)
        return canvas.toDataURL(`image/png`).split(`,`)[1]
      })
      const picker = page.locator("[data-e2e=chat-form] input[type=file]")
      const row = page.locator("[data-e2e=chat-image-row]")
      const file = { name: `shot.png`, mimeType: `image/png`, buffer: Buffer.from(png, `base64`) }
      /** Whether the browser drew the image, not only placed the element. */
      const drawn = (selector: string) =>
        expect.poll(() =>
          page.locator(selector).evaluate((image) => (image as HTMLImageElement).naturalWidth)
        ).toBeGreaterThan(0)

      // Picked: the server keeps it at once, and Remove drops it again.
      await picker.setInputFiles(file)
      await expect(row).toContainText(`Image attached`)
      await drawn(`[data-e2e=chat-image-row] img`)
      await row.getByRole(`button`, { name: `Remove image` }).click()
      await expect(row).toHaveCount(0)

      // Ask while the upload is held: "Cancel upload" is one Tab away, and nothing is sent.
      const held = Promise.withResolvers<void>()
      await page.route(`**/api/engine/chat-images`, async (route) => {
        await held.promise
        await route.continue()
      }, { times: 1 })
      await input.fill(`Never sent, ${tag}`)
      await picker.setInputFiles(file)
      await page.locator("[data-e2e=chat-ask]").click()
      const cancel = page.getByRole(`button`, { name: `Cancel upload` })
      await expect(cancel).toBeVisible()
      await page.keyboard.press(`Tab`)
      await expect(cancel).toBeFocused()
      await page.keyboard.press(`Enter`)
      await expect(cancel).toHaveCount(0)
      await expect(input).toBeFocused()
      await expect(input).toHaveValue(`Never sent, ${tag}`)
      await expect(row).toHaveCount(0)
      await expect(page).toHaveURL(/\/chat$/)
      expect(await violationsInMain(page), `a cancelled upload at 390 px`).toEqual([])
      held.resolve()

      // Pasted into the question, without text in the clipboard.
      await input.fill(`What is in this picture, ${tag}?`)
      await input.evaluate((field, data) => {
        const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
        const clipboardData = new DataTransfer()
        clipboardData.items.add(new File([bytes], `paste.png`, { type: `image/png` }))
        field.dispatchEvent(
          new ClipboardEvent(`paste`, { clipboardData, bubbles: true, cancelable: true }),
        )
      }, png)
      await expect(row).toContainText(`Image attached`)

      // Another kind of file is refused; the question and the attached image stay.
      await picker.setInputFiles({
        name: `notes.txt`,
        mimeType: `text/plain`,
        buffer: Buffer.from(`not a picture`),
      })
      await expect(page.locator("[data-e2e=chat-form] [role=alert]")).toBeVisible()
      await expect(input).toHaveValue(`What is in this picture, ${tag}?`)
      await expect(row).toContainText(`Image attached`)
      expect(await violationsInMain(page), `an attached image at 390 px`).toEqual([])

      await page.locator("[data-e2e=chat-ask]").click()
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      await drawn(`[data-e2e=chat-question] img`)
      expect(await violationsInMain(page), `a turn with an image at 390 px`).toEqual([])
      await page.getByRole(`button`, { name: `View image` }).click()
      await expect(page.getByRole(`img`, { name: `Image attached to the question` }))
        .toBeVisible()
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })

  test("opens from the rail and by g c, asks with no context, follows up, reopens, and switches the context to a new chat", async ({ page, request }) => {
    test.setTimeout(120_000)
    const email = `e2e-chat-rail-${uuidV7().slice(-8)}@example.com`
    const rail = `[data-e2e=rail-shell-rail] a[href="/chat"]`
    const chosen = page.locator(`[data-e2e=chat-context] [role=radio][aria-checked=true]`)
    const input = page.locator("[data-e2e=chat-input]")
    /** Answers the chat's turn `index`, as the answering run finishing would. */
    const answer = async (chatId: string, index: number, summary: string) => {
      const turnId = await page.evaluate(async ([id, at]) => {
        const response = await fetch(`/api/engine/chats/${id}`)
        const chat = await response.json() as { turns: { id: string }[] }
        return chat.turns[at as number].id
      }, [chatId, index])
      const answered = await request.post(`${appBase}/api/test/engine-chat/answer`, {
        data: { turnId, summary, costMicros: 10_000, tool: `Read the runs table` },
      })
      expect(answered.ok(), await answered.text()).toBe(true)
    }
    try {
      await signUpAdmin(request, email)
      await signIn(page, email, password)
      await page.setViewportSize({ width: 1440, height: 900 })

      // The rail opens Chat with None chosen and no run to pick.
      await page.locator(rail).click()
      await expect(page).toHaveURL(/\/chat$/)
      await expect(chosen).toHaveText(`None`)
      await expect(page.getByRole(`radio`, { name: `This run` })).toHaveCount(0)

      // An unrelated question opens the chat; its answer arrives, then a follow-up is asked.
      await input.fill(`How many runs ended today?`)
      await input.press(`Control+Enter`)
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      const chatId = page.url().split(`/`).pop()!
      await expect(chosen).toHaveText(`None`)
      await answer(chatId, 0, `Three runs ended today.`)
      await expect(page.locator("[data-e2e=chat-answer-text]")).toHaveText(
        `Three runs ended today.`,
      )
      await input.fill(`And yesterday?`)
      await input.press(`Control+Enter`)
      await expect(page.locator("[data-e2e=chat-turn]")).toHaveCount(2)
      await answer(chatId, 1, `Five runs ended yesterday.`)
      await expect(page.locator("[data-e2e=chat-answer-text]").last()).toHaveText(
        `Five runs ended yesterday.`,
      )

      // After a reload both turns are there; the history opens from the header and closes on Escape.
      await page.reload()
      await expect(page.locator("[data-e2e=chat-turn]")).toHaveCount(2)
      const opener = page.locator("[data-e2e=chat-history-open]")
      await opener.click()
      await expect(
        page.locator("[data-e2e=chat-row]").filter({ hasText: `How many runs ended today?` }),
      ).toHaveCount(1)
      await page.keyboard.press(`Escape`)
      await expect(page.locator("[data-e2e=chat-list]")).toHaveCount(0)
      await expect(opener).toBeFocused()

      // Another context on a chat with turns opens a new chat, and the draft stays.
      await expect(input).toBeVisible()
      await input.fill(`A draft I keep`)
      await page.getByRole(`radio`, { name: `Recent runs` }).click()
      await expect(page).toHaveURL(/\/chat\?context=recent$/)
      await expect(chosen).toHaveText(`Recent runs`)
      await expect(input).toHaveValue(`A draft I keep`)
      await expect(page.locator("[data-e2e=chat-turn]")).toHaveCount(0)

      // `g c` opens Chat from another page, with None chosen again.
      await gotoApp(
        page,
        `/runs`,
        page.locator("[data-e2e=runs-empty], [data-e2e=runs-filters]").first(),
      )
      await page.keyboard.press(`g`)
      await page.keyboard.press(`c`)
      await expect(page).toHaveURL(/\/chat$/)
      await expect(chosen).toHaveText(`None`)

      // On a phone, Chat sits in the Account sheet.
      await page.setViewportSize({ width: 375, height: 800 })
      await gotoApp(page, `/`, page.locator("[data-e2e=rail-shell-more]"))
      await page.locator("[data-e2e=rail-shell-more]").click()
      await page.locator(`[data-e2e=rail-shell-dialog] a[href="/chat"]`).click()
      await expect(page).toHaveURL(/\/chat$/)
      await expect(chosen).toHaveText(`None`)
      expect(await violationsInMain(page), `a new chat at 375 px`).toEqual([])

      // Tab through both tools and submit the question with Enter.
      await input.focus()
      await page.keyboard.type(`Anything slow lately?`)
      await page.keyboard.press(`Tab`)
      await expect(page.getByRole(`button`, { name: `Attach image` })).toBeFocused()
      await page.keyboard.press(`Tab`)
      await expect(page.getByRole(`button`, { name: `Dictate question` })).toBeFocused()
      await page.keyboard.press(`Tab`)
      await expect(page.locator("[data-e2e=chat-ask]")).toBeFocused()
      await page.keyboard.press(`Enter`)
      await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
      await expect(page.locator("[data-e2e=chat-question]")).toHaveText(/Anything slow lately\?/)
    } finally {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, {
        data: { login: email },
      })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  })
})
