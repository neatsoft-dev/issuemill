/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { CEILING_SET_EVENT, PROJECT_LIVE_SET_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { readCeiling } from "@server/engine-settings/ceiling.ts"
import { liveProjects } from "@server/engine-queue/store.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  crossSiteHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { type EngineCallOptions, engineCalls } from "./engine-calls.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Setting a project live or back to shadow mode (`engine.project.live`) and setting the engine's
 * own lead ceiling (`engine.ceiling.set`), docs/engine-projects.md, on a real Postgres with every
 * migration applied: what each set writes, what each refusal leaves untouched and who may set.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)

type Call = ReturnType<typeof engineCalls>

/** What each test works with: both clients, an administrator, its calls and the notices so far. */
interface World {
  sql: postgres.Sql
  app: postgres.Sql
  admin: number
  call: (name: string, payload: unknown, options?: EngineCallOptions) => ReturnType<Call>
  notices: () => Promise<unknown[]>
}

/** Runs `body` on a fresh schema where `dotfiles` has a page and no `queue_projects` row. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const listener = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_live_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('dotfiles', 'spy4x/dotfiles')`
    const seen: { changed: number; schema: string }[] = []
    // Only this schema's hints: integration files running in parallel announce on the same channel.
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const notice = JSON.parse(payload)
      if (notice.schema === schema) seen.push(notice)
    })
    /** Every notice so far: once a marker sent now arrives, every earlier commit's has too. */
    const notices = async () => {
      const marker = { changed: -1, schema }
      await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, ${JSON.stringify(marker)})`
      const deadline = Date.now() + 5000
      while (!seen.some((notice) => notice.changed === -1)) {
        if (Date.now() > deadline) throw new Error(`the marker notice never arrived`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const found = seen.filter((notice) => notice.changed !== -1)
      seen.length = 0
      return found
    }
    const id = await account(sql, UserRole.ADMIN)
    const call = engineCalls(app, id, () => NOW)
    await body({ sql, app, admin: id, call, notices })
  } finally {
    await listener.end({ timeout: 5 })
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

/** Everything either set may write, to compare before and after a call that must write nothing. */
async function written(sql: postgres.Sql) {
  return {
    projects: await sql`SELECT project, shadow FROM queue_projects ORDER BY project`,
    ceiling: await sql`SELECT max_leads, updated_by FROM engine_ceiling`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    meta: await sql`SELECT * FROM engine_meta ORDER BY key`,
  }
}

/** The audit rows of `event`, oldest first. */
const audits = (sql: postgres.Sql, event: string) =>
  sql`
    SELECT actor_user_id, request_id, entity_type, details
    FROM audit_events WHERE event_kind = ${event} ORDER BY id`

const live = (name: unknown, value: unknown) => ({ name, live: value })
const ceiling = (value: unknown, expected: unknown) => ({ value, expected })

Deno.test(`an administrator sets dotfiles live and back to shadow, with an audit row and a notice each time`, async () => {
  await withWorld(async (world) => {
    const on = await world.call(`engine.project.live`, live(`dotfiles`, true))
    expect(on.status).toBe(200)
    expect(await on.json()).toEqual({ name: `dotfiles`, live: true, previous: false })
    expect([...await liveProjects(world.sql)]).toEqual([`dotfiles`])

    const off = await world.call(`engine.project.live`, live(`dotfiles`, false))
    expect(await off.json()).toEqual({ name: `dotfiles`, live: false, previous: true })
    expect([...await liveProjects(world.sql)]).toEqual([])
    expect(await world.sql`SELECT project, shadow FROM queue_projects`)
      .toEqual([{ project: `dotfiles`, shadow: true }])

    const row = (old: boolean, next: boolean) => ({
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `project`,
      details: { project: `dotfiles`, old, new: next },
    })
    expect(await audits(world.sql, PROJECT_LIVE_SET_EVENT)).toEqual([
      row(false, true),
      row(true, false),
    ])
    expect(await world.notices()).toHaveLength(2)
  })
})

Deno.test(`setting a project to the state it is in writes nothing and answers 200`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const response = await world.call(`engine.project.live`, live(`dotfiles`, false))
    expect(await response.json()).toEqual({ name: `dotfiles`, live: false, previous: false })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a project without a page is 404 and an invalid body is 400, and neither writes anything`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    expect((await world.call(`engine.project.live`, live(`ghost`, true))).status).toBe(404)
    const invalid = await world.call(`engine.project.live`, live(`dotfiles`, `yes`))
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error.reason).toBe(`PROJECT_LIVE_INVALID`)
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`an administrator sets the lead ceiling with its audit row, and 0 takes it off`, async () => {
  await withWorld(async (world) => {
    const set = await world.call(`engine.ceiling.set`, ceiling(2, 0))
    expect(await set.json()).toEqual({ ceiling: 2, previous: 0 })
    expect(await readCeiling(world.sql)).toBe(2)

    const off = await world.call(`engine.ceiling.set`, ceiling(0, 2))
    expect(await off.json()).toEqual({ ceiling: 0, previous: 2 })
    expect(await world.sql`SELECT max_leads, updated_by FROM engine_ceiling`)
      .toEqual([{ max_leads: 0, updated_by: world.admin }])

    const row = (old: number, next: number) => ({
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `engine`,
      details: { old, new: next },
    })
    expect(await audits(world.sql, CEILING_SET_EVENT)).toEqual([row(0, 2), row(2, 0)])
    expect(await world.notices()).toHaveLength(2)
  })
})

Deno.test(`with no own ceiling the mirrored one is read, and a stale expected is 409 CEILING_CHANGED writing nothing`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_meta (key, value) VALUES ('max_leads', '3')`
    expect(await readCeiling(world.sql)).toBe(3)
    const before = await written(world.sql)

    const stale = await world.call(`engine.ceiling.set`, ceiling(2, 0))
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `CEILING_CHANGED`,
      details: { code: `CEILING_CHANGED`, current: 3 },
    })
    // The value it is now writes nothing, whatever expected says: a retry that landed is no conflict.
    expect((await world.call(`engine.ceiling.set`, ceiling(3, 0))).status).toBe(200)
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

for (const role of [UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR]) {
  Deno.test(`role ${role} is 403 ENGINE_ADMIN_ONLY on both sets, and writes nothing`, async () => {
    await withWorld(async (world) => {
      const call = engineCalls(world.app, await account(world.sql, role), () => NOW)
      const before = await written(world.sql)
      for (
        const [name, payload] of [
          [`engine.project.live`, live(`dotfiles`, true)],
          [`engine.ceiling.set`, ceiling(2, 0)],
        ] as const
      ) {
        const response = await call(name, payload)
        expect(response.status, name).toBe(403)
        expect((await response.json()).error.reason, name).toBe(`ENGINE_ADMIN_ONLY`)
      }
      expect(await written(world.sql)).toEqual(before)
      expect(await world.notices()).toEqual([])
    })
  })
}

Deno.test(`without the second factor (401), cross-site (403) or signed out (401), both sets write nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const pending = engineCalls(
      world.app,
      world.admin,
      () => NOW,
      buildAuthData({
        user: { id: world.admin, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
        session: { secondFactor: SecondFactorStatus.Pending },
      }),
    )
    const signedOut = engineCalls(world.app, null, () => NOW)
    const cookieless = { headers: sameOriginWithoutCookieHeaders }
    for (
      const [name, payload] of [
        [`engine.project.live`, live(`dotfiles`, true)],
        [`engine.ceiling.set`, ceiling(2, 0)],
      ] as const
    ) {
      expect((await pending(name, payload)).status, name).toBe(401)
      expect((await world.call(name, payload, { headers: crossSiteHeaders })).status, name)
        .toBe(403)
      expect((await signedOut(name, payload, cookieless)).status, name).toBe(401)
    }
    expect(await written(world.sql)).toEqual(before)
  })
})
