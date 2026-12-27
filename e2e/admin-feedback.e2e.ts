import type { BrowserContext, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { callOperation, signIn } from "./fixtures/app.ts"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import { lastMail, signUpWithCode } from "./fixtures/sign-up.ts"

/**
 * The Feedback page of the operator area: a person sends feedback through the API, an operator
 * finds it under New, answers it by e-mail, marks it done, finds it under Done and marks
 * it as new again.
 */

const appBase = "http://app.localhost"
const adminBase = "http://admin.localhost"
const headers = { origin: appBase, "sec-fetch-site": "same-origin" }
const password = "Passw0rd!"
const OPERATOR = 2

function address(name: string): string {
  return `e2e-admin-feedback-${name}-${uuidV7().slice(-8)}@example.com`
}

/** Opens the Feedback page on the admin host, signed in as `email`. */
async function openFeedback(admin: BrowserContext, email: string): Promise<Page> {
  const ops = await admin.newPage()
  await ops.goto(`${adminBase}/sign-in`)
  await ops.locator("[data-e2e=auth-form-login]").fill(email)
  await ops.locator("[data-e2e=auth-form-password]").fill(password)
  await ops.locator("[data-e2e=auth-form-submit]").click()
  await expect(ops).toHaveURL(`${adminBase}/`)
  await ops.getByRole("navigation", { name: "Admin sections" })
    .getByRole("link", { name: "Feedback" }).click()
  await expect(ops).toHaveURL(`${adminBase}/feedback`)
  await expect(ops.locator("[data-e2e=admin-feedback-title]")).toHaveText("Feedback")
  return ops
}

test("an operator answers a person's feedback, marks it done, then new again", async ({ browser, page, request }) => {
  const operatorEmail = address("ops")
  const senderEmail = address("sender")
  // A message of this run only, so other runs' feedback on the same stack is left out.
  const text = `The export is quick ${uuidV7().slice(-8)}`
  let admin: BrowserContext | null = null
  try {
    for (const email of [operatorEmail, senderEmail]) {
      const signUp = await signUpWithCode(request, `${appBase}/api/auth/password/sign-up`, {
        headers,
        data: { email, password },
      })
      expect(signUp.ok(), await signUp.text()).toBe(true)
      expect((await request.post(`${appBase}/api/auth/sign-out`, { headers })).ok()).toBe(true)
    }
    const promoted = await request.post(`${appBase}/api/test/set-role`, {
      data: { login: operatorEmail, role: OPERATOR },
    })
    expect(promoted.ok(), await promoted.text()).toBe(true)

    // The app has no button for it here, so the person sends it through the API, agreeing to be quoted.
    await signIn(page, senderEmail, password)
    const feedback = await callOperation(page, appBase, "feedback.send", {
      message: text,
      rating: 5,
      mayQuote: true,
      quoteName: "Maria Lopez",
      page: "/",
    })
    expect(feedback.ok(), await feedback.text()).toBe(true)

    // The operator finds it under New, with who sent it, the rating and the consent.
    admin = await browser.newContext({ baseURL: adminBase })
    const ops = await openFeedback(admin, operatorEmail)
    await expect(ops.getByRole("radio", { name: "New" })).toHaveAttribute("aria-checked", "true")
    const item = ops.locator("[data-e2e=admin-feedback-item]").filter({ hasText: text })
    await expect(item).toHaveCount(1)
    await expect(item.locator("[data-e2e=admin-feedback-sender]")).toContainText(senderEmail)
    await expect(item.locator("[data-e2e=admin-feedback-rating]")).toHaveText("5 / 5")
    await expect(item).toContainText("May quote")
    await expect(item).toContainText("Name to show: Maria Lopez")
    await expect(item).toContainText("No picture")

    // Escape closes the reply dialog, hands focus back to the button and keeps the text.
    const reply = `Glad it helps ${uuidV7().slice(-8)}`
    const replyDialog = ops.locator("[data-e2e=admin-feedback-reply-dialog]")
    await item.locator("[data-e2e=admin-feedback-reply]").click()
    await expect(replyDialog).toContainText(senderEmail)
    await expect(replyDialog).toContainText(text)
    await expect(replyDialog.locator("[data-e2e=admin-feedback-reply-message]")).toBeFocused()
    await ops.keyboard.type(reply)
    await ops.keyboard.press("Escape")
    await expect(replyDialog).toBeHidden()
    await expect(item.locator("[data-e2e=admin-feedback-reply]")).toBeFocused()

    // Sending shows the reply and its sender on the item, which stays under New.
    await ops.keyboard.press("Enter")
    await expect(replyDialog.locator("[data-e2e=admin-feedback-reply-message]")).toHaveValue(reply)
    await replyDialog.locator("[data-e2e=admin-feedback-reply-send]").click()
    await expect(ops.locator("[data-e2e=toasts]")).toContainText("Your reply is on its way.")
    await expect(replyDialog).toBeHidden()
    const sent = item.locator("[data-e2e=admin-feedback-reply-item]")
    await expect(sent).toContainText(reply)
    await expect(sent).toContainText(operatorEmail)

    // The worker mails the person the answer and their own message.
    await expect.poll(async () => {
      const mail = await lastMail(request, `${appBase}/api/test/last-mail`, senderEmail)
      return mail?.text.includes(reply) && mail.text.includes(text)
    }, { timeout: 20_000, message: "the worker mails the reply" }).toBe(true)

    // Mark done moves it from New to Done.
    await item.locator("[data-e2e=admin-feedback-mark]").click()
    await expect(ops.locator("[data-e2e=toasts]")).toContainText("Marked done.")
    await expect(item).toHaveCount(0)
    await ops.getByRole("radio", { name: "Done" }).click()
    await expect(item).toHaveCount(1)
    await expect(item.locator("[data-e2e=admin-feedback-mark]")).toHaveText("Mark as new")

    // Mark as new moves it back.
    await item.locator("[data-e2e=admin-feedback-mark]").click()
    await expect(item).toHaveCount(0)
    await ops.getByRole("radio", { name: "New" }).click()
    await expect(item).toHaveCount(1)
  } finally {
    await admin?.close()
    // Deleting the sender deletes their feedback with them.
    for (const login of [senderEmail, operatorEmail]) {
      const cleaned = await request.post(`${appBase}/api/test/cleanup-user`, { data: { login } })
      expect.soft(cleaned.status(), await cleaned.text()).toBe(200)
    }
  }
})
