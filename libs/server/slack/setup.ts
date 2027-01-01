/**
 * The Slack app's settings (docs/slack.md), read from the environment once at start. Without any
 * of the four variables the app is off. Signed-in status still answers 200 with `enabled: false`
 * and no installs. The other signed-in routes answer 404 and nothing calls Slack.
 *
 * @module
 */

import type { EnvReader } from "@spy4x/server/config"
import { CryptoService, isHexKey } from "@spy4x/server/crypto"

/** What the app asks a workspace for: posting, and reading the channel list to pick one. */
export const SLACK_SCOPES: readonly string[] = [`chat:write`, `channels:read`]

const NAMES = [
  `SLACK_CLIENT_ID`,
  `SLACK_CLIENT_SECRET`,
  `SLACK_SIGNING_SECRET`,
  `SLACK_TOKEN_KEY`,
] as const

/** What the app runs with. Every field but `clientId` is a secret: none is ever logged. */
export interface SlackSetup {
  clientId: string
  clientSecret: string
  /** Checks that a call to the events route comes from Slack. */
  signingSecret: string
  /** Seals the bot tokens at rest, from `SLACK_TOKEN_KEY`. */
  cipher: CryptoService
}

/**
 * The setup, or `null` when all four variables are unset or blank. `webAppUrl` is the web app's
 * address, which Slack sends the browser back to.
 *
 * @throws Error naming the variable when some are set but this one is not, when
 *   `SLACK_TOKEN_KEY` is not 64 hex characters, or when `webAppUrl` is not https: an app that
 *   cannot run stops the process at start.
 */
export function readSlackSetup(env: EnvReader, webAppUrl: string): SlackSetup | null {
  const [clientId, clientSecret, signingSecret, tokenKey] = NAMES.map((name) =>
    env.get(name)?.trim() ?? ``
  )
  const values = [clientId, clientSecret, signingSecret, tokenKey]
  if (values.every((value) => value === ``)) return null
  const missing = NAMES.find((_, index) => values[index] === ``)
  if (missing) throw new Error(`${missing} must be set with the other SLACK_* variables`)
  if (!isHexKey(tokenKey)) {
    throw new Error(`SLACK_TOKEN_KEY must be 64 hex characters (openssl rand -hex 32)`)
  }
  if (!webAppUrl.startsWith(`https://`)) {
    throw new Error(
      `Slack needs an https web app address, and ENV=dev makes it http: set ENV=prod, or leave the SLACK_* variables empty`,
    )
  }
  return { clientId, clientSecret, signingSecret, cipher: CryptoService.fromHexKey(tokenKey) }
}

/** The line the API logs at start when the app is off; `null` when it is on. */
export function slackOffNote(setup: SlackSetup | null): string | null {
  return setup ? null : `Slack app is off: SLACK_CLIENT_ID and the rest are not set (docs/slack.md)`
}
