/**
 * What GitHub last said of the account's hourly REST allowance. `githubHttp` and `ghCli` tell it,
 * and `ghCli` asks it before each REST call (docs/queue-dispatch.md, "When GitHub's requests run
 * out").
 *
 * @module
 */
import { abortable } from "@std/async"
import { type } from "arktype"
// `github.ts` imports from here too; neither side uses the other's values before a call.
import { type Exec, GH_TIMEOUT_MS } from "./github.ts"
import type { PushMarks } from "./trouble-pushes.ts"

/** Fewer requests left than this is low: the gate sweep and the import leave them to merges. */
export const REST_LOW = 1000
const DAY_MS = 86_400_000

/** A low allowance, until GitHub gives it back at `reset`, in milliseconds. */
export interface RestShortage {
  reset: number
  usedUp: boolean
}

/** One account's REST allowance, as one process knows it. */
export interface RestAllowance {
  /** Takes the headers of one REST answer, whatever its status. */
  saw(headers: Headers): void
  /** GitHub takes no REST request before `reset`, in milliseconds. */
  usedUp(reset: number): void
  /** When REST calls may go on; a past time or 0 when they may now. */
  retryAt(): number
  /** The shortage now, or `null` while at least {@link REST_LOW} requests are left. */
  shortage(): RestShortage | null
}

/** Whether `reset` can be a reset: no time in the past, no unit mixed up, no implausible wait. */
export const plausibleReset = (reset: number): boolean => {
  const now = Date.now()
  return reset > now && reset <= now + DAY_MS
}

/** An allowance nothing is known of yet. */
export function restAllowance(): RestAllowance {
  let retryAt = 0
  let last = { remaining: Infinity, reset: 0 }
  return {
    saw(headers) {
      const count = (name: string) => {
        const value = headers.get(`x-ratelimit-${name}`) ?? ``
        return /^\d{1,15}$/.test(value) ? Number(value) : NaN
      }
      const remaining = count(`remaining`)
      const reset = count(`reset`) * 1000
      // Searches and GraphQL have allowances of their own.
      if ((headers.get(`x-ratelimit-resource`) ?? `core`) !== `core`) return
      if (Number.isNaN(remaining) || !plausibleReset(reset)) return
      if (remaining === 0) retryAt = Math.max(retryAt, reset)
      // Answers to calls sent together arrive in any order.
      if (reset > last.reset || (reset === last.reset && remaining < last.remaining)) {
        last = { remaining, reset }
      }
    },
    usedUp(reset) {
      retryAt = Math.max(retryAt, reset)
    },
    retryAt: () => retryAt,
    shortage() {
      const now = Date.now()
      if (now < retryAt) return { reset: retryAt, usedUp: true }
      return now < last.reset && last.remaining < REST_LOW
        ? { reset: last.reset, usedUp: false }
        : null
    },
  }
}

/** What GitHub says once the hour's requests are used up; a secondary limit reads otherwise. */
export const PRIMARY_LIMIT = /API rate limit (?:already )?exceeded/i
const Quota = type({ resources: { core: { remaining: `0`, reset: `number.integer` } } })

/**
 * `execute` for REST calls, paused by `allowance`: before the reset a call gets the refusal GitHub
 * would answer and nothing is sent, so a skipped read is an unreadable one to every caller. `gh`
 * shows no headers, so a refusal the allowance does not know of is confirmed with
 * `gh api rate_limit`, once for concurrent ones. That call costs nothing and is never paused.
 */
export function pausedRest(execute: Exec, allowance: RestAllowance): Exec {
  let probe: Promise<void> | undefined
  const confirm = async () => {
    const signal = AbortSignal.timeout(GH_TIMEOUT_MS)
    const { success, stdout } = await execute([`gh`, `api`, `rate_limit`], { signal })
    const reset = Quota.assert(JSON.parse(stdout)).resources.core.reset * 1000
    if (success && plausibleReset(reset)) allowance.usedUp(reset)
  }
  return async (argv, options) => {
    if (argv[2] === `rate_limit`) return execute(argv, options)
    if (Date.now() < allowance.retryAt()) {
      const until = new Date(allowance.retryAt()).toISOString()
      const stderr = `gh: API rate limit exceeded, no REST request before ${until} (HTTP 403)\n`
      return { success: false, code: 1, stdout: ``, stderr }
    }
    const out = await execute(argv, options)
    if (out.success || out.signal || Date.now() < allowance.retryAt()) return out
    if (PRIMARY_LIMIT.test(out.stderr)) {
      probe ??= confirm().catch(() => {}).finally(() => {
        probe = undefined
      })
      // An interrupted caller leaves the probe running for the others.
      await abortable(probe, options.signal).catch(() => {})
    }
    return out
  }
}

/** The `tick_push_marks` key of the current shortage, which `github-outage.ts` writes. */
export const GITHUB_REST_KEY = `github_rest`
const KeptShortage = type({ reset: `number`, usedUp: `boolean`, pushed: `boolean` })
/** A shortage as its row keeps it; `pushed` once the owner was told. */
export type KeptShortage = typeof KeptShortage.infer

/** The shortage kept in `marks` that holds at `now`; `null` for none, an ended or unreadable one. */
export async function readGithubShortage(
  marks: Pick<PushMarks, `get`>,
  now: Date,
): Promise<KeptShortage | null> {
  const text = await marks.get(GITHUB_REST_KEY)
  let kept
  try {
    kept = KeptShortage(JSON.parse(text ?? `null`))
  } catch {
    return null
  }
  return kept instanceof type.errors || kept.reset <= now.getTime() ? null : kept
}
