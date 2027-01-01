import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { stub } from "@std/testing/mock"
import { FakeTime } from "@std/testing/time"
import { encodeHex } from "@std/encoding/hex"
import { Hono, type MiddlewareHandler } from "hono"
import { CryptoError, CryptoErrorCode, CryptoService } from "@spy4x/server/crypto"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { UserMFAStatus } from "@domain/identity"
import { postSlack } from "@server/engine-pushes/slack.ts"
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

/** What Slack's Web API answers each method with (or `(body) => answer`), and every call it got. */
function fakeSlack(answers: Record<string, unknown>) {
  const calls: { method: string; headers: Headers; body: string; signal: AbortSignal }[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const method = new URL(request.url).pathname.replace(`/api/`, ``)
    const body = await request.text()
    calls.push({ method, headers: request.headers, body, signal: request.signal })
    const known = answers[method]
    const answer = typeof known === `function` ? known(new URLSearchParams(body)) : known
    request.signal.throwIfAborted()
    if (answer instanceof Error) throw answer
    if (answer instanceof Response) return answer
    return Response.json(answer ?? { ok: false, error: `unknown_method` })
  }
  return { fetch: fetch as typeof globalThis.fetch, calls }
}

const EXCHANGED = {
  ok: true,
  access_token: TOKEN,
  token_type: `bot`,
  scope: `chat:write,channels:read`,
  bot_user_id: `U999`,
  authed_user: { id: `U123`, access_token: `private-user-token` },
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

/** The store as a list of rows; `readToken` returns `open` for the owner's row. */
function fakeInstalls(open: () => Promise<string> = () => Promise.resolve(TOKEN)) {
  const saved: SlackInstallInput[] = []
  const removed: unknown[][] = []
  const channels: string[] = []
  let present = true
  const installs: SlackInstalls = {
    answer: () => Promise.resolve(false),
    list: (userId) =>
      Promise.resolve(
        userId === 7
          ? [{ id: INSTALL_ID, teamName: `Acme`, channelId: channels.at(-1) ?? null }]
          : [],
      ),
    setChannel: (userId, id, channelId) => {
      const owned = userId === 7 && id === INSTALL_ID
      if (owned) channels.push(channelId)
      return Promise.resolve(owned)
    },
    save: (install) => (saved.push(install), Promise.resolve()),
    readToken: (userId, id) =>
      Promise.resolve(
        present && userId === 7 && id === INSTALL_ID ? { sealed: `sealed`, open } : null,
      ),
    holdsToken: () => Promise.resolve(false),
    remove: (userId, id, sealed) => {
      removed.push([`remove`, userId, id, sealed])
      const gone = present && userId === 7 && id === INSTALL_ID
      present = false
      return Promise.resolve(gone)
    },
    removeByTeam: (...args) => (removed.push([`team`, ...args]), Promise.resolve(true)),
    removeByBot: (...args) => (removed.push([`bot`, ...args]), Promise.resolve(true)),
  }
  return { installs, saved, removed, channels }
}

interface Options {
  on?: boolean
  auth?: APIContext["Variables"]["auth"]
  answers?: Record<string, unknown>
  open?: () => Promise<string>
  clientOptions?: SlackApp["clientOptions"]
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
    clientOptions: { fetch: slack.fetch, ...rest.clientOptions },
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

/** An operator's read-only session in person 7's account. */
const viewing = { ...buildAuthData({ user: { id: 7 } }), viewAs: { operatorId: 9 } }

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

  it(`sends a guest to keep their account first, and keeps no state`, async () => {
    const { api, kv } = setUp({ auth: buildAuthData({ user: { id: 7, guestSince: new Date() } }) })

    const response = await get(api, `/slack/install`)

    expect(response.headers.get(`location`)).toBe(`${WEB_APP_URL}/keep`)
    expect(kv.values.size).toBe(0)
  })

  it(`is refused to an operator viewing the person's account, and keeps no state`, async () => {
    const { api, kv } = setUp({ auth: viewing })

    const response = await get(api, `/slack/install`)

    expect(response.status).toBe(403)
    expect((await response.json()).error.reason).toBe(`VIEW_ONLY`)
    expect(kv.values.size).toBe(0)
  })
})

describe(`the Slack status`, () => {
  it(`lists the person's workspaces and never the token`, async () => {
    const response = await get(setUp().api, `/slack`)

    expect(response.status).toBe(200)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({
      enabled: true,
      installs: [{ id: INSTALL_ID, teamName: `Acme`, channelId: null }],
    })
    expect(text).not.toContain(TOKEN)
  })

  it(`says "off" with no workspaces while the app is off, and refuses no session`, async () => {
    const response = await get(setUp({ on: false }).api, `/slack`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ enabled: false, installs: [] })
    expect((await get(setUp({ auth: null }).api, `/slack`)).status).toBe(401)
  })
})

describe(`a workspace's channels`, () => {
  const PATH = `/slack/${INSTALL_ID}/channels`
  /** Slack with `pages` pages of one channel each; a page's cursor is its number. */
  const paged = (pages: number) => ({
    "conversations.list": (body: URLSearchParams) => {
      const page = Number(body.get(`cursor`) ?? 1)
      return {
        ok: true,
        channels: [{ id: `C${page}`, name: `c${pages - page}`, is_member: page === 1 }],
        response_metadata: { next_cursor: page < pages ? String(page + 1) : `` },
      }
    },
  })

  it(`reads every page and answers them by name, each with whether Issuemill is in it`, async () => {
    const { api, slack } = setUp({ answers: paged(3) })

    expect(await (await get(api, PATH)).json()).toEqual({
      channels: [
        { id: `C3`, name: `c0`, isMember: false },
        { id: `C2`, name: `c1`, isMember: false },
        { id: `C1`, name: `c2`, isMember: true },
      ],
      more: false,
    })
    const asked = new URLSearchParams(slack.calls[0].body)
    expect([asked.get(`types`), asked.get(`exclude_archived`), asked.get(`limit`)])
      .toEqual([`public_channel`, `true`, `200`])
    expect(slack.calls[0].headers.get(`authorization`)).toBe(`Bearer ${TOKEN}`)
  })

  it(`stops after ten pages and says there are more`, async () => {
    const { api, slack } = setUp({ answers: paged(12) })

    const answer = await (await get(api, PATH)).json()

    expect(slack.calls).toHaveLength(10)
    expect([answer.channels.length, answer.more]).toEqual([10, true])
  })

  it(`tells a token Slack or the server refuses apart, and logs only the code`, async () => {
    const refusals: Options[] = [
      ...[`invalid_auth`, `account_inactive`, `token_revoked`, `token_expired`, `not_authed`]
        .map((error) => ({ answers: { "conversations.list": { ok: false, error } } })),
      { open: () => Promise.reject(new CryptoError(CryptoErrorCode.DecryptionFailed, TOKEN)) },
      { open: () => Promise.resolve(`${TOKEN}\n`) },
    ]
    for (const options of refusals) {
      const { api, logged } = setUp(options)
      const response = await get(api, PATH)
      expect(response.status).toBe(409)
      const text = await response.text()
      expect(JSON.parse(text).error.reason).toBe(`SLACK_REFUSED`)
      expect(logged).toHaveLength(1)
      expect(text + logged[0]).not.toContain(TOKEN)
    }
  })

  it(`answers 502 without that reason when Slack fails in passing`, async () => {
    const { api, logged } = setUp({
      answers: { "conversations.list": { ok: false, error: `internal_error` } },
      clientOptions: { sleep: () => Promise.resolve() },
    })

    const response = await get(api, PATH)

    expect(response.status).toBe(502)
    expect((await response.json()).error.reason).toBeUndefined()
    expect(logged).toEqual([`error: Slack did not list a workspace's channels: internal_error`])
  })

  it(`shows the id of a channel whose name is not text`, async () => {
    const { api } = setUp({
      answers: {
        "conversations.list": {
          ok: true,
          channels: [{ id: `C2`, name: 2 }, { id: `C1`, name: 1 }],
        },
      },
    })

    const response = await get(api, PATH)

    expect(response.status).toBe(200)
    expect((await response.json()).channels.map(({ name }: { name: string }) => name))
      .toEqual([`C1`, `C2`])
  })

  it(`gives up after 20 seconds in all, however long Slack asks to wait`, async () => {
    let now = 0
    const sentAt: number[] = []
    const { api, logged } = setUp({
      answers: {
        "conversations.list": (body: URLSearchParams) => {
          sentAt.push(now)
          return body.has(`cursor`)
            ? new Response(`{}`, { status: 429, headers: { "retry-after": `30` } })
            : { ok: true, channels: [], response_metadata: { next_cursor: `2` } }
        },
      },
      clientOptions: { clock: () => now, sleep: (ms) => (now += ms, Promise.resolve()) },
    })

    expect((await get(api, PATH)).status).toBe(502)
    expect(now).toBe(20_000)
    // The last wait ends at 20 seconds, and nothing is asked of Slack from then on.
    expect(sentAt).toEqual([0, 0])
    expect(logged).toEqual([`error: Slack did not list a workspace's channels: request_failed`])
  })

  it(`gives each request only the time that is left of the 20 seconds`, async () => {
    let now = 0
    const deadline = new AbortController()
    using timeout = stub(
      AbortSignal,
      `timeout`,
      (ms) => ms === 15_000 ? deadline.signal : new AbortController().signal,
    )
    const { api, slack } = setUp({
      answers: {
        "conversations.list": (body: URLSearchParams) => {
          now += 5_000
          return {
            ok: true,
            channels: [],
            response_metadata: { next_cursor: body.has(`cursor`) ? `` : `2` },
          }
        },
      },
      clientOptions: { clock: () => now },
    })

    expect((await get(api, PATH)).status).toBe(200)
    // The client sets its own limit for each request too.
    const limits = timeout.calls.map(({ args }) => args[0])
    expect(limits.filter((ms) => ms === 20_000 || ms === 15_000)).toEqual([20_000, 15_000])
    deadline.abort()
    expect(slack.calls[1].signal.aborted).toBe(true)
  })

  it(`is refused to a session without its second factor, and asks Slack nothing`, async () => {
    const { api, slack } = setUp({
      answers: paged(1),
      auth: buildAuthData({
        user: { id: 7, mfa: UserMFAStatus.CONFIGURED },
        session: { secondFactor: SecondFactorStatus.Pending },
      }),
    })

    expect((await get(api, PATH)).status).toBe(401)
    expect(slack.calls).toEqual([])
  })

  it(`is not found for another person's install, an unknown id, or while the app is off`, async () => {
    const { api, slack } = setUp({ answers: paged(1) })
    for (const id of [`0193f4c4-7a10-7000-8000-000000000002`, `not-a-uuid`]) {
      expect((await get(api, `/slack/${id}/channels`)).status).toBe(404)
    }
    const stranger = setUp({ auth: buildAuthData({ user: { id: 8 } }) })
    expect((await get(stranger.api, PATH)).status).toBe(404)
    expect([...slack.calls, ...stranger.slack.calls]).toEqual([])
    expect((await get(setUp({ on: false }).api, PATH)).status).toBe(404)
  })
})

describe(`picking a Slack channel`, () => {
  const patch = (
    api: Hono<APIContext>,
    channelId: unknown,
    { id = INSTALL_ID, headers = sameOriginHeaders } = {},
  ) =>
    api.request(`${API_URL}/slack/${id}`, {
      method: `PATCH`,
      headers,
      body: JSON.stringify({ channelId }),
    })

  it(`keeps the channel`, async () => {
    const { api, channels } = setUp()
    const response = await patch(api, `C024BE91L`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ channelId: `C024BE91L` })
    expect(channels).toEqual([`C024BE91L`])
  })

  it(`refuses anything that is not a public channel's id`, async () => {
    const { api, channels } = setUp()
    for (
      const bad of [
        ``,
        `general`,
        `#general`,
        `G024BE91L`,
        `D1`,
        `C1 `,
        `C${`1`.repeat(32)}`,
        1,
        null,
      ]
    ) {
      expect((await patch(api, bad)).status).toBe(400)
    }
    expect(channels).toEqual([])
  })

  it(`is not found for another person's install, an unknown id, or while the app is off`, async () => {
    const { api, channels } = setUp()
    for (const id of [`0193f4c4-7a10-7000-8000-000000000002`, `not-a-uuid`]) {
      expect((await patch(api, `C1`, { id })).status).toBe(404)
    }
    const stranger = setUp({ auth: buildAuthData({ user: { id: 8 } }) })
    expect((await patch(stranger.api, `C1`)).status).toBe(404)
    expect([...channels, ...stranger.channels]).toEqual([])
    expect((await patch(setUp({ on: false }).api, `C1`)).status).toBe(404)
  })

  it(`refuses a change a cross-site page asks for`, async () => {
    const { api, channels } = setUp()
    expect((await patch(api, `C1`, { headers: crossSiteHeaders })).status).toBe(403)
    expect(channels).toEqual([])
  })
})

describe(`the Slack install callback`, () => {
  it(`is refused to an operator viewing the person's account, and exchanges nothing`, async () => {
    const { api, slack, saved, kv } = setUp({ auth: viewing })
    const state = `v`.repeat(43)
    kv.values.set(`slack:install:${state}`, `7`)

    const response = await get(api, `/slack/oauth?code=c1&state=${state}`)

    expect(response.headers.get(`location`)).toBe(profile(`failed`))
    expect(slack.calls).toEqual([])
    expect(saved).toEqual([])
    expect(kv.values.size).toBe(1)
  })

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
      botUserId: `U999`,
      installerSlackId: `U123`,
      scopes: `chat:write,channels:read`,
      token: TOKEN,
    }])
    expect(slack.calls.map((call) => call.method)).toEqual([`oauth.v2.access`])
    expect(new URLSearchParams(slack.calls[0].body).get(`redirect_uri`))
      .toBe(`${WEB_APP_URL}/api/slack/oauth`)
  })

  it(`keeps the install unlinked without a usable Slack person`, async () => {
    for (const id of [undefined, ``, `  `, 123, `U bad`, EXCHANGED.bot_user_id, `C123`]) {
      const result = { ...EXCHANGED, authed_user: id === undefined ? undefined : { id } }
      const { api, saved } = setUp({ answers: { "oauth.v2.access": result } })
      await get(api, `/slack/oauth?code=c1&state=${await start(api)}`)
      expect(saved).toMatchObject([{ installerSlackId: null }])
    }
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
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID, `sealed`]])
  })

  it(`finishes both parallel disconnects when one already removed the install`, async () => {
    const { api, removed } = setUp({ answers: { "auth.revoke": REVOKED } })
    const responses = await Promise.all([del(api, INSTALL_ID), del(api, INSTALL_ID)])
    expect(removed).toHaveLength(2)
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect((await del(api, INSTALL_ID)).status).toBe(404)
  })

  it(`aborts a stalled revoke after 20 seconds and still deletes the install`, async () => {
    let now = 0
    const deadline = new AbortController()
    using _timeout = stub(
      AbortSignal,
      `timeout`,
      (ms) => ms === 20_000 ? deadline.signal : new AbortController().signal,
    )
    const { api, slack, removed } = setUp({
      answers: {
        "auth.revoke": () => {
          now += 20_000
          deadline.abort(new DOMException(`Timed out`, `TimeoutError`))
        },
      },
      clientOptions: { clock: () => now },
    })
    const response = await del(api, INSTALL_ID)
    expect(slack.calls.map((call) => call.signal.aborted)).toEqual([true])
    expect(response.status).toBe(200)
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID, `sealed`]])
  })

  it(`does not report a disconnect when the install changed during revocation`, async () => {
    const { api, installs, logged } = setUp({ answers: { "auth.revoke": REVOKED } })
    installs.remove = () => Promise.resolve(false)

    const response = await del(api, INSTALL_ID)
    expect(response.status).toBe(409)
    expect(await response.text()).not.toContain(TOKEN)
    expect(logged).toEqual([])
  })

  it(`deletes the install even when Slack fails the revoke, and logs no token`, async () => {
    const { api, removed, logged } = setUp({ answers: { "auth.revoke": new TypeError(`down`) } })

    const response = await del(api, INSTALL_ID)

    expect(await response.json()).toEqual({ disconnected: true })
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID, `sealed`]])
    expect(logged.join(`\n`)).not.toContain(TOKEN)
  })

  it(`deletes the install without a revoke when its token does not open`, async () => {
    const { api, slack, removed, logged } = setUp({
      open: () => Promise.reject(new CryptoError(CryptoErrorCode.DecryptionFailed, `x`)),
    })

    const response = await del(api, INSTALL_ID)

    expect(await response.json()).toEqual({ disconnected: true })
    expect(slack.calls).toEqual([])
    expect(removed).toEqual([[`remove`, 7, INSTALL_ID, `sealed`]])
    expect(logged.join(`\n`)).toContain(`code 5`)
  })

  it(`is not found for another person's install, an unknown id, or while the app is off`, async () => {
    const { api, slack, removed } = setUp()
    const other = setUp({ auth: buildAuthData({ user: { id: 8 } }) })
    expect((await del(other.api, INSTALL_ID)).status).toBe(404)
    expect(other.slack.calls).toEqual([])
    expect(other.removed).toEqual([])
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

const callback = (event: Record<string, unknown>, event_time?: number) =>
  JSON.stringify({ type: `event_callback`, team_id: `T1`, event_id: `Ev1`, event, event_time })

describe(`Slack's events`, () => {
  const post = async (api: Hono<APIContext>, body: string, headers?: Record<string, string>) =>
    await api.request(`${API_URL}/webhooks/slack`, {
      method: `POST`,
      headers: headers ?? await signed(body),
      body,
    })

  const button = {
    type: `button`,
    block_id: `choices`,
    action_id: `answer:${INSTALL_ID}:1`,
    value: `Wait`,
  }
  const responseUrl = `https://hooks.slack.com/actions/T1/123/example`
  const form = (over = {}) =>
    new URLSearchParams({
      payload: JSON.stringify({
        type: `block_actions`,
        trigger_id: `trigger`,
        response_url: responseUrl,
        team: { id: `T1` },
        api_app_id: `A1`,
        channel: { id: `C1` },
        user: { id: `U1` },
        message: { ts: `1700000000.123456` },
        actions: [button],
        ...over,
      }),
    }).toString()
  const press = async (api: Hono<APIContext>, body: string, headers?: Record<string, string>) =>
    await post(api, body, {
      "content-type": `application/x-www-form-urlencoded; charset=utf-8`,
      ...headers ?? await signed(body),
    })

  it(`passes only the signed Slack identity and chosen option to the answer store`, async () => {
    const { api, installs, slack } = setUp()
    const calls: unknown[] = []
    installs.answer = (choice) => (calls.push(choice), Promise.resolve(true))
    const body = form()
    for (const headers of [{}, await signed(body, 1), await signed(body + `x`)]) {
      expect((await press(api, body, headers)).status).toBe(401)
    }
    expect(calls).toEqual([])
    expect(slack.calls).toEqual([])
    const response = await press(api, body)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(``)
    expect(calls).toEqual([{
      teamId: `T1`,
      appId: `A1`,
      channelId: `C1`,
      userId: `U1`,
      messageTs: `1700000000.123456`,
      requestId: `req-test-1`,
      input: { askId: INSTALL_ID, option: 1, optionLabel: `Wait` },
    }])
  })

  it(`ignores malformed Slack actions without saving or replying`, async () => {
    const { api, installs, slack } = setUp()
    let calls = 0
    installs.answer = () => (calls++, Promise.resolve(false))
    const invalid = [
      ``,
      `payload={`,
      `${form()}&${form()}`,
      form({ type: `view_submission` }),
      form({ actions: [] }),
      form({ actions: [button, button] }),
      form({ team: null }),
      form({ user: null }),
      form({ channel: null }),
      form({ api_app_id: undefined }),
      form({ message: null }),
      form({ message: { ts: `bad` } }),
      ...[
        { type: `static_select` },
        { value: undefined },
        { value: `` },
        ...[
          `answer:bad:1`,
          `done:${INSTALL_ID}:1`,
          ...[`-1`, `01`, `1.2`, `100`, `1:note`].map(
            (index) => `answer:${INSTALL_ID}:${index}`,
          ),
        ].map((action_id) => ({ action_id })),
      ].map((over) => form({ actions: [{ ...button, ...over }] })),
    ]
    for (const body of invalid) {
      const response = await press(api, body)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(``)
    }
    expect(calls).toBe(0)
    expect(slack.calls).toEqual([])
  })

  it(`posts a private refusal without waiting for Slack or replacing the question`, async () => {
    const deadline = new AbortController()
    using timeout = stub(AbortSignal, `timeout`, () => deadline.signal)
    const requests: Request[] = []
    const send = (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      requests.push(request)
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener(`abort`, () => reject(new Error(responseUrl)))
      })
    }
    const { api, logged } = setUp({ clientOptions: { fetch: send as typeof fetch } })
    const response = await press(api, form())
    expect(requests.length).toBe(1)
    const [request] = requests
    expect(request.url).toBe(responseUrl)
    expect(request.method).toBe(`POST`)
    expect(request.redirect).toBe(`error`)
    expect(request.headers.has(`authorization`)).toBe(false)
    expect(request.headers.get(`content-type`)).toBe(`application/json`)
    expect(await request.json()).toEqual({
      response_type: `ephemeral`,
      replace_original: false,
      text: `Couldn’t save this answer. Check the dashboard.`,
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(``)
    expect(timeout.calls.map(({ args }) => args[0])).toContain(2_000)
    deadline.abort()
    await Promise.resolve()
    expect(request.signal.aborted).toBe(true)
    expect(logged).toEqual([])
    expect(requests.length).toBe(1)
  })

  it(`replaces the question once with the Slack answer and keeps a duplicate private`, async () => {
    const requests: Request[] = []
    const send = (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return Promise.resolve(new Response(null, { status: 503 }))
    }
    const { api, installs, logged } = setUp({ clientOptions: { fetch: send as typeof fetch } })
    let attempts = 0
    const value = `<!channel> <@U3> & *go* :wave: \n`.padEnd(200, `x`)
    installs.answer = ({ input }) => {
      expect(input).toEqual({ askId: INSTALL_ID, option: 1, optionLabel: value })
      return Promise.resolve(++attempts === 1)
    }
    await postSlack(
      {
        destinations: (message) =>
          Promise.resolve([{ token: TOKEN, channel: `C1`, message, labels: [`Ship`, value] }]),
        recordFailure: () => Promise.resolve(),
      },
      send as typeof fetch,
      `Ship?`,
      () => Promise.resolve(true),
      INSTALL_ID,
    )
    const { blocks } = await requests.shift()!.json()
    // Slack adds the containing block's generated ID to the pressed element.
    const action = { ...blocks.at(-1).elements[1], block_id: `choices` }
    const body = form({ user: { id: `W2` }, actions: [action] })
    for (let i = 0; i < 2; i++) {
      const response = await press(api, body)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(``)
    }
    expect(attempts).toBe(2)
    expect(requests.map((request) => request.url)).toEqual([responseUrl, responseUrl])
    expect(await requests[0].json()).toEqual({
      response_type: `in_channel`,
      replace_original: true,
      blocks: [
        { type: `section`, text: { type: `mrkdwn`, text: `<@W2> chose` } },
        { type: `section`, text: { type: `plain_text`, text: value, emoji: false } },
      ],
    })
    expect(await requests[1].json()).toEqual({
      response_type: `ephemeral`,
      replace_original: false,
      text: `Couldn’t save this answer. Check the dashboard.`,
    })
    expect(logged).toEqual([])
  })

  it(`acknowledges a saved Slack answer even when delivery throws or rejects`, async () => {
    let sends = 0
    const send = () => {
      if (++sends === 1) throw new Error(responseUrl)
      return Promise.reject(new Error(responseUrl))
    }
    const { api, installs, logged } = setUp({ clientOptions: { fetch: send as typeof fetch } })
    let saves = 0
    installs.answer = () => (saves++, Promise.resolve(true))
    for (let i = 0; i < 2; i++) {
      const response = await press(api, form())
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(``)
    }
    expect(saves).toBe(2)
    expect(sends).toBe(2)
    expect(logged).toEqual([])
  })

  it(`skips missing or untrusted Slack response URLs`, async () => {
    const { api, installs, slack } = setUp()
    const skipped = [
      undefined,
      `bad`,
      responseUrl.replace(`https:`, `http:`),
      responseUrl.replace(`hooks.`, `user@hooks.`),
      responseUrl.replace(`.com`, `.com.example.org`),
      responseUrl.replace(`.com`, `.com:8443`),
      responseUrl.replace(`actions`, `services`),
      responseUrl + `?query`,
      responseUrl + `#fragment`,
    ]
    for (const saved of [true, false]) {
      installs.answer = () => Promise.resolve(saved)
      for (const response_url of skipped) {
        expect((await press(api, form({ response_url }))).status).toBe(200)
      }
    }
    expect(slack.calls).toEqual([])
  })

  it(`does not acknowledge a Slack answer when the store fails`, async () => {
    const { api, installs, slack } = setUp()
    installs.answer = () => Promise.reject(new Error(`offline`))
    api.onError((_error, c) => c.body(null, 500))
    expect((await press(api, form())).status).toBe(500)
    expect(slack.calls).toEqual([])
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

  it(`passes the uninstall time to the store, including on retries`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `app_uninstalled` }, 0)

    expect((await post(api, body)).status).toBe(200)
    expect((await post(api, body)).status).toBe(200)
    expect(removed).toEqual([[`team`, `T1`, 0], [`team`, `T1`, 0]])
  })

  it(`passes the revoked bots and revocation time to the store`, async () => {
    const { api, removed } = setUp()
    const body = callback({ type: `tokens_revoked`, tokens: { oauth: [`U1`], bot: [`B1`] } }, 99)

    expect((await post(api, body)).status).toBe(200)
    expect(removed).toEqual([[`bot`, `T1`, [`B1`], 99]])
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
