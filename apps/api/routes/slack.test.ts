import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { encodeHex } from "@std/encoding/hex"
import { Hono, type MiddlewareHandler } from "hono"
import { CryptoError, CryptoErrorCode, CryptoService } from "@spy4x/server/crypto"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { UserMFAStatus } from "@domain/identity"
import type { APIContext } from "../_types.ts"
import { buildAuthData } from "../_testing/fake-auth.ts"
import {
  API_URL,
  crossSiteHeaders,
  sameOriginHeaders,
  testMutationGuards,
  testSessionGuards,
  WEB_APP_URL,
} from "../_testing/mutation-requests.ts"
import type { SlackInstallInput, SlackInstalls } from "../services/slack.ts"
import { createSlackRoute, createSlackWebhookRoute, type SlackApp } from "./slack.ts"

const SIGNING_SECRET = `signing-secret`
const TOKEN = `xoxb-1-secret-token`
const INSTALL_ID = `0193f4c4-7a10-7000-8000-000000000001`
const passThrough: MiddlewareHandler<APIContext> = async (_c, next) => await next()

/** What Slack's Web API answers each method with, and every call it got. */
function fakeSlack(answers: Record<string, unknown>) {
  const calls: { method: string; headers: Headers; body: string }[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const method = new URL(request.url).pathname.replace(`/api/`, ``)
    calls.push({ method, headers: request.headers, body: await request.text() })
    if (answers[method] instanceof Error) throw answers[method]
    return Response.json(answers[method] ?? { ok: false, error: `unknown_method` })
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const EXCHANGED = {
  ok: true,
  access_token: TOKEN,
  token_type: `bot`,
  scope: `chat:write,channels:read`,
  bot_user_id: `B1`,
  app_id: `A1`,
  team: { id: `T1`, name: `Acme` },
}

const REVOKED = { ok: true, revoked: true }

/** A KV with `set` and an atomic `take`, as the Redis one. */
function fakeKv() {
  const values = new Map<string, string>()
  return {
    values,
    set: (key: string, value: string, _ttl: number) => (values.set(key, value), Promise.resolve()),
    take: (key: string) => {
      const value = values.get(key) ?? null
      values.delete(key)
      return Promise.resolve(value)
    },
  }
}

/** The store as a list of rows; `openToken` answers `open` for the owner's row. */
function fakeInstalls(open: () => Promise<string> = () => Promise.resolve(TOKEN)) {
  const saved: SlackInstallInput[] = []
  const removed: unknown[][] = []
  let present = true
  const installs: SlackInstalls = {
    save: (install) => (saved.push(install), Promise.resolve()),
    openToken: (userId, id) =>
      present && userId === 7 && id === INSTALL_ID ? open() : Promise.resolve(null),
    holdsToken: () => Promise.resolve(false),
    remove: (userId, id) => {
      removed.push([`remove`, userId, id])
      const gone = present && userId === 7 && id === INSTALL_ID
      present = false
      return Promise.resolve(gone)
    },
    removeByTeam: (teamId) => (removed.push([`team`, teamId]), Promise.resolve(true)),
    removeByBot: (teamId, bots) => (removed.push([`bot`, teamId, bots]), Promise.resolve(true)),
  }
  return { installs, saved, removed }
}

interface Options {
  on?: boolean
  auth?: APIContext["Variables"]["auth"]
  answers?: Record<string, unknown>
  open?: () => Promise<string>
  save?: SlackInstalls["save"]
  holdsToken?: SlackInstalls["holdsToken"]
}

function setUp({ on = true, auth = buildAuthData({ user: { id: 7 } }), ...rest }: Options = {}) {
  const slack = fakeSlack(rest.answers ?? { "oauth.v2.access": EXCHANGED })
  const kv = fakeKv()
  const store = fakeInstalls(rest.open)
  if (rest.save) store.installs.save = rest.save
  if (rest.holdsToken) store.installs.holdsToken = rest.holdsToken
  const logged: string[] = []
  const app: SlackApp = {
    setup: {
      clientId: `111.222`,
      clientSecret: `client-secret`,
      signingSecret: SIGNING_SECRET,
      cipher: CryptoService.fromHexKey(`ab`.repeat(32)),
    },
    installs: store.installs,
    kv,
    webAppUrl: WEB_APP_URL,
    log: (message) => logged.push(message),
    clientOptions: { fetch: slack.fetch },
  }
  const api = new Hono<APIContext>().basePath(`/api`)
  api.use(`*`, async (c, next) => {
    c.set(`requestId`, `req-test-1`)
    c.set(`auth`, auth)
    await next()
  })
  api.route(
    `/slack`,
    createSlackRoute({
      auth: testSessionGuards(),
      mutationGuards: testMutationGuards,
      limit: passThrough,
      slack: on ? app : null,
    }),
  )
  api.route(`/webhooks/slack`, createSlackWebhookRoute(on ? app : null))
  return { api, kv, slack, logged, ...store }
}

const get = (api: Hono<APIContext>, path: string) =>
  api.request(`${API_URL}${path}`, { headers: sameOriginHeaders })

/** Starts an install and answers the state it put in the KV. */
async function start(api: Hono<APIContext>) {
  const response = await get(api, `/slack/install`)
  return new URL(response.headers.get(`location`)!).searchParams.get(`state`)!
}

const profile = (outcome: string) => `${WEB_APP_URL}/profile?slack=${outcome}`

describe(`starting a Slack install`, () => {
  it(`refuses a request without a session`, async () => {
    const { api, kv } = setUp({ auth: null })
    expect((await get(api, `/slack/install`)).status).toBe(401)
    expect(kv.values.size).toBe(0)
  })

  it(`is not found while the app is off`, async () => {
    const { api } = setUp({ on: false })
    expect((await get(api, `/slack/install`)).status).toBe(404)
  })

  it(`sends the person to Slack with a state kept for them alone`, async () => {
    const { api, kv } = setUp()

    const response = await get(api, `/slack/install`)

    expect(response.status).toBe(302)
    const location = new URL(response.headers.get(`location`)!)
    expect(location.origin).toBe(`https://slack.com`)
    expect(location.searchParams.get(`scope`)).toBe(`chat:write,channels:read`)
    expect(location.searchParams.get(`redirect_uri`)).toBe(`${WEB_APP_URL}/api/slack/oauth`)
    const state = location.searchParams.get(`state`)!
    expect(kv.values.get(`slack:install:${state}`)).toBe(`7`)
  })
})

describe(`the Slack install callback`, () => {
  it(`stores the install and lands on the profile`, async () => {
    const { api, saved, slack } = setUp()
    const state = await start(api)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.status).toBe(302)
    expect(response.headers.get(`location`)).toBe(profile(`installed`))
    expect(saved).toEqual([{
      userId: 7,
      teamId: `T1`,
      teamName: `Acme`,
      appId: `A1`,
      botUserId: `B1`,
      scopes: `chat:write,channels:read`,
      token: TOKEN,
    }])
    expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`])
    expect(new URLSearchParams(slack.calls[0].body).get(`redirect_uri`))
      .toBe(`${WEB_APP_URL}/api/slack/oauth`)
  })

  it(`answers "cancelled" when the person said no on Slack, and exchanges nothing`, async () => {
    const { api, slack } = setUp()
    const state = await start(api)

    const response = await get(api, `/slack/oauth?error=access_denied&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`cancelled`))
    expect(slack.calls).toEqual([])
  })

  it(`refuses a callback without a code or a state`, async () => {
    const { api, slack } = setUp()
    const state = await start(api)

    for (const query of [`state=${state}`, `code=c1`]) {
      const response = await get(api, `/slack/oauth?${query}`)
      expect(response.headers.get(`location`)).toBe(profile(`failed`))
    }
    expect(slack.calls).toEqual([])
  })

  it(`refuses a state it never gave or that expired, before any exchange`, async () => {
    const { api, slack, saved } = setUp()

    const response = await get(api, `/slack/oauth?code=c1&state=${`s`.repeat(43)}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(slack.calls).toEqual([])
    expect(saved).toEqual([])
  })

  it(`refuses a state a second time, so a replayed callback stores nothing`, async () => {
    const { api, slack, saved } = setUp()
    const state = await start(api)

    await get(api, `/slack/oauth?code=c1&state=${state}`)
    const again = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(again.headers.get(`location`)).toBe(profile(`failed`))
    expect(slack.calls).toHaveLength(1)
    expect(saved).toHaveLength(1)
  })

  it(`lets only one of two concurrent callbacks with one state exchange its code`, async () => {
    const { api, slack } = setUp()
    const state = await start(api)

    const answers = await Promise.all([
      get(api, `/slack/oauth?code=c1&state=${state}`),
      get(api, `/slack/oauth?code=c1&state=${state}`),
    ])

    expect(answers.map((a) => a.headers.get(`location`)).sort())
      .toEqual([profile(`failed`), profile(`installed`)])
    expect(slack.calls).toHaveLength(1)
  })

  it(`refuses a state kept for another person`, async () => {
    const { api, kv, slack } = setUp()
    await kv.set(`slack:install:theirs`, `8`, 600)

    const response = await get(api, `/slack/oauth?code=c1&state=theirs`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(slack.calls).toEqual([])
  })

  it(`answers "failed" when Slack refuses the code, and logs only Slack's error code`, async () => {
    const { api, saved, logged } = setUp({
      answers: { "oauth.v2.access": { ok: false, error: `invalid_code` } },
    })
    const state = await start(api)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(saved).toEqual([])
    expect(logged.join(`\n`)).toContain(`invalid_code`)
  })

  it(`refuses an install on a whole Enterprise organization, which names no workspace`, async () => {
    const { api, saved, logged } = setUp({
      answers: { "oauth.v2.access": { ...EXCHANGED, team: null } },
    })
    const state = await start(api)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(saved).toEqual([])
    expect(logged.join(`\n`)).not.toContain(TOKEN)
  })

  it(`revokes the token of an install on a whole Enterprise organization, which is never stored`, async () => {
    const { api, slack, logged } = setUp({
      answers: { "oauth.v2.access": { ...EXCHANGED, team: null }, "auth.revoke": REVOKED },
    })
    const state = await start(api)

    await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`, `auth.revoke`])
    expect(slack.calls[1].headers.get(`authorization`)).toBe(`Bearer ${TOKEN}`)
    expect(logged).toHaveLength(1)
  })

  it(`revokes the token and answers "failed" when the install cannot be saved, logging only a code`, async () => {
    for (
      const [error, logs] of [
        [Object.assign(new Error(`row holds ${TOKEN}`), { code: `23503` }), `23503`],
        [new TypeError(`row holds ${TOKEN}`), `TypeError`],
      ] as const
    ) {
      const { api, slack, logged } = setUp({
        answers: { "oauth.v2.access": EXCHANGED, "auth.revoke": REVOKED },
        save: () => Promise.reject(error),
      })
      const state = await start(api)

      const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

      expect(response.status).toBe(302)
      expect(response.headers.get(`location`)).toBe(profile(`failed`))
      expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`, `auth.revoke`])
      expect(slack.calls[1].headers.get(`authorization`)).toBe(`Bearer ${TOKEN}`)
      expect(logged).toEqual([`error: a Slack install was not saved: ${logs}`])
    }
  })

  it(`keeps the token of a failed reinstall when the workspace's row holds that same token`, async () => {
    const asked: string[][] = []
    const { api, slack } = setUp({
      answers: { "oauth.v2.access": EXCHANGED, "auth.revoke": REVOKED },
      save: () => Promise.reject(new Error(`down`)),
      holdsToken: (...args) => (asked.push(args), Promise.resolve(true)),
    })
    const state = await start(api)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(asked).toEqual([[`T1`, TOKEN]])
    expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`])
  })

  it(`revokes the token of a failed save when the workspace's row cannot be read`, async () => {
    const { api, slack } = setUp({
      answers: { "oauth.v2.access": EXCHANGED, "auth.revoke": REVOKED },
      save: () => Promise.reject(new Error(`down`)),
      holdsToken: () => Promise.reject(new Error(`down`)),
    })
    const state = await start(api)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`, `auth.revoke`])
  })

  it(`answers "failed" and logs both failures when neither the save nor the revoke works`, async () => {
    for (const answer of [{ ok: false, error: `invalid_auth` }, new TypeError(`down ${TOKEN}`)]) {
      const { api, logged } = setUp({
        answers: { "oauth.v2.access": EXCHANGED, "auth.revoke": answer },
        save: () => Promise.reject(new Error(`row holds ${TOKEN}`)),
      })
      const state = await start(api)

      const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

      expect(response.headers.get(`location`)).toBe(profile(`failed`))
      expect(logged).toEqual([
        `error: a Slack install was not saved: Error`,
        expect.stringContaining(`error: Slack did not revoke a token: `),
      ])
      expect(logged.join(`\n`)).not.toContain(TOKEN)
    }
  })

  it(`sends a person whose session is gone or lacks its second factor to the profile, not JSON`, async () => {
    for (
      const auth of [
        null,
        buildAuthData({
          user: { id: 7, mfa: UserMFAStatus.CONFIGURED },
          session: { secondFactor: SecondFactorStatus.Pending },
        }),
      ]
    ) {
      const { api, kv, slack } = setUp({ auth })
      await kv.set(`slack:install:mine`, `7`, 600)

      const response = await get(api, `/slack/oauth?code=c1&state=mine`)

      expect(response.headers.get(`location`)).toBe(profile(`failed`))
      expect(slack.calls).toEqual([])
    }
  })
})

describe(`disconnecting Slack`, () => {
  const del = (api: Hono<APIContext>, id: string, headers = sameOriginHeaders) =>
    api.request(`${API_URL}/slack/${id}`, { method: `DELETE`, headers })

  it(`revokes the token with Slack and deletes the install`, async () => {
    const { api, slack, removed } = setUp({
      answers: { "auth.revoke": { ok: true, revoked: true } },
    })

    const response = await del(api, INSTALL_ID)

    expect(await response.json()).toEqual({ disconnected: true })
    expect(slack.calls.map((call) => call.method)).toEqual([`auth.revoke`])
    expect(slack.calls[0].headers.get(`authorization`)).toBe(`Bearer ${TOKEN}`)
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID]])
  })

  it(`deletes the install even when Slack fails the revoke, and logs no token`, async () => {
    const { api, removed, logged } = setUp({ answers: { "auth.revoke": new TypeError(`down`) } })

    const response = await del(api, INSTALL_ID)

    expect(await response.json()).toEqual({ disconnected: true })
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID]])
    expect(logged.join(`\n`)).not.toContain(TOKEN)
  })

  it(`deletes the install without a revoke when its token does not open`, async () => {
    const { api, slack, removed, logged } = setUp({
      open: () => Promise.reject(new CryptoError(CryptoErrorCode.DecryptionFailed, `x`)),
    })

    const response = await del(api, INSTALL_ID)

    expect(await response.json()).toEqual({ disconnected: true })
    expect(slack.calls).toEqual([])
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID]])
    expect(logged.join(`\n`)).toContain(`code 5`)
  })

  it(`is not found for another person's install, an unknown id, or while the app is off`, async () => {
    const { api, slack, removed } = setUp()
    for (const id of [`0193f4c4-7a10-7000-8000-000000000002`, `not-a-uuid`]) {
      expect((await del(api, id)).status).toBe(404)
    }
    expect(slack.calls).toEqual([])
    expect(removed).toEqual([])
    expect((await del(setUp({ on: false }).api, INSTALL_ID)).status).toBe(404)
  })

  it(`refuses a disconnect a cross-site page asks for`, async () => {
    const { api, removed } = setUp()
    expect((await del(api, INSTALL_ID, crossSiteHeaders)).status).toBe(403)
    expect(removed).toEqual([])
  })
})

/** Signs `body` as Slack does, at `at` seconds. */
async function signed(body: string, at = Math.floor(Date.now() / 1000), secret = SIGNING_SECRET) {
  const key = await crypto.subtle.importKey(
    `raw`,
    new TextEncoder().encode(secret),
    { name: `HMAC`, hash: `SHA-256` },
    false,
    [`sign`],
  )
  const mac = await crypto.subtle.sign(`HMAC`, key, new TextEncoder().encode(`v0:${at}:${body}`))
  return {
    "x-slack-request-timestamp": String(at),
    "x-slack-signature": `v0=${encodeHex(new Uint8Array(mac))}`,
  }
}

const callback = (event: Record<string, unknown>) =>
  JSON.stringify({ type: `event_callback`, team_id: `T1`, event_id: `Ev1`, event })

describe(`Slack's events`, () => {
  const post = async (api: Hono<APIContext>, body: string, headers?: Record<string, string>) =>
    await api.request(`${API_URL}/webhooks/slack`, {
      method: `POST`,
      headers: headers ?? await signed(body),
      body,
    })

  it(`is not found while the app is off`, async () => {
    const { api } = setUp({ on: false })
    expect((await post(api, callback({ type: `app_uninstalled` }))).status).toBe(404)
  })

  it(`refuses a body over 1 MiB before checking it`, async () => {
    const { api, removed } = setUp()
    const body = `x`.repeat(1024 * 1024 + 1)
    expect((await post(api, body, {})).status).toBe(413)
    expect(removed).toEqual([])
  })

  const postStream = (api: Hono<APIContext>, body: ReadableStream<Uint8Array>) =>
    api.request(`${API_URL}/webhooks/slack`, { method: `POST`, body })

  it(`answers 408 once a body has sent nothing for ten seconds, and lets it go`, async () => {
    using time = new FakeTime()
    const { api, removed } = setUp()
    let cancelled = false
    let status: number | undefined
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(`{`)),
      cancel: () => {
        cancelled = true
      },
    })
    const answer = Promise.resolve(postStream(api, body)).then((response) => {
      status = response.status
      return response
    })

    await time.tickAsync(9_999)
    expect(status).toBeUndefined()
    await time.tickAsync(1)

    const response = await answer
    expect(response.status).toBe(408)
    expect(await response.json()).toMatchObject({ error: { code: `bad_request` } })
    expect(cancelled).toBe(true)
    expect(removed).toEqual([])
  })

  it(`leaves a body that breaks for another reason to the app's error handler`, async () => {
    const { api } = setUp()
    const broken = new Error(`connection lost`)
    const errors: unknown[] = []
    api.onError((error, c) => (errors.push(error), c.body(null, 500)))

    const response = await postStream(
      api,
      new ReadableStream({ start: (controller) => controller.error(broken) }),
    )

    expect(response.status).toBe(500)
    expect(errors).toEqual([broken])
  })

  it(`refuses a missing, wrong or stale signature and deletes nothing`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `app_uninstalled` })
    const stale = Math.floor(Date.now() / 1000) - 600

    expect((await post(api, body, {})).status).toBe(401)
    expect((await post(api, body, await signed(body, undefined, `other-secret`))).status).toBe(401)
    expect((await post(api, body, await signed(body, stale))).status).toBe(401)
    expect(removed).toEqual([])
  })

  it(`answers 400 for a signed body that is not JSON or not an event`, async () => {
    const { api } = setUp()
    expect((await post(api, `not json`)).status).toBe(400)
    expect((await post(api, JSON.stringify({ type: `event_callback` }))).status).toBe(400)
  })

  it(`answers Slack's URL check with its challenge`, async () => {
    const { api } = setUp()
    const response = await post(api, JSON.stringify({ type: `url_verification`, challenge: `c-1` }))
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(`c-1`)
  })

  it(`deletes the workspace's install when the app is uninstalled, every time Slack says so`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `app_uninstalled` })

    expect((await post(api, body)).status).toBe(200)
    expect((await post(api, body)).status).toBe(200)
    expect(removed).toEqual([[`team`, `T1`], [`team`, `T1`]])
  })

  it(`deletes the install whose bot token was revoked, naming the revoked bots`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `tokens_revoked`, tokens: { oauth: [`U1`], bot: [`B1`] } })

    expect((await post(api, body)).status).toBe(200)
    expect(removed).toEqual([[`bot`, `T1`, [`B1`]]])
  })

  it(`keeps the install when only user tokens were revoked`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `tokens_revoked`, tokens: { oauth: [`U1`] } })

    expect((await post(api, body)).status).toBe(200)
    expect(removed).toEqual([])
  })

  it(`answers 200 to any other event and changes nothing`, async () => {
    const { api, removed } = setUp()
    expect((await post(api, callback({ type: `message` }))).status).toBe(200)
    expect(removed).toEqual([])
  })
})
