import { SlackClient } from "@spy4x/integrations/slack"
import { deadline, pooledMap } from "@std/async"
import { cutBytes } from "./fit.ts"
import type { SecretScan } from "./scan.ts"

type SlackFailure = `Slack lookup failed` | `Slack push failed`

/** Only the host knows about installed workspaces and where to record a failure. */
export interface SlackPushes {
  destinations(
    message: string,
    askId?: string,
  ): Promise<
    readonly {
      channel: string
      token: string
      message: string
      labels?: string[]
      original?: string[]
    }[]
  >
  recordFailure(reason: SlackFailure): Promise<void>
}

/** Mirror already scanned text. Never pass a token, Slack reply or exception to the recorder. */
export async function postSlack(
  slack: SlackPushes,
  send: typeof fetch,
  message: string,
  scan: SecretScan,
  askId?: string,
) {
  async function failed(reason: SlackFailure) {
    try {
      await deadline(slack.recordFailure(reason), 1_000)
    } catch {
      // A broken recorder must not prevent the next delivery.
    }
  }

  let destinations
  try {
    destinations = await deadline(slack.destinations(message, askId), 3_000)
  } catch {
    return await failed(`Slack lookup failed`)
  }
  // Scan both the source and the dashboard variants once, even across multiple installs.
  const choices = new Set(
    destinations.flatMap(({ original = [], labels = [] }) => [...original, ...labels]),
  )
  let clean = false
  if (askId && choices.size) {
    try {
      clean = await scan([...choices].join(`\n`))
    } catch {
      // The question passed its own scan. Keep the dashboard fallback.
    }
  }
  await Array.fromAsync(pooledMap(4, destinations, async ({ channel, token, labels, message }) => {
    try {
      // Even if every character expands to &amp;, stay within Slack's 40,000 characters.
      const text = cutBytes(message, 8_000).replaceAll(`&`, `&amp;`).replaceAll(`<`, `&lt;`)
        .replaceAll(`>`, `&gt;`)
      const client = new SlackClient({ token }, {
        fetch: send,
        requestTimeoutMs: 5_000,
        // Do not hold a notice transaction open for Slack's rate limit window.
        sleep: () => Promise.reject(new Error(`Rate limited`)),
      })
      const result = await client.chatPostMessage({
        channel,
        text,
        blocks: clean && askId && labels?.length ? answerBlocks(message, askId, labels) : undefined,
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

/** Slack can truncate button text around 30 characters. Keep similar choices distinct. */
function answerBlocks(message: string, id: string, labels: string[]) {
  const plain = (text: string) => ({ type: `plain_text`, text, emoji: false })
  const numbered = labels.some((label) => label.length >= 30 || label.includes(`\n`)) ||
    new Set(labels.map((label) => label.trim().toLowerCase().slice(0, 16))).size < labels.length
  const sections = [{ type: `section`, text: plain(message) }]
  if (numbered) {
    const list = labels.map((label, index) => `${index + 1}. ${label}`).join(`\n`)
    sections.push({ type: `section`, text: plain(list) })
  }
  const elements = labels.map((value, index) => ({
    type: `button`,
    action_id: `answer:${id}:${index}`,
    value,
    text: plain(numbered ? `Answer ${index + 1}` : value),
  }))
  return [...sections, { type: `actions`, elements }]
}
