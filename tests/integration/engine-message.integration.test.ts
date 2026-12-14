import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { RUN_MESSAGE_SENT_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertSample, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { sendMessage } from "@server/engine-runs/message-request.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { closeRun, insertRun } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  crossSiteHeaders,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { engineCalls } from "./engine-calls.ts"
import { joinEngineGroup, otherGroupRun } from "./engine-groups.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Sending a running run a message from the API (docs/engine-runs.md, "Messages") through
 * `engine.run.message` on a real Postgres with every migration applied: what a message writes,
 * that a retry with its key writes once, which bodies and runs are refused, and who may send. The
 * supervisor's side is in `engine-runs.integration.test.ts`. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-20T10:05:00.000Z`)

/** Runs `body` on a fresh schema: `sql` as the engine connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_message_test_${uuidV7().replaceAll(`-`, ``)}`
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

/** `engine.run.message` on `app` as `userId` (or signed out), with its headers and key. */
function sender(app: postgres.Sql, userId: number | null, auth?: ReturnType<typeof buildAuthData>) {
  const call = engineCalls(app, userId, () => NOW, auth)
  return (
    payload: unknown,
    headers: Readonly<Record<string, string>> = sameOriginHeaders,
    key?: string,
  ) => call(`engine.run.message`, payload, { headers, key })
}

/** Everything a message may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    events: await sql`SELECT id, run_id, kind, detail FROM run_events ORDER BY id`,
    audit: await sql`
      SELECT event_kind, actor_user_id, request_id, entity_type, entity_id, details
      FROM audit_events ORDER BY id`,
    runs: await sql`SELECT id, status FROM runs ORDER BY id`,
    mirror: await sql`SELECT id, status, ended_at FROM engine_runs ORDER BY id`,
  }
}

const messages = async (sql: postgres.Sql) =>
  (await written(sql)).events.filter((event) => event.kind === RunEventKind.MessageRequest)

Deno.test(`a message to a running run writes one event with its text, one audit row and one change notice`, async () => {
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
      const text = `Skip the docs part.\nShip the fix first.`
      const response = await sender(app, admin)({ id: RUN.id, text: `  ${text}\n` })
      expect(response.status).toBe(200)
      const answer = await response.json() as { id: string; messageId: string }
      expect(answer).toEqual({ id: RUN.id, messageId: expect.stringMatching(/^[0-9a-f-]{36}$/) })

      const rows = await written(sql)
      expect(rows.events).toEqual([{
        id: answer.messageId,
        run_id: RUN.id,
        kind: RunEventKind.MessageRequest,
        detail: text,
      }])
      expect(rows.audit).toEqual([{
        event_kind: RUN_MESSAGE_SENT_EVENT,
        actor_user_id: admin,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entity_type: `run`,
        entity_id: RUN.id,
        details: { messageId: answer.messageId },
      }])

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

Deno.test(`a retried message with the same idempotency key answers the same and writes nothing new`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const send = sender(app, admin)
    const first = await send({ id: RUN.id, text: `hi` }, sameOriginHeaders, `message-retry`)
    const after = await written(sql)
    const again = await send({ id: RUN.id, text: `hi` }, sameOriginHeaders, `message-retry`)
    expect([first.status, again.status]).toEqual([200, 200])
    expect(await again.json()).toEqual(await first.json())
    expect(await written(sql)).toEqual(after)
    expect(after.events).toHaveLength(1)
    expect(after.audit).toHaveLength(1)
  })
})

Deno.test(`the same text with a new idempotency key is a second message`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const send = sender(app, admin)
    const first = await (await send({ id: RUN.id, text: `hi` })).json()
    const second = await (await send({ id: RUN.id, text: `hi` })).json()
    expect(second.messageId).not.toBe(first.messageId)
    expect((await messages(sql)).map((event) => [event.id, event.detail])).toEqual([
      [first.messageId, `hi`],
      [second.messageId, `hi`],
    ])
    expect((await written(sql)).audit).toHaveLength(2)
  })
})

Deno.test(`a blank, too long, non-text or id-less message answers 400 MESSAGE_INVALID and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const before = await written(sql)
    const send = sender(app, admin)
    const bodies = [
      { id: RUN.id, text: `` },
      { id: RUN.id, text: `   ` },
      { id: RUN.id, text: `x`.repeat(2001) },
      { id: RUN.id, text: 42 },
      { text: `hi` },
    ]
    for (const body of bodies) {
      const response = await send(body)
      expect(response.status, JSON.stringify(body).slice(0, 40)).toBe(400)
      expect((await response.json()).error.reason).toBe(`MESSAGE_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a message of exactly 2000 characters is recorded whole`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const text = `x`.repeat(2000)
    expect((await sender(app, admin)({ id: RUN.id, text })).status).toBe(200)
    expect((await messages(sql)).map((event) => event.detail)).toEqual([text])
  })
})

Deno.test(`a message to a run not in runs, the old instance's or a random id, answers 404 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = createOldEngine()
    insertSample(db)
    const pass = await mirrorEngine(db, sql)
    if (!pass.success) throw new Error(`the pass failed: ${pass.error}`)
    const before = await written(sql)
    expect(before.mirror).toMatchObject([{ id: RUN_ID, status: `running` }])
    for (const id of [RUN_ID, uuidV7()]) {
      const response = await sender(app, admin)({ id, text: `hi` })
      expect(response.status, id).toBe(404)
      expect((await response.json()).error.message).toBe(`No such run`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a message to a run that is not running answers 409 RUN_ENDED and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ended = Object.values(RunStatus).filter((status): status is RunStatus =>
      typeof status === `number` && status !== RunStatus.Running
    )
    expect(ended.length).toBeGreaterThan(0)
    for (const status of ended) {
      const id = uuidV7()
      await insertRun(sql, { ...RUN, id })
      await closeRun(sql, id, status, NOW)
      const before = await written(sql)
      const response = await sender(app, admin)({ id, text: `hi` })
      expect(response.status, String(status)).toBe(409)
      expect((await response.json()).error.reason).toBe(`RUN_ENDED`)
      expect(await written(sql)).toEqual(before)
    }
  })
})

Deno.test(`below administrator, without the second factor, cross-site or signed out, a message is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const before = await written(sql)
    const body = { id: RUN.id, text: `hi` }

    for (const who of [viewer, operator]) {
      const response = await sender(app, who)(body)
      expect(response.status).toBe(403)
      expect((await response.json()).error.reason).toBe(`ENGINE_ADMIN_ONLY`)
    }
    const pending = sender(
      app,
      admin,
      buildAuthData({
        user: { id: admin, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
        session: { secondFactor: SecondFactorStatus.Pending },
      }),
    )
    expect((await pending(body)).status).toBe(401)
    expect((await sender(app, admin)(body, crossSiteHeaders)).status).toBe(403)
    expect((await sender(app, null)(body, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a message to a run of a group the administrator is not in answers 404 and writes nothing, running or ended`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const running = await otherGroupRun(sql)
    const ended = await otherGroupRun(sql, RunStatus.Done)
    const before = await written(sql)
    for (const { id } of [running, ended]) {
      const response = await sender(app, admin)({ id, text: `hi` })
      // As for a run that does not exist, so the answer tells nothing of the run, its status either.
      expect(response.status, id).toBe(404)
      expect((await response.json()).error.message).toBe(`No such run`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a message to a run of a group the administrator is in is sent`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    await joinEngineGroup(sql, admin, run.group)
    expect((await sender(app, admin)({ id: run.id, text: `hi` })).status).toBe(200)
    expect((await messages(sql)).map((event) => [event.run_id, event.detail])).toEqual([
      [run.id, `hi`],
    ])
  })
})

Deno.test(`a message to a run of no group is sent for a scope that sees what has no group, and not found for one that does not`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const actor = { userId: admin, requestId: null }
    const blind = { groups: new Set<string>(), unassigned: false }
    expect(await sendMessage(app, RUN.id, `hi`, actor, blind, NOW)).toEqual({
      outcome: `not_found`,
    })
    expect(await messages(sql)).toEqual([])
    const sees = { groups: new Set<string>(), unassigned: true }
    expect((await sendMessage(app, RUN.id, `hi`, actor, sees, NOW)).outcome).toBe(`sent`)
    expect(await messages(sql)).toHaveLength(1)
  })
})

Deno.test(`a message with no scope, the host's, is sent to a run of any group`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    const actor = { userId: admin, requestId: null }
    expect((await sendMessage(app, run.id, `hi`, actor, null, NOW)).outcome).toBe(`sent`)
  })
})
