import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { MiddlewareHandler } from "hono"
import type { EngineOverview, EngineRunPage, ProjectCheck } from "@domain/engine"
import { UserRole } from "@domain/identity"
import type { APIContext } from "../_types.ts"
import { buildAuthData } from "../_testing/fake-auth.ts"
import { MAX_JSON_BODY_BYTES } from "../services/json-body.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  testMutationGuards,
  testSessionGuards,
} from "../_testing/mutation-requests.ts"
import {
  createEngineRoute,
  ENGINE_NOT_FOUND,
  PROJECT_EXISTS,
  PROJECT_NAME_INVALID,
  PROJECT_NO_CHECKOUT,
  PROJECT_NOT_FOUND,
  RUN_NOT_FOUND,
  runId,
} from "./engine.ts"
import { apiError } from "../_testing/api-error.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const overview = { now: NOW.toISOString(), empty: true } as unknown as EngineOverview
const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
const run = { now: NOW.toISOString(), id: RUN_ID, status: `running` } as EngineRunPage
const seedPage = { ...overview, project: `seed` } as EngineOverview

function buildApp(auth: APIContext["Variables"]["auth"] | null, failing = false) {
  const calls: unknown[] = []
  const projects: [Date, string][] = []
  const limited: string[] = []
  const limit: MiddlewareHandler<APIContext> = async (c, next) => {
    limited.push(c.req.path)
    await next()
  }
  const checks: string[] = []
  const adds: [string, { userId: number; requestId: string | null }][] = []
  const route = createEngineRoute({
    auth: testSessionGuards(),
    limit,
    now: () => NOW,
    mutationGuard: testMutationGuards.signedIn,
    checkProject: (name) => {
      checks.push(name)
      return Promise.resolve(STATES[name] ?? `free`)
    },
    addProject: (name, actor) => {
      adds.push([name, actor])
      const state = STATES[name]
      return Promise.resolve(state === undefined || state === `free` ? `added` : state)
    },
    overview: (now) => {
      calls.push(now)
      return failing
        ? Promise.reject(new Error(`relation does not exist`))
        : Promise.resolve(overview)
    },
    project: (now, name) => {
      projects.push([now, name])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(name === `seed` || name === `my_repo.js-2` ? seedPage : null)
    },
    run: (id, now) => {
      calls.push([id, now])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === RUN_ID ? run : null)
    },
  })
  return { app: mountRoute(`/engine`, route, auth), calls, projects, limited, checks, adds }
}

/** What the fake registry answers per name; any other name is `free`. */
const STATES: Record<string, ProjectCheck> = { seed: `exists`, ghost: `no_checkout` }

const postProject = (
  app: ReturnType<typeof buildApp>[`app`],
  body: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/projects`, { method: `POST`, headers, body })

const checkName = (app: ReturnType<typeof buildApp>[`app`], name: string) =>
  app.request(`${API_URL}/engine/projects/${name}/check`, { headers: sameOriginHeaders })

const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
const getProject = (app: ReturnType<typeof buildApp>[`app`], name: string) =>
  app.request(`${API_URL}/engine/projects/${name}`, { headers: sameOriginHeaders })

const get = (app: ReturnType<typeof buildApp>[`app`], headers = sameOriginHeaders) =>
  app.request(`${API_URL}/engine/overview?limit=999999&x=${`a`.repeat(2000)}`, { headers })

const getRun = (app: ReturnType<typeof buildApp>[`app`], id: string, headers = sameOriginHeaders) =>
  app.request(`${API_URL}/engine/runs/${id}`, { headers })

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

  it(`answers a project's page to an operator, read as of now with the decoded name`, async () => {
    const { app, projects, limited } = buildApp(operator)
    const response = await getProject(app, `seed?limit=1`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(seedPage)
    expect(projects).toEqual([[NOW, `seed`]])
    expect(limited).toHaveLength(1)
    await getProject(app, encodeURIComponent(`my_repo.js-2`))
    expect(projects.at(-1)).toEqual([NOW, `my_repo.js-2`])
  })

  it(`answers 404 to a name no project with a page has`, async () => {
    const { app, projects } = buildApp(operator)
    const response = await getProject(app, `workspace`)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(PROJECT_NOT_FOUND)
    expect(projects).toEqual([[NOW, `workspace`]])
  })

  it(`answers 404 to a name that is not a project name and reads nothing`, async () => {
    const { app, projects } = buildApp(operator)
    for (
      const name of [
        `a`.repeat(101),
        encodeURIComponent(`seed'; DROP TABLE engine_runs; --`),
        encodeURIComponent(`../seed`),
        encodeURIComponent(`seed `),
        `%E0%A4%A`,
        `x`.repeat(100_000),
      ]
    ) {
      const response = await getProject(app, name)
      expect(response.status, name.slice(0, 40)).toBe(404)
      expect((await apiError(response)).message).toBe(PROJECT_NOT_FOUND)
    }
    expect(projects).toEqual([])
  })

  it(`answers 404 to a viewer for a project page and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, projects, limited } = buildApp(viewer)
    const response = await getProject(app, `seed`)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect([projects, limited]).toEqual([[], []])
  })

  it(`answers 500 when a project's read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getProject(app, `seed`)).status).toBe(500)
  })

  it(`answers a run's page to an operator, read as of now`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls, limited } = buildApp(operator)
    const response = await getRun(app, RUN_ID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(run)
    expect(calls).toEqual([[RUN_ID, NOW]])
    expect(limited).toHaveLength(1)
  })

  it(`answers 404 to a viewer asking for a run and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    const response = await getRun(app, RUN_ID)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 404 for a run the mirror does not hold`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls } = buildApp(operator)
    const unknown = `01a1cc62-8ac8-75b4-ba95-0229c4530fff`
    const response = await getRun(app, unknown)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(RUN_NOT_FOUND)
    expect(calls).toEqual([[unknown, NOW]])
  })

  it(`answers 404 for an id that is no UUID and reads nothing`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls } = buildApp(operator)
    for (
      const id of [
        `42`,
        `not-a-uuid`,
        `${RUN_ID}x`,
        `%27%3B%20DROP%20TABLE%20engine_runs`,
        `a`.repeat(5000),
      ]
    ) {
      const response = await getRun(app, id)
      expect(response.status).toBe(404)
      expect((await apiError(response)).message).toBe(RUN_NOT_FOUND)
    }
    expect(calls).toEqual([])
  })

  it(`answers 500 when a run's read fails`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
    const { app } = buildApp(operator, true)
    expect((await getRun(app, RUN_ID)).status).toBe(500)
  })
})

describe(`add project routes`, () => {
  it(`adds a free name for the operator and answers 201 with its repository`, async () => {
    const { app, adds, limited } = buildApp(operator)
    const response = await postProject(app, JSON.stringify({ name: `financy` }))

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ name: `financy`, repo: `spy4x/financy` })
    expect(adds).toEqual([[`financy`, { userId: 7, requestId: `req-test-1` }]])
    expect(limited).toEqual([`/api/engine/projects`])
  })

  it(`answers 409 PROJECT_EXISTS for a registered name`, async () => {
    const { app } = buildApp(operator)
    const response = await postProject(app, JSON.stringify({ name: `seed` }))

    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `PROJECT_EXISTS`,
      message: PROJECT_EXISTS,
    })
  })

  it(`answers 400 PROJECT_NO_CHECKOUT for a name with no checkout`, async () => {
    const { app } = buildApp(operator)
    const response = await postProject(app, JSON.stringify({ name: `ghost` }))

    expect(response.status).toBe(400)
    expect(await apiError(response)).toMatchObject({
      reason: `PROJECT_NO_CHECKOUT`,
      message: PROJECT_NO_CHECKOUT,
    })
  })

  it(`answers 400 PROJECT_NAME_INVALID for any body that is not one repository name, adding nothing`, async () => {
    const { app, adds } = buildApp(operator)
    const bodies = [
      `not json`,
      `null`,
      `{}`,
      JSON.stringify({ name: `..` }),
      JSON.stringify({ name: `spy4x/financy` }),
      JSON.stringify({ name: `-rf` }),
      JSON.stringify({ name: `a`.repeat(101) }),
      JSON.stringify({ name: `financy`, owner: `someone` }),
      // A valid name padded with whitespace past the API's 64 KiB cap on a JSON body.
      `${` `.repeat(MAX_JSON_BODY_BYTES)}${JSON.stringify({ name: `financy` })}`,
    ]
    for (const body of bodies) {
      const response = await postProject(app, body)
      expect(response.status).toBe(400)
      expect(await apiError(response)).toMatchObject({
        reason: `PROJECT_NAME_INVALID`,
        message: PROJECT_NAME_INVALID,
      })
    }
    expect(adds).toEqual([])
  })

  it(`answers 404 to a viewer, adding nothing`, async () => {
    const { app, adds } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    const response = await postProject(app, JSON.stringify({ name: `financy` }))
    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(adds).toEqual([])
  })

  it(`refuses a cross-site post or one without a session, adding nothing`, async () => {
    const crossSite = buildApp(operator)
    const refused = await postProject(
      crossSite.app,
      JSON.stringify({ name: `financy` }),
      crossSiteHeaders,
    )
    expect(refused.status).toBe(403)
    expect(crossSite.adds).toEqual([])

    const signedOut = buildApp(null)
    const anonymous = await postProject(
      signedOut.app,
      JSON.stringify({ name: `financy` }),
      sameOriginWithoutCookieHeaders,
    )
    expect(anonymous.status).toBe(401)
    expect(signedOut.adds).toEqual([])
  })

  it(`answers each name's state to the check as you type`, async () => {
    const { app, checks } = buildApp(operator)
    for (
      const [name, state] of [[`financy`, `free`], [`seed`, `exists`], [`ghost`, `no_checkout`]]
    ) {
      const response = await checkName(app, name)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ name, state })
    }
    expect(checks).toEqual([`financy`, `seed`, `ghost`])
  })

  it(`answers 400 PROJECT_NAME_INVALID to the check of a bad name and reads nothing`, async () => {
    const { app, checks } = buildApp(operator)
    // `..` never reaches the route: the URL parser folds `/projects/../check` into `/check`.
    for (const name of [`-rf`, `.git`, `a%20b`, `%2Fetc`, `fin%0Acy`, `a`.repeat(101)]) {
      const response = await checkName(app, name)
      expect(response.status, name.slice(0, 20)).toBe(400)
      expect((await apiError(response)).reason).toBe(`PROJECT_NAME_INVALID`)
    }
    expect(checks).toEqual([])
  })

  it(`answers 404 to a viewer's check and reads nothing`, async () => {
    const { app, checks } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    expect((await checkName(app, `financy`)).status).toBe(404)
    expect(checks).toEqual([])
  })
})

describe(`runId`, () => {
  it(`accepts a UUID of any version and refuses anything else`, () => {
    for (const id of [RUN_ID, `550e8400-e29b-41d4-a716-446655440000`, RUN_ID.toUpperCase()]) {
      expect(runId(id)).toBe(id)
    }
    for (const id of [``, `42`, `${RUN_ID} `, `{${RUN_ID}}`]) expect(runId(id)).toBeNull()
  })
})
