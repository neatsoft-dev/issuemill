import { SlackClient } from "@spy4x/integrations/slack"
import { deadline, pooledMap } from "@std/async"
import { cutBytes } from "./fit.ts"

type SlackFailure = `Slack lookup failed` | `Slack push failed`

/** Only the host knows about installed workspaces and where to record a failure. */
export interface SlackPushes {
  destinations(): Promise<readonly { channel: string; token: string }[]>
  recordFailure(reason: SlackFailure): Promise<void>
}

/** Mirror already scanned text. Never pass a token, Slack reply or exception to the recorder. */
export async function postSlack(slack: SlackPushes, send: typeof fetch, message: string) {
  async function failed(reason: SlackFailure) {
    try {
      await deadline(slack.recordFailure(reason), 1_000)
    } catch {
      // A broken recorder must not prevent the next delivery.
    }
  }

  let destinations
  try {
    destinations = await deadline(slack.destinations(), 3_000)
  } catch {
    return await failed(`Slack lookup failed`)
  }
  // Even if every character expands to &amp;, stay within Slack's 40,000 characters.
  const text = cutBytes(message, 8_000).replaceAll(`&`, `&amp;`).replaceAll(`<`, `&lt;`)
    .replaceAll(`>`, `&gt;`)
  await Array.fromAsync(pooledMap(4, destinations, async ({ channel, token }) => {
    try {
      const client = new SlackClient({ token }, {
        fetch: send,
        requestTimeoutMs: 5_000,
        // Do not hold a notice transaction open for Slack's rate limit window.
        sleep: () => Promise.reject(new Error(`Rate limited`)),
      })
      const result = await client.chatPostMessage({
        channel,
        text,
        mrkdwn: false,
        parse: `none`,
        unfurl_links: false,
        unfurl_media: false,
      })
      if (result.ok) return
    } catch {
      // A malformed token or rate limit affects this workspace alone.
    }
    await failed(`Slack push failed`)
  }))
}
