/**
 * Where the engine's pushes go, and the handover guard (docs/engine-pushes.md, "Settings").
 *
 * The ntfy server and its token are the owner's, in the account tokens file; only its `NTFY_URL`,
 * `NTFY_TOKEN` and `NTFY_TOPIC` lines are read. The engine's own topic is `ENGINE_NTFY_TOPIC`. Until
 * the handover sets `ENGINE_PUSHES_LIVE=true`, a push to the owner's real topic (`NTFY_TOPIC`) is
 * refused, because the old engine still sends there and the owner would get every push twice.
 * Anything that keeps the guard from proving the topic is not the real one refuses too.
 *
 * @module
 */
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"

/** An ntfy topic name, as ntfy accepts it. */
const Topic = type(/^[-_A-Za-z0-9]{1,64}$/)

/** The engine's own settings, from its environment. */
const EngineSettings = type({
  "ENGINE_NTFY_TOPIC?": Topic,
  "ENGINE_PUSHES_LIVE?": `'true' | 'false'`,
})

/** The account tokens file's ntfy lines. The token is never part of an error. */
const AccountSettings = type({
  NTFY_URL: /^https?:\/\/[^\s]{1,500}$/,
  NTFY_TOPIC: Topic,
  "NTFY_TOKEN?": /^[\x21-\x7e]{1,500}$/,
})

/** Where a push may go: the ntfy server, its token, the topic, and whether it is live. */
export interface PushTarget {
  baseUrl: string
  token?: string
  topic: string
  /** Sent under `ENGINE_PUSHES_LIVE=true`; false while it is the test topic. */
  live: boolean
}

/** A target, or why no request may be made. */
export type TargetResult = { ok: true; target: PushTarget } | { ok: false; reason: string }

const KEYS = [`NTFY_URL`, `NTFY_TOPIC`, `NTFY_TOKEN`] as const

/**
 * The `NTFY_*` values of an env-style file: `KEY=value` lines, the value trimmed and unquoted.
 * Every other line is dropped unread.
 */
export function accountValues(text: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const line of text.split(`\n`)) {
    const match = /^\s*(?:export\s+)?(NTFY_[A-Z]+)\s*=(.*)$/.exec(line)
    if (!match || !(KEYS as readonly string[]).includes(match[1])) continue
    const value = match[2].trim().replace(/^(["'])(.*)\1$/, `$2`)
    if (value !== ``) values[match[1]] = value
  }
  return values
}

/**
 * Where a push goes, or why none may go. `accounts` is the account tokens file's text, or `null`
 * when it could not be read: then the real topic is unknown, so nothing is sent.
 */
export function pushTarget(env: EnvReader, accounts: string | null): TargetResult {
  const engine = EngineSettings({
    ...pick(env, `ENGINE_NTFY_TOPIC`),
    ...pick(env, `ENGINE_PUSHES_LIVE`),
  })
  if (engine instanceof type.errors) return refuse(`${keysOf(engine)} is invalid`)
  const topic = engine.ENGINE_NTFY_TOPIC
  if (!topic) return refuse(`ENGINE_NTFY_TOPIC is not set`)
  if (accounts === null) {
    return refuse(`the account tokens file cannot be read, so the real topic is unknown`)
  }
  const account = AccountSettings(accountValues(accounts))
  if (account instanceof type.errors) {
    return refuse(`the account tokens file lacks a valid ${keysOf(account)}`)
  }
  const live = pushesLive(env)
  // Compared without case, so a topic that differs only in case is refused too.
  if (!live && topic.toLowerCase() === account.NTFY_TOPIC.toLowerCase()) {
    return refuse(
      `ENGINE_NTFY_TOPIC is the owner's real topic, and pushes are not live before the handover`,
    )
  }
  return {
    ok: true,
    target: {
      baseUrl: account.NTFY_URL,
      ...(account.NTFY_TOKEN ? { token: account.NTFY_TOKEN } : {}),
      topic,
      live,
    },
  }
}

/**
 * Whether the handover made pushes live (`ENGINE_PUSHES_LIVE=true`). Anything else, unset or
 * invalid, is the shadow mode before the handover.
 */
export function pushesLive(env: EnvReader): boolean {
  return env.get(`ENGINE_PUSHES_LIVE`)?.trim() === `true`
}

const refuse = (reason: string): TargetResult => ({ ok: false, reason })

/** The names of the settings that failed, never their values: a token or topic stays out of logs. */
function keysOf(errors: type.errors): string {
  return [...new Set(errors.map((error) => error.propString))].join(` and `)
}

/** `{ name: value }` when `env` holds a non-empty `name`, else nothing. */
function pick(env: EnvReader, name: string): Record<string, string> {
  const value = env.get(name)?.trim()
  return value ? { [name]: value } : {}
}
