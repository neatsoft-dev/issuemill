/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import type { DatabaseSync } from "node:sqlite"
import { UserRole } from "@domain/identity"
import { LEAD_LIMIT_SET_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import { setLeadLimit } from "@server/engine-overview/lead-limit.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readEngineOverview, readEngineProject } from "@server/engine-overview/read-overview.ts"
import { readSignals } from "@server/engine-queue/dispatcher.ts"
import { createEngineRoute } from "../../apps/api/routes/engine.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  testMutationGuards,
  testSessionGuards,
} from "../../apps/api/_testing/mutation-requests.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Setting a project's lead limit (docs/engine-projects.md, "Set the lead limit") through the API
 * route on a real Postgres with every migration applied: what a set writes, what each refusal
 * leaves untouched, who may set, that two sets at once serialize, that the pages read the limit
 * set here, and that the old engine's file, its mirrored limits and the shadow tick's reading stay
 * as they were. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it
 * fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)

/** Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_lead_limit_test_${uuidV7().replaceAll(`-`, ``)}`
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

/** The API's engine route on `app`, signed in as `userId` with `role`, or signed out. */
function api(app: postgres.Sql, who: { id: number; role: UserRole } | null) {
  const notHere = () => Promise.reject(new Error(`not called here`))
  const route = createEngineRoute({
    auth: testSessionGuards(),
    limit: async (_c, next) => await next(),
    now: () => NOW,
    overview: notHere,
    project: notHere,
    run: notHere,
    runs: notHere,
    projects: notHere,
    spend: notHere,
    mutationGuard: testMutationGuards.signedIn,
    checkProject: notHere,
    addProject: notHere,
    answer: notHere,
    undoAnswer: notHere,
    stopRun: notHere,
    setLeadLimit: (name, value, expected, actor) => setLeadLimit(app, name, value, expected, actor),
    setBudget: notHere,
  })
  const auth = who ? buildAuthData({ user: { id: who.id, role: who.role } }) : null
  const mounted = mountRoute(`/engine`, route, auth)
  return (
    name: string,
    body: string,
    headers: Readonly<Record<string, string>> = sameOriginHeaders,
  ) =>
    mounted.request(`${API_URL}/engine/projects/${name}/lead-limit`, {
      method: `PUT`,
      headers,
      body,
    })
}

const body = (value: unknown, expected: unknown) => JSON.stringify({ value, expected })

/** Everything a set may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    limits: await sql`SELECT project, max_leads, updated_by FROM project_lead_limits ORDER BY 1`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    mirrored: await sql`SELECT * FROM engine_project_limits ORDER BY project`,
    changes: await sql`SELECT * FROM engine_limit_changes ORDER BY id`,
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

/** The old engine with `seed` registered at lead limit 1, mirrored into `sql`. */
async function mirroredSeed(sql: postgres.Sql): Promise<DatabaseSync> {
  const db = createOldEngine()
  insertRow(db, `projects`, {
    name: `seed`,
    repo: `spy4x/seed`,
    added_at: `2026-11-07T22:17:41.362Z`,
    position: 1,
  })
  insertRow(db, `project_limits`, {
    project: `seed`,
    max_leads: 1,
    updated_at: `2026-11-11T20:40:51.725Z`,
  })
  const result = await mirrorEngine(db, sql)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return db
}

/** A run of `seed` going now, as the mirror holds it. */
async function runningSeedRun(sql: postgres.Sql): Promise<void> {
  await sql`
    INSERT INTO engine_runs (
      id, name, mode, model, effort, cwd, issue, deadline_sec, budget_micros, max_turns, allow,
      started_at, status
    ) VALUES (
      ${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/seed', 'spy4x/seed#1', 3600,
      1000000, 100, '[]', ${NOW}, 'running'
    )`
}

Deno.test(`an administrator sets a lead limit with its audit row, and every page reads it`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    await runningSeedRun(sql)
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
      const response = await api(app, { id: admin, role: UserRole.ADMIN })(
        `seed`,
        body(3, 1),
      )

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        name: `seed`,
        leadLimit: 3,
        previous: 1,
        running: 1,
      })
      expect(await sql`SELECT project, max_leads, updated_by FROM project_lead_limits`).toEqual([
        { project: `seed`, max_leads: 3, updated_by: admin },
      ])
      expect(
        await sql`
          SELECT event_kind, actor_user_id, request_id, entity_type, details,
            created_at IS NOT NULL AS dated
          FROM audit_events`,
      ).toEqual([{
        event_kind: LEAD_LIMIT_SET_EVENT,
        actor_user_id: admin,
        request_id: `req-test-1`,
        entity_type: `project`,
        details: { project: `seed`, old: 1, new: 3 },
        dated: true,
      }])
      expect((await readProjectList(app, NOW)).find((row) => row.name === `seed`)?.leadLimit)
        .toBe(3)
      const page = await readEngineProject(app, NOW, `seed`)
      expect([page?.leadLimit, page?.anyLeadLimit]).toEqual([3, true])
      expect((await readEngineOverview(app, NOW)).leadLimit).toBeNull()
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

Deno.test(`a limit of 0 set here turns the project off on its page and the overview, over the mirrored 1`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    expect((await readEngineOverview(app, NOW)).anyLeadLimit).toBe(true)

    expect((await api(app, { id: admin, role: UserRole.ADMIN })(`seed`, body(0, 1))).status)
      .toBe(200)
    expect((await readEngineOverview(app, NOW)).anyLeadLimit).toBe(false)
    const page = await readEngineProject(app, NOW, `seed`)
    expect([page?.leadLimit, page?.anyLeadLimit]).toEqual([0, false])
    expect((await readProjectList(app, NOW)).map((row) => [row.name, row.leadLimit])).toEqual([
      [`seed`, 0],
    ])
  })
})

Deno.test(`setting the limit it has already answers 200 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const before = await written(sql)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(`seed`, body(1, 1))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      name: `seed`,
      leadLimit: 1,
      previous: 1,
      running: 0,
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a retried set answers unchanged and logs once, and Undo with the numbers swapped restores the limit`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const put = api(app, { id: admin, role: UserRole.ADMIN })

    expect((await put(`seed`, body(4, 1))).status).toBe(200)
    // The same request again: the page still sends the 1 it showed, and the limit is 4 now.
    const retried = await put(`seed`, body(4, 1))
    expect(retried.status).toBe(200)
    expect(await retried.json()).toEqual({ name: `seed`, leadLimit: 4, previous: 4, running: 0 })
    const undo = await put(`seed`, body(1, 4))
    expect(await undo.json()).toEqual({ name: `seed`, leadLimit: 1, previous: 4, running: 0 })

    expect((await readEngineProject(app, NOW, `seed`))?.leadLimit).toBe(1)
    expect((await written(sql)).audit.map((row) => row.details)).toEqual([
      { project: `seed`, old: 1, new: 4 },
      { project: `seed`, old: 4, new: 1 },
    ])
  })
})

Deno.test(`a stale expected limit answers 409 LEAD_LIMIT_CHANGED with the limit now and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const before = await written(sql)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(`seed`, body(5, 2))
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatchObject({
      reason: `LEAD_LIMIT_CHANGED`,
      message: `The lead limit changed since you opened this page. It's now 1. Nothing was saved.`,
      details: { current: 1 },
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a value that is no whole number from 0 to 10, or a project without a page, writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const before = await written(sql)
    const put = api(app, { id: admin, role: UserRole.ADMIN })

    for (
      const bad of [
        body(-1, 1),
        body(11, 1),
        body(2.5, 1),
        body(`3`, 1),
        JSON.stringify({ expected: 1 }),
      ]
    ) {
      const response = await put(`seed`, bad)
      expect(response.status, bad).toBe(400)
      expect((await response.json()).error.reason, bad).toBe(`LEAD_LIMIT_INVALID`)
    }
    for (const name of [`ghost`, `a%20b`]) {
      const response = await put(name, body(3, 0))
      expect(response.status, name).toBe(404)
      expect((await response.json()).error.message, name).toBe(`Project not found`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`below administrator, cross-site or signed out, a set is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const before = await written(sql)

    expect((await api(app, { id: viewer, role: UserRole.VIEWER })(`seed`, body(3, 1))).status)
      .toBe(404)
    expect((await api(app, { id: operator, role: UserRole.OPERATOR })(`seed`, body(3, 1))).status)
      .toBe(403)
    const asAdmin = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await asAdmin(`seed`, body(3, 1), crossSiteHeaders)).status).toBe(403)
    const noOrigin = { "content-type": `application/json`, cookie: `sessionIdToken=1:t` }
    expect((await asAdmin(`seed`, body(3, 1), noOrigin)).status).toBe(403)
    expect((await api(app, null)(`seed`, body(3, 1), sameOriginWithoutCookieHeaders)).status)
      .toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`four sets of one project at once from the same page: one is saved, the rest answer 409 with its value`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    const actor = { userId: admin, requestId: null }

    const outcomes = await Promise.all(
      [2, 3, 4, 5].map((value) => setLeadLimit(app, `seed`, value, 1, actor)),
    )
    const saved = outcomes.filter((result) => result.outcome === `set`)
    expect(saved).toHaveLength(1)
    const value = saved[0].outcome === `set` ? saved[0].change.leadLimit : -1
    expect(outcomes.filter((result) => result.outcome === `changed`)).toEqual(
      [1, 2, 3].map(() => ({ outcome: `changed`, current: value })),
    )
    expect((await written(sql)).audit).toHaveLength(1)
    expect((await readEngineProject(app, NOW, `seed`))?.leadLimit).toBe(value)
  })
})

Deno.test(`a set leaves the old engine's file, its mirrored limits and the shadow tick's reading as they were`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = await mirroredSeed(sql)
    const file = snapshot(db)
    const mirrored = await sql`SELECT * FROM engine_project_limits ORDER BY project`
    const changes = await sql`SELECT * FROM engine_limit_changes ORDER BY id`
    const signals = await readSignals(sql)

    const response = await api(app, { id: admin, role: UserRole.ADMIN })(`seed`, body(6, 1))
    expect(response.status).toBe(200)
    expect(snapshot(db)).toEqual(file)
    expect(await sql`SELECT * FROM engine_project_limits ORDER BY project`).toEqual(mirrored)
    expect(await sql`SELECT * FROM engine_limit_changes ORDER BY id`).toEqual(changes)
    expect(await readSignals(sql)).toEqual(signals)

    // The next mirror pass keeps the limit set here: it writes only the engine_ tables.
    const pass = await mirrorEngine(db, sql)
    expect(pass.success).toBe(true)
    expect((await readEngineProject(app, NOW, `seed`))?.leadLimit).toBe(6)
    db.close()
  })
})
