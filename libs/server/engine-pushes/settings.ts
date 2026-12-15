/**
 * Where the engine's pushes go, and the guard (docs/engine-pushes.md, "Settings").
 *
 * The engine's own topic is `ENGINE_NTFY_TOPIC`. The server and its token are `ENGINE_NTFY_URL` and
 * `ENGINE_NTFY_TOKEN` when the URL is set; otherwise they are the owner's, in the account tokens
 * file, where only its `NTFY_URL`, `NTFY_TOKEN` and `NTFY_TOPIC` lines are read. Unless
 * `ENGINE_PUSHES_LIVE=true`, which only the live instance sets, a push to the owner's real topic
 * (`NTFY_TOPIC`) is refused, so a development or test instance never reaches him. Without
 * `ENGINE_NTFY_URL`, anything that keeps the guard from proving the topic is not the real one
 * refuses too; with it, a missing or invalid account tokens file means there is no real topic to
 * guard, as on a fresh install.
 *
 * @module
 */
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"

/** An ntfy topic name, as ntfy accepts it. */
const Topic = type(/^[-_A-Za-z0-9]{1,64}$/)
/** An ntfy server's URL. */
const Url = type(/^https?:\/\/[^\s]{1,500}$/)
/** An ntfy token: printable ASCII. It is never part of an error. */
const Token = type(/^[\x21-\x7e]{1,500}$/)

/** The engine's own settings, from its environment. */
const EngineSettings = type({
  "ENGINE_NTFY_URL?": Url,
  "ENGINE_NTFY_TOKEN?": Token,
  "ENGINE_NTFY_TOPIC?": Topic,
  "ENGINE_PUSHES_LIVE?": `'true' | 'false'`,
})

/** The account tokens file's ntfy lines. */
const AccountSettings = type({ NTFY_URL: Url, NTFY_TOPIC: Topic, "NTFY_TOKEN?": Token })

/** The account tokens file's real topic, all the guard needs when `ENGINE_NTFY_URL` is set. */
const AccountTopic = type({ NTFY_TOPIC: Topic })

/** Where a push may go: the ntfy server, its token, the topic, and whether it is live. */
export interface PushTarget {
  baseUrl: string
  token?: string
  topic: string
  /** Sent under `ENGINE_PUSHES_LIVE=true`. */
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
 * when it could not be read: without `ENGINE_NTFY_URL` the real topic is then unknown, so nothing
 * is sent; with it, the push goes to that server.
 */
export function pushTarget(env: EnvReader, accounts: string | null): TargetResult {
  const engine = EngineSettings({
    ...pick(env, `ENGINE_NTFY_URL`),
    ...pick(env, `ENGINE_NTFY_TOKEN`),
    ...pick(env, `ENGINE_NTFY_TOPIC`),
    ...pick(env, `ENGINE_PUSHES_LIVE`),
  })
  if (engine instanceof type.errors) return refuse(`${keysOf(engine)} is invalid`)
  const topic = engine.ENGINE_NTFY_TOPIC
  if (!topic) return refuse(`ENGINE_NTFY_TOPIC is not set`)
  const live = pushesLive(env)
  if (engine.ENGINE_NTFY_URL) {
    const account = accounts === null ? null : AccountTopic(accountValues(accounts))
    if (account && !(account instanceof type.errors) && !live && same(topic, account.NTFY_TOPIC)) {
      return refuse(REAL_TOPIC)
    }
    return target(engine.ENGINE_NTFY_URL, engine.ENGINE_NTFY_TOKEN, topic, live)
  }
  if (accounts === null) {
    return refuse(`the account tokens file cannot be read, so the real topic is unknown`)
  }
  const account = AccountSettings(accountValues(accounts))
  if (account instanceof type.errors) {
    return refuse(`the account tokens file lacks a valid ${keysOf(account)}`)
  }
  if (!live && same(topic, account.NTFY_TOPIC)) return refuse(REAL_TOPIC)
  return target(account.NTFY_URL, account.NTFY_TOKEN, topic, live)
}

/**
 * The host of the ntfy server {@link pushTarget} sends to, with its port when it names one, for
 * the dispatcher's network permission: `ENGINE_NTFY_URL`, or when it is unset, the `NTFY_URL` of
 * `accounts`, the account tokens file's text (`null` when it could not be read). `null` when that
 * URL is missing, invalid, or its host holds anything but letters, digits, dots and dashes, so it
 * cannot widen the permission past one host.
 */
export function ntfyHost(env: EnvReader, accounts: string | null): string | null {
  const own = env.get(`ENGINE_NTFY_URL`)?.trim()
  const url = Url((own || (accounts === null ? `` : accountValues(accounts).NTFY_URL)) ?? ``)
  if (url instanceof type.errors) return null
  try {
    const host = new URL(url).host
    return /^[a-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : null
  } catch {
    return null
  }
}

/**
 * Whether pushes are live (`ENGINE_PUSHES_LIVE=true`). Anything else, unset or invalid, is not
 * live.
 */
export function pushesLive(env: EnvReader): boolean {
  return env.get(`ENGINE_PUSHES_LIVE`)?.trim() === `true`
}

const REAL_TOPIC = `ENGINE_NTFY_TOPIC is the owner's real topic, and ENGINE_PUSHES_LIVE is not true`

const refuse = (reason: string): TargetResult => ({ ok: false, reason })

/** Compared without case, so a topic that differs only in case counts as the real one too. */
const same = (topic: string, real: string) => topic.toLowerCase() === real.toLowerCase()

const target = (baseUrl: string, token: string | undefined, topic: string, live: boolean) => ({
  ok: true as const,
  target: { baseUrl, ...(token ? { token } : {}), topic, live },
})

/** The names of the settings that failed, never their values: a token or topic stays out of logs. */
function keysOf(errors: type.errors): string {
  return [...new Set(errors.map((error) => error.propString))].join(` and `)
}

/** `{ name: value }` when `env` holds a non-empty `name`, else nothing. */
function pick(env: EnvReader, name: string): Record<string, string> {
  const value = env.get(name)?.trim()
  return value ? { [name]: value } : {}
}
