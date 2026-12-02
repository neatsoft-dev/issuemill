import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createKvStore, type RateLimitStore } from "@spy4x/platform/rate-limit"
import type { NewContactMessage } from "@server/jobs/contact-message.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginWithoutCookieHeaders,
  WEB_APP_URL,
} from "../_testing/mutation-requests.ts"
import { apiError } from "../_testing/api-error.ts"
import {
  CONTACT_MESSAGES_PER_IP,
  createContactRateLimit,
} from "../middlewares/contact-rate-limit.ts"
import { CONTACT_NOT_STORED, createContactMessagesRoute } from "./contact-messages.ts"

/** A new in-process store each call, standing in for the limiter's share of Valkey. */
function memoryStore(): RateLimitStore {
  const entries = new Map<string, unknown>()
  return createKvStore({
    backend: {
      get: (key) => Promise.resolve(entries.get(key)),
      set: (key, value) => Promise.resolve(void entries.set(key, value)),
      delete: (key) => Promise.resolve(void entries.delete(key)),
    },
  })
}

/** A store that fails every call, as Valkey does when it is down. */
function brokenStore(): RateLimitStore {
  const down = () => Promise.reject(new Error(`valkey down`))
  return createKvStore({ backend: { get: down, set: down, delete: down } })
}

const MESSAGE = {
  id: `0193a5e0-0000-7000-8000-000000000001`,
  name: `Ann Lee`,
  email: `ann@example.com`,
  service: `setup`,
  message: `We want our reports automated.`,
  language: `de`,
}

interface Built {
  app: ReturnType<typeof mountRoute>
  /** Every message the route stored, in order; a repeated id is not stored twice. */
  stored: NewContactMessage[]
  logged: string[]
}

function buildApp(
  { failStore = false, limitStore = memoryStore }: {
    failStore?: boolean
    limitStore?: () => RateLimitStore
  } = {},
): Built {
  const stored: NewContactMessage[] = []
  const logged: string[] = []
  const route = createContactMessagesRoute({
    webAppUrl: WEB_APP_URL,
    rateLimit: createContactRateLimit({
      store: limitStore,
      onStoreError: () => logged.push(`rate limit store failed`),
    }),
    store: (message) => {
      if (failStore) return Promise.reject(new Error(`database down`))
      if (stored.some((one) => one.id === message.id)) return Promise.resolve(false)
      stored.push(message)
      return Promise.resolve(true)
    },
    log: (line) => logged.push(line),
  })
  return { app: mountRoute(`/contact-messages`, route, null), stored, logged }
}

function send(
  app: Built["app"],
  body: unknown,
  headers: Record<string, string> = sameOriginWithoutCookieHeaders,
) {
  return app.request(`${API_URL}/contact-messages`, {
    method: `POST`,
    headers: { "x-real-ip": `203.0.113.7`, ...headers },
    body: JSON.stringify(body),
  })
}

describe(`POST /api/contact-messages`, () => {
  it(`stores a valid message and answers 202`, async () => {
    const { app, stored } = buildApp()
    const answer = await send(app, MESSAGE)
    expect(answer.status).toBe(202)
    expect(stored).toEqual([MESSAGE])
  })

  it(`stores a message without a language as one with none`, async () => {
    const { app, stored } = buildApp()
    const { language: _left, ...withoutLanguage } = MESSAGE
    expect((await send(app, withoutLanguage)).status).toBe(202)
    expect(stored[0].language).toBeNull()
  })

  it(`answers a form sent twice with success both times and stores it once`, async () => {
    const { app, stored } = buildApp()
    expect((await send(app, MESSAGE)).status).toBe(202)
    expect((await send(app, MESSAGE)).status).toBe(202)
    expect(stored).toHaveLength(1)
  })

  it(`refuses an invalid form with an error tied to each field`, async () => {
    const { app, stored } = buildApp()
    const answer = await send(app, {
      ...MESSAGE,
      name: ` `,
      email: `ann`,
      service: `gold`,
      message: `a`.repeat(5001),
    })
    expect(answer.status).toBe(400)
    const error = await apiError(answer)
    expect(error.reason).toBe(`validation`)
    expect(Object.keys(error.fields ?? {}).sort()).toEqual([`email`, `message`, `name`, `service`])
    expect(error.fields?.message?.code).toBe(`maxLength`)
    expect(stored).toEqual([])
  })

  it(`answers a filled honeypot as sent and stores nothing`, async () => {
    const { app, stored } = buildApp()
    const answer = await send(app, { ...MESSAGE, website: `https://spam.example` })
    expect(answer.status).toBe(202)
    expect(stored).toEqual([])
  })

  it(`refuses the post after ${CONTACT_MESSAGES_PER_IP} in an hour from one IP, with Retry-After`, async () => {
    const { app, stored } = buildApp()
    for (let i = 0; i < CONTACT_MESSAGES_PER_IP; i++) {
      const id = `0193a5e0-0000-7000-8000-00000000001${i}`
      expect((await send(app, { ...MESSAGE, id })).status).toBe(202)
    }
    const refused = await send(app, { ...MESSAGE, id: `0193a5e0-0000-7000-8000-000000000099` })
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get(`retry-after`))).toBeGreaterThan(0)
    expect(stored).toHaveLength(CONTACT_MESSAGES_PER_IP)
    const other = await send(app, { ...MESSAGE, id: `0193a5e0-0000-7000-8000-000000000098` }, {
      ...sameOriginWithoutCookieHeaders,
      "x-real-ip": `203.0.113.8`,
    })
    expect(other.status).toBe(202)
  })

  it(`lets a message through when the rate limit's store is down`, async () => {
    const { app, stored } = buildApp({ limitStore: brokenStore })
    expect((await send(app, MESSAGE)).status).toBe(202)
    expect(stored).toHaveLength(1)
  })

  it(`answers 500 and logs no personal data when the message cannot be stored`, async () => {
    const { app, logged } = buildApp({ failStore: true })
    const answer = await send(app, MESSAGE)
    expect(answer.status).toBe(500)
    expect((await apiError(answer)).message).toBe(CONTACT_NOT_STORED)
    expect(logged.join(`\n`)).not.toContain(MESSAGE.email)
    expect(logged.join(`\n`)).not.toContain(MESSAGE.name)
  })

  it(`refuses a post from another site`, async () => {
    const { app, stored } = buildApp()
    const answer = await send(app, MESSAGE, crossSiteHeaders)
    expect(answer.status).toBe(403)
    expect(stored).toEqual([])
  })
})
