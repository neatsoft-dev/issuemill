/**
 * The free read of a Codex account's plan limits: `account/rateLimits/read` of `codex app-server`,
 * which speaks one JSON message a line. It starts no thread and no turn, so it costs no allowance.
 * The child is injected; the host's is in `infra/scripts/engine-dispatch.ts`.
 *
 * @module
 */
import { type } from "arktype"
import { type LimitSnapshot, type PlanLimits, WEEKLY_MINUTES } from "@domain/engine"
import { SESSION_MINUTES, usageWindow } from "./codex.ts"
import { parse } from "./lines.ts"
import type { UsageReading } from "./usage.ts"

/** A running `codex app-server`. */
export interface AppServer {
  /** Writes one line to its stdin. */
  write(line: string): Promise<void>
  /** Its stdout. */
  output: ReadableStream<Uint8Array>
  /** Closes its stdin, ends it and waits until it is gone. */
  close(): Promise<void>
}

/** The limits of an account and the usage reading in them, or why there is none, in our words. */
export type RateLimitsRead =
  | { success: true; output: { limits: PlanLimits; reading: UsageReading } }
  | { success: false; error: string }

const Window = type({
  usedPercent: `number >= 0`,
  "windowDurationMins?": `number | null`,
  // Unix seconds, before the year 5100: a Date can hold it.
  "resetsAt?": `0 < number < 100000000000 | null`,
})

const Snapshot = type({
  "primary?": Window.or(`null`),
  "secondary?": Window.or(`null`),
  "spendControlReached?": `boolean | null`,
  "rateLimitReachedType?": `string | null`,
})

const Limits = type({
  "ordinaryUsageAllowed?": `boolean | null`,
  rateLimits: Snapshot,
  "rateLimitsByLimitId?": type({ "[string]": Snapshot }).or(`null`),
})

const Response = type({ id: `number`, "result?": `unknown`, "error?": `unknown` })

/** How much of the child's output is read. */
const OUTPUT_MAX_BYTES = 1024 * 1024
/** How long the whole exchange may take. */
const READ_TIMEOUT_MS = 15_000

/** A failure whose message is safe for a log. */
class Refused extends Error {}

const toSnapshot = (snapshot: typeof Snapshot.infer): LimitSnapshot => ({
  windows: [snapshot.primary, snapshot.secondary].flatMap((window) =>
    window
      ? [{
        ...usageWindow(window.usedPercent, window.resetsAt),
        durationMins: window.windowDurationMins ?? null,
      }]
      : []
  ),
  limitReached: typeof snapshot.rateLimitReachedType === `string`,
  spendControlReached: snapshot.spendControlReached === true,
})

/** The limits and the usage reading a `result` holds. */
function toLimits(result: unknown): { limits: PlanLimits; reading: UsageReading } {
  const read = Limits(result)
  if (read instanceof type.errors) {
    throw new Refused(`codex app-server gave limits of an unknown shape`)
  }
  const main = toSnapshot(read.rateLimits)
  const window = (minutes: number) => {
    const found = main.windows.find((window) => window.durationMins === minutes)
    return found ? { percent: found.percent, resetsAt: found.resetsAt } : null
  }
  return {
    limits: {
      ordinaryUsageAllowed: read.ordinaryUsageAllowed ?? null,
      main,
      others: Object.values(read.rateLimitsByLimitId ?? {}).map(toSnapshot),
    },
    reading: { session: window(SESSION_MINUTES), weekly: window(WEEKLY_MINUTES) },
  }
}

/** The lines of `reader`, the last with or without its newline, up to the output cap. */
async function* lines(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder()
  let rest = ``
  let bytes = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > OUTPUT_MAX_BYTES) throw new Refused(`codex app-server printed too much`)
    const parts = (rest + decoder.decode(value, { stream: true })).split(`\n`)
    rest = parts.pop() ?? ``
    yield* parts
  }
  yield rest + decoder.decode()
}

/**
 * Starts a child with `open`, asks it for the account's limits and ends it, however that goes.
 * Only the handshake and the read are sent. A provider's error text is never passed on. Rejects
 * when `open` or a write does.
 */
export async function readRateLimits(
  open: () => Promise<AppServer>,
  limitMs = READ_TIMEOUT_MS,
): Promise<RateLimitsRead> {
  const child = await open()
  const reader = child.output.getReader()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    reader.cancel().catch(() => {})
  }, limitMs)
  try {
    const output = lines(reader)
    const send = (message: object) => child.write(JSON.stringify(message))
    /** The result of request `id`; other lines are skipped. */
    const answer = async (id: number, request: string) => {
      for (let next = await output.next(); !next.done; next = await output.next()) {
        const message = Response(parse(next.value))
        if (message instanceof type.errors || message.id !== id) continue
        if (message.error !== undefined) {
          throw new Refused(`codex app-server refused the ${request} request`)
        }
        return message.result
      }
      throw new Refused(`codex app-server ended without an answer`)
    }
    await send({
      method: `initialize`,
      id: 1,
      params: { clientInfo: { name: `issuemill`, title: `Issuemill`, version: `1` } },
    })
    await answer(1, `initialize`)
    await send({ method: `initialized` })
    await send({ method: `account/rateLimits/read`, id: 2 })
    return { success: true, output: toLimits(await answer(2, `limits`)) }
  } catch (error) {
    if (timedOut) return { success: false, error: `codex app-server timed out` }
    if (error instanceof Refused) return { success: false, error: error.message }
    throw error
  } finally {
    clearTimeout(timer)
    reader.cancel().catch(() => {})
    await child.close()
  }
}
