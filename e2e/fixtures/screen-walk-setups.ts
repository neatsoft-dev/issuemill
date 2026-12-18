import type { APIRequestContext, Page } from "@playwright/test"
import { expect } from "./stack.ts"
import { gotoApp } from "./app.ts"
import type { SETUPS } from "./screen-walk.ts"

/**
 * The setups of `deno task screens --setup <name>`: each seeds what its route needs through the
 * signed-in `page` and the `/api/test/*` dev routes, and returns the route to open. To add one,
 * add its name and role to {@link SETUPS} and a function here.
 */
export const SETUP_FUNCTIONS: Record<
  keyof typeof SETUPS,
  (page: Page, request: APIRequestContext, base: string) => Promise<string>
> = {
  /** A chat whose one turn failed after its run began: the error and Retry show. */
  "chat-failed": async (page, request, base) => {
    const input = page.locator("[data-e2e=chat-input]")
    await gotoApp(page, `${base}/chat`, input)
    await input.fill(`Why did the run fail?`)
    await input.press(`Control+Enter`)
    await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/)
    const chatId = page.url().split(`/`).pop()!
    const turnId = await page.evaluate(async (id) => {
      const response = await fetch(`/api/engine/chats/${id}`)
      const chat = await response.json() as { turns: { id: string }[] }
      return chat.turns[0].id
    }, chatId)
    const answered = await request.post(`${base}/api/test/engine-chat/answer`, {
      data: { turnId, costMicros: 0, failed: { error: `Out of turns`, launched: true } },
    })
    expect(answered.ok(), await answered.text()).toBe(true)
    return `/chat/${chatId}`
  },
}
