/**
 * The load hold: while the host's processes wait for the CPU, a pass starts no new work. Repairs (a
 * red or conflicting pull request, a red main's fix issue) and runs that finish something go on,
 * since they are what lets the queue empty. An unreadable pressure never holds. The CI backlog holds
 * nothing: a pass only records it, and an installation without a Woodpecker
 * (`ENGINE_WOODPECKER_URL`) never reads it.
 *
 * @module
 */
import { readBoundedJson } from "@spy4x/net/bounded-body"
import { type } from "arktype"
import { install } from "@server/engine-settings/install.ts"
import { DEFAULT_PRESSURE_PERCENT, type LoadLimits } from "@domain/engine"

/** The `engine_meta` key of the CPU pressure limit in percent, 0 for off. */
export const PRESSURE_KEY = `cpu_pressure_percent`
export { DEFAULT_PRESSURE_PERCENT }

/** The whole host's CPU pressure: Docker's CI jobs run outside the user's slice and slow it too. */
export const PRESSURE_FILE = `/proc/pressure/cpu`
/** How long Woodpecker may take: the pass waits for the call. */
export const CI_TIMEOUT_MS = 5_000

/** The limits the old engine's Limits page sets; the domain owns the type. */
export type { LoadLimits }

/** The load signals now, each `null` when it cannot be read. */
export interface LoadSignals {
  /** The host's `some avg60` CPU pressure in percent. */
  pressure: () => Promise<number | null>
  /** The CI workflows waiting for an agent. */
  ciPending: () => Promise<number | null>
  /** The same read with its split by repository, when the source has one ({@link CiBacklog}). */
  ciBacklog?: () => Promise<CiBacklog | null>
}

/** The CPU pressure that holds a pass, over its limit. */
export interface LoadHold {
  signal: `cpu-pressure`
  value: number
  limit: number
  why: string
}

/** One held pass: its hold, and what it starts all the same. */
export interface HeldPass {
  hold: LoadHold
  /** The repairs and finishing runs this pass would start: `continue <run id>` or the issue. */
  letThrough: string[]
}

/** A CPU pressure limit as the old Limits page stores it: a whole number from 0 to 100. */
const PRESSURE_TEXT = /^(0|[1-9][0-9]?|100)$/

/** The CPU pressure limit `value` sets: a whole number from 0 to 100, else the default. */
export const pressureLimitOf = (value: string | undefined): number =>
  value !== undefined && PRESSURE_TEXT.test(value) ? Number(value) : DEFAULT_PRESSURE_PERCENT

/** The `some avg60` percent in the text of {@link PRESSURE_FILE}, or `null` without a valid one. */
export function pressureOf(text: string | null): number | null {
  const match = /^some .*\bavg60=(\d{1,3}(?:\.\d{1,2})?)(?:\s|$)/m.exec(text ?? ``)
  const value = match ? Number(match[1]) : NaN
  return value >= 0 && value <= 100 ? value : null
}

/** `WOODPECKER_CI_TOKEN` in the account tokens file's text, or `null` when it has none. */
export const ciTokenOf = (env: string | null): string | null =>
  /^WOODPECKER_CI_TOKEN=(.*)$/m.exec(env ?? ``)?.[1]?.trim() || null

const QueueInfo = type({
  stats: { pending_count: `number.integer >= 0`, running_count: `number.integer >= 0` },
  "pending?": `unknown[] | null`,
})

/** The longest Woodpecker answer read, in bytes; a longer one counts as a failed read. */
export const CI_ANSWER_MAX_BYTES = 4 * 1024 * 1024
/** A repository's full name as GitHub writes it. */
const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
/** A pending workflow in Woodpecker's queue: the repository it belongs to. */
const QueueTask = type({ labels: { repo: `string` } })

/** What {@link machineSignals} reads through. */
export interface SignalHost {
  /** The text of {@link PRESSURE_FILE}, `null` when it cannot be read. */
  readPressure: () => Promise<string | null>
  /** A file's text, `null` when it does not exist. */
  readText: (path: string) => Promise<string | null>
  fetch: typeof fetch
  /** The account tokens file (`ENGINE_ACCOUNTS_FILE`), or `undefined` when none is known. */
  accountsFile: string | undefined
}

/** Woodpecker's answer to `url` with `token`, or `null` on a non-2xx answer. */
async function woodpecker(host: SignalHost, token: string, url: string): Promise<unknown> {
  const response = await host.fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(CI_TIMEOUT_MS),
  })
  if (!response.ok) {
    await response.body?.cancel()
    return null
  }
  return await readBoundedJson(response, { maxBytes: CI_ANSWER_MAX_BYTES })
}

/** The CI backlog one Woodpecker read gives. */
export interface CiBacklog {
  /** The pending workflows. */
  pending: number
  /**
   * The same read split by repository (`owner/repo`); `null` when the queue answer has no pending
   * list, `{}` when it is empty. It can sum to less than `pending`: the list can be shorter than
   * Woodpecker's count, and a workflow that fails the queue's shape or a repository name check is
   * in the count only.
   */
  byRepo: Record<string, number> | null
}

/**
 * Woodpecker's live backlog: its pending workflows and their split by repository. `null` without a
 * Woodpecker (`ENGINE_WOODPECKER_URL`) or a token, and on a network error, a timeout, a non-2xx or a
 * malformed queue answer. The token goes nowhere but the `Authorization` header to that server.
 */
async function ciBacklog(host: SignalHost): Promise<CiBacklog | null> {
  const origin = install().woodpeckerUrl
  if (!origin || !host.accountsFile) return null
  try {
    const token = ciTokenOf(await host.readText(host.accountsFile))
    if (!token) return null
    const info = QueueInfo(await woodpecker(host, token, `${origin}/api/queue/info`))
    if (info instanceof type.errors) return null
    const byRepo: Record<string, number> = {}
    for (const entry of info.pending ?? []) {
      const task = QueueTask(entry)
      if (task instanceof type.errors || !REPO_NAME.test(task.labels.repo)) continue
      byRepo[task.labels.repo] = (byRepo[task.labels.repo] ?? 0) + 1
    }
    return { pending: info.stats.pending_count, byRepo: info.pending ? byRepo : null }
  } catch {
    return null
  }
}

/** This machine's signals, read through `host` each time they are asked for. */
export const machineSignals = (host: SignalHost): LoadSignals => ({
  pressure: () => host.readPressure().then(pressureOf, () => null),
  ciPending: () => ciBacklog(host).then((backlog) => backlog?.pending ?? null),
  ciBacklog: () => ciBacklog(host),
})

/** The signals of one pass, each read at most once. */
export interface PassSignals extends LoadSignals {
  ciBacklog: () => Promise<CiBacklog | null>
}

/**
 * `signals` for one pass: each is read at most once, however many steps ask for it. The count and
 * the split come from one backlog read, and a failed read is `null`.
 */
export function readOnce(signals: LoadSignals): PassSignals {
  let pressure: Promise<number | null> | undefined
  let backlog: Promise<CiBacklog | null> | undefined
  const read = async () => {
    if (signals.ciBacklog) return await signals.ciBacklog()
    const pending = await signals.ciPending()
    return pending === null ? null : { pending, byRepo: null }
  }
  const once = () => backlog ??= read().catch(() => null)
  return {
    pressure: () => pressure ??= signals.pressure(),
    ciPending: async () => (await once())?.pending ?? null,
    ciBacklog: once,
  }
}

/**
 * The hold of a CPU pressure over its limit, or `null`. The pressure is read only when the limit is
 * on; a value equal to it does not hold.
 */
export async function heldBy(
  limits: LoadLimits,
  signals: Pick<LoadSignals, `pressure`>,
): Promise<LoadHold | null> {
  const pressure = limits.pressure === 0 ? null : await signals.pressure()
  if (pressure === null || pressure <= limits.pressure) return null
  return {
    signal: `cpu-pressure`,
    value: pressure,
    limit: limits.pressure,
    why: `host CPU pressure ${pressure}% over ${limits.pressure}%`,
  }
}

/** The `stopped` row that ends a held pass. */
export function heldStop(held: HeldPass): string {
  const through = held.letThrough.length
  return through
    ? `${held.hold.why}; new work held, ${through} repair or finishing run(s) let through`
    : held.hold.why
}
