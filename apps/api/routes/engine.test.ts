import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { MiddlewareHandler } from "hono"
import type {
  AnswerInput,
  EngineOverview,
  EngineProjectList,
  EngineRunList,
  EngineRunPage,
  EngineSpend,
  ProjectCheck,
  ProjectListRow,
  RunListRow,
} from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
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
  ANSWER_EMPTY,
  ANSWER_INVALID,
  ANSWER_NOT_FOUND,
  ANSWER_OPTION_INVALID,
  ANSWER_UNDONE,
  ASK_ANSWERED,
  ASK_NOT_WAITING,
  BUDGET_INVALID,
  budgetChanged,
  createEngineRoute,
  ENGINE_ADMIN_ONLY,
  ENGINE_NOT_FOUND,
  LEAD_LIMIT_INVALID,
  leadLimitChanged,
  PROJECT_EXISTS,
  PROJECT_NAME_INVALID,
  PROJECT_NO_CHECKOUT,
  PROJECT_NOT_FOUND,
  RUN_ENDED,
  RUN_NOT_FOUND,
  runId,
  SPEND_RANGE_INVALID,
  STOP_INVALID,
} from "./engine.ts"
import { apiError } from "../_testing/api-error.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const overview = { now: NOW.toISOString(), empty: true } as unknown as EngineOverview
const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
const run = { now: NOW.toISOString(), id: RUN_ID, status: `running` } as EngineRunPage
const seedPage = { ...overview, project: `seed` } as EngineOverview
const spendPage = { now: NOW.toISOString(), empty: true } as unknown as EngineSpend

/** A run row as long as the mirror's usually are: a queue title of 70 characters. */
const listRow = (i: number): RunListRow => ({
  id: `01a1cc62-8ac8-75b4-ba95-${String(i).padStart(12, `0`)}`,
  name: `lead`,
  mode: 3,
  issue: `spy4x/financy#${1000 + i}`,
  title: `Export the monthly report as PDF and send it to the accountant each month`,
  project: `financy`,
  status: `done`,
  startedAt: NOW.toISOString(),
  endedAt: NOW.toISOString(),
  costUsd: 12.345678,
})

/** A project row with a name as long as a repository's may be. */
const projectRow = (i: number): ProjectListRow => ({
  name: `${`p`.repeat(95)}${String(i).padStart(5, `0`)}`,
  running: 2,
  leadLimit: 3,
  queued: 17,
  needsYou: 4,
  spend7Usd: 1234.567891,
})

function buildApp(
  auth: APIContext["Variables"]["auth"] | null,
  failing = false,
  list: EngineRunList = { runs: [listRow(1)] },
  projectList: EngineProjectList = { projects: [projectRow(1)] },
) {
  const calls: unknown[] = []
  const projects: [Date, string][] = []
  const limited: string[] = []
  const limit: MiddlewareHandler<APIContext> = async (c, next) => {
    limited.push(c.req.path)
    await next()
  }
  const checks: string[] = []
  const adds: [string, { userId: number; requestId: string | null }][] = []
  const answers: [AnswerInput, { userId: number; requestId: string | null }][] = []
  const undos: [string, { userId: number; requestId: string | null }][] = []
  const stops: [string, boolean, { userId: number; requestId: string | null }, Date][] = []
  const limits = new Map([[`seed`, 2]])
  const sets: [string, number, number, { userId: number; requestId: string | null }][] = []
  let budget = 300
  const budgetSets: [number, number, { userId: number; requestId: string | null }, Date][] = []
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
    answer: (input, actor) => {
      answers.push([input, actor])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      const outcome = `askId` in input ? ANSWER_OUTCOMES[input.askId] : undefined
      return Promise.resolve(outcome ? { outcome } : { outcome: `answered`, answer: STORED })
    },
    undoAnswer: (id, actor) => {
      undos.push([id, actor])
      return Promise.resolve(
        id === GONE ? `not_found` : id === UNDONE ? `undone_already` : `undone`,
      )
    },
    stopRun: (id, now, actor, at) => {
      stops.push([id, now, actor, at])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      if (id === ENDED_RUN) return Promise.resolve({ outcome: `ended` })
      if (id !== RUN_ID) return Promise.resolve({ outcome: `not_found` })
      return Promise.resolve({ outcome: `asked`, stop: now ? STOP_NOW : GRACEFUL })
    },
    setLeadLimit: (name, value, expected, actor) => {
      sets.push([name, value, expected, actor])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      const current = limits.get(name)
      if (current === undefined) return Promise.resolve({ outcome: `not_found` })
      const change = { name, leadLimit: value, previous: current, running: 3 }
      if (value === current) return Promise.resolve({ outcome: `unchanged`, change })
      if (current !== expected) return Promise.resolve({ outcome: `changed`, current })
      limits.set(name, value)
      return Promise.resolve({ outcome: `set`, change })
    },
    setBudget: (value, expected, actor, at) => {
      budgetSets.push([value, expected, actor, at])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      const current = budget
      if (current !== expected) return Promise.resolve({ outcome: `changed`, current })
      budget = value
      const change = { budgetUsd: value, previous: current, todayMicros: 12_500_000 }
      return Promise.resolve({ outcome: value === current ? `unchanged` : `set`, change })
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
    projects: (now) => {
      calls.push([`projects`, now])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(projectList)
    },
    runs: () => {
      calls.push(`runs`)
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(list)
    },
    spend: (now, range) => {
      calls.push([`spend`, now, range])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(spendPage)
    },
    run: (id, now) => {
      calls.push([id, now])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === RUN_ID ? run : null)
    },
  })
  return {
    app: mountRoute(`/engine`, route, auth),
    calls,
    projects,
    limited,
    checks,
    adds,
    answers,
    undos,
    stops,
    sets,
    budgetSets,
  }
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
const admin = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
const getProject = (app: ReturnType<typeof buildApp>[`app`], name: string) =>
  app.request(`${API_URL}/engine/projects/${name}`, { headers: sameOriginHeaders })

const get = (app: ReturnType<typeof buildApp>[`app`], headers = sameOriginHeaders) =>
  app.request(`${API_URL}/engine/overview?limit=999999&x=${`a`.repeat(2000)}`, { headers })

const getRun = (app: ReturnType<typeof buildApp>[`app`], id: string, headers = sameOriginHeaders) =>
  app.request(`${API_URL}/engine/runs/${id}`, { headers })

const getRuns = (
  app: ReturnType<typeof buildApp>[`app`],
  query = ``,
  headers = sameOriginHeaders,
) => app.request(`${API_URL}/engine/runs${query}`, { headers })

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

  it(`answers every run to an operator, ignoring the query string`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getRuns(app, `?limit=1&status=failed`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ runs: [listRow(1)] })
    expect(calls).toEqual([`runs`])
    expect(limited).toHaveLength(1)
  })

  it(`answers 404 to a viewer asking for the runs and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    const response = await getRuns(app)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 to the runs without a session and reads nothing`, async () => {
    const { app, calls } = buildApp(null)
    expect((await getRuns(app, ``, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it(`answers 500 when the runs' read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getRuns(app)).status).toBe(500)
  })

  it(`answers 10,000 runs in under 3.5 MB of JSON`, async () => {
    const runs = Array.from({ length: 10_000 }, (_, i) => listRow(i))
    const { app } = buildApp(operator, false, { runs })
    const body = await (await getRuns(app)).text()

    expect(JSON.parse(body).runs).toHaveLength(10_000)
    expect(body.length).toBeLessThan(3_500_000)
  })
})

describe(`project list route`, () => {
  const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
  const getProjects = (
    app: ReturnType<typeof buildApp>[`app`],
    query = ``,
    headers = sameOriginHeaders,
  ) => app.request(`${API_URL}/engine/projects${query}`, { headers })

  it(`answers every project's row to an operator, read as of now, ignoring the query string`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getProjects(app, `?limit=1`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ projects: [projectRow(1)] })
    expect(calls).toEqual([[`projects`, NOW]])
    expect(limited).toHaveLength(1)
  })

  it(`answers 404 to a viewer asking for the projects and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    const response = await getProjects(app)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 to the projects without a session and reads nothing`, async () => {
    const { app, calls } = buildApp(null)
    expect((await getProjects(app, ``, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it(`answers 500 when the projects' read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getProjects(app)).status).toBe(500)
  })

  it(`answers 1,000 projects with 100-character names in under 200 KB of JSON`, async () => {
    const projects = Array.from({ length: 1_000 }, (_, i) => projectRow(i))
    const { app } = buildApp(operator, false, undefined, { projects })
    const body = await (await getProjects(app)).text()

    expect(JSON.parse(body).projects).toHaveLength(1_000)
    expect(body.length).toBeLessThan(200_000)
  })
})

describe(`add project routes`, () => {
  it(`adds a free name for an administrator and answers 201 with its repository`, async () => {
    const { app, adds, limited } = buildApp(admin)
    const response = await postProject(app, JSON.stringify({ name: `financy` }))

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ name: `financy`, repo: `spy4x/financy` })
    expect(adds).toEqual([[`financy`, { userId: 7, requestId: `req-test-1` }]])
    expect(limited).toEqual([`/api/engine/projects`])
  })

  it(`answers 409 PROJECT_EXISTS for a registered name`, async () => {
    const { app } = buildApp(admin)
    const response = await postProject(app, JSON.stringify({ name: `seed` }))

    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `PROJECT_EXISTS`,
      message: PROJECT_EXISTS,
    })
  })

  it(`answers 400 PROJECT_NO_CHECKOUT for a name with no checkout`, async () => {
    const { app } = buildApp(admin)
    const response = await postProject(app, JSON.stringify({ name: `ghost` }))

    expect(response.status).toBe(400)
    expect(await apiError(response)).toMatchObject({
      reason: `PROJECT_NO_CHECKOUT`,
      message: PROJECT_NO_CHECKOUT,
    })
  })

  it(`answers 400 PROJECT_NAME_INVALID for any body that is not one repository name, adding nothing`, async () => {
    const { app, adds } = buildApp(admin)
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
    const crossSite = buildApp(admin)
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

const ASK = `01a1cc62-8ac8-75b4-ba95-0229c4530a01`
const GONE = `01a1cc62-8ac8-75b4-ba95-0229c4530a02`
const UNDONE = `01a1cc62-8ac8-75b4-ba95-0229c4530a03`
const STORED = {
  id: `01a1cc62-8ac8-75b4-ba95-0229c4530b01`,
  kind: `answer`,
  option: `Ship today`,
  note: null,
  at: NOW.toISOString(),
} as const

/** What the fake store answers per ask id; any other id is answered. */
const ANSWER_OUTCOMES: Record<
  string,
  `not_waiting` | `answered_already` | `empty` | `option_invalid`
> = {
  [GONE]: `not_waiting`,
  [UNDONE]: `answered_already`,
  "01a1cc62-8ac8-75b4-ba95-0229c4530a04": `empty`,
  "01a1cc62-8ac8-75b4-ba95-0229c4530a05": `option_invalid`,
}

const postAnswer = (
  app: ReturnType<typeof buildApp>[`app`],
  body: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/answers`, { method: `POST`, headers, body })

const undo = (
  app: ReturnType<typeof buildApp>[`app`],
  id: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/answers/${id}`, { method: `DELETE`, headers })

describe(`answer routes`, () => {
  it(`stores an answer for an administrator and answers 201 with it`, async () => {
    const { app, answers, limited } = buildApp(admin)
    const response = await postAnswer(app, JSON.stringify({ askId: ASK, option: 0, note: ` go ` }))

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual(STORED)
    expect(answers).toEqual([[
      { askId: ASK, option: 0, note: `go` },
      { userId: 7, requestId: `req-test-1` },
    ]])
    expect(limited).toEqual([`/api/engine/answers`])
  })

  it(`passes a blocked item's Mark done on with its since as toISOString writes it`, async () => {
    const { app, answers } = buildApp(admin)
    const body = { issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00Z` }
    expect((await postAnswer(app, JSON.stringify(body))).status).toBe(201)
    expect(answers[0][0]).toEqual({ issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00.000Z` })
  })

  it(`answers each refusal of the store with its own status and reason`, async () => {
    const { app } = buildApp(admin)
    const cases = [
      [GONE, 409, `ASK_NOT_WAITING`, ASK_NOT_WAITING],
      [UNDONE, 409, `ASK_ANSWERED`, ASK_ANSWERED],
      [`01a1cc62-8ac8-75b4-ba95-0229c4530a04`, 400, `ANSWER_EMPTY`, ANSWER_EMPTY],
      [`01a1cc62-8ac8-75b4-ba95-0229c4530a05`, 400, `ANSWER_OPTION_INVALID`, ANSWER_OPTION_INVALID],
    ] as const
    for (const [askId, status, reason, message] of cases) {
      const response = await postAnswer(app, JSON.stringify({ askId, option: 3 }))
      expect(response.status, reason).toBe(status)
      expect(await apiError(response)).toMatchObject({ reason, message })
    }
  })

  it(`answers 400 ANSWER_INVALID for any body that is no answer, storing nothing`, async () => {
    const { app, answers } = buildApp(admin)
    const bodies = [
      `not json`,
      `null`,
      `{}`,
      JSON.stringify({ askId: `42` }),
      JSON.stringify({ askId: ASK, option: -1 }),
      JSON.stringify({ askId: ASK, note: `x`.repeat(2001) }),
      JSON.stringify({ askId: ASK, extra: 1 }),
      JSON.stringify({ issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00Z`, option: 0 }),
      // A valid answer padded with whitespace past the API's 64 KiB cap on a JSON body.
      `${` `.repeat(MAX_JSON_BODY_BYTES)}${JSON.stringify({ askId: ASK, option: 0 })}`,
    ]
    for (const body of bodies) {
      const response = await postAnswer(app, body)
      expect(response.status, body.slice(0, 40)).toBe(400)
      expect(await apiError(response)).toMatchObject({
        reason: `ANSWER_INVALID`,
        message: ANSWER_INVALID,
      })
    }
    expect(answers).toEqual([])
  })

  it(`answers 500 when the store fails`, async () => {
    const { app } = buildApp(admin, true)
    expect((await postAnswer(app, JSON.stringify({ askId: ASK, option: 0 }))).status).toBe(500)
  })

  it(`undoes an answer for an administrator and answers 200 with its id`, async () => {
    const { app, undos } = buildApp(admin)
    const response = await undo(app, ASK)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: ASK })
    expect(undos).toEqual([[ASK, { userId: 7, requestId: `req-test-1` }]])
  })

  it(`answers 404 to the Undo of an unknown answer or no UUID, and 409 to one undone already`, async () => {
    const { app, undos } = buildApp(admin)
    for (const id of [GONE, `42`, `%27%3B%20DROP%20TABLE%20ask_answers`]) {
      const response = await undo(app, id)
      expect(response.status, id).toBe(404)
      expect(await apiError(response)).toMatchObject({
        reason: `ANSWER_NOT_FOUND`,
        message: ANSWER_NOT_FOUND,
      })
    }
    expect(undos.map(([id]) => id)).toEqual([GONE])
    const again = await undo(app, UNDONE)
    expect(again.status).toBe(409)
    expect(await apiError(again)).toMatchObject({ reason: `ANSWER_UNDONE`, message: ANSWER_UNDONE })
  })

  it(`answers 404 to a viewer's answer or Undo, touching nothing`, async () => {
    const { app, answers, undos } = buildApp(
      buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }),
    )
    expect((await postAnswer(app, JSON.stringify({ askId: ASK, option: 0 }))).status).toBe(404)
    expect((await undo(app, ASK)).status).toBe(404)
    expect([answers, undos]).toEqual([[], []])
  })

  it(`refuses a cross-site or signed-out answer or Undo, touching nothing`, async () => {
    const crossSite = buildApp(admin)
    const body = JSON.stringify({ askId: ASK, option: 0 })
    expect((await postAnswer(crossSite.app, body, crossSiteHeaders)).status).toBe(403)
    expect((await undo(crossSite.app, ASK, crossSiteHeaders)).status).toBe(403)
    expect([crossSite.answers, crossSite.undos]).toEqual([[], []])

    const signedOut = buildApp(null)
    expect((await postAnswer(signedOut.app, body, sameOriginWithoutCookieHeaders)).status)
      .toBe(401)
    expect((await undo(signedOut.app, ASK, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect([signedOut.answers, signedOut.undos]).toEqual([[], []])
  })
})

const ENDED_RUN = `01a1cc62-8ac8-75b4-ba95-0229c4530c01`
const GRACEFUL = { askedAt: NOW.toISOString(), deadline: `2026-11-12T10:10:00.000Z`, now: false }
const STOP_NOW = { askedAt: NOW.toISOString(), deadline: null, now: true }

const postStop = (
  app: ReturnType<typeof buildApp>[`app`],
  id: string,
  body: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/runs/${id}/stop`, { method: `POST`, headers, body })

describe(`stop routes`, () => {
  it(`asks a graceful stop for an administrator and answers 202 with its deadline`, async () => {
    const { app, stops, limited } = buildApp(admin)
    const response = await postStop(app, RUN_ID, JSON.stringify({ now: false }))

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ id: RUN_ID, stop: GRACEFUL })
    expect(stops).toEqual([[RUN_ID, false, { userId: 7, requestId: `req-test-1` }, NOW]])
    expect(limited).toEqual([`/api/engine/runs/${RUN_ID}/stop`])
  })

  it(`asks a stop now and answers 202 without a deadline`, async () => {
    const { app, stops } = buildApp(admin)
    const response = await postStop(app, RUN_ID, JSON.stringify({ now: true }))

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ id: RUN_ID, stop: STOP_NOW })
    expect(stops.map(([id, now]) => [id, now])).toEqual([[RUN_ID, true]])
  })

  it(`answers 404 RUN_NOT_FOUND to an unknown run, and to no UUID without asking`, async () => {
    const { app, stops } = buildApp(admin)
    const unknown = `01a1cc62-8ac8-75b4-ba95-0229c4530c02`
    for (const id of [unknown, `42`, `%27%3B%20DROP%20TABLE%20runs`]) {
      const response = await postStop(app, id, JSON.stringify({ now: true }))
      expect(response.status, id).toBe(404)
      expect((await apiError(response)).message).toBe(RUN_NOT_FOUND)
    }
    expect(stops.map(([id]) => id)).toEqual([unknown])
  })

  it(`answers 409 RUN_ENDED to a run that is not running`, async () => {
    const { app } = buildApp(admin)
    const response = await postStop(app, ENDED_RUN, JSON.stringify({ now: false }))
    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({ reason: `RUN_ENDED`, message: RUN_ENDED })
  })

  it(`answers 400 STOP_INVALID for any body that is no stop, asking nothing`, async () => {
    const { app, stops } = buildApp(admin)
    const bodies = [
      `not json`,
      `null`,
      `{}`,
      `[]`,
      JSON.stringify({ now: `true` }),
      JSON.stringify({ now: 1 }),
      JSON.stringify({ now: true, extra: 1 }),
      // A valid stop padded with whitespace past the API's 64 KiB cap on a JSON body.
      `${` `.repeat(MAX_JSON_BODY_BYTES)}${JSON.stringify({ now: true })}`,
    ]
    for (const body of bodies) {
      const response = await postStop(app, RUN_ID, body)
      expect(response.status, body.slice(0, 40)).toBe(400)
      expect(await apiError(response)).toMatchObject({
        reason: `STOP_INVALID`,
        message: STOP_INVALID,
      })
    }
    expect(stops).toEqual([])
  })

  it(`answers 500 when the store fails`, async () => {
    const { app } = buildApp(admin, true)
    expect((await postStop(app, RUN_ID, JSON.stringify({ now: true }))).status).toBe(500)
  })

  it(`answers 404 to a viewer's stop, asking nothing`, async () => {
    const { app, stops } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    expect((await postStop(app, RUN_ID, JSON.stringify({ now: true }))).status).toBe(404)
    expect(stops).toEqual([])
  })

  it(`refuses a cross-site or signed-out stop, asking nothing`, async () => {
    const crossSite = buildApp(admin)
    const body = JSON.stringify({ now: true })
    expect((await postStop(crossSite.app, RUN_ID, body, crossSiteHeaders)).status).toBe(403)
    expect(crossSite.stops).toEqual([])
    const signedOut = buildApp(null)
    expect((await postStop(signedOut.app, RUN_ID, body, sameOriginWithoutCookieHeaders)).status)
      .toBe(401)
    expect(signedOut.stops).toEqual([])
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

describe(`spend route`, () => {
  const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
  const getSpend = (
    app: ReturnType<typeof buildApp>[`app`],
    query = ``,
    headers = sameOriginHeaders,
  ) => app.request(`${API_URL}/engine/spend${query}`, { headers })

  it(`answers the Spend page to an operator over the asked days, read as of now`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getSpend(app, `?from=2026-10-01&to=2026-10-31&limit=9`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(spendPage)
    expect(calls).toEqual([[`spend`, NOW, { from: `2026-10-01`, to: `2026-10-31` }]])
    expect(limited).toHaveLength(1)
  })

  it(`reads the current month when the query names no day`, async () => {
    const { app, calls } = buildApp(operator)
    expect((await getSpend(app)).status).toBe(200)
    expect(calls).toEqual([[`spend`, NOW, null]])
  })

  it(`accepts a range of exactly 62 days and one of a single day`, async () => {
    const { app, calls } = buildApp(operator)
    expect((await getSpend(app, `?from=2026-01-01&to=2026-03-03`)).status).toBe(200)
    expect((await getSpend(app, `?from=2026-02-28&to=2026-02-28`)).status).toBe(200)
    expect(calls).toHaveLength(2)
  })

  it(`answers 400 SPEND_RANGE_INVALID to every query that is no range of the page, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const query of [
        `?from=2026-11-01`,
        `?to=2026-11-30`,
        `?from=2026-11-30&to=2026-11-01`,
        `?from=2026-02-29&to=2026-03-01`,
        `?from=2026-13-01&to=2026-13-02`,
        `?from=2026-1-1&to=2026-1-2`,
        `?from=2026-11-01T00:00&to=2026-11-02`,
        `?from=2026-01-01&to=2026-03-04`,
        `?from=0001-01-01&to=9999-12-31`,
      ]
    ) {
      const response = await getSpend(app, query)
      expect(response.status, query).toBe(400)
      const error = await apiError(response)
      expect(error.reason, query).toBe(`SPEND_RANGE_INVALID`)
      expect(error.message, query).toBe(SPEND_RANGE_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 404 to a viewer asking for Spend and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    const response = await getSpend(app, `?from=2026-11-01&to=2026-11-30`)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 to Spend without a session and reads nothing`, async () => {
    const { app, calls } = buildApp(null)
    expect((await getSpend(app, ``, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(calls).toEqual([])
  })

  it(`answers 500 when the Spend read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getSpend(app)).status).toBe(500)
  })
})

const putLeadLimit = (
  app: ReturnType<typeof buildApp>[`app`],
  name: string,
  body: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/projects/${name}/lead-limit`, { method: `PUT`, headers, body })

const limitBody = (value: unknown, expected: unknown) => JSON.stringify({ value, expected })

describe(`lead limit route`, () => {
  it(`sets the limit for an administrator and answers the new, the previous and the running`, async () => {
    const { app, sets, limited } = buildApp(admin)
    const response = await putLeadLimit(app, `seed`, limitBody(5, 2))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: `seed`, leadLimit: 5, previous: 2, running: 3 })
    expect(sets).toEqual([[`seed`, 5, 2, { userId: 7, requestId: `req-test-1` }]])
    expect(limited).toEqual([`/api/engine/projects/seed/lead-limit`])
  })

  it(`undoes a set with the same call, the two numbers swapped`, async () => {
    const { app } = buildApp(admin)
    expect((await putLeadLimit(app, `seed`, limitBody(0, 2))).status).toBe(200)
    const undo = await putLeadLimit(app, `seed`, limitBody(2, 0))
    expect(await undo.json()).toEqual({ name: `seed`, leadLimit: 2, previous: 0, running: 3 })
  })

  it(`answers 200 with the limit unchanged when the value is the limit now`, async () => {
    const { app } = buildApp(admin)
    const response = await putLeadLimit(app, `seed`, limitBody(2, 2))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ name: `seed`, leadLimit: 2, previous: 2, running: 3 })
  })

  it(`answers 409 LEAD_LIMIT_CHANGED with the limit now when the page showed another`, async () => {
    const { app } = buildApp(admin)
    const response = await putLeadLimit(app, `seed`, limitBody(5, 4))

    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `LEAD_LIMIT_CHANGED`,
      message: leadLimitChanged(2),
      details: { current: 2 },
    })
    expect(leadLimitChanged(2)).toBe(
      `The lead limit changed since you opened this page. It's now 2. Nothing was saved.`,
    )
  })

  it(`answers 400 LEAD_LIMIT_INVALID for any body that is no whole number from 0 to 10, setting nothing`, async () => {
    const { app, sets } = buildApp(admin)
    const bodies = [
      limitBody(-1, 2),
      limitBody(11, 2),
      limitBody(2.5, 2),
      limitBody(`3`, 2),
      limitBody(null, 2),
      JSON.stringify({ expected: 2 }),
      JSON.stringify({ value: 3 }),
      limitBody(3, -1),
      limitBody(3, 1.5),
      limitBody(3, `2`),
      JSON.stringify({ value: 3, expected: 2, project: `other` }),
      `not json`,
      `null`,
      `[]`,
      // A valid body padded with whitespace past the API's 64 KiB cap on a JSON body.
      `${` `.repeat(MAX_JSON_BODY_BYTES)}${limitBody(3, 2)}`,
    ]
    for (const body of bodies) {
      const response = await putLeadLimit(app, `seed`, body)
      expect(response.status, body.slice(0, 40)).toBe(400)
      expect(await apiError(response)).toMatchObject({
        reason: `LEAD_LIMIT_INVALID`,
        message: LEAD_LIMIT_INVALID,
      })
    }
    expect(LEAD_LIMIT_INVALID).toBe(`Choose a whole number from 0 to 10. Nothing was saved.`)
    expect(sets).toEqual([])
  })

  it(`accepts the bounds 0 and 10, and an expected limit above 10`, async () => {
    const { app } = buildApp(admin)
    expect((await putLeadLimit(app, `seed`, limitBody(10, 2))).status).toBe(200)
    expect((await putLeadLimit(app, `seed`, limitBody(0, 10))).status).toBe(200)
    // A page showing a mirrored 12 reaches the store, which answers that it is not 12.
    expect((await putLeadLimit(app, `seed`, limitBody(3, 12))).status).toBe(409)
  })

  it(`answers 404 to a project without a page, and to a name no project may have, setting nothing for the latter`, async () => {
    const { app, sets } = buildApp(admin)
    const unknown = await putLeadLimit(app, `ghost`, limitBody(3, 0))
    expect(unknown.status).toBe(404)
    expect((await apiError(unknown)).message).toBe(PROJECT_NOT_FOUND)
    for (const name of [`a%20b`, `${`a`.repeat(101)}`, `%2e%2e%2fseed`]) {
      const response = await putLeadLimit(app, name, limitBody(3, 0))
      expect(response.status, name).toBe(404)
      expect((await apiError(response)).message, name).toBe(PROJECT_NOT_FOUND)
    }
    expect(sets.map(([name]) => name)).toEqual([`ghost`])
  })

  it(`answers 404 to a viewer's set, setting nothing`, async () => {
    const { app, sets } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    const response = await putLeadLimit(app, `seed`, limitBody(5, 2))
    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(sets).toEqual([])
  })

  it(`refuses a cross-site or signed-out set, setting nothing`, async () => {
    const crossSite = buildApp(admin)
    expect((await putLeadLimit(crossSite.app, `seed`, limitBody(5, 2), crossSiteHeaders)).status)
      .toBe(403)
    expect(crossSite.sets).toEqual([])
    const signedOut = buildApp(null)
    expect(
      (await putLeadLimit(signedOut.app, `seed`, limitBody(5, 2), sameOriginWithoutCookieHeaders))
        .status,
    ).toBe(401)
    expect(signedOut.sets).toEqual([])
  })

  it(`answers 500 when the store fails`, async () => {
    const { app } = buildApp(admin, true)
    expect((await putLeadLimit(app, `seed`, limitBody(5, 2))).status).toBe(500)
  })
})

const putBudget = (
  app: ReturnType<typeof buildApp>[`app`],
  body: string,
  headers: Readonly<Record<string, string>> = sameOriginHeaders,
) => app.request(`${API_URL}/engine/budget`, { method: `PUT`, headers, body })

describe(`budget route`, () => {
  it(`sets the budget for an administrator and answers the new, the previous and today's spend`, async () => {
    const { app, budgetSets, limited } = buildApp(admin)
    const response = await putBudget(app, limitBody(150, 300))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      budgetUsd: 150,
      previous: 300,
      todayMicros: 12_500_000,
    })
    expect(budgetSets).toEqual([[150, 300, { userId: 7, requestId: `req-test-1` }, NOW]])
    expect(limited).toEqual([`/api/engine/budget`])
  })

  it(`undoes a set with the same call, the two numbers swapped`, async () => {
    const { app } = buildApp(admin)
    expect((await putBudget(app, limitBody(0, 300))).status).toBe(200)
    const undo = await putBudget(app, limitBody(300, 0))
    expect(await undo.json()).toEqual({ budgetUsd: 300, previous: 0, todayMicros: 12_500_000 })
  })

  it(`answers 200 with the budget unchanged when the value is the budget now`, async () => {
    const { app } = buildApp(admin)
    const response = await putBudget(app, limitBody(300, 300))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      budgetUsd: 300,
      previous: 300,
      todayMicros: 12_500_000,
    })
  })

  it(`answers 409 BUDGET_CHANGED with the budget now when the page showed another`, async () => {
    const { app } = buildApp(admin)
    const response = await putBudget(app, limitBody(150, 200))

    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `BUDGET_CHANGED`,
      message: budgetChanged(300),
      details: { current: 300 },
    })
    expect(budgetChanged(300)).toBe(
      `The daily budget changed since you opened this page. It's now $300. Nothing was saved.`,
    )
  })

  it(`answers 400 BUDGET_INVALID for any body that is no whole number of dollars from 0 to 1000, setting nothing`, async () => {
    const { app, budgetSets } = buildApp(admin)
    const bodies = [
      limitBody(-1, 300),
      limitBody(1001, 300),
      limitBody(1.5, 300),
      limitBody(`150`, 300),
      limitBody(null, 300),
      JSON.stringify({ expected: 300 }),
      JSON.stringify({ value: 150 }),
      limitBody(150, -1),
      limitBody(150, 1.5),
      limitBody(150, `300`),
      JSON.stringify({ value: 150, expected: 300, project: `seed` }),
      `not json`,
      `null`,
      `[]`,
      // A valid body padded with whitespace past the API's 64 KiB cap on a JSON body.
      `${` `.repeat(MAX_JSON_BODY_BYTES)}${limitBody(150, 300)}`,
    ]
    for (const body of bodies) {
      const response = await putBudget(app, body)
      expect(response.status, body.slice(0, 40)).toBe(400)
      expect(await apiError(response)).toMatchObject({
        reason: `BUDGET_INVALID`,
        message: BUDGET_INVALID,
      })
    }
    expect(BUDGET_INVALID).toBe(
      `Choose a whole number of dollars from 0 to 1000. Nothing was saved.`,
    )
    expect(budgetSets).toEqual([])
  })

  it(`accepts the bounds 0 and 1000, and an expected budget above 1000`, async () => {
    const { app } = buildApp(admin)
    expect((await putBudget(app, limitBody(1000, 300))).status).toBe(200)
    expect((await putBudget(app, limitBody(0, 1000))).status).toBe(200)
    // An expected budget no page can show reaches the store, which answers that it is not that.
    expect((await putBudget(app, limitBody(5, 5000))).status).toBe(409)
  })

  it(`answers 404 to a viewer's set, setting nothing`, async () => {
    const { app, budgetSets } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    const response = await putBudget(app, limitBody(150, 300))
    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    expect(budgetSets).toEqual([])
  })

  it(`refuses a cross-site or signed-out set, setting nothing`, async () => {
    const crossSite = buildApp(admin)
    expect((await putBudget(crossSite.app, limitBody(150, 300), crossSiteHeaders)).status)
      .toBe(403)
    expect(crossSite.budgetSets).toEqual([])
    const signedOut = buildApp(null)
    expect(
      (await putBudget(signedOut.app, limitBody(150, 300), sameOriginWithoutCookieHeaders)).status,
    ).toBe(401)
    expect(signedOut.budgetSets).toEqual([])
  })

  it(`refuses an administrator who has not entered the second factor yet, setting nothing`, async () => {
    const { app, budgetSets } = buildApp(buildAuthData({
      user: { id: 7, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
      session: { secondFactor: SecondFactorStatus.Pending },
    }))
    expect((await putBudget(app, limitBody(150, 300))).status).toBe(401)
    expect(budgetSets).toEqual([])
  })

  it(`answers 500 when the store fails`, async () => {
    const { app } = buildApp(admin, true)
    expect((await putBudget(app, limitBody(150, 300))).status).toBe(500)
  })
})

/** Each engine write, with a body that succeeds for an administrator, and the status it answers. */
const WRITES: {
  name: string
  send: (app: ReturnType<typeof buildApp>[`app`], body?: string) => Response | Promise<Response>
  status: number
}[] = [
  {
    name: `POST /projects`,
    send: (app, body) => postProject(app, body ?? JSON.stringify({ name: `financy` })),
    status: 201,
  },
  {
    name: `POST /answers`,
    send: (app, body) => postAnswer(app, body ?? JSON.stringify({ askId: ASK, option: 0 })),
    status: 201,
  },
  { name: `DELETE /answers/:id`, send: (app) => undo(app, ASK), status: 200 },
  {
    name: `POST /runs/:id/stop`,
    send: (app, body) => postStop(app, RUN_ID, body ?? JSON.stringify({ now: false })),
    status: 202,
  },
  {
    name: `PUT /projects/:name/lead-limit`,
    send: (app, body) => putLeadLimit(app, `seed`, body ?? limitBody(5, 2)),
    status: 200,
  },
  {
    name: `PUT /budget`,
    send: (app, body) => putBudget(app, body ?? limitBody(150, 300)),
    status: 200,
  },
]

/** Every dependency call the fake app recorded, reads and writes alike. */
const recorded = (built: ReturnType<typeof buildApp>) =>
  [
    built.calls,
    built.projects,
    built.checks,
    built.adds,
    built.answers,
    built.undos,
    built.stops,
    built.sets,
    built.budgetSets,
  ].flat()

describe(`engine writes need the administrator role`, () => {
  const supervisor = buildAuthData({ user: { id: 7, role: UserRole.SUPERVISOR } })

  for (const write of WRITES) {
    it(`answers 403 ENGINE_ADMIN_ONLY to an operator's ${write.name}, calling nothing`, async () => {
      const built = buildApp(operator)
      const response = await write.send(built.app)
      expect(response.status).toBe(403)
      expect(await apiError(response)).toMatchObject({
        reason: `ENGINE_ADMIN_ONLY`,
        message: ENGINE_ADMIN_ONLY,
      })
      expect(recorded(built)).toEqual([])
    })
  }

  it(`refuses an operator before reading the body: a bad body is 403 too`, async () => {
    for (const write of WRITES) {
      const built = buildApp(operator)
      expect((await write.send(built.app, `not json`)).status, write.name).toBe(403)
      expect(recorded(built), write.name).toEqual([])
    }
  })

  it(`refuses a supervisor every write and lets an administrator make each`, async () => {
    for (const write of WRITES) {
      const refused = buildApp(supervisor)
      expect((await write.send(refused.app)).status, write.name).toBe(403)
      expect(recorded(refused), write.name).toEqual([])

      const allowed = buildApp(admin)
      expect((await write.send(allowed.app)).status, write.name).toBe(write.status)
    }
  })

  it(`still lets an operator and a supervisor read every page and the name check`, async () => {
    for (const reader of [operator, supervisor]) {
      const { app } = buildApp(reader)
      expect((await get(app)).status).toBe(200)
      expect((await getRuns(app)).status).toBe(200)
      expect((await getRun(app, RUN_ID)).status).toBe(200)
      expect((await getProject(app, `seed`)).status).toBe(200)
      expect((await checkName(app, `financy`)).status).toBe(200)
      expect(
        (await app.request(`${API_URL}/engine/projects`, { headers: sameOriginHeaders })).status,
      ).toBe(200)
      expect(
        (await app.request(`${API_URL}/engine/spend`, { headers: sameOriginHeaders })).status,
      ).toBe(200)
    }
  })
})
