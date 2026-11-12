import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { MiddlewareHandler } from "hono"
import type { EngineOverview } from "@domain/engine"
import { UserRole } from "@domain/identity"
import type { APIContext } from "../_types.ts"
import { buildAuthData } from "../_testing/fake-auth.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  testSessionGuards,
} from "../_testing/mutation-requests.ts"
import { createEngineRoute, ENGINE_NOT_FOUND } from "./engine.ts"
import { apiError } from "../_testing/api-error.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const overview = { now: NOW.toISOString(), empty: true } as unknown as EngineOverview

function buildApp(auth: APIContext["Variables"]["auth"] | null, failing = false) {
  const calls: unknown[] = []
  const limited: string[] = []
  const limit: MiddlewareHandler<APIContext> = async (c, next) => {
    limited.push(c.req.path)
    await next()
  }
  const route = createEngineRoute({
    auth: testSessionGuards(),
    limit,
    now: () => NOW,
    overview: (now) => {
      calls.push(now)
      return failing
        ? Promise.reject(new Error(`relation does not exist`))
        : Promise.resolve(overview)
    },
  })
  return { app: mountRoute(`/engine`, route, auth), calls, limited }
}

const get = (app: ReturnType<typeof buildApp>[`app`], headers = sameOriginHeaders) =>
  app.request(`${API_URL}/engine/overview?limit=999999&x=${`a`.repeat(2000)}`, { headers })

describe(`engine routes`, () => {
  it(`answers the overview to an operator, read as of now`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls, limited } = buildApp(operator)
    const response = await get(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(overview)
    expect(calls).toEqual([NOW])
    expect(limited).toHaveLength(1)
  })

  it(`answers 404 to a viewer and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    const response = await get(app)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 without a session and reads nothing`, async () => {
    const { app, calls } = buildApp(null)
    const response = await get(app, sameOriginWithoutCookieHeaders)

    expect(response.status).toBe(401)
    expect(calls).toEqual([])
  })

  it(`answers 500 when the read fails`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
    const { app } = buildApp(operator, true)
    const response = await get(app)

    expect(response.status).toBe(500)
  })
})
