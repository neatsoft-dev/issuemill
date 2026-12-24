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
  /** Now with a group that stands still: a long group name and a long cause. */
  "now-standstill": async (page, request, base) => {
    const selected = await page.request.get(`${base}/api/groups/selected`)
    const { groupId } = await selected.json() as { groupId: string }
    const renamed = await page.request.patch(`${base}/api/groups/${groupId}`, {
      headers: { origin: base, "sec-fetch-site": `same-origin` },
      data: { name: `NeatSoft client projects, maintenance and support for 2026` },
    })
    expect(renamed.ok(), await renamed.text()).toBe(true)
    // A run of `seed`, so Now has a project to show.
    const run = await request.post(`${base}/api/test/engine-run`, {
      data: { name: `walk-${groupId.slice(-8)}` },
    })
    expect(run.ok(), await run.text()).toBe(true)
    const opened = await request.post(`${base}/api/test/engine-standstill`, {
      data: {
        group: groupId,
        hoursAgo: 69,
        cause: `waits for spy4x/issuemill#2043, spy4x/issuemill#2047 and spy4x/issuemill#2054 to ` +
          `merge, and its files overlap apps/spa/src/state/now-scope.ts of a run still going`,
      },
    })
    expect(opened.ok(), await opened.text()).toBe(true)
    return `/`
  },
}
