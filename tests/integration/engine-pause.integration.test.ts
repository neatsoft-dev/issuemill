/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { PAUSE_REASON_MAX, PAUSE_SET_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { readPassPause } from "@server/engine-queue/own-settings.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  crossSiteHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { type EngineCallOptions, engineCalls } from "./engine-calls.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Pausing the new engine (docs/engine-pause.md) through `engine.pause.set` on a real Postgres with
 * every migration applied: one test per row of the issue's table of states, what each refusal leaves
 * untouched, who may set, and that two sets at once serialize. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)
/** When a seeded pause was set, long before any call of a test. */
const SEEDED_AT = new Date(`2026-01-01T00:00:00.000Z`)

/** What each test works with: both clients, an administrator and the change notices so far. */
interface World {
  sql: postgres.Sql
  app: postgres.Sql
  admin: number
  put: (payload: unknown, options?: EngineCallOptions) => ReturnType<ReturnType<typeof engineCalls>>
  notices: () => Promise<unknown[]>
}

/** Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const listener = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_pause_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    const seen: { changed: number; schema: string }[] = []
    // Only this schema's hints: integration files running in parallel announce on the same channel.
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const notice = JSON.parse(payload)
      if (notice.schema === schema) seen.push(notice)
    })
    /**
     * Every notice so far. Postgres delivers in commit order, so once a marker sent now arrives,
     * every notice of an earlier commit has too, and a missing one is proven absent.
     */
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
    await body({
      sql,
      app,
      admin: id,
      put: (payload, callOptions) => call(`engine.pause.set`, payload, callOptions),
      notices,
    })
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

/** Pauses the engine for `reason` as an earlier set left it. */
const seed = (sql: postgres.Sql, reason: string) =>
  sql`INSERT INTO engine_pause (reason, updated_at) VALUES (${reason}, ${SEEDED_AT})`

const body = (value: unknown, expected: unknown) => ({ value, expected })

/** Everything a set may write, to compare before and after a call that must write nothing. */
async function written(sql: postgres.Sql) {
  return {
    pause: await sql`SELECT id, reason, updated_at FROM engine_pause`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    meta: await sql`SELECT * FROM engine_meta ORDER BY key`,
  }
}

/** The reason stored now, `null` when the engine is not paused. */
async function stored(sql: postgres.Sql): Promise<string | null> {
  const rows = await sql<{ reason: string }[]>`SELECT reason FROM engine_pause`
  return rows[0]?.reason ?? null
}

/** The audit rows of pause sets, oldest first. */
const audits = (sql: postgres.Sql) =>
  sql`
    SELECT event_kind, actor_user_id, request_id, entity_type, details
    FROM audit_events WHERE event_kind = ${PAUSE_SET_EVENT} ORDER BY id`

/** The one audit row a change from `old` to `next` by `actor` leaves. */
const auditRow = (actor: number, old: string | null, next: string | null) => ({
  event_kind: PAUSE_SET_EVENT,
  actor_user_id: actor,
  request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  entity_type: `engine`,
  details: { old, new: next },
})

/** Expects `call` to be refused with 409 `PAUSE_CHANGED` naming `current`, writing nothing. */
async function expectChanged(world: World, payload: unknown, current: string | null) {
  const before = await written(world.sql)
  const response = await world.put(payload)
  expect(response.status, JSON.stringify(payload)).toBe(409)
  expect((await response.json()).error, JSON.stringify(payload)).toMatchObject({
    reason: `PAUSE_CHANGED`,
    details: { code: `PAUSE_CHANGED`, current },
  })
  expect(await written(world.sql)).toEqual(before)
  expect(await world.notices()).toEqual([])
}

Deno.test(`with no pause, a reason pauses the engine with its row, audit row and notice`, async () => {
  await withWorld(async (world) => {
    const response = await world.put(body(`x`, null))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reason: `x`, previous: null })
    expect(await world.sql`SELECT id, reason FROM engine_pause`).toEqual([{
      id: true,
      reason: `x`,
    }])
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, null, `x`)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a paused engine resumes on null: the row is gone, with an audit row and a notice`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    const response = await world.put(body(null, `a`))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reason: null, previous: `a` })
    expect(await world.sql`SELECT reason FROM engine_pause`).toEqual([])
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, `a`, null)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a new reason replaces the one now and moves updated_at, with an audit row and a notice`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    const response = await world.put(body(`b`, `a`))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reason: `b`, previous: `a` })
    const rows = await world.sql<{ reason: string; updated_at: Date }[]>`
      SELECT reason, updated_at FROM engine_pause`
    expect(rows.map((row) => row.reason)).toEqual([`b`])
    expect(rows[0].updated_at.getTime()).toBeGreaterThan(SEEDED_AT.getTime())
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, `a`, `b`)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`the reason it has already answers 200 and writes no row, audit row or notice`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    const before = await written(world.sql)
    const response = await world.put(body(`a`, `a`))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reason: `a`, previous: `a` })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`resuming an engine that is not paused answers 200 and writes nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const response = await world.put(body(null, null))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ reason: null, previous: null })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a caller who saw no pause gets 409 PAUSE_CHANGED with the reason now, whatever it sends`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    for (const value of [`b`, `a`, null]) await expectChanged(world, body(value, null), `a`)
  })
})

Deno.test(`a caller who saw a pause that is gone gets 409 PAUSE_CHANGED with null, whatever it sends`, async () => {
  await withWorld(async (world) => {
    for (const value of [`b`, `a`, null]) await expectChanged(world, body(value, `a`), null)
  })
})

Deno.test(`expected is compared exactly: another case or spacing is 409 PAUSE_CHANGED`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    for (const expected of [`A`, ` a`, `a `]) await expectChanged(world, body(`b`, expected), `a`)
  })
})

const INVALID: [string, unknown][] = [
  [`an empty reason`, body(``, null)],
  [`a reason of spaces only`, body(`   `, null)],
  [`301 characters after the trim`, body(` ${`x`.repeat(PAUSE_REASON_MAX + 1)} `, null)],
  [`a number as the reason`, body(5, null)],
  [`a NUL character, which Postgres cannot store`, body(`a\0b`, null)],
  [`a broken surrogate pair`, body(`a\ud800b`, null)],
  [`a number as expected`, body(`x`, 5)],
  [`no value`, { expected: null }],
  [`no expected`, { value: `x` }],
  [`an extra key`, { value: `x`, expected: null, project: `seed` }],
  [`no object`, `x`],
]

for (const paused of [null, `a`]) {
  for (const [name, payload] of INVALID) {
    Deno.test(`${name} is 400 PAUSE_INVALID and writes nothing, ${paused ?? `not`} paused`, async () => {
      await withWorld(async (world) => {
        if (paused) await seed(world.sql, paused)
        const before = await written(world.sql)
        const response = await world.put(payload)

        expect(response.status).toBe(400)
        expect((await response.json()).error.reason).toBe(`PAUSE_INVALID`)
        expect(await written(world.sql)).toEqual(before)
        expect(await world.notices()).toEqual([])
      })
    })
  }
}

Deno.test(`a reason is stored and answered trimmed, as a change from no pause`, async () => {
  await withWorld(async (world) => {
    const response = await world.put(body(`  x  `, null))

    expect(await response.json()).toEqual({ reason: `x`, previous: null })
    expect(await stored(world.sql)).toBe(`x`)
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, null, `x`)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a reason is stored and answered trimmed, as a change from another reason`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `a`)
    const response = await world.put(body(`  x  `, `a`))

    expect(await response.json()).toEqual({ reason: `x`, previous: `a` })
    expect(await stored(world.sql)).toBe(`x`)
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, `a`, `x`)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a reason that trims to the one now is no change`, async () => {
  await withWorld(async (world) => {
    await seed(world.sql, `x`)
    const before = await written(world.sql)
    const response = await world.put(body(`  x  `, `x`))

    expect(await response.json()).toEqual({ reason: `x`, previous: `x` })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a reason of exactly 300 characters after the trim is stored`, async () => {
  await withWorld(async (world) => {
    const reason = `x`.repeat(PAUSE_REASON_MAX)
    expect((await world.put(body(`  ${reason}  `, null))).status).toBe(200)
    expect(await stored(world.sql)).toBe(reason)
  })
})

for (const role of [UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR]) {
  Deno.test(`role ${role} is 403 ENGINE_ADMIN_ONLY before the payload is read, and writes nothing`, async () => {
    await withWorld(async (world) => {
      await seed(world.sql, `a`)
      const id = await account(world.sql, role)
      const call = engineCalls(world.app, id, () => NOW)
      const before = await written(world.sql)

      for (const payload of [body(null, `a`), body(`b`, `a`), body(``, 5), `no object`]) {
        const response = await call(`engine.pause.set`, payload)
        expect(response.status, JSON.stringify(payload)).toBe(403)
        expect((await response.json()).error.reason, JSON.stringify(payload))
          .toBe(`ENGINE_ADMIN_ONLY`)
      }
      expect(await written(world.sql)).toEqual(before)
      expect(await world.notices()).toEqual([])
    })
  })
}

Deno.test(`without the second factor, cross-site or signed out, a set is refused and writes nothing`, async () => {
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
    expect((await pending(`engine.pause.set`, body(`x`, null))).status).toBe(401)
    expect((await world.put(body(`x`, null), { headers: crossSiteHeaders })).status).toBe(403)
    const signedOut = engineCalls(world.app, null, () => NOW)
    const options = { headers: sameOriginWithoutCookieHeaders }
    expect((await signedOut(`engine.pause.set`, body(`x`, null), options)).status).toBe(401)
    expect(await written(world.sql)).toEqual(before)
  })
})

Deno.test(`a retry with the same idempotency key sets once and replays the first answer`, async () => {
  await withWorld(async (world) => {
    const first = await world.put(body(`x`, null), { key: `pause-retry` })
    const again = await world.put(body(`x`, null), { key: `pause-retry` })

    expect([first.status, again.status]).toEqual([200, 200])
    expect(await again.json()).toEqual(await first.json())
    expect(await audits(world.sql)).toHaveLength(1)
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`two sets at once with the same expected: one wins, the other answers PAUSE_CHANGED with its reason`, async () => {
  await withWorld(async (world) => {
    const answers = await Promise.all([world.put(body(`x`, null)), world.put(body(`y`, null))])

    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409])
    const winner = await stored(world.sql)
    const loser = answers.find((answer) => answer.status === 409)!
    expect((await loser.json()).error).toMatchObject({
      reason: `PAUSE_CHANGED`,
      details: { code: `PAUSE_CHANGED`, current: winner },
    })
    expect(await audits(world.sql)).toEqual([auditRow(world.admin, null, winner)])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a set leaves the mirrored pause alone, and a pass with a live project obeys it until it resumes`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'mirror')`
    await world.sql`
      INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, ${NOW})`
    const meta = await world.sql`SELECT * FROM engine_meta ORDER BY key`

    await world.put(body(`own`, null))
    expect(await readPassPause(world.sql)).toBe(`own`)
    expect(await world.sql`SELECT * FROM engine_meta ORDER BY key`).toEqual(meta)

    await world.put(body(null, `own`))
    expect(await readPassPause(world.sql)).toBeNull()
  })
})
