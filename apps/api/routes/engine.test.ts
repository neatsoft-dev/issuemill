import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { MiddlewareHandler } from "hono"
import {
  CHAT_DICTATION_MAX_BYTES,
  CHAT_DICTATION_MESSAGES,
  CHAT_IMAGE_MAX_BYTES,
  CHAT_IMAGE_MESSAGES,
  type ChatImage,
  type DigestList,
  type DigestPage,
  type EngineChat,
  type EngineChatList,
  type EngineOverview,
  type EngineProjectList,
  type EnginePushStatus,
  type EngineRunList,
  type EngineRunPage,
  type EngineSpend,
  PAUSE_REASON_MAX,
  type ProjectCheck,
  type ProjectListRow,
  type QuotaPools,
  type RunListRow,
  type WeeklyMessageList,
  type WeeklyMessagePage,
} from "@domain/engine"
import { UserRole } from "@domain/identity"
import type { APIContext } from "../_types.ts"
import { buildAuthData } from "../_testing/fake-auth.ts"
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
  CHAT_NOT_FOUND,
  CHATS_QUERY_INVALID,
  CHECK_ADMIN_ONLY,
  createEngineRoute,
  DAYS_QUERY_INVALID,
  DIGEST_NOT_FOUND,
  DIGESTS_QUERY_INVALID,
  ENGINE_NOT_FOUND,
  GROUP_NOT_FOUND,
  PROJECT_NOT_FOUND,
  PROJECTS_QUERY_INVALID,
  PUSHES_ADMIN_ONLY,
  RUN_NOT_FOUND,
  runId,
  RUNS_CURSOR_INVALID,
  RUNS_QUERY_INVALID,
  SPEND_RANGE_INVALID,
  WEEKLY_NOT_FOUND,
  WEEKLY_QUERY_INVALID,
} from "./engine.ts"
import type { ChatImageRefusal } from "@server/engine-runs/+lib.ts"
import type { DictationOutcome } from "../features/engine/dictation.ts"
import { apiError } from "../_testing/api-error.ts"
import { createRunListCursor } from "@server/engine-overview/run-list-cursor.ts"
import { runListPage } from "@domain/engine"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const runCursor = await createRunListCursor(`engine-route-test-secret-0123456789abcdef`)
const overview = { now: NOW.toISOString(), empty: true } as unknown as EngineOverview
const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
const run = { now: NOW.toISOString(), id: RUN_ID, status: `running` } as EngineRunPage
const seedPage = { ...overview, project: `seed` } as EngineOverview
const spendPage = { now: NOW.toISOString(), empty: true } as unknown as EngineSpend
const DIGEST_ID = `01a1cc62-8ac8-75b4-ba95-0000000d1937`
const OLDER_ID = `01a1cc62-8ac8-75b4-ba95-0000000d1936`
const digestList: DigestList = {
  digests: [{ id: DIGEST_ID, at: NOW.toISOString(), since: NOW.toISOString(), done: 3 }],
  next: null,
}
const digestPage: DigestPage = {
  ...digestList.digests[0],
  text: `Done: spy4x/seed#1`,
  summary: `Merged 1 issue. Nothing waits on you.`,
  previousId: OLDER_ID,
  previousAt: NOW.toISOString(),
  nextId: null,
  nextAt: null,
}
const WEEKLY_ID = `01a1cc62-8ac8-75b4-ba95-0000000d2937`
const weeklyList: WeeklyMessageList = {
  messages: [{
    id: WEEKLY_ID,
    weekStart: `2026-11-02`,
    weekEnd: `2026-11-08`,
    shippedCount: 2,
    ideaCount: 0,
    openCount: 0,
  }],
  next: null,
}
const weeklyPage: WeeklyMessagePage = {
  ...weeklyList.messages[0],
  shipped: [{ project: `seed`, features: [], otherCount: 2 }],
  checkTimes: [],
  ideas: [],
  previousId: OLDER_ID,
  previousWeekStart: `2026-10-26`,
  nextId: null,
  nextWeekStart: null,
}
const CHAT_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530c01`
const chat: EngineChat = {
  now: NOW.toISOString(),
  id: CHAT_ID,
  createdAt: NOW.toISOString(),
  context: `recent`,
  about: null,
  turns: [],
}
const chatList: EngineChatList = { now: NOW.toISOString(), chats: [], hasMore: false }

/** A run row as long as the mirror's usually are: a queue title of 70 characters. */
const listRow = (i: number): RunListRow => ({
  id: `01a1cc62-8ac8-75b4-ba95-${String(i).padStart(12, `0`)}`,
  name: `lead`,
  mode: 3,
  issue: `acme/shop#${1000 + i}`,
  title: `Export the monthly report as PDF and send it to the accountant each month`,
  project: `shop`,
  status: `done`,
  startedAt: NOW.toISOString(),
  endedAt: NOW.toISOString(),
  costMicros: 12_345_678,
})

/** A project row with a name as long as a repository's may be. */
const projectRow = (i: number): ProjectListRow => ({
  name: `${`p`.repeat(95)}${String(i).padStart(5, `0`)}`,
  running: 2,
  leadLimit: 3,
  queued: 17,
  needsYou: 4,
  spend7Micros: 1_234_567_891,
  live: true,
  group: { id: `01a1cc62-8ac8-75b4-ba95-0229c4530d01`, name: `Personal` },
})

/** The list with one project, a pause as long as a reason may be and a ceiling. */
const PROJECT_LIST: EngineProjectList = {
  projects: [projectRow(1)],
  pause: `r`.repeat(PAUSE_REASON_MAX),
  ceiling: 5,
}

/** A group the fake reads as one the person is no member of. */
const OTHER_GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530f01`

const PUSH_STATUS: EnginePushStatus = {
  state: {
    on: true,
    host: `ntfy.example.org`,
    topic: `engine-test`,
    live: false,
    reason: null,
    recordedAt: NOW.toISOString(),
  },
  test: null,
}

function buildApp(
  auth: APIContext["Variables"]["auth"] | null,
  failing = false,
  list: RunListRow[] = [listRow(1)],
  projectList: EngineProjectList = PROJECT_LIST,
  dictationOn = true,
) {
  const calls: unknown[] = []
  const projects: [Date, string][] = []
  const limited: string[] = []
  const limit: MiddlewareHandler<APIContext> = async (c, next) => {
    limited.push(c.req.path)
    await next()
  }
  const checks: string[] = []
  const live = { role: auth?.user.role ?? null }
  const images: FakeImages = { strip: STRIPPED, full: false, stored: new Map() }
  const dictation: { outcome: DictationOutcome } = { outcome: DICTATED }
  const route = createEngineRoute({
    auth: testSessionGuards(),
    mutationGuards: testMutationGuards,
    limit,
    dictate: dictationOn
      ? (userId, audio) => {
        calls.push([`dictate`, userId, audio.size, audio.type])
        return Promise.resolve(dictation.outcome)
      }
      : null,
    chatImagesFull: (userId, at) => {
      calls.push([`full`, userId, at])
      if (failing) return Promise.reject(new Error(`database unavailable`))
      return Promise.resolve(images.full)
    },
    stripChatImage: (bytes) => {
      calls.push([`strip`, bytes.length])
      return images.strip instanceof Error
        ? Promise.reject(images.strip)
        : Promise.resolve(images.strip)
    },
    keepChatImage: (userId, image, at) => {
      calls.push([`keep`, userId, image, at])
      if (images.full || images.lostRace) return Promise.resolve(null)
      images.stored.set(IMAGE_ID, { userId, attached: false, image })
      return Promise.resolve(IMAGE_ID)
    },
    chatImage: (id, userId) => {
      calls.push([`image`, id, userId])
      const row = images.stored.get(id)
      return Promise.resolve(row?.userId === userId ? row.image : null)
    },
    deleteChatImage: (id, userId) => {
      calls.push([`deleteImage`, id, userId])
      const row = images.stored.get(id)
      if (row?.userId !== userId || row.attached) return Promise.resolve(false)
      images.stored.delete(id)
      return Promise.resolve(true)
    },
    chat: (id, now, viewer) => {
      calls.push([`chat`, id, now, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === CHAT_ID ? chat : null)
    },
    chats: (now, run, viewer) => {
      calls.push([`chats`, now, run, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(chatList)
    },
    now: () => NOW,
    checkProject: (name) => {
      checks.push(name)
      return Promise.resolve(STATES[name] ?? `free`)
    },
    overview: (now, viewer, group) => {
      calls.push([now, viewer, group])
      return failing
        ? Promise.reject(new Error(`relation does not exist`))
        : Promise.resolve(group === OTHER_GROUP ? null : overview)
    },
    project: (now, name) => {
      projects.push([now, name])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(name === `seed` || name === `my_repo.js-2` ? seedPage : null)
    },
    projects: (now, _viewer, group) => {
      calls.push(group === null ? [`projects`, now] : [`projects`, now, group])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(group === OTHER_GROUP ? null : projectList)
    },
    quota: (now, viewer, group) => {
      calls.push([`quota`, now, viewer, group])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(group === OTHER_GROUP ? null : QUOTA)
    },
    runs: (request, format, language, viewer, group) => {
      calls.push([`runs`, request, format, language, viewer, group])
      if (group === OTHER_GROUP) return Promise.resolve(null)
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(runListPage(list, request, (one) => one.title ?? one.name))
    },
    runCursor,
    spend: (now, range, viewer, group) => {
      calls.push([`spend`, now, range, viewer, group])
      if (group === OTHER_GROUP) return Promise.resolve(null)
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(spendPage)
    },
    run: (id, now, viewer) => {
      calls.push([id, now, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === RUN_ID ? run : null)
    },
    days: (opts, viewer) => {
      calls.push([`days`, opts, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      if (opts.group === OTHER_DAY_GROUP) return Promise.resolve(null)
      return Promise.resolve({ days: [], next: null })
    },
    day: (date, group, viewer) => {
      calls.push([`day`, date, group, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      if (group === OTHER_DAY_GROUP) return Promise.resolve(null)
      return Promise.resolve({
        date,
        windowStart: `${date}T00:00:00.000Z`,
        windowEnd: `${date}T23:59:59.000Z`,
        previousDate: null,
        nextDate: null,
        empty: true,
        spend: {
          spendMicros: 0,
          billedCashMicros: null,
          pendingEstimateCount: 0,
          pendingEstimateMicros: 0,
          limitUsd: 0,
          heldAt: null,
          previousDaySpendMicros: null,
        },
        providers: [],
        projects: [],
        groups: [],
      })
    },
    digests: (before, viewer) => {
      calls.push([`digests`, before, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(before === null || before === DIGEST_ID ? digestList : null)
    },
    digest: (id, viewer) => {
      calls.push([`digest`, id, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === DIGEST_ID ? digestPage : null)
    },
    weeklyList: (before, viewer) => {
      calls.push([`weeklyList`, before, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(before === null || before === WEEKLY_ID ? weeklyList : null)
    },
    weekly: (id, viewer) => {
      calls.push([`weekly`, id, viewer])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(id === WEEKLY_ID ? weeklyPage : null)
    },
    pushes: () => {
      calls.push([`pushes`])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      return Promise.resolve(PUSH_STATUS)
    },
    roleOf: (userId) => {
      calls.push([`roleOf`, userId])
      return Promise.resolve(live.role)
    },
  })
  return {
    app: mountRoute(`/engine`, route, auth),
    calls,
    projects,
    limited,
    checks,
    images,
    dictation,
    live,
  }
}

const QUOTA: QuotaPools = { now: NOW.toISOString(), pools: [] }

const DICTATED: DictationOutcome = { success: true, output: { text: `Hello.`, raw: `hello` } }

const IMAGE_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530d11`
const STRIPPED: ChatImage = {
  contentType: `image/webp`,
  width: 640,
  height: 480,
  bytes: new Uint8Array([9, 8, 7]),
}

/** The fake chat images behind the route: what the strip answers next and what is kept. */
interface FakeImages {
  strip: ChatImage | ChatImageRefusal | Error
  /** Whether the person already has the most waiting images. */
  full: boolean
  lostRace?: boolean
  stored: Map<string, { userId: number; attached: boolean; image: ChatImage }>
}

/** What the fake registry answers per name; any other name is `free`. */
const STATES: Record<string, ProjectCheck> = { seed: `exists`, ghost: `no_checkout` }

const checkName = (app: ReturnType<typeof buildApp>[`app`], name: string) =>
  app.request(`${API_URL}/engine/projects/${name}/check`, { headers: sameOriginHeaders })

const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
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
  it(`answers the overview to an operator, read as of now and cut to the signed-in viewer, ignoring other keys`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls, limited } = buildApp(operator)
    const response = await get(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(overview)
    expect(calls).toEqual([[NOW, { id: 7, role: UserRole.OPERATOR }, null]])
    expect(limited).toHaveLength(1)
  })

  const getOverview = (app: ReturnType<typeof buildApp>[`app`], query: string) =>
    app.request(`${API_URL}/engine/overview${query}`, { headers: sameOriginHeaders })

  it(`reads the overview of the group asked for, of any UUID version`, async () => {
    const { app, calls } = buildApp(operator)
    const v4 = `3b241101-e2bb-4255-8caf-4136c566a962`
    const response = await getOverview(app, `?group=${RUN_ID}&x=1`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(overview)
    expect((await getOverview(app, `?group=${v4}`)).status).toBe(200)
    const viewer = { id: 7, role: UserRole.OPERATOR }
    expect(calls).toEqual([[NOW, viewer, RUN_ID], [NOW, viewer, v4]])
  })

  it(`answers 404 GROUP_NOT_FOUND to an overview of a group the person is no member of`, async () => {
    const { app } = buildApp(operator)
    const response = await getOverview(app, `?group=${OTHER_GROUP}`)

    expect(response.status).toBe(404)
    const error = await apiError(response)
    expect([error.reason, error.message]).toEqual([`GROUP_NOT_FOUND`, GROUP_NOT_FOUND])
  })

  it(`answers 400 to an overview of a group that is no UUID and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (const group of [`not-a-uuid`, ``, `${RUN_ID}x`, `x`.repeat(10_000)]) {
      const response = await getOverview(app, `?group=${group}`)
      expect(response.status).toBe(400)
      expect((await apiError(response)).message).toBe(PROJECTS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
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

  it(`answers a run's page to an operator, read as of now and cut to the signed-in viewer`, async () => {
    const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
    const { app, calls, limited } = buildApp(operator)
    const response = await getRun(app, RUN_ID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(run)
    expect(calls).toEqual([[RUN_ID, NOW, { id: 7, role: UserRole.OPERATOR }]])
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
    expect(calls).toEqual([[unknown, NOW, { id: 7, role: UserRole.OPERATOR }]])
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

  it(`answers one page of runs to an operator, with the counts and choices of every menu`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getRuns(app, `?status=done,failed&x=${`a`.repeat(2000)}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      runs: [listRow(1)],
      next: null,
      total: 1,
      counts: { status: { done: 1 }, project: { shop: 1 }, kind: { lead: 1 } },
      choices: { status: [`done`, `failed`], project: [`shop`], kind: [`lead`] },
    })
    expect(calls).toHaveLength(1)
    expect(limited).toHaveLength(1)
  })

  it(`passes the search, the filters, the period's start, the reader's format, language and viewer to the read`, async () => {
    const { app, calls } = buildApp(operator)
    const since = `2026-11-11T17:00:00.000Z`
    await getRuns(
      app,
      `?q=%23104&status=failed&project=seed&kind=plan&since=${since}&tz=Asia%2FHo_Chi_Minh&locale=ar&hour=h12&lang=ar&limit=20`,
    )

    expect(calls).toEqual([[
      `runs`,
      {
        filters: { q: `#104`, status: [`failed`], project: `seed`, kind: `plan`, period: `all` },
        since: Date.parse(since),
        limit: 20,
        after: null,
      },
      { timeZone: `Asia/Ho_Chi_Minh`, locale: `ar`, hourCycle: `h12` },
      `ar`,
      { id: 7, role: UserRole.OPERATOR },
      null,
    ]])
  })

  it(`reads in English when the query names no language`, async () => {
    const { app, calls } = buildApp(operator)
    await getRuns(app)

    expect((calls[0] as unknown[])[3]).toBe(`en`)
  })

  it(`reads 50 runs by default and cuts a larger limit to 500`, async () => {
    const { app, calls } = buildApp(operator)
    await getRuns(app)
    await getRuns(app, `?limit=999999`)

    expect(calls.map((call) => (call as [string, { limit: number }])[1].limit)).toEqual([50, 500])
  })

  it(`follows next to the rows after the last one shown, and answers no next on the last page`, async () => {
    const runs = Array.from({ length: 5 }, (_, i) => listRow(i))
    const { app } = buildApp(operator, false, runs)
    const first = await (await getRuns(app, `?limit=3`)).json() as EngineRunList
    const second = await (await getRuns(app, `?limit=3&cursor=${first.next}`))
      .json() as EngineRunList

    expect(first.runs.map((one) => one.id)).toEqual([4, 3, 2].map((i) => listRow(i).id))
    expect(typeof first.next).toBe(`string`)
    expect(second.runs.map((one) => one.id)).toEqual([1, 0].map((i) => listRow(i).id))
    expect(second.next).toBeNull()
    expect(second.total).toBe(5)
  })

  it(`answers 400 to a query it does not take, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const query of [
        `?q=${`x`.repeat(201)}`,
        `?since=yesterday`,
        `?tz=Mars%2FOlympus`,
        `?locale=not%20a%20tag!`,
        `?hour=h11`,
        `?lang=xx`,
        `?lang=%3Cb%3E`,
        `?lang=`,
        `?limit=0`,
        `?limit=ten`,
      ]
    ) {
      const response = await getRuns(app, query)
      expect(response.status).toBe(400)
      expect((await apiError(response)).message).toBe(RUNS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 400 to a cursor that was altered or issued to someone else, and reads nothing`, async () => {
    const runs = Array.from({ length: 3 }, (_, i) => listRow(i))
    const { app: owner } = buildApp(operator, false, runs)
    const { next } = await (await getRuns(owner, `?limit=1`)).json() as EngineRunList
    const other = buildAuthData({ user: { id: 8, role: UserRole.OPERATOR } })
    const { app, calls } = buildApp(other, false, runs)

    for (const cursor of [next!, `${next!.slice(0, -2)}AA`, `garbage`]) {
      const response = await getRuns(app, `?cursor=${encodeURIComponent(cursor)}`)
      expect(response.status).toBe(400)
      expect((await apiError(response)).message).toBe(RUNS_CURSOR_INVALID)
    }
    expect(calls).toEqual([])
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

  it(`answers one page of 10,000 runs, not every run: under 20 KB, and 170 KB at the largest page`, async () => {
    const runs = Array.from({ length: 10_000 }, (_, i) => listRow(i))
    const { app } = buildApp(operator, false, runs)
    const body = await (await getRuns(app)).text()
    const largest = await (await getRuns(app, `?limit=500`)).text()

    expect(JSON.parse(body).runs).toHaveLength(50)
    expect(JSON.parse(body).total).toBe(10_000)
    expect(body.length).toBeLessThan(20_000)
    expect(JSON.parse(largest).runs).toHaveLength(500)
    expect(largest.length).toBeLessThan(170_000)
  })
})

describe(`weekly quota route`, () => {
  const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
  const getQuota = (app: ReturnType<typeof buildApp>[`app`], query = ``) =>
    app.request(`${API_URL}/engine/quota${query}`, { headers: sameOriginHeaders })

  it(`answers an operator's allowances as of one server time, of every group or the one asked for`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getQuota(app)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(QUOTA)
    expect((await getQuota(app, `?group=${RUN_ID}`)).status).toBe(200)
    const viewer = { id: 7, role: UserRole.OPERATOR }
    expect(calls).toEqual([[`quota`, NOW, viewer, null], [`quota`, NOW, viewer, RUN_ID]])
    expect(limited).toHaveLength(2)
  })

  it(`answers 404 to a group the person is no member of, and 400 without a read to no UUID`, async () => {
    const { app, calls } = buildApp(operator)
    const hidden = await getQuota(app, `?group=${OTHER_GROUP}`)
    expect([hidden.status, (await apiError(hidden)).reason]).toEqual([404, `GROUP_NOT_FOUND`])
    calls.length = 0
    const invalid = await getQuota(app, `?group=x`)
    expect([invalid.status, (await apiError(invalid)).message])
      .toEqual([400, PROJECTS_QUERY_INVALID])
    expect(calls).toEqual([])
  })

  it(`answers 404 without a read below operator`, async () => {
    const { app, calls } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    expect((await getQuota(app)).status).toBe(404)
    expect(calls).toEqual([])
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
    const body = await response.json()
    expect(body).toEqual(PROJECT_LIST)
    expect(`account` in body.projects[0]).toBe(false)
    expect(body.projects[0].group).toEqual(PROJECT_LIST.projects[0].group)
    expect(calls).toEqual([[`projects`, NOW]])
    expect(limited).toHaveLength(1)
  })

  it(`reads the projects of the group asked for, of any UUID version`, async () => {
    const { app, calls } = buildApp(operator)
    const v4 = `3b241101-e2bb-4255-8caf-4136c566a962`
    const response = await getProjects(app, `?group=${RUN_ID}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(PROJECT_LIST)
    expect((await getProjects(app, `?group=${v4}`)).status).toBe(200)
    expect(calls).toEqual([[`projects`, NOW, RUN_ID], [`projects`, NOW, v4]])
  })

  it(`answers 404 GROUP_NOT_FOUND to a group the person is no member of, without saying nothing was saved`, async () => {
    const { app } = buildApp(operator)
    const response = await getProjects(app, `?group=${OTHER_GROUP}`)

    expect(response.status).toBe(404)
    const error = await apiError(response)
    expect([error.reason, error.message]).toEqual([`GROUP_NOT_FOUND`, GROUP_NOT_FOUND])
    expect(error.message).not.toContain(`Nothing was saved`)
  })

  it(`answers 400 to a group that is no UUID and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (const group of [`not-a-uuid`, ``, `${RUN_ID}x`, `x`.repeat(10_000)]) {
      const response = await getProjects(app, `?group=${group}`)
      expect(response.status).toBe(400)
      expect((await apiError(response)).message).toBe(PROJECTS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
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

  it(`answers 1,000 projects with 100-character names and their groups in under 300 KB of JSON`, async () => {
    const projects = Array.from({ length: 1_000 }, (_, i) => projectRow(i))
    const { app } = buildApp(operator, false, undefined, { ...PROJECT_LIST, projects })
    const body = await (await getProjects(app)).text()

    expect(JSON.parse(body).projects).toHaveLength(1_000)
    expect(body.length).toBeLessThan(300_000)
  })
})

describe(`add project check`, () => {
  const admin = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })

  it(`answers each name's state to an administrator's check as you type`, async () => {
    const { app, checks } = buildApp(admin)
    for (
      const [name, state] of [[`shop`, `free`], [`seed`, `exists`], [`ghost`, `no_checkout`]]
    ) {
      const response = await checkName(app, name)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ name, state })
    }
    expect(checks).toEqual([`shop`, `seed`, `ghost`])
  })

  it(`answers 400 PROJECT_NAME_INVALID to the check of a bad name and reads nothing`, async () => {
    const { app, checks } = buildApp(admin)
    // `..` never reaches the route: the URL parser folds `/projects/../check` into `/check`.
    for (const name of [`-rf`, `.git`, `a%20b`, `%2Fetc`, `fin%0Acy`, `a`.repeat(101)]) {
      const response = await checkName(app, name)
      expect(response.status, name.slice(0, 20)).toBe(400)
      expect((await apiError(response)).reason).toBe(`PROJECT_NAME_INVALID`)
    }
    expect(checks).toEqual([])
  })

  it(`answers 403 ENGINE_ADMIN_ONLY below administrator, for any name, and reads nothing`, async () => {
    for (const role of [UserRole.OPERATOR, UserRole.SUPERVISOR]) {
      const { app, calls, checks } = buildApp(buildAuthData({ user: { id: 7, role } }))
      for (const name of [`seed`, `shop`, `-rf`]) {
        const response = await checkName(app, name)
        expect(response.status, `${role} ${name}`).toBe(403)
        expect(await apiError(response)).toMatchObject({
          message: CHECK_ADMIN_ONLY,
          reason: `ENGINE_ADMIN_ONLY`,
        })
      }
      expect(checks).toEqual([])
      expect(calls).toEqual([[`roleOf`, 7], [`roleOf`, 7], [`roleOf`, 7]])
    }
  })

  it(`answers 404 to a viewer's check and reads nothing`, async () => {
    const { app, checks } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    expect((await checkName(app, `shop`)).status).toBe(404)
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

describe(`spend route`, () => {
  const operator = buildAuthData({ user: { id: 7, role: UserRole.OPERATOR } })
  const getSpend = (
    app: ReturnType<typeof buildApp>[`app`],
    query = ``,
    headers = sameOriginHeaders,
  ) => app.request(`${API_URL}/engine/spend${query}`, { headers })

  for (const [name, get] of [[`Runs`, getRuns], [`Spend`, getSpend]] as const) {
    it(`passes the selected group to ${name} and refuses a missing membership`, async () => {
      const { app, calls } = buildApp(operator)
      expect((await get(app, `?group=${RUN_ID}`)).status).toBe(200)
      expect((calls[0] as unknown[]).at(-1)).toBe(RUN_ID)
      const response = await get(app, `?group=${OTHER_GROUP}`)
      expect(response.status).toBe(404)
      expect((await apiError(response)).reason).toBe(`GROUP_NOT_FOUND`)
    })

    it(`rejects an invalid group before reading ${name}`, async () => {
      const { app, calls } = buildApp(operator)
      for (const group of [``, `bad`]) {
        expect((await get(app, `?group=${group}`)).status).toBe(400)
      }
      expect(calls).toEqual([])
    })
  }

  it(`answers the Spend page to an operator over the asked days, read as of now for that operator`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getSpend(app, `?from=2026-10-01&to=2026-10-31&limit=9`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(spendPage)
    expect(calls).toEqual([
      [
        `spend`,
        NOW,
        { from: `2026-10-01`, to: `2026-10-31` },
        { id: 7, role: UserRole.OPERATOR },
        null,
      ],
    ])
    expect(limited).toHaveLength(1)
  })

  it(`reads the current month when the query names no day`, async () => {
    const { app, calls } = buildApp(operator)
    expect((await getSpend(app)).status).toBe(200)
    expect(calls).toEqual([[`spend`, NOW, null, { id: 7, role: UserRole.OPERATOR }, null]])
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

describe(`engine reads`, () => {
  const supervisor = buildAuthData({ user: { id: 7, role: UserRole.SUPERVISOR } })

  it(`serves no write: the old write paths are operations now and answer 404`, async () => {
    const admin = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
    const writes = [
      [`POST`, `/engine/projects`, { name: `shop` }],
      [`PUT`, `/engine/projects/seed/lead-limit`, { value: 5, expected: 2 }],
      [`PUT`, `/engine/budget`, { value: 150, expected: 300 }],
    ] as const
    for (const [method, path, body] of writes) {
      const built = buildApp(admin)
      const response = await built.app.request(`${API_URL}${path}`, {
        method,
        headers: sameOriginHeaders,
        body: JSON.stringify(body),
      })
      expect(response.status, path).toBe(404)
      expect([built.calls, built.projects, built.checks].flat(), path).toEqual([])
    }
  })

  it(`lets an operator and a supervisor read every page`, async () => {
    for (const reader of [operator, supervisor]) {
      const { app } = buildApp(reader)
      expect((await get(app)).status).toBe(200)
      expect((await getRuns(app)).status).toBe(200)
      expect((await getRun(app, RUN_ID)).status).toBe(200)
      expect((await getDigests(app)).status).toBe(200)
      expect((await getDigest(app, DIGEST_ID)).status).toBe(200)
      expect((await getProject(app, `seed`)).status).toBe(200)
      expect(
        (await app.request(`${API_URL}/engine/projects`, { headers: sameOriginHeaders })).status,
      ).toBe(200)
      expect(
        (await app.request(`${API_URL}/engine/spend`, { headers: sameOriginHeaders })).status,
      ).toBe(200)
    }
  })
})

const getDigests = (
  app: ReturnType<typeof buildApp>[`app`],
  query = ``,
  headers = sameOriginHeaders,
) => app.request(`${API_URL}/engine/digests${query}`, { headers })

const getDigest = (
  app: ReturnType<typeof buildApp>[`app`],
  id: string,
  headers = sameOriginHeaders,
) => app.request(`${API_URL}/engine/digests/${id}`, { headers })

const OTHER_DAY_GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d99`

describe(`day routes`, () => {
  const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })

  it(`answers the days list to an operator and passes group and before`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await app.request(
      `${API_URL}/engine/days?before=2026-06-10&group=${digestList.digests[0].id}`,
      { headers: sameOriginHeaders },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ days: [], next: null })
    expect(calls).toEqual([[
      `days`,
      { group: digestList.digests[0].id, before: `2026-06-10` },
      { id: 7, role: UserRole.OPERATOR },
    ]])
  })

  it(`answers 400 to invalid dates or group ids and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const path of [
        `/engine/days?before=2026-02-30`,
        `/engine/days?group=not-a-uuid`,
        `/engine/days/2026-02-30`,
        `/engine/days/abc`,
        `/engine/days/2026-06-09?group=bad`,
      ]
    ) {
      const response = await app.request(`${API_URL}${path}`, { headers: sameOriginHeaders })
      expect(response.status, path).toBe(400)
      expect((await apiError(response)).message).toBe(DAYS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 404 GROUP_NOT_FOUND when group is outside viewer scope`, async () => {
    const { app } = buildApp(operator)
    const listRes = await app.request(`${API_URL}/engine/days?group=${OTHER_DAY_GROUP}`, {
      headers: sameOriginHeaders,
    })
    expect([listRes.status, (await apiError(listRes)).reason]).toEqual([404, `GROUP_NOT_FOUND`])

    const dayRes = await app.request(`${API_URL}/engine/days/2026-06-09?group=${OTHER_DAY_GROUP}`, {
      headers: sameOriginHeaders,
    })
    expect([dayRes.status, (await apiError(dayRes)).reason]).toEqual([404, `GROUP_NOT_FOUND`])
  })

  it(`answers 404 to non-operator and 401 without session`, async () => {
    const viewerApp = buildApp(viewer).app
    expect(
      (await viewerApp.request(`${API_URL}/engine/days`, { headers: sameOriginHeaders })).status,
    ).toBe(404)
    expect(
      (await viewerApp.request(`${API_URL}/engine/days/2026-06-09`, { headers: sameOriginHeaders }))
        .status,
    ).toBe(404)

    const anonApp = buildApp(null).app
    expect(
      (await anonApp.request(`${API_URL}/engine/days`, { headers: sameOriginHeaders })).status,
    ).toBe(401)
    expect(
      (await anonApp.request(`${API_URL}/engine/days/2026-06-09`, { headers: sameOriginHeaders }))
        .status,
    ).toBe(401)
  })
})

describe(`digest routes`, () => {
  const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })

  it(`answers the newest page of digests to an operator`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getDigests(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(digestList)
    expect(calls).toEqual([[`digests`, null, { id: 7, role: UserRole.OPERATOR }]])
    expect(limited).toHaveLength(1)
  })

  it(`passes before to the read for the next page, ignoring other keys`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getDigests(app, `?before=${DIGEST_ID}&limit=999`)

    expect(response.status).toBe(200)
    expect(calls).toEqual([[`digests`, DIGEST_ID, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 400 to a before that is no UUID, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const before of [``, `1`, `x`.repeat(100_000), encodeURIComponent(`' OR 1=1 --`), `%E0%A4%A`]
    ) {
      const response = await getDigests(app, `?before=${before}`)
      expect(response.status, before.slice(0, 40)).toBe(400)
      expect((await apiError(response)).message).toBe(DIGESTS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 400 to a before that names no digest`, async () => {
    const { app } = buildApp(operator)
    const response = await getDigests(app, `?before=${OLDER_ID}`)

    expect(response.status).toBe(400)
    expect((await apiError(response)).message).toBe(DIGESTS_QUERY_INVALID)
  })

  it(`answers one digest's page to an operator`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getDigest(app, DIGEST_ID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(digestPage)
    expect(calls).toEqual([[`digest`, DIGEST_ID, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 404 Digest not found to an unknown digest`, async () => {
    const { app } = buildApp(operator)
    const response = await getDigest(app, OLDER_ID)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(DIGEST_NOT_FOUND)
  })

  it(`answers 404 Digest not found to an id that is no UUID, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (const id of [`abc`, `x`.repeat(100_000), encodeURIComponent(`../overview`)]) {
      const response = await getDigest(app, id)
      expect(response.status, id.slice(0, 40)).toBe(404)
      expect((await apiError(response)).message).toBe(DIGEST_NOT_FOUND)
    }
    expect(calls).toEqual([])
  })

  it(`answers 404 to a viewer asking for the list or a digest, with no digest data`, async () => {
    const { app, calls, limited } = buildApp(viewer)
    for (const response of [await getDigests(app), await getDigest(app, DIGEST_ID)]) {
      expect(response.status).toBe(404)
      const body = await response.text()
      expect(JSON.parse(body).error.message).toBe(ENGINE_NOT_FOUND)
      expect(body).not.toContain(DIGEST_ID)
    }
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 without a session, with no digest data`, async () => {
    const { app, calls } = buildApp(null)
    for (
      const response of [
        await getDigests(app, ``, sameOriginWithoutCookieHeaders),
        await getDigest(app, DIGEST_ID, sameOriginWithoutCookieHeaders),
      ]
    ) {
      expect(response.status).toBe(401)
      expect(await response.text()).not.toContain(DIGEST_ID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 500 when a digest read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getDigests(app)).status).toBe(500)
    expect((await getDigest(app, DIGEST_ID)).status).toBe(500)
  })
})

const getWeeklyList = (
  app: ReturnType<typeof buildApp>[`app`],
  query = ``,
  headers = sameOriginHeaders,
) => app.request(`${API_URL}/engine/weekly${query}`, { headers })

const getWeekly = (
  app: ReturnType<typeof buildApp>[`app`],
  id: string,
  headers = sameOriginHeaders,
) => app.request(`${API_URL}/engine/weekly/${id}`, { headers })

describe(`weekly message routes`, () => {
  const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })

  it(`answers the newest page of weekly messages to an operator`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getWeeklyList(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(weeklyList)
    expect(calls).toEqual([[`weeklyList`, null, { id: 7, role: UserRole.OPERATOR }]])
    expect(limited).toHaveLength(1)
  })

  it(`passes before to the read for the next page, ignoring other keys`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getWeeklyList(app, `?before=${WEEKLY_ID}&limit=999`)

    expect(response.status).toBe(200)
    expect(calls).toEqual([[`weeklyList`, WEEKLY_ID, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 400 to a before that is no UUID, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const before of [``, `1`, `x`.repeat(100_000), encodeURIComponent(`' OR 1=1 --`), `%E0%A4%A`]
    ) {
      const response = await getWeeklyList(app, `?before=${before}`)
      expect(response.status, before.slice(0, 40)).toBe(400)
      expect((await apiError(response)).message).toBe(WEEKLY_QUERY_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 400 to a before that names no message`, async () => {
    const { app } = buildApp(operator)
    const response = await getWeeklyList(app, `?before=${OLDER_ID}`)

    expect(response.status).toBe(400)
    expect((await apiError(response)).message).toBe(WEEKLY_QUERY_INVALID)
  })

  it(`answers one weekly message's page to an operator`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getWeekly(app, WEEKLY_ID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(weeklyPage)
    expect(calls).toEqual([[`weekly`, WEEKLY_ID, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 404 Weekly message not found to an unknown message`, async () => {
    const { app } = buildApp(operator)
    const response = await getWeekly(app, OLDER_ID)

    expect(response.status).toBe(404)
    expect((await apiError(response)).message).toBe(WEEKLY_NOT_FOUND)
  })

  it(`answers 404 Weekly message not found to an id that is no UUID, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (const id of [`abc`, `x`.repeat(100_000), encodeURIComponent(`../overview`)]) {
      const response = await getWeekly(app, id)
      expect(response.status, id.slice(0, 40)).toBe(404)
      expect((await apiError(response)).message).toBe(WEEKLY_NOT_FOUND)
    }
    expect(calls).toEqual([])
  })

  it(`answers 404 to a viewer asking for the list or a message, with no message data`, async () => {
    const { app, calls, limited } = buildApp(viewer)
    for (const response of [await getWeeklyList(app), await getWeekly(app, WEEKLY_ID)]) {
      expect(response.status).toBe(404)
      const body = await response.text()
      expect(JSON.parse(body).error.message).toBe(ENGINE_NOT_FOUND)
      expect(body).not.toContain(WEEKLY_ID)
    }
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers 401 without a session, with no message data`, async () => {
    const { app, calls } = buildApp(null)
    for (
      const response of [
        await getWeeklyList(app, ``, sameOriginWithoutCookieHeaders),
        await getWeekly(app, WEEKLY_ID, sameOriginWithoutCookieHeaders),
      ]
    ) {
      expect(response.status).toBe(401)
      expect(await response.text()).not.toContain(WEEKLY_ID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 500 when a weekly read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getWeeklyList(app)).status).toBe(500)
    expect((await getWeekly(app, WEEKLY_ID)).status).toBe(500)
  })
})

describe(`engine chat reads`, () => {
  const getChat = (app: ReturnType<typeof buildApp>[`app`], id: string) =>
    app.request(`${API_URL}/engine/chats/${id}`, { headers: sameOriginHeaders })
  const getChats = (app: ReturnType<typeof buildApp>[`app`], query = ``) =>
    app.request(`${API_URL}/engine/chats${query}`, { headers: sameOriginHeaders })

  it(`answers a chat to an operator, read as of now and cut to the signed-in viewer`, async () => {
    const { app, calls, limited } = buildApp(operator)
    const response = await getChat(app, CHAT_ID)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(chat)
    expect(calls).toEqual([[`chat`, CHAT_ID, NOW, { id: 7, role: UserRole.OPERATOR }]])
    expect(limited).toHaveLength(1)
  })

  it(`answers 404 CHAT_NOT_FOUND for a chat that does not exist`, async () => {
    const { app, calls } = buildApp(operator)
    const unknown = `01a1cc62-8ac8-75b4-ba95-0229c4530cff`
    const response = await getChat(app, unknown)

    expect(response.status).toBe(404)
    const error = await apiError(response)
    expect(error.message).toBe(CHAT_NOT_FOUND)
    expect(error.reason).toBe(`CHAT_NOT_FOUND`)
    expect(calls).toEqual([[`chat`, unknown, NOW, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 404 CHAT_NOT_FOUND for a chat id that is no UUID and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (const id of [`42`, `${CHAT_ID}x`, `%27%3B%20DROP%20TABLE%20chats`, `a`.repeat(5000)]) {
      const response = await getChat(app, id)
      expect(response.status, id).toBe(404)
      expect((await apiError(response)).message, id).toBe(CHAT_NOT_FOUND)
    }
    expect(calls).toEqual([])
  })

  it(`answers 404 to a viewer asking for a chat or the chats, and reads nothing`, async () => {
    const viewer = buildAuthData({ user: { id: 7, role: UserRole.VIEWER } })
    const { app, calls, limited } = buildApp(viewer)
    for (const response of [await getChat(app, CHAT_ID), await getChats(app)]) {
      expect(response.status).toBe(404)
      expect((await apiError(response)).message).toBe(ENGINE_NOT_FOUND)
    }
    expect(calls).toEqual([])
    expect(limited).toEqual([])
  })

  it(`answers the chats of the signed-in viewer to an operator when no run is given`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getChats(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(chatList)
    expect(calls).toEqual([[`chats`, NOW, null, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`passes the run asked about to the chats' read`, async () => {
    const { app, calls } = buildApp(operator)
    const response = await getChats(app, `?run=${RUN_ID}`)

    expect(response.status).toBe(200)
    expect(calls).toEqual([[`chats`, NOW, RUN_ID, { id: 7, role: UserRole.OPERATOR }]])
  })

  it(`answers 400 CHATS_QUERY_INVALID to a run that is no UUID or another key, and reads nothing`, async () => {
    const { app, calls } = buildApp(operator)
    for (
      const query of [
        `?run=42`,
        `?run=`,
        `?run=${RUN_ID}&limit=5`,
        `?q=x`,
        `?run=${`a`.repeat(5000)}`,
      ]
    ) {
      const response = await getChats(app, query)
      expect(response.status, query).toBe(400)
      expect((await apiError(response)).message, query).toBe(CHATS_QUERY_INVALID)
    }
    expect(calls).toEqual([])
  })

  it(`answers 500 when a chat's or the chats' read fails`, async () => {
    const { app } = buildApp(operator, true)
    expect((await getChat(app, CHAT_ID)).status).toBe(500)
    expect((await getChats(app)).status).toBe(500)
  })
})

describe(`push status route`, () => {
  const getPushes = (app: ReturnType<typeof buildApp>[`app`], headers = sameOriginHeaders) =>
    app.request(`${API_URL}/engine/pushes`, { headers })

  it(`answers the recorded push state to an administrator, with their role read live`, async () => {
    const { app, calls } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.ADMIN } }))
    const response = await getPushes(app)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(PUSH_STATUS)
    expect(calls).toEqual([[`roleOf`, 7], [`pushes`]])
  })

  it(`answers 403 ENGINE_ADMIN_ONLY below administrator and reads nothing`, async () => {
    for (const role of [UserRole.OPERATOR, UserRole.SUPERVISOR]) {
      const { app, calls } = buildApp(buildAuthData({ user: { id: 7, role } }))
      const response = await getPushes(app)

      expect(response.status, String(role)).toBe(403)
      expect(await apiError(response)).toMatchObject({
        message: PUSHES_ADMIN_ONLY,
        reason: `ENGINE_ADMIN_ONLY`,
      })
      expect(calls).toEqual([[`roleOf`, 7]])
    }
  })

  it(`answers 404 to a viewer and 401 without a session, reading nothing`, async () => {
    const viewer = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    expect((await getPushes(viewer.app)).status).toBe(404)
    expect(viewer.calls).toEqual([])
    const signedOut = buildApp(null)
    expect((await getPushes(signedOut.app, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(signedOut.calls).toEqual([])
  })

  it(`answers 500 when the read fails`, async () => {
    const { app } = buildApp(buildAuthData({ user: { id: 7, role: UserRole.ADMIN } }), true)
    expect((await getPushes(app)).status).toBe(500)
  })
})

describe(`chat image routes`, () => {
  type TestApp = ReturnType<typeof buildApp>[`app`]
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]
  const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]
  const WEBP = [...`RIFF`, 0, 0, 0, 0, ...`WEBP`].map((one) =>
    typeof one === `string` ? one.charCodeAt(0) : one
  )
  const upload = (
    app: TestApp,
    body: BodyInit | null,
    headers: Record<string, string> = { "content-type": `image/png` },
  ) =>
    app.request(`${API_URL}/engine/chat-images`, {
      method: `POST`,
      headers: { ...sameOriginHeaders, ...headers },
      body,
    })
  const png = () => new Uint8Array(PNG)
  const asOther = (images: FakeImages, attached = false) =>
    images.stored.set(IMAGE_ID, { userId: 99, attached, image: STRIPPED })
  const itemUrl = `${API_URL}/engine/chat-images/${IMAGE_ID}`

  const admin = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
  const admitted = [[`roleOf`, 7], [`full`, 7, NOW]]

  it(`refuses an operator and a demoted administrator before processing an upload`, async () => {
    for (const auth of [operator, admin]) {
      const { app, calls, live } = buildApp(auth)
      live.role = UserRole.OPERATOR
      const response = await upload(app, png())
      expect(response.status).toBe(403)
      expect((await apiError(response)).reason).toBe(`ENGINE_ADMIN_ONLY`)
      expect(calls).toEqual([[`roleOf`, 7]])
    }
  })

  it(`skips conversion and storage if the pending count fails`, async () => {
    const { app, calls } = buildApp(admin, true)
    expect((await upload(app, png())).status).toBe(500)
    expect(calls).toEqual(admitted)
  })

  it(`keeps the stripped image of a real PNG, JPEG or WebP and answers 201 with its id and size`, async () => {
    for (const [type, bytes] of [[`image/png`, PNG], [`image/jpeg`, JPEG], [`image/webp`, WEBP]]) {
      const { app, calls, limited } = buildApp(admin)
      const response = await upload(app, new Uint8Array(bytes as number[]), {
        "content-type": type as string,
      })

      expect(response.status, type as string).toBe(201)
      expect(await response.json()).toEqual({ id: IMAGE_ID, width: 640, height: 480 })
      expect(calls).toEqual([...admitted, [`strip`, 12], [`keep`, 7, STRIPPED, NOW]])
      expect(limited).toHaveLength(1)
    }
  })

  it(`answers 415 CHAT_IMAGE_TYPE for a missing or other type without checking the cap`, async () => {
    for (const type of [`text/plain`, `image/gif`, `image/svg+xml`, `application/json`, ``]) {
      const { app, calls } = buildApp(admin)
      const response = await upload(app, png(), { "content-type": type })

      expect(response.status, type).toBe(415)
      expect(await apiError(response)).toMatchObject({
        reason: `CHAT_IMAGE_TYPE`,
        message: CHAT_IMAGE_MESSAGES.CHAT_IMAGE_TYPE,
      })
      expect(calls, type).toEqual([[`roleOf`, 7]])
    }
  })

  it(`answers 413 CHAT_IMAGE_TOO_LARGE for a declared size over the cap without reading the body`, async () => {
    const { app, calls } = buildApp(admin)
    const response = await upload(app, png(), {
      "content-type": `image/png`,
      "content-length": String(CHAT_IMAGE_MAX_BYTES + 1),
    })

    expect(response.status).toBe(413)
    expect((await apiError(response)).reason).toBe(`CHAT_IMAGE_TOO_LARGE`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 413 CHAT_IMAGE_TOO_LARGE for a body over the cap that declared no size`, async () => {
    const { app, calls } = buildApp(admin)
    const chunk = new Uint8Array(1024 * 1024)
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > CHAT_IMAGE_MAX_BYTES / chunk.length) return controller.close()
        controller.enqueue(chunk)
      },
    })
    const response = await app.request(`${API_URL}/engine/chat-images`, {
      method: `POST`,
      headers: { ...sameOriginHeaders, "content-type": `image/png` },
      body,
      // @ts-expect-error Deno's `RequestInit` has no `duplex`, a streamed body needs it.
      duplex: `half`,
    })

    expect(response.status).toBe(413)
    expect((await apiError(response)).reason).toBe(`CHAT_IMAGE_TOO_LARGE`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 400 when the body breaks off before it is whole`, async () => {
    const { app, calls } = buildApp(admin)
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(new Error(`connection reset`)),
    })
    const response = await app.request(`${API_URL}/engine/chat-images`, {
      method: `POST`,
      headers: { ...sameOriginHeaders, "content-type": `image/png` },
      body,
      // @ts-expect-error Deno's `RequestInit` has no `duplex`, a streamed body needs it.
      duplex: `half`,
    })

    expect(response.status).toBe(400)
    expect((await apiError(response)).message).toBe(`The image did not arrive whole. Try again.`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 422 CHAT_IMAGE_CONTENT for an empty body and for bytes that are not the declared type`, async () => {
    for (
      const [bytes, type] of [
        [new Uint8Array(), `image/png`],
        [png(), `image/jpeg`],
        [new Uint8Array(JPEG), `image/webp`],
        [new TextEncoder().encode(`<svg></svg>`), `image/png`],
      ] as const
    ) {
      const { app, calls } = buildApp(admin)
      const response = await upload(app, bytes, { "content-type": type })

      expect(response.status, type).toBe(422)
      expect((await apiError(response)).reason).toBe(`CHAT_IMAGE_CONTENT`)
      expect(calls, type).toEqual([[`roleOf`, 7]])
    }
  })

  it(`answers 422 with the strip's refusal and keeps nothing`, async () => {
    for (const refusal of [`CHAT_IMAGE_UNREADABLE`, `CHAT_IMAGE_PIXELS`] as const) {
      const { app, calls, images } = buildApp(admin)
      images.strip = refusal
      const response = await upload(app, png())

      expect(response.status, refusal).toBe(422)
      expect(await apiError(response)).toMatchObject({
        reason: refusal,
        message: CHAT_IMAGE_MESSAGES[refusal],
      })
      expect(calls, refusal).toEqual([...admitted, [`strip`, 12]])
    }
  })

  it(`answers 503 when the strip fails, keeps nothing and says nothing of the image`, async () => {
    const { app, calls, images } = buildApp(admin)
    images.strip = new Error(`vips was killed`)
    const response = await upload(app, png())

    expect(response.status).toBe(503)
    const error = await apiError(response)
    expect(error.message).toBe(`The image could not be processed right now. Try again.`)
    expect(error.reason).toBeUndefined()
    expect(calls).toEqual([...admitted, [`strip`, 12]])
  })

  it(`answers 429 CHAT_IMAGE_PENDING when the person has the most images waiting`, async () => {
    const { app, images, calls } = buildApp(admin)
    images.full = true
    const response = await upload(app, png())

    expect(response.status).toBe(429)
    expect(await apiError(response)).toMatchObject({
      reason: `CHAT_IMAGE_PENDING`,
      message: CHAT_IMAGE_MESSAGES.CHAT_IMAGE_PENDING,
    })
    expect(calls).toEqual(admitted)
  })

  it(`answers 429 if another upload takes the last slot during conversion`, async () => {
    const { app, images, calls } = buildApp(admin)
    images.lostRace = true
    const response = await upload(app, png())
    expect(response.status).toBe(429)
    expect((await apiError(response)).reason).toBe(`CHAT_IMAGE_PENDING`)
    expect(calls).toEqual([...admitted, [`strip`, 12], [`keep`, 7, STRIPPED, NOW]])
  })

  it(`answers 404 to a viewer and 401 without a session, for each method, reading nothing`, async () => {
    const viewer = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    const signedOut = buildApp(null)
    for (const method of [`POST`, `GET`, `DELETE`]) {
      const request = (app: TestApp, headers: Readonly<Record<string, string>>) =>
        app.request(method === `POST` ? `${API_URL}/engine/chat-images` : itemUrl, {
          method,
          headers: { ...headers, "content-type": `image/png` },
          body: method === `POST` ? png() : null,
        })
      expect((await request(viewer.app, sameOriginHeaders)).status, method).toBe(404)
      expect((await request(signedOut.app, sameOriginWithoutCookieHeaders)).status, method)
        .toBe(401)
    }
    expect(viewer.calls).toEqual([])
    expect(signedOut.calls).toEqual([])
  })

  it(`answers the uploader their image with its type and headers that keep it from being run`, async () => {
    const { app, calls, images } = buildApp(operator)
    images.stored.set(IMAGE_ID, { userId: 7, attached: false, image: STRIPPED })
    const response = await app.request(itemUrl, { headers: sameOriginHeaders })

    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(STRIPPED.bytes)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": `image/webp`,
      "x-content-type-options": `nosniff`,
      "content-security-policy": `sandbox; default-src 'none'`,
      "cache-control": `private, no-store`,
    })
    expect(calls).toEqual([[`image`, IMAGE_ID, 7]])
  })

  it(`answers another person, an unknown id and an id that is no UUID with the same 404`, async () => {
    const { app, calls, images } = buildApp(operator)
    asOther(images)
    const unknown = `01a1cc62-8ac8-75b4-ba95-0229c4530d99`
    const answers = []
    for (const id of [IMAGE_ID, unknown, `42`, `${IMAGE_ID}x`]) {
      const response = await app.request(`${API_URL}/engine/chat-images/${id}`, {
        headers: sameOriginHeaders,
      })
      expect(response.status, id).toBe(404)
      answers.push(await response.text())
    }

    expect(new Set(answers).size).toBe(1)
    expect(JSON.parse(answers[0]).error).toMatchObject({
      code: `not_found`,
      reason: `CHAT_IMAGE_NOT_FOUND`,
      message: CHAT_IMAGE_MESSAGES.CHAT_IMAGE_NOT_FOUND,
    })
    expect(calls).toEqual([[`image`, IMAGE_ID, 7], [`image`, unknown, 7]])
  })

  it(`refuses a cross-site upload or delete with 403 and keeps the image`, async () => {
    const { app, images, calls } = buildApp(operator)
    images.stored.set(IMAGE_ID, { userId: 7, attached: false, image: STRIPPED })
    const post = await app.request(`${API_URL}/engine/chat-images`, {
      method: `POST`,
      headers: { ...crossSiteHeaders, "content-type": `image/png` },
      body: png(),
    })
    const del = await app.request(itemUrl, { method: `DELETE`, headers: crossSiteHeaders })

    expect([post.status, del.status]).toEqual([403, 403])
    expect(images.stored.size).toBe(1)
    expect(calls).toEqual([])
  })

  it(`deletes the uploader's unattached image and answers 204`, async () => {
    const { app, images } = buildApp(operator)
    images.stored.set(IMAGE_ID, { userId: 7, attached: false, image: STRIPPED })
    const response = await app.request(itemUrl, { method: `DELETE`, headers: sameOriginHeaders })

    expect(response.status).toBe(204)
    expect(images.stored.size).toBe(0)
  })

  it(`answers 404 and keeps the image when it is another person's, attached or unknown`, async () => {
    const mine = { userId: 7, attached: true, image: STRIPPED }
    for (const seed of [{ ...mine, userId: 99, attached: false }, mine, null]) {
      const { app, images } = buildApp(operator)
      if (seed) images.stored.set(IMAGE_ID, seed)
      const response = await app.request(itemUrl, { method: `DELETE`, headers: sameOriginHeaders })

      expect(response.status).toBe(404)
      expect((await apiError(response)).reason).toBe(`CHAT_IMAGE_NOT_FOUND`)
      expect(images.stored.size).toBe(seed ? 1 : 0)
    }
    const { app, calls } = buildApp(operator)
    const bad = await app.request(`${API_URL}/engine/chat-images/42`, {
      method: `DELETE`,
      headers: sameOriginHeaders,
    })
    expect(bad.status).toBe(404)
    expect(calls).toEqual([])
  })
})

describe(`chat dictation route`, () => {
  const admin = buildAuthData({ user: { id: 7, role: UserRole.ADMIN } })
  type TestApp = ReturnType<typeof buildApp>[`app`]
  const clip = (
    app: TestApp,
    body: BodyInit | null = new Uint8Array([1, 2, 3]),
    headers: Record<string, string> = { "content-type": `audio/webm` },
  ) =>
    app.request(`${API_URL}/engine/chat-dictation`, {
      method: `POST`,
      headers: { ...sameOriginHeaders, ...headers },
      body,
    })

  it(`answers 200 with the cleaned and the raw text for audio/webm;codecs=opus, one call, no turn`, async () => {
    const { app, calls, limited } = buildApp(admin)
    const response = await clip(app, new Uint8Array([1, 2, 3]), {
      "content-type": `audio/webm;codecs=opus`,
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ text: `Hello.`, raw: `hello` })
    expect(calls).toEqual([[`roleOf`, 7], [`dictate`, 7, 3, `audio/webm;codecs=opus`]])
    expect(limited).toHaveLength(1)
  })

  it(`answers 503 CHAT_DICTATION_OFF without a call when no provider key is set`, async () => {
    const { app, calls } = buildApp(admin, false, undefined, undefined, false)
    const response = await clip(app)

    expect(response.status).toBe(503)
    expect(await apiError(response)).toMatchObject({
      reason: `CHAT_DICTATION_OFF`,
      message: CHAT_DICTATION_MESSAGES.CHAT_DICTATION_OFF,
    })
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 415 CHAT_DICTATION_TYPE for a missing or other type and makes no call`, async () => {
    for (const type of [`image/png`, `text/plain`, `application/json`, ``]) {
      const { app, calls } = buildApp(admin)
      const response = await clip(app, new Uint8Array([1]), { "content-type": type })

      expect(response.status, type).toBe(415)
      expect((await apiError(response)).reason, type).toBe(`CHAT_DICTATION_TYPE`)
      expect(calls, type).toEqual([[`roleOf`, 7]])
    }
  })

  it(`answers 413 CHAT_DICTATION_TOO_LARGE for a content-length over the cap, without a call`, async () => {
    const { app, calls } = buildApp(admin)
    const response = await clip(app, new Uint8Array(CHAT_DICTATION_MAX_BYTES + 1))

    expect(response.status).toBe(413)
    expect((await apiError(response)).reason).toBe(`CHAT_DICTATION_TOO_LARGE`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 413 CHAT_DICTATION_TOO_LARGE for a streamed body over the cap with no length`, async () => {
    const { app, calls } = buildApp(admin)
    const chunk = new Uint8Array(65_536)
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > CHAT_DICTATION_MAX_BYTES / chunk.length + 1) return controller.close()
        controller.enqueue(chunk)
      },
    })
    const response = await app.request(`${API_URL}/engine/chat-dictation`, {
      method: `POST`,
      headers: { ...sameOriginHeaders, "content-type": `audio/webm` },
      body,
      // @ts-expect-error Deno's `RequestInit` has no `duplex`, a streamed body needs it.
      duplex: `half`,
    })

    expect(response.status).toBe(413)
    expect((await apiError(response)).reason).toBe(`CHAT_DICTATION_TOO_LARGE`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`accepts a clip of exactly the cap`, async () => {
    const { app, calls } = buildApp(admin)
    const response = await clip(app, new Uint8Array(CHAT_DICTATION_MAX_BYTES))

    expect(response.status).toBe(200)
    expect(calls).toEqual([[`roleOf`, 7], [`dictate`, 7, CHAT_DICTATION_MAX_BYTES, `audio/webm`]])
  })

  it(`answers 400 CHAT_DICTATION_EMPTY for an empty body and makes no call`, async () => {
    const { app, calls } = buildApp(admin)
    const response = await clip(app, new Uint8Array())

    expect(response.status).toBe(400)
    expect((await apiError(response)).reason).toBe(`CHAT_DICTATION_EMPTY`)
    expect(calls).toEqual([[`roleOf`, 7]])
  })

  it(`answers 429 CHAT_DICTATION_BUDGET when the budget refuses`, async () => {
    const { app, dictation } = buildApp(admin)
    dictation.outcome = { success: false, reason: `CHAT_DICTATION_BUDGET` }
    const response = await clip(app)

    expect(response.status).toBe(429)
    expect((await apiError(response)).reason).toBe(`CHAT_DICTATION_BUDGET`)
  })

  it(`answers 502 CHAT_DICTATION_FAILED when the transcription fails`, async () => {
    const { app, dictation } = buildApp(admin)
    dictation.outcome = { success: false, reason: `CHAT_DICTATION_FAILED` }
    const response = await clip(app)

    expect(response.status).toBe(502)
    expect(await apiError(response)).toMatchObject({
      reason: `CHAT_DICTATION_FAILED`,
      message: CHAT_DICTATION_MESSAGES.CHAT_DICTATION_FAILED,
    })
  })

  it(`refuses a cross-site clip with 403, a viewer with 404 and no session with 401, with no call`, async () => {
    const viewer = buildApp(buildAuthData({ user: { id: 7, role: UserRole.VIEWER } }))
    const signedOut = buildApp(null)
    const cross = buildApp(admin)
    const send = (app: TestApp, headers: Readonly<Record<string, string>>) =>
      app.request(`${API_URL}/engine/chat-dictation`, {
        method: `POST`,
        headers: { ...headers, "content-type": `audio/webm` },
        body: new Uint8Array([1]),
      })

    expect((await send(cross.app, crossSiteHeaders)).status).toBe(403)
    expect((await send(viewer.app, sameOriginHeaders)).status).toBe(404)
    expect((await send(signedOut.app, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect([cross.calls, viewer.calls, signedOut.calls]).toEqual([[], [], []])
  })

  it(`answers 403 ENGINE_ADMIN_ONLY below administrator, whatever the body, and makes no call`, async () => {
    for (const role of [UserRole.OPERATOR, UserRole.SUPERVISOR]) {
      const { app, calls } = buildApp(buildAuthData({ user: { id: 7, role } }))
      for (const type of [`audio/webm`, `image/png`]) {
        const response = await clip(app, new Uint8Array([1]), { "content-type": type })

        expect(response.status, `${role} ${type}`).toBe(403)
        expect((await apiError(response)).reason).toBe(`ENGINE_ADMIN_ONLY`)
      }
      expect(calls).toEqual([[`roleOf`, 7], [`roleOf`, 7]])
    }
  })
})
