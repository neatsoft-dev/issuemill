import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { RUN_STOP_ASKED_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertSample, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { stopCheck } from "@server/engine-runs/lifecycle.ts"
import { GRACEFUL_STOP_SEC, RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { askStop } from "@server/engine-runs/stop-request.ts"
import { closeRun, insertRun } from "@server/engine-runs/store.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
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
import { engineCalls } from "./engine-calls.ts"
import { joinEngineGroup, movedProjectRun, otherGroupRun } from "./engine-groups.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Stopping a run from the API (docs/engine-runs.md, "From the API") through `engine.run.stop` on a real
 * Postgres with every migration applied: what an ask writes, that asking again writes nothing,
 * what the run's page shows, who may ask, and that no stop reaches the old instance's runs. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they
 * are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T10:05:00.000Z`)

/** Runs `body` on a fresh schema: `sql` as the engine connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_stop_test_${uuidV7().replaceAll(`-`, ``)}`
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
 * On `app`, signed in as `who` or signed out: the stop through `engine.run.stop`
 * (`tests/integration/engine-calls.ts`) and the run's page through the API's engine route.
 */
function api(app: postgres.Sql, who: { id: number; role: UserRole } | null) {
  const call = engineCalls(app, who?.id ?? null, () => NOW)
  const route = createEngineRoute({
    auth: testSessionGuards(),
    mutationGuards: testMutationGuards,
    limit: async (_c, next) => await next(),
    chat: () => Promise.reject(new Error(`not read here`)),
    chats: () => Promise.reject(new Error(`not read here`)),
    now: () => NOW,
    overview: () => Promise.reject(new Error(`not read here`)),
    project: () => Promise.reject(new Error(`not read here`)),
    projects: () => Promise.reject(new Error(`not read here`)),
    run: (id, now) => readEngineRun(app, id, now),
    runs: () => Promise.reject(new Error(`not read here`)),
    runCursor: {
      encode: () => Promise.reject(new Error(`not read here`)),
      decode: () => Promise.reject(new Error(`not read here`)),
    },
    spend: () => Promise.reject(new Error(`not read here`)),
    checkProject: () => Promise.reject(new Error(`not checked here`)),
    digests: () => Promise.reject(new Error(`not read here`)),
    digest: () => Promise.reject(new Error(`not read here`)),
    pushes: () => Promise.reject(new Error(`not read here`)),
    stripChatImage: () => Promise.reject(new Error(`not read here`)),
    keepChatImage: () => Promise.reject(new Error(`not read here`)),
    chatImage: () => Promise.reject(new Error(`not read here`)),
    deleteChatImage: () => Promise.reject(new Error(`not read here`)),
    roleOf: () => Promise.reject(new Error(`not read here`)),
  })
  const auth = who ? buildAuthData({ user: { id: who.id, role: who.role } }) : null
  const mounted = mountRoute(`/engine`, route, auth)
  return {
    stop: (
      id: string,
      now: boolean,
      headers: Readonly<Record<string, string>> = sameOriginHeaders,
      key?: string,
    ) => call(`engine.run.stop`, { id, now }, { headers, key }),
    page: async (id: string) =>
      await (await mounted.request(`${API_URL}/engine/runs/${id}`, { headers: sameOriginHeaders }))
        .json(),
  }
}

/** Everything a stop may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    events: await sql`SELECT run_id, kind, detail FROM run_events ORDER BY id`,
    audit: await sql`
      SELECT event_kind, actor_user_id, request_id, entity_type, entity_id, details
      FROM audit_events ORDER BY id`,
    runs: await sql`SELECT id, status FROM runs ORDER BY id`,
    mirror: await sql`SELECT id, status, ended_at FROM engine_runs ORDER BY id`,
  }
}

const GRACEFUL = {
  askedAt: NOW.toISOString(),
  deadline: new Date(NOW.getTime() + GRACEFUL_STOP_SEC * 1000).toISOString(),
  now: false,
}

Deno.test(`a graceful stop is recorded once with its audit row, and the run's page shows its deadline`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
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
      const client = api(app, { id: admin, role: UserRole.ADMIN })
      const first = await client.stop(RUN.id, false)
      expect(first.status).toBe(200)
      expect(await first.json()).toEqual({ id: RUN.id, stop: GRACEFUL })
      const again = await client.stop(RUN.id, false)
      expect(again.status).toBe(200)
      expect(await again.json()).toEqual({ id: RUN.id, stop: GRACEFUL })

      const rows = await written(sql)
      expect(rows.events).toEqual([{
        run_id: RUN.id,
        kind: RunEventKind.StopRequest,
        detail: `api graceful stop by user ${admin}`,
      }])
      expect(rows.audit).toEqual([{
        event_kind: RUN_STOP_ASKED_EVENT,
        actor_user_id: admin,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entity_type: `run`,
        entity_id: RUN.id,
        details: { now: false, askedAt: NOW.toISOString() },
      }])
      const [{ created_at }] = await sql`SELECT created_at FROM audit_events`
      expect(created_at).toBeInstanceOf(Date)

      const page = await client.page(RUN.id)
      expect(page).toMatchObject({
        id: RUN.id,
        name: RUN.name,
        model: RUN.model,
        status: `running`,
        stop: GRACEFUL,
        stoppable: true,
        events: [{ at: NOW.toISOString(), kind: `stop-request`, detail: rows.events[0].detail }],
      })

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

Deno.test(`a stop now is recorded with its audit row, and a graceful ask after it writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    const stopNow = { askedAt: NOW.toISOString(), deadline: null, now: true }

    const response = await client.stop(RUN.id, true)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: RUN.id, stop: stopNow })
    const after = await written(sql)
    expect(after.events).toEqual([{
      run_id: RUN.id,
      kind: RunEventKind.StopNowRequest,
      detail: `api stop now by user ${admin}`,
    }])
    expect(after.audit).toMatchObject([{
      event_kind: RUN_STOP_ASKED_EVENT,
      actor_user_id: admin,
      entity_id: RUN.id,
      details: { now: true },
    }])

    for (const now of [false, true]) {
      const repeat = await client.stop(RUN.id, now)
      expect(repeat.status).toBe(200)
      expect(await repeat.json()).toEqual({ id: RUN.id, stop: stopNow })
    }
    expect(await written(sql)).toEqual(after)
    expect(await client.page(RUN.id)).toMatchObject({ stop: stopNow, stoppable: true })
  })
})

Deno.test(`a stop now after a graceful stop is recorded too`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    expect((await client.stop(RUN.id, false)).status).toBe(200)
    const now = await client.stop(RUN.id, true)
    expect(await now.json()).toMatchObject({ stop: { now: true, deadline: null } })
    const rows = await written(sql)
    expect(rows.events.map((event) => event.kind)).toEqual([
      RunEventKind.StopRequest,
      RunEventKind.StopNowRequest,
    ])
    expect(rows.audit.map((row) => row.details.now)).toEqual([false, true])
  })
})

Deno.test(`a run that already ended answers 409 RUN_ENDED and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    await closeRun(sql, RUN.id, RunStatus.Done, NOW)
    const before = await written(sql)
    const response = await api(app, { id: admin, role: UserRole.ADMIN }).stop(RUN.id, true)
    expect(response.status).toBe(409)
    expect((await response.json()).error.reason).toBe(`RUN_ENDED`)
    expect(await written(sql)).toEqual(before)
    expect(await api(app, { id: admin, role: UserRole.ADMIN }).page(RUN.id)).toMatchObject({
      status: `done`,
      stop: null,
      stoppable: false,
    })
  })
})

Deno.test(`no stop reaches the old instance: a running run of the mirror answers 404 and nothing acts`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = createOldEngine()
    insertSample(db)
    const pass = await mirrorEngine(db, sql)
    if (!pass.success) throw new Error(`the pass failed: ${pass.error}`)
    const before = await written(sql)
    expect(before.mirror).toMatchObject([{ id: RUN_ID, status: `running` }])

    const client = api(app, { id: admin, role: UserRole.ADMIN })
    for (const now of [false, true]) {
      const response = await client.stop(RUN_ID, now)
      expect(response.status).toBe(404)
      expect((await response.json()).error.message).toBe(`No such run`)
    }
    expect(await written(sql)).toEqual(before)
    expect(await client.page(RUN_ID)).toMatchObject({ id: RUN_ID, stop: null, stoppable: false })

    // A supervisor's stop check on that id finds no request, so the runner is never called.
    const runner = fakeRunner()
    const files = fakeFiles()
    const deps = fakeEngineDeps(sql, { runner, files, now: () => NOW })
    await stopCheck(deps, RUN_ID, { written: false })
    expect(runner.stopped).toEqual([])
    expect(files.files.size).toBe(0)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`below administrator, cross-site or signed out, a stop is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const before = await written(sql)

    expect((await api(app, { id: viewer, role: UserRole.VIEWER }).stop(RUN.id, true)).status)
      .toBe(403)
    expect((await api(app, { id: operator, role: UserRole.OPERATOR }).stop(RUN.id, true)).status)
      .toBe(403)
    const crossSite = await api(app, { id: admin, role: UserRole.ADMIN })
      .stop(RUN.id, true, crossSiteHeaders)
    expect(crossSite.status).toBe(403)
    const signedOut = await api(app, null).stop(RUN.id, true, sameOriginWithoutCookieHeaders)
    expect(signedOut.status).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a stop of a run of a group the administrator is not in answers 404 and writes nothing, running or ended`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const running = await otherGroupRun(sql)
    const ended = await otherGroupRun(sql, RunStatus.Done)
    const before = await written(sql)
    for (const { id } of [running, ended]) {
      const response = await api(app, { id: admin, role: UserRole.ADMIN }).stop(id, true)
      // As for a run that does not exist, so the answer tells nothing of the run, its status either.
      expect(response.status, id).toBe(404)
      expect((await response.json()).error.message).toBe(`No such run`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a stop of a run of a group the administrator is in is asked`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    await joinEngineGroup(sql, admin, run.group)
    const response = await api(app, { id: admin, role: UserRole.ADMIN }).stop(run.id, true)
    expect(response.status).toBe(200)
    expect((await written(sql)).events).toEqual([
      {
        run_id: run.id,
        kind: RunEventKind.StopNowRequest,
        detail: `api stop now by user ${admin}`,
      },
    ])
  })
})

Deno.test(`a stop of a run on another group's account follows its project's group, not the account's`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await movedProjectRun(sql)
    await joinEngineGroup(sql, admin, run.account)
    const stop = () => api(app, { id: admin, role: UserRole.ADMIN }).stop(run.id, true)
    expect((await stop()).status).toBe(404)
    expect((await written(sql)).events).toEqual([])

    await joinEngineGroup(sql, admin, run.project)
    expect((await stop()).status).toBe(200)
    expect((await written(sql)).events).toHaveLength(1)
  })
})

Deno.test(`a stop of a run of no group is asked for a scope that sees what has no group, and not found for one that does not`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const actor = { userId: admin, requestId: null }
    const blind = { groups: new Set<string>(), unassigned: false }
    expect(await askStop(app, RUN.id, true, actor, blind, NOW)).toEqual({ outcome: `not_found` })
    expect((await written(sql)).events).toEqual([])
    const sees = { groups: new Set<string>(), unassigned: true }
    expect((await askStop(app, RUN.id, true, actor, sees, NOW)).outcome).toBe(`asked`)
    expect((await written(sql)).events).toHaveLength(1)
  })
})

Deno.test(`a stop with no scope, the host's, is asked of a run of any group`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    const actor = { userId: admin, requestId: null }
    expect((await askStop(app, run.id, false, actor, null, NOW)).outcome).toBe(`asked`)
  })
})
