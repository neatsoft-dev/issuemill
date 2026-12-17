import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { type EngineSpend, rangeDays } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import {
  createOldEngine,
  insertSample,
  type SqliteRow,
} from "@server/engine-mirror/testing/old-engine.ts"
import { readEngineOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { type CiWaits, type LessonRecord, timeLostRows } from "@server/engine-overview/time-lost.ts"
import {
  FIXTURE_NOW,
  insertAcrossFixture,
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
import { accountInGroup, engineGroup, otherGroup } from "./engine-groups.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The Spend page's read (docs/spend-page.md) through `GET /api/engine/spend` on a Postgres the
 * mirror just filled. Every number is checked against a direct SQL sum over the same engine days,
 * written with `engine_local_day` rather than the reader's instants. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing.
 */

/** FIXTURE_NOW's engine day (05:00 on 12 November in the engine's zone). */
const TODAY = `2026-11-12`

/**
 * Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). The
 * old engine holds the across fixture and `extra` rows.
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
  extra: Record<string, SqliteRow[]> = {},
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_spend_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 2, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    const db = createOldEngine()
    insertAcrossFixture(db)
    insertSample(db, extra)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    if (!result.success) throw new Error(`the pass failed: ${result.error}`)
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** The engine route reading Spend from `app`, as `role`, or signed out. */
function api(app: postgres.Sql, role: UserRole | null) {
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
    run: notHere,
    runs: notHere,
    runCursor: { encode: notHere, decode: notHere },
    projects: notHere,
    spend: (now, range) => readEngineSpend(app, now, range),
    checkProject: notHere,
    digests: notHere,
    digest: notHere,
    pushes: notHere,
    stripChatImage: notHere,
    keepChatImage: notHere,
    chatImage: notHere,
    deleteChatImage: notHere,
    roleOf: notHere,
  })
  const auth = role === null ? null : buildAuthData({ user: { id: 1, role } })
  const mounted = mountRoute(`/engine`, route, auth)
  return (query: string) =>
    mounted.request(`${API_URL}/engine/spend${query}`, { headers: sameOriginHeaders })
}

async function spendOf(app: postgres.Sql, query: string): Promise<EngineSpend> {
  const response = await api(app, UserRole.OPERATOR)(query)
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
    FROM engine_lessons WHERE status = 'open' AND minutes > 0
      AND engine_local_day(at) BETWEEN ${from} AND ${last}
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

Deno.test(`today, the group limits' sum and the key figures are as of now whatever the range`, async () => {
  await withSchema(async (sql, app) => {
    // Personal's $200 and the client's $100: Spend shows today against their $300.
    const personal = await engineGroup(sql)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `personal`, personal)
    await accountInGroup(sql, `client`, client)
    await sql`UPDATE group_daily_limits SET usd = 200 WHERE group_id = ${personal}`
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${client}`
    const now = new Date(FIXTURE_NOW)
    const overview = await readEngineOverview(app, now)
    const [today] = await sql<{ micros: string }[]>`
      SELECT COALESCE(SUM(cost_micros), 0)::text AS micros FROM engine_runs
      WHERE engine_local_day(started_at) = ${TODAY}`
    for (const query of [``, `?from=2026-09-01&to=2026-09-30`]) {
      const spend = await spendOf(app, query)
      expect(spend.now).toBe(FIXTURE_NOW)
      expect(spend.todayMicros).toBe(Number(today.micros))
      expect(spend.kpis).toEqual(overview.kpis)
      expect(spend.limitsUsd).toBe(300)
      expect(spend.lastImport).toBe(overview.banner.lastImport)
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
