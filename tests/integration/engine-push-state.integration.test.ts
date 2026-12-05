/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { PushKind } from "@server/engine-pushes/push.ts"
import { pusher } from "@server/engine-pushes/send.ts"
import {
  pushStatePoll,
  pushStateStore,
  readPushStatus,
  requestTestPush,
} from "@server/engine-pushes/state.ts"
import { ACCOUNTS, envOf, fakeNtfy } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { sameOriginWithoutCookieHeaders } from "../../apps/api/_testing/mutation-requests.ts"
import { engineCalls } from "./engine-calls.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The push state and the test pushes (docs/engine-pushes.md, "Push state and test pushes") on a
 * real Postgres with every migration applied: the dispatcher's poll with the real `sendPush` on a
 * fake ntfy, the claim that sends each request once, and `engine.push.test` through the API's call
 * route. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails
 * when they are missing rather than skipping.
 */

const NOW = new Date(`2026-12-05T03:00:00.000Z`)
const LATER = new Date(`2026-12-05T03:00:15.000Z`)
const TOKEN = `tk_secret_engine`

/** What each test works with: both clients, an administrator and the change notices so far. */
interface World {
  sql: postgres.Sql
  app: postgres.Sql
  admin: number
  notices: () => Promise<unknown[]>
}

/** Runs `body` on a fresh schema: `sql` as the dispatcher connects, `app` as the API does (camel). */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const listener = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_push_state_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    const seen: { changed: number; schema: string }[] = []
    await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const notice = JSON.parse(payload)
      if (notice.schema === schema) seen.push(notice)
    })
    /** Every notice so far; a marker sent now proves every earlier commit's notice arrived. */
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
    await body({ sql, app, admin: await account(sql, UserRole.ADMIN), notices })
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

/** The env of an engine on its own ntfy server, with credentials in the URL and a token. */
const OWN_SERVER = {
  ENGINE_NTFY_URL: `https://user:pass@push.example.com:8443`,
  ENGINE_NTFY_TOKEN: TOKEN,
  ENGINE_NTFY_TOPIC: `engine-test`,
}

/** One dispatcher poll on `sql` with `values` as its env, the real `sendPush` and a fake ntfy. */
function poller(sql: postgres.Sql, values: Record<string, string>, at = NOW) {
  const ntfy = fakeNtfy()
  const env = envOf(values)
  const logs: string[] = []
  const poll = () =>
    pushStatePoll({
      env,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      store: pushStateStore(sql),
      send: (push) =>
        pusher({
          sql,
          env,
          now: () => at,
          fetch: ntfy.fetch,
          sleep: () => Promise.resolve(),
          readAccounts: () => Promise.resolve(ACCOUNTS),
          scan: () => Promise.resolve(true),
        })(push, null),
      now: () => at,
      log: (text) => logs.push(text),
    })
  return { poll, ntfy, logs }
}

/** Every table row this feature writes, as text, to search for a secret. */
async function everything(sql: postgres.Sql): Promise<string> {
  const state = await sql`SELECT * FROM engine_push_state`
  const tests = await sql`SELECT * FROM engine_push_tests`
  return JSON.stringify({ state, tests })
}

Deno.test(`a poll records the state with the host only, never the token or the URL's credentials`, async () => {
  await withWorld(async (world) => {
    await poller(world.sql, OWN_SERVER).poll()

    const rows = await world.sql`
      SELECT enabled, host, topic, live, reason, recorded_at FROM engine_push_state`
    expect(rows).toEqual([{
      enabled: true,
      host: `push.example.com:8443`,
      topic: `engine-test`,
      live: false,
      reason: null,
      recorded_at: NOW,
    }])
    const text = await everything(world.sql)
    for (const secret of [TOKEN, `user:pass`, `https://`]) expect(text).not.toContain(secret)
  })
})

Deno.test(`a poll records off with the guard's reason, and hints only when the state changes`, async () => {
  await withWorld(async (world) => {
    await world.notices()
    await poller(world.sql, {}).poll()
    expect(await world.notices()).toHaveLength(1)
    await poller(world.sql, {}, LATER).poll()
    expect(await world.notices()).toEqual([])

    const [row] = await world.sql`SELECT enabled, host, topic, reason, recorded_at
      FROM engine_push_state`
    expect(row).toEqual({
      enabled: false,
      host: null,
      topic: null,
      reason: `ENGINE_NTFY_TOPIC is not set`,
      recorded_at: LATER,
    })
    await poller(world.sql, OWN_SERVER, LATER).poll()
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`two claims at once take a waiting request once between them, and a done one never`, async () => {
  await withWorld(async (world) => {
    const store = pushStateStore(world.sql)
    const asked = await requestTestPush(world.sql, { userId: world.admin, requestId: null }, NOW)
    const claims = await Promise.all([store.claim(LATER), store.claim(LATER), store.claim(LATER)])
    expect(claims.flat()).toEqual([asked.id])
    await store.finish(asked.id, { sent: true, detail: `sent` }, LATER)
    expect(await store.claim(LATER)).toEqual([])
  })
})

Deno.test(`a test push asked while pushes are on goes out once and records sent`, async () => {
  await withWorld(async (world) => {
    const call = engineCalls(world.app, world.admin, () => NOW)
    const asked = await (await call(`engine.push.test`, {})).json()
    const { poll, ntfy } = poller(world.sql, OWN_SERVER, LATER)
    await poll()
    await poll()

    expect(ntfy.taken).toHaveLength(1)
    expect(ntfy.taken[0].url).toBe(`https://user:pass@push.example.com:8443/engine-test`)
    const [request] = await world.sql`SELECT id, sent, detail, done_at FROM engine_push_tests`
    expect(request).toEqual({
      id: asked.id,
      sent: true,
      detail: `sent to ENGINE_NTFY_TOPIC`,
      done_at: LATER,
    })
    const pushes = await world.sql`SELECT kind, live FROM pushes`
    expect(pushes).toEqual([{ kind: PushKind.Test, live: false }])
    expect(await everything(world.sql)).not.toContain(TOKEN)
  })
})

Deno.test(`a test push asked while pushes are off is not delivered and records the guard's reason`, async () => {
  await withWorld(async (world) => {
    const asked = await requestTestPush(world.sql, { userId: world.admin, requestId: null }, NOW)
    const { poll, ntfy } = poller(world.sql, {}, LATER)
    await poll()

    expect(ntfy.taken).toEqual([])
    const [request] = await world.sql`SELECT id, sent, detail FROM engine_push_tests`
    expect(request).toEqual({ id: asked.id, sent: false, detail: `ENGINE_NTFY_TOPIC is not set` })
    expect(await world.sql`SELECT 1 FROM pushes`).toEqual([])
  })
})

Deno.test(`the status read answers no state before the first poll, then the state and latest test`, async () => {
  await withWorld(async (world) => {
    expect(await readPushStatus(world.app)).toEqual({ state: null, test: null })
    const asked = await requestTestPush(world.app, { userId: world.admin, requestId: null }, NOW)
    await poller(world.sql, OWN_SERVER, LATER).poll()

    expect(await readPushStatus(world.app)).toEqual({
      state: {
        on: true,
        host: `push.example.com:8443`,
        topic: `engine-test`,
        live: false,
        reason: null,
        recordedAt: LATER.toISOString(),
      },
      test: {
        id: asked.id,
        requestedAt: NOW.toISOString(),
        doneAt: LATER.toISOString(),
        sent: true,
        detail: `sent to ENGINE_NTFY_TOPIC`,
      },
    })
    expect(await readPushStatus(world.sql)).toEqual(await readPushStatus(world.app))
  })
})

Deno.test(`a second ask while one waits answers the waiting one and adds no row`, async () => {
  await withWorld(async (world) => {
    const call = engineCalls(world.app, world.admin, () => NOW)
    await world.notices()
    const first = await call(`engine.push.test`, {})
    const second = await call(`engine.push.test`, {})

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const firstBody = await first.json()
    expect(await second.json()).toEqual(firstBody)
    expect(firstBody).toEqual({
      id: expect.any(String),
      requestedAt: NOW.toISOString(),
      doneAt: null,
      sent: null,
      detail: null,
    })
    const rows = await world.sql`SELECT id, requested_by FROM engine_push_tests`
    expect(rows).toEqual([{ id: firstBody.id, requested_by: world.admin }])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`two asks at once add one row`, async () => {
  await withWorld(async (world) => {
    const actor = { userId: world.admin, requestId: null }
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => requestTestPush(world.app, actor, NOW)),
    )
    expect(new Set(answers.map((answer) => answer.id)).size).toBe(1)
    expect(await world.sql`SELECT 1 FROM engine_push_tests`).toHaveLength(1)
  })
})

Deno.test(`the same idempotency key twice adds one row, even after the first was sent`, async () => {
  await withWorld(async (world) => {
    const call = engineCalls(world.app, world.admin, () => NOW)
    const first = await (await call(`engine.push.test`, {}, { key: `push-test-retry` })).json()
    await poller(world.sql, OWN_SERVER, LATER).poll()
    const again = await call(`engine.push.test`, {}, { key: `push-test-retry` })

    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(first)
    expect(await world.sql`SELECT id FROM engine_push_tests`).toEqual([{ id: first.id }])
  })
})

for (const role of [UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR]) {
  Deno.test(`role ${role} is 403 ENGINE_ADMIN_ONLY and asks for no test push`, async () => {
    await withWorld(async (world) => {
      const id = await account(world.sql, role)
      const response = await engineCalls(world.app, id, () => NOW)(`engine.push.test`, {})
      expect(response.status).toBe(403)
      expect((await response.json()).error.reason).toBe(`ENGINE_ADMIN_ONLY`)
      expect(await world.sql`SELECT 1 FROM engine_push_tests`).toEqual([])
    })
  })
}

Deno.test(`signed out, an ask is refused and records nothing`, async () => {
  await withWorld(async (world) => {
    const signedOut = engineCalls(world.app, null, () => NOW)
    const options = { headers: sameOriginWithoutCookieHeaders }
    expect((await signedOut(`engine.push.test`, {}, options)).status).toBe(401)
    expect(await world.sql`SELECT 1 FROM engine_push_tests`).toEqual([])
  })
})
