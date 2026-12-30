import { type Context, type Env, Hono, type MiddlewareHandler } from "hono"
import { type } from "arktype"
import {
  parseSlackEvent,
  parseSlackInteraction,
  SlackClient,
  type SlackClientOptions,
  slackInstallUrl,
  verifySlackRequest,
} from "@spy4x/integrations/slack"
import {
  BodyReadTimeoutError,
  PayloadTooLargeError,
  readBoundedBody,
} from "@spy4x/net/bounded-body"
import { randomBase64Url } from "@spy4x/platform/tokens"
import { isUuid } from "@spy4x/platform/universal/uuid"
import { CryptoError } from "@spy4x/server/crypto"
import { validate } from "@spy4x/validation"
import { SLACK_SCOPES, type SlackSetup } from "@server/slack/setup.ts"
import { AnswerBody } from "@domain/engine"
import {
  isGuest,
  OAUTH_PAGES,
  SLACK_REFUSED,
  slackChannelSchema,
  type SlackChannelsResponse,
  type SlackStatusResponse,
} from "@domain/identity"
import type { APIContext } from "../_types.ts"
import type { MutationGuards } from "../middlewares/mutation-guards.ts"
import { readApiJson } from "@api/services/json-body.ts"
import type { SignIn } from "@api/services/sign-in.ts"
import type { SlackInstalls } from "@api/services/slack.ts"
import { errorResponse, validationResponse, viewOnlyResponse } from "../services/error-response.ts"

/** The Slack app while it is on. `index.ts` passes the app's singletons. */
export interface SlackApp {
  setup: SlackSetup
  installs: SlackInstalls
  /** Keeps each install's `state` once, for ten minutes: `take` reads and deletes it atomically. */
  kv: {
    set(key: string, value: string, ttlSec: number): Promise<void>
    take(key: string): Promise<string | null>
  }
  /** The web app's origin; the API answers under it at `/api`. */
  webAppUrl: string
  /** Logs a failure by its code only: never a token, a secret or a code from Slack. */
  log(message: string): void
  /** Tests pass a fake `fetch` here. */
  clientOptions?: SlackClientOptions
}

/** What the person's Slack routes call. */
export interface SlackRouteDependencies {
  auth: Pick<SignIn["auth"], "isAuthenticated2FA">
  mutationGuards: MutationGuards
  /** The normal per-user budget the session routes spend too. */
  limit: MiddlewareHandler<APIContext>
  /** `null` while the app is off. */
  slack: SlackApp | null
}

/** The answer while the app is off. */
export const SLACK_OFF = "Slack is not set up here"

/** How long a person has to finish an install on Slack, in seconds. */
const STATE_TTL_SEC = 600
/** A state as `randomBase64Url` makes it; anything else is refused before the KV is asked. */
const STATE = /^[A-Za-z0-9_-]{1,128}$/
const slackPersonId = type(/^[UW][A-Z0-9]{1,31}$/)
/** The most the events route reads; Slack's events are a few KiB. */
const EVENT_MAX_BYTES = 1024 * 1024

/** Pages of `conversations.list` one read takes, of 200 channels each: `SLACK_CHANNELS_MAX`. */
const CHANNEL_PAGES = 10
/** Leave ten seconds of the browser's 30 seconds for the database and the round trip. */
const SLACK_DEADLINE_MS = 20_000
/** Slack's codes for a token that never works again; the person adds the app once more. */
const REFUSED_CODES = new Set([
  `invalid_auth`,
  `account_inactive`,
  `token_revoked`,
  `token_expired`,
  `not_authed`,
])

const stateKey = (state: string) => `slack:install:${state}`

/**
 * The person's Slack install, mounted at `/api/slack`. Only a signed-in session with its second
 * factor reaches it: an install posts as the person's workspace bot.
 *
 * - `GET /` lists the person's workspaces and their channels, never a token. While the app is off
 *   it answers 200 with `enabled: false`.
 * - `GET /:id/channels` reads the workspace's public channels from Slack. A token Slack refuses
 *   answers 409 with reason `SLACK_REFUSED`; any other failure 502, worth another try.
 * - `PATCH /:id` keeps the channel to post in. Its id's format is checked, not that it exists: it
 *   is only ever used with this workspace's own token.
 * - `GET /install` keeps a single-use `state` for the person and sends the browser to Slack. A
 *   guest account goes to "Keep your account" instead.
 * - `GET /oauth` is where Slack sends the browser back. It takes the `state` out of the KV, so a
 *   second callback with it finds none, trades the code for the bot token and stores the install.
 *   For a token it cannot store (the save failed, or an Enterprise organization install names no
 *   workspace) it asks Slack once to revoke it, unless the workspace's row holds that same token.
 *   Every outcome is a redirect to `/profile?slack=<installed|cancelled|failed>`, never JSON.
 * - `DELETE /:id` disconnects: revokes the token with Slack, then deletes the install whatever
 *   Slack answered. 404 for an install the person does not own, 409 if it changed meanwhile.
 *
 * Each but `GET /` answers 404 while the app is off, after the session guard (401 without a
 * session).
 */
export function createSlackRoute(dependencies: SlackRouteDependencies): Hono<APIContext> {
  const { auth, limit, slack } = dependencies
  const off = (c: Context<APIContext>) => errorResponse(c, `not_found`, { message: SLACK_OFF })
  const toProfile = (c: Context<APIContext>, outcome: `installed` | `cancelled` | `failed`) =>
    c.redirect(new URL(`/profile?slack=${outcome}`, slack!.webAppUrl).href, 302)
  /** The browser opens the callback as a page: a guard's refusal lands on the profile too. */
  const asPage =
    <E extends Env>(guard: MiddlewareHandler<E>): MiddlewareHandler<E> => async (c, next) => {
      const answer = await guard(c, next)
      // A guard that let the request through answers nothing, or the context `next` gave it.
      if (!(answer instanceof Response) || answer.status < 400 || !slack) return answer
      return c.redirect(new URL(`/profile?slack=failed`, slack.webAppUrl).href, 302)
    }
  const redirectUri = () => new URL(`/api/slack/oauth`, slack!.webAppUrl).href

  const notFound = (c: Context<APIContext>) =>
    errorResponse(c, `not_found`, { message: `Slack is not connected` })

  return new Hono<APIContext>()
    .get(`/`, auth.isAuthenticated2FA, limit, async (c) => {
      const installs = slack ? await slack.installs.list(c.get(`auth`)!.user.id) : []
      return c.json({ enabled: slack !== null, installs } satisfies SlackStatusResponse)
    })
    .get(`/:id/channels`, auth.isAuthenticated2FA, limit, async (c) => {
      if (!slack) return off(c)
      const id = c.req.param(`id`)
      if (!isUuid(id)) return notFound(c)
      const stored = await slack.installs.readToken(c.get(`auth`)!.user.id, id)
      if (!stored) return notFound(c)
      let token: string
      try {
        token = await stored.open()
      } catch (error) {
        if (!(error instanceof CryptoError)) throw error
        slack.log(`error: a Slack install's token did not open, code ${error.code}`)
        return refused(c)
      }
      const read = await readChannels(slack, token)
      if (read.ok) return c.json(read.result)
      slack.log(`error: Slack did not list a workspace's channels: ${read.code}`)
      if (REFUSED_CODES.has(read.code)) return refused(c)
      return errorResponse(c, `internal`, {
        message: `Slack did not list the channels`,
        status: 502,
      })
    })
    .patch(
      `/:id`,
      auth.isAuthenticated2FA,
      dependencies.mutationGuards.signedIn,
      limit,
      async (c) => {
        if (!slack) return off(c)
        const id = c.req.param(`id`)
        if (!isUuid(id)) return notFound(c)
        const body = validate(slackChannelSchema, await readApiJson(c))
        if (body.error) return validationResponse(c, body.error.details)
        const { channelId } = body.data
        const kept = await slack.installs.setChannel(c.get(`auth`)!.user.id, id, channelId)
        return kept ? c.json({ channelId }) : notFound(c)
      },
    )
    .get(`/install`, auth.isAuthenticated2FA, limit, async (c) => {
      if (!slack) return off(c)
      // `refuseViewWrites` lets every GET through, and this one and the callback store something.
      if (c.get(`auth`)!.viewAs) return viewOnlyResponse(c)
      // The same limit as linking Telegram (docs/guests.md); this is a page, so it is a redirect.
      if (isGuest(c.get(`auth`)!.user)) {
        return c.redirect(new URL(OAUTH_PAGES.keep, slack.webAppUrl).href, 302)
      }
      const state = randomBase64Url()
      await slack.kv.set(stateKey(state), String(c.get(`auth`)!.user.id), STATE_TTL_SEC)
      const { clientId } = slack.setup
      return c.redirect(
        slackInstallUrl({ clientId, scopes: SLACK_SCOPES, redirectUri: redirectUri(), state }),
        302,
      )
    })
    .get(`/oauth`, asPage(auth.isAuthenticated2FA), asPage(limit), async (c) => {
      if (!slack) return off(c)
      if (c.get(`auth`)!.viewAs) return toProfile(c, `failed`)
      if (c.req.query(`error`) === `access_denied`) return toProfile(c, `cancelled`)
      const code = c.req.query(`code`)
      const state = c.req.query(`state`)
      if (!code || !state || !STATE.test(state)) return toProfile(c, `failed`)
      const userId = c.get(`auth`)!.user.id
      if (await slack.kv.take(stateKey(state)) !== String(userId)) return toProfile(c, `failed`)
      const { clientId, clientSecret } = slack.setup
      const exchanged = await SlackClient.oauthV2Access({
        ...slack.clientOptions,
        clientId,
        clientSecret,
        code,
        redirectUri: redirectUri(),
      })
      if (!exchanged.ok) {
        slack.log(`error: Slack refused the install's code: ${exchanged.code}`)
        return toProfile(c, `failed`)
      }
      const { team, app_id, bot_user_id, scope, access_token, authed_user } = exchanged.result
      const person = authed_user?.id
      // An install on a whole Enterprise organization names no workspace to post in.
      if (!team) {
        slack.log(`error: a Slack install named no workspace (an Enterprise organization install)`)
        await revoke(slack, access_token)
        return toProfile(c, `failed`)
      }
      try {
        await slack.installs.save({
          userId,
          teamId: team.id,
          teamName: team.name ?? null,
          appId: app_id,
          botUserId: bot_user_id,
          installerSlackId: slackPersonId.allows(person) && person !== bot_user_id ? person : null,
          scopes: scope,
          token: access_token,
        })
      } catch (error) {
        // Never the message: a database error's can quote the row.
        const { code, name } = error as { code?: unknown; name?: unknown }
        slack.log(`error: a Slack install was not saved: ${code ?? name}`)
        // A reinstall can bring the token the workspace's row already holds, which still works.
        const held = await slack.installs.holdsToken(team.id, access_token).catch(() => false)
        if (!held) await revoke(slack, access_token)
        return toProfile(c, `failed`)
      }
      return toProfile(c, `installed`)
    })
    .delete(
      `/:id`,
      auth.isAuthenticated2FA,
      dependencies.mutationGuards.signedIn,
      limit,
      async (c) => {
        if (!slack) return off(c)
        const userId = c.get(`auth`)!.user.id
        const id = c.req.param(`id`)
        if (!isUuid(id)) return notFound(c)
        const stored = await slack.installs.readToken(userId, id)
        if (!stored) return notFound(c)
        try {
          await revoke(slack, await stored.open())
        } catch (error) {
          if (!(error instanceof CryptoError)) throw error
          slack.log(`error: a Slack install's token did not open, code ${error.code}`)
        }
        // A parallel disconnect may already have removed it. Never retry against a replacement.
        const removed = await slack.installs.remove(userId, id, stored.sealed)
        if (!removed && await slack.installs.readToken(userId, id)) {
          return errorResponse(c, `conflict`, { message: `Slack connection changed` })
        }
        return c.json({ disconnected: true })
      },
    )
}

/** The answer for a token that does not work any more: the screen offers "Add to Slack" again. */
function refused(c: Context<APIContext>): Response {
  return errorResponse(c, `conflict`, {
    message: `Slack no longer accepts this connection`,
    reason: SLACK_REFUSED,
  })
}

/**
 * The workspace's public, unarchived channels by name, read page by page. Never throws: a failure
 * is Slack's or the client's code. A failed page fails the whole read.
 */
async function readChannels(
  slack: SlackApp,
  token: string,
): Promise<{ ok: true; result: SlackChannelsResponse } | { ok: false; code: string }> {
  let client: SlackClient
  try {
    client = new SlackClient({ token }, withDeadline(slack.clientOptions, SLACK_DEADLINE_MS))
  } catch {
    // Only the constructor throws, for a token that is not one.
    return { ok: false, code: `invalid_auth` }
  }
  const channels: SlackChannelsResponse["channels"] = []
  let cursor: string | undefined
  for (let page = 0; page < CHANNEL_PAGES; page++) {
    const listed = await client.conversationsList({
      types: `public_channel`,
      exclude_archived: true,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    })
    if (!listed.ok) return { ok: false, code: listed.code }
    for (const { id, name, is_member } of listed.result.channels) {
      channels.push({
        id,
        name: typeof name === `string` ? name : id,
        isMember: is_member === true,
      })
    }
    cursor = listed.result.response_metadata?.next_cursor
    if (!cursor) break
  }
  channels.sort((a, b) => a.name.localeCompare(b.name))
  return { ok: true, result: { channels, more: Boolean(cursor) } }
}

/**
 * `options` whose requests and waits all end `ms` from now; a request after that is refused unsent.
 * The client bounds each call on its own (90 seconds with its retries), and one read makes up to
 * ten.
 */
function withDeadline(options: SlackClientOptions = {}, ms: number): SlackClientOptions {
  const { clock = Date.now, fetch: send = fetch } = options
  const sleep = options.sleep ?? ((wait) => new Promise((resolve) => setTimeout(resolve, wait)))
  const end = clock() + ms
  const left = () => Math.max(end - clock(), 0)
  return {
    ...options,
    fetch: async (input, init) => {
      const rest = left()
      if (rest === 0) throw new DOMException(`The time for Slack is over`, `TimeoutError`)
      const signals = [AbortSignal.timeout(rest), ...(init?.signal ? [init.signal] : [])]
      return await send(input, { ...init, signal: AbortSignal.any(signals) })
    },
    sleep: (wait) => sleep(Math.min(wait, left())),
  }
}

/** Asks Slack to revoke `token`; a failure is logged by its code and changes nothing else. */
async function revoke(slack: SlackApp, token: string): Promise<void> {
  try {
    const client = new SlackClient({ token }, withDeadline(slack.clientOptions, SLACK_DEADLINE_MS))
    const revoked = await client.authRevoke()
    if (!revoked.ok) slack.log(`error: Slack did not revoke a token: ${revoked.code}`)
  } catch {
    // Only the constructor throws, for a token that is not one.
    slack.log(`error: Slack did not revoke a token: malformed_token`)
  }
}

/**
 * Slack's events and button presses, mounted at `/api/webhooks/slack`. It takes no session: Slack's signature is
 * the only proof, checked over the raw body before it is parsed. A body over 1 MiB answers 413, and
 * one that sends nothing for ten seconds answers 408.
 * `url_verification` answers the challenge; `app_uninstalled` deletes the workspace's install, and
 * `tokens_revoked` deletes it when its bot is among the revoked. Both ignore events from an
 * earlier second than the latest install.
 * Any other event answers 200 and changes nothing. 404 while the app is off.
 */
export function createSlackWebhookRoute(slack: SlackApp | null): Hono<APIContext> {
  return new Hono<APIContext>().post(`/`, async (c) => {
    if (!slack) return errorResponse(c, `not_found`, { message: SLACK_OFF })
    let raw: Uint8Array
    try {
      raw = await readBoundedBody(c.req.raw, { maxBytes: EVENT_MAX_BYTES })
    } catch (error) {
      if (error instanceof BodyReadTimeoutError) {
        return errorResponse(c, `bad_request`, { message: `The event stalled`, status: 408 })
      }
      if (!(error instanceof PayloadTooLargeError)) throw error
      return errorResponse(c, `bad_request`, { message: `The event is too large`, status: 413 })
    }
    const verified = await verifySlackRequest(raw, c.req.raw.headers, {
      signingSecret: slack.setup.signingSecret,
    })
    if (!verified.ok) {
      return errorResponse(c, `unauthorized`, { message: `The signature does not match` })
    }
    if (
      c.req.header(`content-type`)?.split(`;`)[0].trim().toLowerCase() ===
        `application/x-www-form-urlencoded`
    ) {
      const form = new URLSearchParams(verified.body)
      if (form.getAll(`payload`).length !== 1) return c.body(null, 200)
      const press = parseSlackInteraction(form)
      if (!press.ok) return c.body(null, 200)
      const { teamId, appId, channelId, userId, messageTs, actions } = press.interaction
      const [button] = actions
      if (
        !appId || !channelId || !messageTs || !/^\d{1,12}\.\d{6}$/.test(messageTs) ||
        actions.length !== 1 || button.type !== `button` || !button.value?.trim()
      ) return c.body(null, 200)
      const match = /^answer:([^:]+):(0|[1-9]\d?)$/.exec(button.actionId)
      if (!match) return c.body(null, 200)
      const input = AnswerBody({
        askId: match[1],
        option: Number(match[2]),
        optionLabel: button.value,
      })
      if (input instanceof type.errors) return c.body(null, 200)
      const saved = await slack.installs.answer({
        teamId,
        appId,
        channelId,
        userId,
        messageTs,
        input,
        requestId: c.get(`requestId`) ?? null,
      })
      // Slack ignores the acknowledgment body. Only reply through the signed action URL.
      const { responseUrl } = press.interaction
      if (
        responseUrl &&
        /^https:\/\/hooks\.slack\.com\/actions\/[\w-]+\/[\w-]+\/[\w-]+$/.test(responseUrl)
      ) {
        const send = slack.clientOptions?.fetch ?? fetch
        // Let Slack build the screen-reader fallback from the blocks so the label stays plain.
        const reply = saved
          ? {
            response_type: `in_channel`,
            replace_original: true,
            blocks: [
              { type: `section`, text: { type: `mrkdwn`, text: `<@${userId}> chose` } },
              { type: `section`, text: { type: `plain_text`, text: button.value, emoji: false } },
            ],
          }
          : {
            response_type: `ephemeral`,
            replace_original: false,
            text: `Couldn’t save this answer. Check the dashboard.`,
          }
        const init: RequestInit = {
          method: `POST`,
          headers: { "content-type": `application/json` },
          redirect: `error`,
          signal: AbortSignal.timeout(2_000),
          body: JSON.stringify(reply),
        }
        void Promise.resolve().then(() => send(responseUrl, init))
          .then((response) => response.body?.cancel()).catch(() => {
            // Delivery is best effort. The error may contain the secret URL.
          })
      }
      return c.body(null, 200)
    }
    let json: unknown
    try {
      json = JSON.parse(verified.body)
    } catch {
      json = undefined
    }
    const parsed = parseSlackEvent(json)
    if (!parsed.ok) return errorResponse(c, `bad_request`, { message: `Not a Slack event` })
    const { event } = parsed
    if (event.type === `url_verification`) return c.text(event.challenge)
    if (event.type === `app_uninstalled`) {
      await slack.installs.removeByTeam(event.teamId, event.eventTime)
    }
    if (event.type === `tokens_revoked` && event.bot.length > 0) {
      await slack.installs.removeByBot(event.teamId, event.bot, event.eventTime)
    }
    return c.body(null, 200)
  })
}
