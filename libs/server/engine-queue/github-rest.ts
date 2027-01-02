/**
 * What GitHub last said of one of the account's hourly allowances: REST's (`core`) or GraphQL's.
 * `githubHttp` and `ghCli` tell it, and `ghCli` asks it before each call (docs/queue-dispatch.md,
 * "When GitHub's requests run out").
 *
 * @module
 */
import { type } from "arktype"
import type { Exec } from "./github.ts"
import type { PushMarks } from "./trouble-pushes.ts"

/** Fewer requests or points left than this is low: the gate sweep and the import leave them. */
export const REST_LOW = 1000
const DAY_MS = 86_400_000
/** The first pause after a refusal that gives no reset; each further one doubles it. */
const PAUSE_MS = 60_000
export const PAUSE_MAX_MS = 300_000

/** A low allowance, until GitHub gives it back at `reset`, in milliseconds. */
export interface RestShortage {
  reset: number
  usedUp: boolean
  /** No headers gave the reset: `reset` is only the end of a pause, never a time to announce. */
  guessed?: boolean
  /** Guessed, and still refused {@link PAUSE_MAX_MS} after the first refusal. */
  lasting?: boolean
}

/** One of the account's allowances, as one process knows it. */
export interface RestAllowance {
  /** Takes the headers of one answer, whatever its status. */
  saw(headers: Headers): void
  /**
   * A call is being sent. Tell the answer whether GitHub refused it for the spent hour or it
   * succeeded. A refusal that no headers explained starts a pause, which doubles with each further
   * one until a success, to at most {@link PAUSE_MAX_MS}; calls sent together are refused as one.
   */
  sending(): (refused: boolean) => void
  /** When calls may go on; a past time or 0 when they may now. */
  retryAt(): number
  /** The shortage now, or `null` while at least {@link REST_LOW} are left. */
  shortage(): RestShortage | null
}

/** Whether `reset` can be a reset: no time in the past, no unit mixed up, no implausible wait. */
const plausibleReset = (reset: number): boolean => {
  const now = Date.now()
  return reset > now && reset <= now + DAY_MS
}

/** An allowance nothing is known of yet. */
export function restAllowance(resource: `core` | `graphql` = `core`): RestAllowance {
  let retryAt = 0
  let last = { remaining: Infinity, reset: 0 }
  let pause = 0
  let pauses = 0
  /** When the first refusal of the current row of guessed pauses came. */
  let since = 0
  /** The latest reset an answer with nothing left gave. */
  let known = 0
  return {
    saw(headers) {
      const count = (name: string) => {
        const value = headers.get(`x-ratelimit-${name}`) ?? ``
        return /^\d{1,15}$/.test(value) ? Number(value) : NaN
      }
      const remaining = count(`remaining`)
      const reset = count(`reset`) * 1000
      // Searches, GraphQL and the rest have allowances of their own.
      if ((headers.get(`x-ratelimit-resource`) ?? `core`) !== resource) return
      if (Number.isNaN(remaining) || !plausibleReset(reset)) return
      if (remaining === 0) {
        known = Math.max(known, reset)
        retryAt = Math.max(retryAt, reset)
      }
      // Answers to calls sent together arrive in any order.
      if (reset > last.reset || (reset === last.reset && remaining < last.remaining)) {
        last = { remaining, reset }
      }
    },
    sending() {
      const before = pauses
      return (refused) => {
        if (!refused) pause = 0
        else if (before === pauses && Date.now() >= retryAt) {
          pauses++
          if (!pause) since = Date.now()
          pause = Math.min(pause * 2 || PAUSE_MS, PAUSE_MAX_MS)
          retryAt = Date.now() + pause
        }
      }
    },
    retryAt: () => retryAt,
    shortage() {
      const now = Date.now()
      if (now < known) return { reset: retryAt, usedUp: true }
      if (now < retryAt) {
        // `retryAt - pause` is when the latest refusal came.
        const lasting = retryAt - pause - since >= PAUSE_MAX_MS
        return { reset: retryAt, usedUp: true, guessed: true, lasting }
      }
      return now < last.reset && last.remaining < REST_LOW
        ? { reset: last.reset, usedUp: false }
        : null
    },
  }
}

/** What GitHub says once the hour's requests are used up; a secondary limit reads otherwise. */
export const PRIMARY_LIMIT = /API rate limit (?:already )?exceeded/i

/**
 * `execute` for REST calls, paused by `allowance`: before the reset a call gets the refusal GitHub
 * would answer and nothing is sent, so a skipped read is an unreadable one to every caller. `gh`
 * shows no headers, so a refusal through it starts the allowance's growing pause.
 */
export function pausedRest(execute: Exec, allowance: RestAllowance): Exec {
  return async (argv, options) => {
    if (Date.now() < allowance.retryAt()) {
      const until = new Date(allowance.retryAt()).toISOString()
      const stderr = `gh: API rate limit exceeded, no REST request before ${until} (HTTP 403)\n`
      return { success: false, code: 1, stdout: ``, stderr }
    }
    const answered = allowance.sending()
    const out = await execute(argv, options)
    if (out.success) answered(false)
    else if (!out.signal && PRIMARY_LIMIT.test(out.stderr)) answered(true)
    return out
  }
}

/** The `tick_push_marks` key of the current shortage, which `github-outage.ts` writes. */
export const GITHUB_REST_KEY = `github_rest`
const KeptShortage = type({
  reset: `number`,
  usedUp: `boolean`,
  pushed: `boolean`,
  "guessed?": `boolean`,
  "lasting?": `boolean`,
})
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
