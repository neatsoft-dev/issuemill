import type { Page } from "@playwright/test"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"

/** What {@link stubSlack} holds; a test changes it to change the next answer. */
export interface SlackStub {
  installs: { id: string; teamName: string | null; channelId: string | null }[]
  /** How the next disconnects are answered. */
  disconnectStatus: number
}

/**
 * Answers the page's calls to `/api/slack*` in place of the API, which would call Slack itself:
 * with `connected`, one workspace with a long name and `count` channels to choose from.
 */
export async function stubSlack(page: Page, connected: boolean, count = 33): Promise<SlackStub> {
  const stub: SlackStub = {
    installs: connected
      ? [{ id: uuidV7(), teamName: `Neatsoft Studio & Partners International`, channelId: null }]
      : [],
    disconnectStatus: 200,
  }
  const names = [`general`, `random`, `issuemill-notifications-for-the-whole-engineering-team`]
  for (let index = 1; names.length < count; index++) names.push(`project-${index}`)
  const channels = names.map((name, index) => ({
    id: `C${String(index).padStart(4, `0`)}`,
    name,
    isMember: index === 0,
  }))
  await page.route(/\/api\/slack(\/|$)/, async (route) => {
    const request = route.request()
    const [id, list] = new URL(request.url()).pathname.split(`/`).slice(3)
    if (!id) return route.fulfill({ json: { enabled: true, installs: stub.installs } })
    if (list) return route.fulfill({ json: { channels, more: false } })
    if (request.method() === `PATCH`) {
      const { channelId } = request.postDataJSON() as { channelId: string }
      stub.installs = stub.installs.map((install) =>
        install.id === id ? { ...install, channelId } : install
      )
      return route.fulfill({ json: { channelId } })
    }
    if (stub.disconnectStatus !== 200) {
      return route.fulfill({
        status: stub.disconnectStatus,
        json: {
          error: { code: stub.disconnectStatus === 409 ? `conflict` : `internal`, message: `No` },
        },
      })
    }
    stub.installs = stub.installs.filter((install) => install.id !== id)
    return route.fulfill({ json: { disconnected: true } })
  })
  return stub
}
