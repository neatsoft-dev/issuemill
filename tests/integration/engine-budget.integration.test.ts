/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import type { DatabaseSync } from "node:sqlite"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { BUDGET_SET_EVENT, needsYou } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import { setBudget } from "@server/engine-settings/budget.ts"
import { readEngineOverview, readEngineProject } from "@server/engine-overview/read-overview.ts"
import { readBudget } from "@server/engine-overview/read-budget.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { readInputs } from "@server/engine-queue/mirror.ts"
import { readDigest } from "@server/engine-report/read.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  crossSiteHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { type EngineCallOptions, engineCalls } from "./engine-calls.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Setting the daily budget (docs/engine-budget.md) through `engine.budget.set`
 * on a real Postgres with every migration applied: what a set writes, what each refusal leaves
 * untouched, who may set, that two sets at once serialize, that Now, Spend and the report read the
 * budget set here over the mirrored one, and that the old engine's file, the mirrored
 * `engine_meta` and the tick's reading stay as they were. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)

/** Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_budget_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql, app, schema)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A signed-in account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${role} FROM auth_user RETURNING id`
  return id
}

/**
 * `engine.budget.set` on `app` (`tests/integration/engine-calls.ts`), signed in as `who` or
 * signed out. The role is read from `users`; `who.role` only builds a session that waits for its
 * second factor.
 */
function api(
  app: postgres.Sql,
  who: { id: number; role: UserRole; secondFactorPending?: boolean } | null,
) {
  const auth = who?.secondFactorPending
    ? buildAuthData({
      user: { id: who.id, role: who.role, mfa: UserMFAStatus.CONFIGURED },
      session: { secondFactor: SecondFactorStatus.Pending },
    })
    : undefined
  const call = engineCalls(app, who?.id ?? null, () => NOW, auth)
  return (payload: unknown, options?: EngineCallOptions) =>
    call(`engine.budget.set`, payload, options)
}

const body = (value: unknown, expected: unknown) => ({ value, expected })

/** Everything a set may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    budget: await sql`SELECT usd, updated_by FROM daily_budget`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    meta: await sql`SELECT * FROM engine_meta ORDER BY key`,
  }
}

/** Every row of every table of the old engine's file, to show it did not change. */
function snapshot(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  )
}

/** The old engine with a daily budget of $200 and `seed` registered, mirrored into `sql`. */
async function mirroredBudget(sql: postgres.Sql): Promise<DatabaseSync> {
  const db = createOldEngine()
  insertRow(db, `meta`, { key: `daily_budget_usd`, value: `200` })
  insertRow(db, `projects`, {
    name: `seed`,
    repo: `spy4x/seed`,
    added_at: `2026-11-07T22:17:41.362Z`,
    position: 1,
  })
  const result = await mirrorEngine(db, sql)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return db
}

/** A run that started today and cost $2.50, as the mirror holds it. */
async function runToday(sql: postgres.Sql): Promise<void> {
  await sql`
    INSERT INTO engine_runs (
      id, name, mode, model, effort, cwd, issue, deadline_sec, budget_micros, max_turns, allow,
      started_at, status, cost_micros
    ) VALUES (
      ${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/seed', 'spy4x/seed#1', 3600,
      1000000, 100, '[]', ${NOW}, 'running', 2500000
    )`
}

/** The budget every reader shows: Now, a project's page and Spend on `app`, the report on `sql`. */
async function shown(sql: postgres.Sql, app: postgres.Sql) {
  return {
    now: (await readEngineOverview(app, NOW)).banner.budgetUsd,
    project: (await readEngineProject(app, NOW, `seed`))?.banner.budgetUsd,
    spend: (await readEngineSpend(app, NOW, null)).budgetUsd,
    report: (await readDigest(sql, new Date(NOW.getTime() - 86_400_000), NOW)).budgetUsd,
  }
}

/** The budget the tick reads from the mirror. */
const tickBudget = async (sql: postgres.Sql) =>
  await sql.begin(async (tx) => (await readInputs(tx, NOW)).budgetUsd)

Deno.test(`an administrator sets the budget with its audit row, and Now, Spend and the report read it over the mirrored one`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    await runToday(sql)
    expect(await shown(sql, app)).toEqual({ now: 200, project: 200, spend: 200, report: 200 })
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    })
    const notices: string[] = []
    try {
      // Only this schema's hints: integration files running in parallel announce on the same channel.
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        if (JSON.parse(payload).schema === schema) notices.push(payload)
      })
      const response = await api(app, { id: admin, role: UserRole.ADMIN })(body(150, 200))

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        budgetUsd: 150,
        previous: 200,
        todayMicros: 2_500_000,
      })
      expect(await sql`SELECT id, usd, updated_by FROM daily_budget`).toEqual([
        { id: true, usd: 150, updated_by: admin },
      ])
      expect(
        await sql`
          SELECT event_kind, actor_user_id, request_id, entity_type, details,
            created_at IS NOT NULL AS dated
          FROM audit_events`,
      ).toEqual([{
        event_kind: BUDGET_SET_EVENT,
        actor_user_id: admin,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entity_type: `engine`,
        details: { old: 200, new: 150 },
        dated: true,
      }])
      expect(await shown(sql, app)).toEqual({ now: 150, project: 150, spend: 150, report: 150 })
      const deadline = Date.now() + 5000
      while (notices.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(notices.map((payload) => JSON.parse(payload))).toEqual([{ changed: 1, schema }])
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})

Deno.test(`a budget of 0 set here wins over the mirrored 200 and raises the over-budget alarm`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    await runToday(sql)

    expect((await api(app, { id: admin, role: UserRole.ADMIN })(body(0, 200))).status)
      .toBe(200)
    expect(await shown(sql, app)).toEqual({ now: 0, project: 0, spend: 0, report: 0 })
    expect(needsYou((await readEngineOverview(app, NOW)).banner)?.items).toContainEqual({
      kind: `over-budget`,
      todayMicros: 2_500_000,
      budgetUsd: 0,
    })
  })
})

Deno.test(`setting the budget it has already answers 200 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const before = await written(sql)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(body(200, 200))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ budgetUsd: 200, previous: 200, todayMicros: 0 })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a retried set with the same key acts once and replays its first change, a new key is 409, and Undo with the numbers swapped restores the budget`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const put = api(app, { id: admin, role: UserRole.ADMIN })

    const first = await put(body(400, 200), { key: `budget-retry` })
    const again = await put(body(400, 200), { key: `budget-retry` })
    expect([first.status, again.status]).toEqual([200, 200])
    expect(await again.json()).toEqual(await first.json())
    // A new request from the same page: it still sends the 200 it showed, and the budget is 400 now.
    expect((await put(body(400, 200))).status).toBe(409)
    const undo = await put(body(200, 400))
    expect(await undo.json()).toEqual({ budgetUsd: 200, previous: 400, todayMicros: 0 })

    expect(await shown(sql, app)).toEqual({ now: 200, project: 200, spend: 200, report: 200 })
    expect((await written(sql)).audit.map((row) => row.details)).toEqual([
      { old: 200, new: 400 },
      { old: 400, new: 200 },
    ])
  })
})

Deno.test(`a stale expected budget answers 409 BUDGET_CHANGED with the budget now and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const before = await written(sql)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(body(150, 300))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatchObject({
      reason: `BUDGET_CHANGED`,
      message:
        `The daily budget changed since you opened this page. It's now $200. Nothing was saved.`,
      details: { code: `BUDGET_CHANGED`, current: 200 },
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a value that is no whole number of dollars from 0 to 1000 writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const before = await written(sql)
    const put = api(app, { id: admin, role: UserRole.ADMIN })

    for (
      const bad of [
        body(-1, 200),
        body(1001, 200),
        body(1.5, 200),
        body(`150`, 200),
        { value: 150, expected: 200, extra: 1 },
      ]
    ) {
      const response = await put(bad)
      expect(response.status, JSON.stringify(bad)).toBe(400)
      expect((await response.json()).error.reason, JSON.stringify(bad)).toBe(`BUDGET_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`below administrator, without the second factor, cross-site or signed out, a set is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const before = await written(sql)

    expect((await api(app, { id: viewer, role: UserRole.VIEWER })(body(150, 200))).status)
      .toBe(403)
    expect((await api(app, { id: operator, role: UserRole.OPERATOR })(body(150, 200))).status)
      .toBe(403)
    const pending = api(app, {
      id: admin,
      role: UserRole.ADMIN,
      secondFactorPending: true,
    })
    expect((await pending(body(150, 200))).status).toBe(401)
    const asAdmin = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await asAdmin(body(150, 200), { headers: crossSiteHeaders })).status).toBe(403)
    const noOrigin = { "content-type": `application/json`, cookie: `sessionIdToken=1:t` }
    expect((await asAdmin(body(150, 200), { headers: noOrigin })).status).toBe(403)
    const signedOut = api(app, null)
    expect((await signedOut(body(150, 200), { headers: sameOriginWithoutCookieHeaders })).status)
      .toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`four sets at once from the same page: one is saved, the rest answer 409 with its value`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredBudget(sql)
    const actor = { userId: admin, requestId: null }

    const outcomes = await Promise.all(
      [100, 150, 250, 500].map((value) => setBudget(app, value, 200, actor, NOW)),
    )
    const saved = outcomes.filter((result) => result.outcome === `set`)
    expect(saved).toHaveLength(1)
    const value = saved[0].outcome === `set` ? saved[0].change.budgetUsd : -1
    expect(outcomes.filter((result) => result.outcome === `changed`)).toEqual(
      [1, 2, 3].map(() => ({ outcome: `changed`, current: value })),
    )
    expect((await written(sql)).audit).toHaveLength(1)
    expect((await shown(sql, app)).now).toBe(value)
  })
})

Deno.test(`a set leaves the old engine's file, the mirrored engine_meta and the tick's budget as they were, and the next mirror pass keeps it`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = await mirroredBudget(sql)
    const file = snapshot(db)
    const meta = await sql`SELECT * FROM engine_meta ORDER BY key`
    expect(await tickBudget(sql)).toBe(200)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(body(600, 200))
    expect(response.status).toBe(200)
    expect(snapshot(db)).toEqual(file)
    expect(await sql`SELECT * FROM engine_meta ORDER BY key`).toEqual(meta)
    // Until the handover the tick obeys the old engine's budget (docs/engine-queue.md).
    expect(await tickBudget(sql)).toBe(200)

    // The next pass, after the old engine changed its own budget, writes only the engine_ tables.
    db.prepare(`UPDATE meta SET value = '250' WHERE key = 'daily_budget_usd'`).run()
    expect((await mirrorEngine(db, sql)).success).toBe(true)
    expect(await tickBudget(sql)).toBe(250)
    expect(await shown(sql, app)).toEqual({ now: 600, project: 600, spend: 600, report: 600 })
    db.close()
  })
})

Deno.test(`the pages show the mirrored budget until a project is live, then $300, then the own one`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('daily_budget_usd', '1000')`
    expect(await readBudget(sql)).toBe(1000)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('financy', TRUE, ${NOW})`
    expect(await readBudget(sql)).toBe(1000)
    await sql`UPDATE queue_projects SET shadow = FALSE`
    expect(await readBudget(sql)).toBe(300)
    await sql`INSERT INTO daily_budget (usd, updated_by) VALUES (40, 1)`
    expect(await readBudget(sql)).toBe(40)
  })
})

Deno.test(`the table holds one budget at most, from 0 to 1000, whatever writes to it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO daily_budget (usd, updated_by) VALUES (100, 1)`
    for (
      const bad of [
        sql`INSERT INTO daily_budget (id, usd, updated_by) VALUES (FALSE, 100, 1)`,
        sql`INSERT INTO daily_budget (usd, updated_by) VALUES (100, 1)`,
        sql`UPDATE daily_budget SET usd = 1001`,
        sql`UPDATE daily_budget SET usd = -1`,
      ]
    ) await expect(bad).rejects.toThrow()
    expect(await sql`SELECT id, usd FROM daily_budget`).toEqual([{ id: true, usd: 100 }])
  })
})
