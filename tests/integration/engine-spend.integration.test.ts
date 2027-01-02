import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { type EngineSpend, rangeDays } from "@domain/engine"
import { type Sample, SAMPLE_ROWS } from "@server/engine-overview/testing/sample.ts"
import { addLesson, closeKind, expireLessons } from "@server/engine-lessons/lessons.ts"
import { readKpis } from "@server/engine-overview/kpis.ts"
import { readAdminOverview, readEngineOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { readGroupScope } from "@server/engine-settings/+lib.ts"
import { type CiWaits, type LessonRecord, timeLostRows } from "@server/engine-overview/time-lost.ts"
import {
  ACROSS_FIXTURE,
  FIXTURE_NOW,
  spend as sessionSpend,
} from "@server/engine-overview/testing/fixture.ts"
import { createEngineRoute } from "../../apps/api/routes/engine.ts"
import { apiError } from "../../apps/api/_testing/api-error.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  testMutationGuards,
  testSessionGuards,
} from "../../apps/api/_testing/mutation-requests.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { seedEngine } from "./engine-sample.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The Spend page's read (docs/spend-page.md) through `GET /api/engine/spend` on a Postgres the
 * mirror just filled. Every number is checked against a direct SQL sum over the same engine days,
 * written with `engine_local_day` rather than the reader's instants. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing.
 */

/** FIXTURE_NOW's engine day (05:00 on 12 November in the engine's zone). */
const TODAY = `2026-11-12`

const fixture = migratedSchema({ max: 4, appMax: 2 })

/**
 * Runs `body` on a reset schema: `sql` as the mirror connects, `app` as the API does (camel). The
 * old engine holds the across fixture and `extra` rows.
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
  extra: Sample = {},
): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await seedEngine(sql, ...ACROSS_FIXTURE, extra)
    await body(sql, app)
  })
}

/** The engine route reading Spend from `app`, as person `userId` of `role`, or signed out. */
function api(app: postgres.Sql, role: UserRole | null, userId = 1) {
  const notHere = () => Promise.reject(new Error(`not read here`))
  const route = createEngineRoute({
    auth: testSessionGuards(),
    mutationGuards: testMutationGuards,
    limit: async (_c, next) => await next(),
    chat: notHere,
    chats: notHere,
    now: () => new Date(FIXTURE_NOW),
    overview: notHere,
    project: notHere,
    quota: notHere,
    run: notHere,
    runs: notHere,
    runCursor: { encode: notHere, decode: notHere },
    projects: notHere,
    spend: async (now, range, viewer) =>
      readEngineSpend(app, now, range, await readGroupScope(app, viewer.id, viewer.role)),
    checkProject: notHere,
    digests: notHere,
    digest: notHere,
    weeklyList: notHere,
    weekly: notHere,
    pushes: notHere,
    dictate: null,
    chatImagesFull: notHere,
    stripChatImage: notHere,
    keepChatImage: notHere,
    chatImage: notHere,
    deleteChatImage: notHere,
    roleOf: notHere,
  })
  const auth = role === null ? null : buildAuthData({ user: { id: userId, role } })
  const mounted = mountRoute(`/engine`, route, auth)
  return (query: string) =>
    mounted.request(`${API_URL}/engine/spend${query}`, { headers: sameOriginHeaders })
}

/**
 * Spend as person `userId` of `role` reads it; by default an administrator of no group, who sees
 * every project while no project has a group.
 */
async function spendOf(
  app: postgres.Sql,
  query: string,
  role = UserRole.ADMIN,
  userId = 1,
): Promise<EngineSpend> {
  const response = await api(app, role, userId)(query)
  expect(response.status).toBe(200)
  return await response.json()
}

/** Asserts every range section of `spend` against direct SQL over the engine days `from`–`to`. */
async function expectSectionsMatchSql(sql: postgres.Sql, spend: EngineSpend) {
  const { from, to } = spend.range
  const last = to < TODAY ? to : TODAY
  const days = from > TODAY ? [] : rangeDays({ from, to: last })
  expect(spend.daily.days).toEqual(days)

  // Micros straight from the API calls, not through the views' float dollars.
  const daily = await sql<{ day: string; kind: string; micros: string }[]>`
    SELECT engine_local_day(a.at) AS day, k.kind, COALESCE(SUM(a.cost_micros), 0)::text AS micros
    FROM engine_api_calls a JOIN v_session_kind k ON k.id = a.session_id
    WHERE engine_local_day(a.at) BETWEEN ${from} AND ${last} GROUP BY 1, 2`
  const kinds: Record<string, number[]> = {}
  for (const row of daily) {
    kinds[row.kind] ??= days.map(() => 0)
    kinds[row.kind][days.indexOf(row.day)] = Number(row.micros)
  }
  expect(spend.daily.kinds).toEqual(kinds)

  const [sessions] = await sql<{ micros: string; sessions: number }[]>`
    SELECT
      (SELECT COALESCE(SUM(a.cost_micros), 0) FROM engine_api_calls a
        JOIN engine_sessions s ON s.id = a.session_id
        WHERE engine_local_day(s.started_at) BETWEEN ${from} AND ${last})::text AS micros,
      (SELECT COUNT(*) FROM v_sessions
        WHERE engine_local_day(started_at) BETWEEN ${from} AND ${last})::int4 AS sessions`
  const sum = (key: `micros` | `sessions`) =>
    spend.byProject.reduce((all, row) => all + row[key], 0)
  expect(sum(`micros`)).toBe(Number(sessions.micros))
  expect(sum(`sessions`)).toBe(sessions.sessions)

  const steps = await sql<{ sec: number }[]>`
    SELECT sec::float8 AS sec FROM v_slow_steps
    WHERE engine_local_day(at) BETWEEN ${from} AND ${last} ORDER BY sec DESC LIMIT 5`
  expect(spend.slowSteps.map((step) => step.sec)).toEqual(steps.map((step) => step.sec))

  const lessons = await sql<LessonRecord[]>`
    SELECT left(kind, 100) AS kind, left(detail, 201) AS detail, minutes, tokens::float8 AS tokens
    FROM (SELECT * FROM lessons UNION ALL SELECT * FROM engine_lessons) AS both_tables
    WHERE minutes > 0 AND engine_local_day(at) BETWEEN ${from} AND ${last}
    ORDER BY minutes DESC, at, id`
  const [ci] = await sql<(Omit<CiWaits, `micros`> & { micros: string | null })[]>`
    SELECT COUNT(*)::int4 AS waits, SUM(sec)::float8 AS sec,
      SUM(ROUND(cost_usd * 1e6))::text AS micros
    FROM v_ci_waits WHERE engine_local_day(at) BETWEEN ${from} AND ${last}`
  const micros = ci.micros === null ? null : Number(ci.micros)
  expect(spend.timeLost).toEqual(timeLostRows(lessons, { ...ci, micros }))
}

Deno.test(`Spend over a week of engine days equals direct SQL sums over the same days`, async () => {
  await withSchema(async (sql, app) => {
    const spend = await spendOf(app, `?from=2026-11-05&to=2026-11-12`)
    expect(spend.range).toEqual({ from: `2026-11-05`, to: `2026-11-12` })
    await expectSectionsMatchSql(sql, spend)
    // Days, not 7 × 24 hours: zond's $99 session at 04:59 on the 5th, engine time, is in.
    expect(spend.byProject[0]).toEqual({ project: `zond`, micros: 99_300_000, sessions: 2 })
    expect(spend.slowSteps[0].sec).toBe(9000)
    expect(spend.timeLost.length).toBeGreaterThan(0)
    expect(spend.empty).toBe(false)
  })
})

Deno.test(`spend by project sums its sessions as exact micros, where float dollars drift`, async () => {
  const drift = [100_000, 200_000].map((micros, i) =>
    sessionSpend(
      `01a1cc70-0000-7000-8000-0000000000e${i}`,
      `-home-u-sync-code-drift`,
      `2026-11-10T05:00:00.000Z`,
      micros,
    )
  )
  const extra = {
    sessions: drift.map((row) => row.session),
    api_calls: drift.map((row) => row.call),
  }
  await withSchema(async (sql, app) => {
    // Why: the same sessions summed as dollars, as Postgres sums `float8`, are not 0.3.
    const [dollars] = await sql<{ usd: number }[]>`
      SELECT SUM(cost_usd)::float8 AS usd FROM v_sessions WHERE project = '-home-u-sync-code-drift'`
    expect(dollars.usd).not.toBe(0.3)
    const spend = await spendOf(app, `?from=2026-11-10&to=2026-11-10`)
    expect(spend.byProject.find((row) => row.project === `drift`))
      .toEqual({ project: `drift`, micros: 300_000, sessions: 2 })
  }, extra)
})

Deno.test(`a range that cuts through the data leaves out the days around it`, async () => {
  await withSchema(async (sql, app) => {
    const spend = await spendOf(app, `?from=2026-11-06&to=2026-11-09`)
    await expectSectionsMatchSql(sql, spend)
    // The 5th's sessions and steps and the 10th's lessons are outside.
    expect(spend.byProject.find((row) => row.project === `zond`)).toBeUndefined()
    expect(spend.slowSteps.map((step) => step.sec)).not.toContain(9000)
    expect(spend.timeLost.map((row) => row.label)).not.toContain(`Flaky test`)
  })
})

Deno.test(`Spend counts recorded lessons of both tables, open, closed or expired, from the span's start to before its end`, async () => {
  // 1 and 2 October in the engine's zone, where the fixture has nothing.
  const since = new Date(`2026-09-30T17:00:00.000Z`)
  const until = new Date(`2026-10-02T17:00:00.000Z`)
  const inside = new Date(`2026-10-01T08:00:00.000Z`)
  const extra = {
    lessons: [{
      ...SAMPLE_ROWS.lessons[0],
      id: `01a1cc63-0000-7000-8000-0000000000f1`,
      run_id: null,
      at: inside.toISOString(),
      kind: `flaky-test`,
      minutes: 5,
      tokens: 100,
      detail: `old engine`,
      status: `closed`,
      closed_reason: `fixed`,
    }],
  }
  await withSchema(async (sql, app) => {
    const record = (kind: string, minutes: number | null, detail: string, at = inside) =>
      addLesson(sql, at, { kind, minutes, tokens: null, detail, runId: null })
    await record(`flaky-test`, 8, `new engine`)
    await record(`rework`, 6, `at the start`, since)
    await record(`rework`, null, `no minutes`)
    await record(`rework`, 0, `zero minutes`)
    await record(`stall`, 99, `before the start`, new Date(since.getTime() - 1))
    await record(`stall`, 98, `at the end`, until)
    await record(`tooling-bug`, 4, `left to expire`)
    const timeLost = async () => (await spendOf(app, `?from=2026-10-01&to=2026-10-02`)).timeLost
    const rows = [
      {
        label: `Flaky test`,
        note: `new engine (and 1 more)`,
        minutes: 13,
        tokens: 100,
        micros: null,
      },
      { label: `Rework`, note: `at the start`, minutes: 6, tokens: null, micros: null },
      { label: `Tooling bug`, note: `left to expire`, minutes: 4, tokens: null, micros: null },
    ]
    expect(await timeLost()).toEqual(rows)

    expect(await closeKind(sql, `flaky-test`, `Filed #1`)).toBe(1)
    // A month on, every lesson still open has had no newer one of its kind for 7 days.
    const later = new Date(new Date(FIXTURE_NOW).getTime() + 30 * 24 * 60 * 60 * 1000)
    expect(await expireLessons(sql, later, null)).toBe(6)
    expect(await timeLost()).toEqual(rows)
  }, extra)
})

Deno.test(`a range past today charts only up to today, and one after today charts nothing`, async () => {
  await withSchema(async (sql, app) => {
    const month = await spendOf(app, ``)
    expect(month.range).toEqual({ from: `2026-11-01`, to: `2026-11-30` })
    expect(month.daily.days.at(-1)).toBe(TODAY)
    await expectSectionsMatchSql(sql, month)
    const future = await spendOf(app, `?from=2026-11-13&to=2026-11-30`)
    expect(future.daily).toEqual({ days: [], kinds: {} })
    expect([future.byProject, future.slowSteps, future.timeLost]).toEqual([[], [], []])
  })
})

Deno.test(`today, the group limits' sum and the key figures are as of now whatever the range, engine-wide for an administrator in every group`, async () => {
  await withSchema(async (sql, app) => {
    // Personal's $200 and the client's $100: Spend shows today against their $300.
    const personal = await engineGroup(sql)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `personal`, personal)
    await accountInGroup(sql, `client`, client)
    await sql`UPDATE group_daily_limits SET usd = 200 WHERE group_id = ${personal}`
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${client}`
    const admin = await member(sql, personal, client)
    const now = new Date(FIXTURE_NOW)
    const overview = await readEngineOverview(app, now)
    const [today] = await sql<{ micros: string }[]>`
      SELECT COALESCE(SUM(cost_micros), 0)::text AS micros FROM engine_runs
      WHERE engine_local_day(started_at) = ${TODAY}`
    for (const query of [``, `?from=2026-09-01&to=2026-09-30`]) {
      const spend = await spendOf(app, query, UserRole.ADMIN, admin)
      expect(spend.now).toBe(FIXTURE_NOW)
      expect(spend.todayMicros).toBe(Number(today.micros))
      expect(spend.kpis).toEqual(overview.kpis)
      expect(spend.limitsUsd).toBe(300)
      expect(spend.lastImport).toBeNull()
    }
  })
})

Deno.test(`a bad range is 400 and a viewer gets 404, before anything is read`, async () => {
  await withSchema(async (_sql, app) => {
    const operator = api(app, UserRole.OPERATOR)
    for (
      const query of [
        `?from=2026-11-05`,
        `?from=2026-11-31&to=2026-12-01`,
        `?from=2026-11-10&to=2026-11-09`,
        `?from=2026-01-01&to=2026-03-04`,
        `?from=0001-01-01&to=9999-12-31`,
      ]
    ) {
      const response = await operator(query)
      expect([query, response.status]).toEqual([query, 400])
      expect((await apiError(response)).reason).toBe(`SPEND_RANGE_INVALID`)
    }
    const viewer = await api(app, UserRole.VIEWER)(``)
    expect(viewer.status).toBe(404)
    await viewer.body?.cancel()
  })
})

/** A new person, a member of each of `groups`. */
async function member(sql: postgres.Sql, ...groups: string[]): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id) SELECT id FROM auth_user RETURNING id`
  for (const group of groups) await joinEngineGroup(sql, id, group)
  return id
}

/** Zond's run today: $7, over its group's $5 a day. */
const ZOND_RUN = {
  ...SAMPLE_ROWS.runs[0],
  id: `01a1b000-0000-7000-8000-0000000000f1`,
  issue: `acme/zond#1`,
  project: `zond`,
  cwd: `/home/u/sync/code/zond`,
  started_at: `2026-11-11T20:00:00.000Z`,
  ended_at: `2026-11-11T20:30:00.000Z`,
  status: `done`,
  cost_micros: 7_000_000,
}

const WEEK = { from: `2026-11-05`, to: `2026-11-12` }
const WEEK_QUERY = `?from=${WEEK.from}&to=${WEEK.to}`

/**
 * Runs `body` on {@link withSchema}'s data and {@link ZOND_RUN}, with seed in the engine's group
 * ($100 a day) and zond in the client's ($5), both reached today; every other project is of no
 * group.
 */
async function withTwoGroups(
  body: (sql: postgres.Sql, app: postgres.Sql, groups: { seed: string; zond: string }) => Promise<
    void
  >,
): Promise<void> {
  await withSchema(async (sql, app) => {
    const seed = await engineGroup(sql)
    const zond = await otherGroup(sql)
    await accountInGroup(sql, `client`, zond)
    await onAccount(sql, `seed`, `personal`)
    await onAccount(sql, `zond`, `client`)
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${seed}`
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${zond}`
    await body(sql, app, { seed, zond })
  }, { runs: [ZOND_RUN] })
}

/** Everything the daily chart of `spend` adds up to, in micros. */
const dailySum = (spend: EngineSpend) =>
  Object.values(spend.daily.kinds).flat().reduce((sum, micros) => sum + micros, 0)

/** What the rows of "Spend by project" add up to, in micros. */
const rowsSum = (spend: EngineSpend) => spend.byProject.reduce((sum, row) => sum + row.micros, 0)

Deno.test(`an administrator in every group gets the host's Spend, engine-wide figures and all`, async () => {
  await withTwoGroups(async (sql, app, { seed, zond }) => {
    const host = await readEngineSpend(app, new Date(FIXTURE_NOW), WEEK)
    expect(host.byProject.map((row) => row.project)).toContain(`zond`)
    expect(host.timeLost.length).toBeGreaterThan(0)
    const admin = await member(sql, seed, zond)
    expect(await spendOf(app, WEEK_QUERY, UserRole.ADMIN, admin))
      .toEqual(JSON.parse(JSON.stringify(host)))
  })
})

Deno.test(`an administrator in one group sees its projects and those of no group, and no other group's spend in rows or totals`, async () => {
  await withTwoGroups(async (sql, app, { seed }) => {
    const now = new Date(FIXTURE_NOW)
    const host = await readEngineSpend(app, now, WEEK)
    const spend = await spendOf(app, WEEK_QUERY, UserRole.ADMIN, await member(sql, seed))
    const projects = spend.byProject.map((row) => row.project)
    expect(projects).toContain(`seed`)
    expect(projects.filter((project) => project !== `seed`)).not.toEqual([])
    expect(spend.byProject).toEqual(host.byProject.filter((row) => row.project !== `zond`))
    expect(spend.slowSteps).toEqual(host.slowSteps.filter((step) => step.project !== `zond`))
    expect(spend.timeLost).toEqual([])
    expect(dailySum(spend)).toBe(rowsSum(spend))
    expect(spend.todayMicros).toBe(host.todayMicros - ZOND_RUN.cost_micros)
    const [week] = await sql<{ micros: string }[]>`
      SELECT COALESCE(SUM(cost_micros), 0)::text AS micros FROM engine_runs
      WHERE engine_local_day(started_at) >= '2026-11-06' AND id <> ${ZOND_RUN.id}`
    expect(spend.kpis.cost7Micros).toBe(Number(week.micros))
    expect([spend.held.map((group) => group.id), spend.limitsUsd]).toEqual([[seed], 100])
  })
})

Deno.test(`an operator in one group sees only its projects, in rows and totals`, async () => {
  await withTwoGroups(async (sql, app, { seed }) => {
    const operator = await member(sql, seed)
    const kpis = await readKpis(app, new Date(FIXTURE_NOW), (project) => project === `seed`)
    const [today] = await sql<{ micros: string }[]>`
      SELECT COALESCE(SUM(cost_micros), 0)::text AS micros FROM engine_runs
      WHERE engine_local_day(started_at) = ${TODAY} AND issue LIKE 'acme/seed#%'`
    const spend = await spendOf(app, WEEK_QUERY, UserRole.OPERATOR, operator)
    expect(spend.byProject.map((row) => row.project)).toEqual([`seed`])
    expect(spend.slowSteps.filter((step) => step.project !== `seed`)).toEqual([])
    expect(spend.timeLost).toEqual([])
    expect(dailySum(spend)).toBe(rowsSum(spend))
    expect([spend.todayMicros, spend.kpis]).toEqual([Number(today.micros), kpis])
    expect([spend.held.map((group) => group.id), spend.limitsUsd]).toEqual([[seed], 100])
    // A range after today charts nothing, and the figures as of now stay the operator's.
    const future = await spendOf(app, `?from=2026-11-13&to=2026-11-30`, UserRole.OPERATOR, operator)
    expect(future.daily).toEqual({ days: [], kinds: {} })
    expect([future.byProject, future.slowSteps, future.timeLost]).toEqual([[], [], []])
    expect([future.todayMicros, future.kpis, future.limitsUsd])
      .toEqual([spend.todayMicros, kpis, 100])
  })
})

Deno.test(`an operator in no group sees no spend at all, not even in the totals`, async () => {
  await withTwoGroups(async (sql, app) => {
    const spend = await spendOf(app, WEEK_QUERY, UserRole.OPERATOR, await member(sql))
    const zero = { merged7: 0, cost7Micros: 0, merged30: 0, cost30Micros: 0 }
    expect(spend).toMatchObject({
      todayMicros: 0,
      limitsUsd: 0,
      held: [],
      kpis: { ...zero, runsToday: 0, runningNow: 0, failed7: 0 },
      daily: { days: rangeDays(WEEK), kinds: {} },
      byProject: [],
      slowSteps: [],
      timeLost: [],
    })
  })
})

Deno.test(`a project of a deleted group counts as no group: an administrator sees it, an operator does not`, async () => {
  await withTwoGroups(async (sql, app, { seed, zond }) => {
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${zond}`
    const projectsOf = async (role: UserRole) =>
      (await spendOf(app, WEEK_QUERY, role, await member(sql, seed))).byProject
        .map((row) => row.project)
    expect(await projectsOf(UserRole.ADMIN)).toContain(`zond`)
    expect(await projectsOf(UserRole.OPERATOR)).toEqual([`seed`])
  })
})

Deno.test(`Spend reports a completed idle import while the admin banner keeps session activity`, async () => {
  await fixture.withSchema(async (sql, app) => {
    const activity = `2026-11-11T21:00:00.000Z`
    const completed = `2026-11-11T21:59:00.123Z`
    const now = new Date(FIXTURE_NOW)
    await seedEngine(sql, { sessions: [sessionSpend(`idle`, `project`, activity, 0).session] })
    await sql`INSERT INTO engine_import_completion (completed_at) VALUES (${completed})`
    const spend = await readEngineSpend(app, now, WEEK)
    expect(spend.empty).toBe(false)
    expect(spend.lastImport).toBe(completed)
    expect((await readAdminOverview(app, now)).banner.lastImport).toBe(activity)
  })
})

Deno.test(`on an empty database an import leaves Spend empty for every viewer until a run`, async () => {
  await fixture.withSchema(async (sql, app) => {
    await sql`INSERT INTO engine_import_completion (completed_at) VALUES (${new Date(FIXTURE_NOW)})`
    const host = JSON.parse(JSON.stringify(await readEngineSpend(app, new Date(FIXTURE_NOW), WEEK)))
    expect(host.empty).toBe(true)
    for (const role of [UserRole.ADMIN, UserRole.OPERATOR]) {
      expect(await spendOf(app, WEEK_QUERY, role, await member(sql))).toEqual(host)
    }
    await seedEngine(sql, { runs: [SAMPLE_ROWS.runs[0]] })
    expect((await readEngineSpend(app, new Date(FIXTURE_NOW), WEEK)).empty).toBe(false)
  })
})
