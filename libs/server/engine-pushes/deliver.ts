/**
 * One guarded, scanned push. Only ntfy determines the outcome recorded by `send.ts`.
 *
 * @module
 */
import {
  NotificationSeverity,
  NtfyClient,
  NtfyPriority,
  type NtfyResult,
} from "@spy4x/integrations/ntfy"
import type { EnvReader } from "@spy4x/platform/server/process"
import { cutBytes } from "./fit.ts"
import { HELD_BACK, NTFY_MAX_BYTES, type Push, PushKind } from "./push.ts"
import type { SecretScan } from "./scan.ts"
import { pushTarget } from "./settings.ts"
import { postSlack, type SlackPushes } from "./slack.ts"

/** How long one push may take, retries included. */
export const SEND_BUDGET_MS = 20_000

/** What sending needs from the machine. */
export interface DeliverDeps {
  env: EnvReader
  /** The account tokens file's text; throws when it cannot be read. */
  readAccounts(): Promise<string>
  scan: SecretScan
  fetch: typeof fetch
  slack?: SlackPushes
  /** Only pushAsk supplies this, outside the agent's push payload. */
  askId?: string
  /** Waits between retries; the client's real sleep when absent. */
  sleep?: (ms: number) => Promise<void>
}

/** What one delivery did: whether ntfy took it, the title sent and the topic's kind. */
export type Delivery =
  | { sent: true; title: string; live: boolean; heldBack: boolean }
  | { sent: false; reason: string }

/**
 * Sends `push` to the engine's topic: the guard first (no request without a safe target), then the
 * scan, whose finding or failure replaces the text with {@link HELD_BACK}, then one push with
 * retries. The body is cut to {@link NTFY_MAX_BYTES}.
 */
export async function deliver(deps: DeliverDeps, push: Push): Promise<Delivery> {
  const accounts = await deps.readAccounts().catch(() => null)
  const target = pushTarget(deps.env, accounts)
  if (!target.ok) return { sent: false, reason: target.reason }
  const { title, body } = push
  let clean = false
  try {
    clean = await deps.scan(`${title}\n${body}`)
  } catch {
    // Even a scanner that throws before returning a promise must fail closed.
  }
  const text = clean ? { title, body } : HELD_BACK
  const slack = target.target.live && push.kind !== PushKind.Test && deps.slack
    ? postSlack(
      deps.slack,
      deps.fetch,
      `${text.title}\n${text.body}`,
      deps.scan,
      clean && push.kind === PushKind.Ask ? deps.askId : undefined,
    )
    : undefined
  let result: NtfyResult
  try {
    const client = new NtfyClient(
      { baseUrl: target.target.baseUrl, topic: target.target.topic, token: target.target.token },
      {
        fetcher: deps.fetch,
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        gate: NotificationSeverity.Info,
        retry: { totalBudgetMs: SEND_BUDGET_MS },
      },
    )
    result = await client.push({
      title: text.title,
      message: cutBytes(text.body, NTFY_MAX_BYTES),
      severity: NotificationSeverity.Info,
      priority: push.kind === PushKind.Urgent ? NtfyPriority.Urgent : NtfyPriority.Default,
    })
  } catch (error) {
    return { sent: false, reason: `the push failed: ${(error as Error).message}` }
  } finally {
    await slack
  }
  if (!result.ok) {
    const status = result.status ? ` ${result.status}` : ``
    return { sent: false, reason: `the push failed: ${result.code}${status}` }
  }
  if (result.status !== `pushed`) return { sent: false, reason: `the push was skipped` }
  return { sent: true, title: text.title, live: target.target.live, heldBack: !clean }
}
