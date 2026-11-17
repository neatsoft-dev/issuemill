/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { type EngineSpend, rangeDays } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import { createOldEngine } from "@server/engine-mirror/testing/old-engine.ts"
import { readEngineOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { type CiWaits, type LessonRecord, timeLostRows } from "@server/engine-overview/time-lost.ts"
import { FIXTURE_NOW, insertAcrossFixture } from "@server/engine-overview/testing/fixture.ts"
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
import { applyMigrations } from "./migrations.ts"

/**
 * The Spend page's read (docs/spend-page.md) through `GET /api/engine/spend` on a Postgres the
 * mirror just filled. Every number is checked against a direct SQL sum over the same engine days,
 * written with `engine_local_day` rather than the reader's instants. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing.
 */

const ENGINE_MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0014_projects_added.sql`,
  `2026_12_16_0015_ask_answers.sql`,
  `2026_12_16_0017_project_lead_limits.sql`,
  `2026_12_16_0018_daily_budget.sql`,
]

/** FIXTURE_NOW's engine day (05:00 on 12 November in the engine's zone). */
const TODAY = `2026-11-12`

/** Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_spend_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 2, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, ENGINE_MIGRATIONS)
    const db = createOldEngine()
    insertAcrossFixture(db)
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
    limit: async (_c, next) => await next(),
    now: () => new Date(FIXTURE_NOW),
    overview: notHere,
    project: notHere,
    run: notHere,
    runs: notHere,
    projects: notHere,
    spend: (now, range) => readEngineSpend(app, now, range),
    mutationGuard: testMutationGuards.signedIn,
    checkProject: notHere,
    addProject: notHere,
    answer: notHere,
    undoAnswer: notHere,
    stopRun: notHere,
    setLeadLimit: notHere,
    setBudget: notHere,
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

  const daily = await sql<{ day: string; kind: string; usd: number }[]>`
    SELECT day, kind, cost_usd::float8 AS usd FROM v_daily_spend
    WHERE day BETWEEN ${from} AND ${last}`
  const kinds: Record<string, number[]> = {}
  for (const row of daily) {
    kinds[row.kind] ??= days.map(() => 0)
    kinds[row.kind][days.indexOf(row.day)] = row.usd
  }
  expect(spend.daily.kinds).toEqual(kinds)

  const [sessions] = await sql<{ usd: number; sessions: number }[]>`
    SELECT COALESCE(SUM(cost_usd), 0)::float8 AS usd, COUNT(*)::int4 AS sessions FROM v_sessions
    WHERE engine_local_day(started_at) BETWEEN ${from} AND ${last}`
  const sum = (key: `usd` | `sessions`) => spend.byProject.reduce((all, row) => all + row[key], 0)
  expect(sum(`usd`)).toBeCloseTo(sessions.usd, 9)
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
  const [ci] = await sql<CiWaits[]>`
    SELECT COUNT(*)::int4 AS waits, SUM(sec)::float8 AS sec, SUM(cost_usd)::float8 AS usd
    FROM v_ci_waits WHERE engine_local_day(at) BETWEEN ${from} AND ${last}`
  expect(spend.timeLost).toEqual(timeLostRows(lessons, ci))
}

Deno.test(`Spend over a week of engine days equals direct SQL sums over the same days`, async () => {
  await withSchema(async (sql, app) => {
    const spend = await spendOf(app, `?from=2026-11-05&to=2026-11-12`)
    expect(spend.range).toEqual({ from: `2026-11-05`, to: `2026-11-12` })
    await expectSectionsMatchSql(sql, spend)
    // Days, not 7 × 24 hours: zond's $99 session at 04:59 on the 5th, engine time, is in.
    expect(spend.byProject[0]).toEqual({ project: `zond`, usd: 99.3, sessions: 2 })
    expect(spend.slowSteps[0].sec).toBe(9000)
    expect(spend.timeLost.length).toBeGreaterThan(0)
    expect(spend.empty).toBe(false)
  })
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

Deno.test(`today, the budget and the key figures are as of now whatever the range`, async () => {
  await withSchema(async (sql, app) => {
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
      expect(spend.budgetUsd).toBe(200)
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
