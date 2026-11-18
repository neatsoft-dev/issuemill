/**
 * The old engine's load hold (`loadStop` and `finishCapped` in `src/agent-run.ts`, its limits in
 * `src/limits.ts`): a pass is held while the user's processes wait for the CPU or CI has a backlog.
 * A held pass lets only finishing runs through, up to a cap. An unreadable signal never holds.
 *
 * @module
 */
import { type } from "arktype"

/** The `engine_meta` key of the CPU pressure limit in percent, 0 for off. */
export const PRESSURE_KEY = `cpu_pressure_percent`
/** The `engine_meta` key of the CI backlog limit, 0 for off. */
export const CI_KEY = `ci_pending_limit`
/** The `engine_meta` key of the lower CPU pressure limit: above it, only the focus starts. */
export const PRESSURE_OTHER_KEY = `cpu_pressure_other_percent`
/** The `engine_meta` key of the lower CI backlog limit: above it, only the focus starts. */
export const CI_OTHER_KEY = `ci_pending_other_limit`
/** The `engine_meta` key of how many finishing runs may be active in a held pass. */
export const FINISH_CAP_KEY = `load_finish_cap`

/** The CPU pressure limit without a valid setting. */
export const DEFAULT_PRESSURE_PERCENT = 40
/** The CI backlog limit without a valid setting: the agents' CI slots. */
export const DEFAULT_CI_PENDING = 4
/** The finishing-run cap without a valid setting. */
export const DEFAULT_FINISH_CAP = 2

/** The CPU pressure of the user's own processes, where the lead's runs live (cgroup v2). */
export const PRESSURE_FILE = `/sys/fs/cgroup/user.slice/cpu.pressure`
/** Woodpecker's queue, whose `stats.pending_count` is the CI backlog. */
export const CI_QUEUE_URL = `https://ci.antonshubin.com/api/queue/info`
/** The account tokens file, under the home folder. */
export const ACCOUNTS_FILE = `sync/code/homelab/.env.accounts`
/** How long Woodpecker may take: the call runs inside the tick's transaction. */
export const CI_TIMEOUT_MS = 5_000

/** The limits the old engine's Limits page sets. */
export interface LoadLimits {
  /** CPU pressure in percent, 0 for off. */
  pressure: number
  /** Pending CI workflows, 0 for off. */
  ci: number
  /** The CPU pressure in percent above which only the focus starts, 0 for off. */
  pressureOther: number
  /** The pending CI workflows above which only the focus starts, 0 for off. */
  ciOther: number
  /** Finishing runs active at once in a held pass, 0 for none through. */
  finishCap: number
}

/** The load signals now, each `null` when it cannot be read. */
export interface LoadSignals {
  /** The user slice's `some avg60` CPU pressure in percent. */
  pressure: () => Promise<number | null>
  /** The CI workflows waiting for an agent. */
  ciPending: () => Promise<number | null>
}

/** The signal that holds a pass, over its limit. */
export interface LoadHold {
  signal: `cpu-pressure` | `ci-pending`
  value: number
  limit: number
  why: string
}

/** One held pass: its hold, the cap and the finishing runs it counts. */
export interface HeldPass {
  hold: LoadHold
  cap: number
  /** The old engine's finishing runs running now. */
  finishing: number
  /** The finishing runs this pass would start: `continue <run id>` or the issue. */
  letThrough: string[]
}

/** The number `value` sets when `valid` accepts its text, else `fallback`. */
const limitOf = (value: string | undefined, valid: RegExp, fallback: number) =>
  value !== undefined && valid.test(value) ? Number(value) : fallback

/** A CPU pressure limit as the old Limits page stores it: a whole number from 0 to 100. */
const PRESSURE_TEXT = /^(0|[1-9][0-9]?|100)$/
/** A CI backlog limit as the old Limits page stores it: a whole number from 0 to 99. */
const CI_TEXT = /^(0|[1-9][0-9]?)$/

/** The CPU pressure limit `value` sets: a whole number from 0 to 100, else the default. */
export const pressureLimitOf = (value: string | undefined): number =>
  limitOf(value, PRESSURE_TEXT, DEFAULT_PRESSURE_PERCENT)

/** The CI backlog limit `value` sets: a whole number from 0 to 99, else the default. */
export const ciLimitOf = (value: string | undefined): number =>
  limitOf(value, CI_TEXT, DEFAULT_CI_PENDING)

/**
 * The lower limit of an `upper` limit without a valid setting: half of it, rounded up, since
 * rounding down would turn an upper limit of 1 into off. An upper limit of 0 gives 0.
 */
const halfLimit = (upper: number) => Math.ceil(upper / 2)

/** The lower CPU pressure limit `value` sets, else half of the effective `upper` limit. */
export const pressureOtherLimitOf = (value: string | undefined, upper: number): number =>
  limitOf(value, PRESSURE_TEXT, halfLimit(upper))

/** The lower CI backlog limit `value` sets, else half of the effective `upper` limit. */
export const ciOtherLimitOf = (value: string | undefined, upper: number): number =>
  limitOf(value, CI_TEXT, halfLimit(upper))

/** The finishing-run cap `value` sets: a whole number from 0, else the default. */
export const finishCapOf = (value: string | undefined): number =>
  limitOf(value, /^(0|[1-9]\d*)$/, DEFAULT_FINISH_CAP)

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
})

/** What {@link machineSignals} reads through. */
export interface SignalHost {
  /** The text of {@link PRESSURE_FILE}, `null` when it cannot be read. */
  readPressure: () => Promise<string | null>
  /** A file's text, `null` when it does not exist. */
  readText: (path: string) => Promise<string | null>
  fetch: typeof fetch
  /** The home folder, or `undefined` when the environment names none. */
  home: string | undefined
}

/**
 * Woodpecker's backlog, or `null` on a missing token, a network error, a timeout, a non-2xx or a
 * malformed answer. The token goes nowhere but the `Authorization` header.
 */
async function ciPending(host: SignalHost): Promise<number | null> {
  if (!host.home) return null
  try {
    const token = ciTokenOf(await host.readText(`${host.home}/${ACCOUNTS_FILE}`))
    if (!token) return null
    const response = await host.fetch(CI_QUEUE_URL, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(CI_TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const info = QueueInfo(await response.json())
    return info instanceof type.errors ? null : info.stats.pending_count
  } catch {
    return null
  }
}

/** This machine's signals, read through `host` each time they are asked for. */
export const machineSignals = (host: SignalHost): LoadSignals => ({
  pressure: () => host.readPressure().then(pressureOf, () => null),
  ciPending: () => ciPending(host),
})

/**
 * `signals` for one pass: each is read at most once, however many limits are compared with it, as
 * the old engine's tick reads them.
 */
export function readOnce(signals: LoadSignals): LoadSignals {
  let pressure: Promise<number | null> | undefined
  let ciPending: Promise<number | null> | undefined
  return {
    pressure: () => pressure ??= signals.pressure(),
    ciPending: () => ciPending ??= signals.ciPending(),
  }
}

/**
 * The signal over its limit, or `null`. Pressure is read first and only when its limit is on;
 * Woodpecker is asked only when its limit is on and the pressure did not hold. A value equal to
 * its limit does not hold.
 */
async function overLimits(
  signals: LoadSignals,
  pressureMax: number,
  ciMax: number,
): Promise<LoadHold | null> {
  const pressure = pressureMax === 0 ? null : await signals.pressure()
  if (pressure !== null && pressure > pressureMax) {
    return {
      signal: `cpu-pressure`,
      value: pressure,
      limit: pressureMax,
      why: `user CPU pressure ${pressure}% over ${pressureMax}%`,
    }
  }
  const pending = ciMax === 0 ? null : await signals.ciPending()
  if (pending !== null && pending > ciMax) {
    return {
      signal: `ci-pending`,
      value: pending,
      limit: ciMax,
      why: `CI backlog ${pending} pending over ${ciMax}`,
    }
  }
  return null
}

/** The signal over its upper limit, which holds the pass, or `null`: see {@link overLimits}. */
export const heldBy = (limits: LoadLimits, signals: LoadSignals): Promise<LoadHold | null> =>
  overLimits(signals, limits.pressure, limits.ci)

/**
 * Why work outside the focus waits this pass, or `null`: a signal over its lower limit, read as
 * {@link heldBy} reads the upper ones (the old `headroomHold`).
 */
export async function headroomHold(
  limits: LoadLimits,
  signals: LoadSignals,
): Promise<string | null> {
  return (await overLimits(signals, limits.pressureOther, limits.ciOther))?.why ?? null
}

/**
 * Why a held pass lets no more finishing runs through, or `null` while it may. The runs this pass
 * would already start count, because the old engine marks each start at once.
 */
export function finishCapped(held: HeldPass): string | null {
  const active = held.finishing + held.letThrough.length
  if (active < held.cap) return null
  return `held: ${held.hold.why}; ${active} finishing run(s) active, the cap while held is ${held.cap}`
}

/** The `stopped` row that ends a held pass. */
export function heldStop(held: HeldPass): string {
  const through = held.letThrough.length
  return through
    ? `${held.hold.why}; new work held, ${through} finishing run(s) let through`
    : held.hold.why
}
