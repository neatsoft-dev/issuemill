import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { CHAT_QUESTION_ASKED_EVENT, ChatContext } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertSample, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { sendChat } from "@server/engine-runs/chat-request.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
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
 * Asking a chat question from the API (docs/engine-runs.md, "Chat questions") through
 * `engine.chat.send` on a real Postgres with every migration applied: what a new chat and a
 * follow-up write, that a retry with its key writes once, that two follow-ups at once cannot both
 * pass the busy check, which runs and chats are refused, and who may ask. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const NOW = new Date(`2026-11-28T10:05:00.000Z`)
const UUID = /^[0-9a-f-]{36}$/

/**
 * Runs `body` on a fresh schema: `sql` as the engine connects, `app` as the API does (camel). The
 * API's connections carry the schema as their application name, so a test can see them wait.
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_chat_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { options: `-c search_path=${schema}` }
  const sql = postgres({ ...settings, max: 4, connection: options, onnotice: () => {} })
  const app = postgres({
    ...settings,
    max: 8,
    transform: postgres.camel,
    connection: { ...options, application_name: schema },
    onnotice: () => {},
  })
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

/** `engine.chat.send` on `app` as `userId` (or signed out), with its headers and key. */
function asker(app: postgres.Sql, userId: number | null, auth?: ReturnType<typeof buildAuthData>) {
  const call = engineCalls(app, userId, () => NOW, auth)
  return (
    payload: unknown,
    headers: Readonly<Record<string, string>> = sameOriginHeaders,
    key?: string,
  ) => call(`engine.chat.send`, payload, { headers, key })
}

/** Everything a question may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    chats: await sql`SELECT id, run_id, user_id, created_at, context FROM chats ORDER BY id`,
    turns: await sql`
      SELECT id, chat_id, text, user_id, asked_at, run_id FROM chat_turns ORDER BY id`,
    audit: await sql`
      SELECT event_kind, actor_user_id, entity_type, entity_id, details
      FROM audit_events ORDER BY id`,
  }
}

/** A run of the new engine that ended `done`, as a read run that answered a turn would. */
async function endedRun(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id })
  await closeRun(sql, id, RunStatus.Done, NOW)
  return id
}

/** Marks the chat's turn `turnId` as answered by run `runId`, as the host-side starter will. */
async function answer(sql: postgres.Sql, turnId: string, runId: string): Promise<void> {
  await sql`UPDATE chat_turns SET run_id = ${runId} WHERE id = ${turnId}`
}

Deno.test(`a question about a run writes a new chat, its first turn, one audit row and one change notice`, async () => {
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
      const text = `Why did it stop?\nIt had budget left.`
      const response = await asker(app, admin)({ runId: RUN.id, text: `  ${text}\n` })
      expect(response.status).toBe(200)
      const ids = await response.json() as { chatId: string; turnId: string }
      expect(ids).toEqual({
        chatId: expect.stringMatching(UUID),
        turnId: expect.stringMatching(UUID),
      })

      const rows = await written(sql)
      expect(rows.chats).toEqual([{
        id: ids.chatId,
        run_id: RUN.id,
        user_id: admin,
        created_at: NOW,
        context: ChatContext.Run,
      }])
      expect(rows.turns).toEqual([{
        id: ids.turnId,
        chat_id: ids.chatId,
        text,
        user_id: admin,
        asked_at: NOW,
        run_id: null,
      }])
      expect(rows.audit).toEqual([{
        event_kind: CHAT_QUESTION_ASKED_EVENT,
        actor_user_id: admin,
        entity_type: `chat`,
        entity_id: ids.chatId,
        details: ids,
      }])

      const deadline = Date.now() + 5000
      while (notices.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(notices.map((payload) => JSON.parse(payload))).toEqual([{ changed: 2, schema }])
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})

Deno.test(`a question about an ended run opens a chat too, whatever the run's status`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ended = await endedRun(sql)
    const response = await asker(app, admin)({ runId: ended, text: `What did it change?` })
    expect(response.status).toBe(200)
    expect((await written(sql)).chats.map((chat) => chat.run_id)).toEqual([ended])
  })
})

Deno.test(`a question without a run or a context opens a chat of context none, with no run`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const response = await asker(app, admin)({ text: `What failed today?` })
    expect(response.status).toBe(200)
    const { chatId } = await response.json()
    const rows = await written(sql)
    expect(rows.chats.map((chat) => [chat.id, chat.run_id, chat.context])).toEqual([[
      chatId,
      null,
      ChatContext.None,
    ]])
    expect(rows.turns.map((turn) => turn.text)).toEqual([`What failed today?`])
  })
})

Deno.test(`a new chat takes the context its run and its context name, and refuses the rest writing nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const ask = asker(app, admin)
    for (
      const body of [
        { context: `none` },
        { context: `recent` },
        { runId: RUN.id },
        { runId: RUN.id, context: `run` },
      ]
    ) {
      expect((await ask({ ...body, text: `hi` })).status, JSON.stringify(body)).toBe(200)
    }
    expect((await written(sql)).chats.map((chat) => chat.context)).toEqual([
      ChatContext.None,
      ChatContext.Recent,
      ChatContext.Run,
      ChatContext.Run,
    ])
    const before = await written(sql)
    for (
      const body of [
        { context: `run` },
        { runId: RUN.id, context: `none` },
        { runId: RUN.id, context: `recent` },
        { context: `other` },
        { context: 2 },
      ]
    ) {
      const response = await ask({ ...body, text: `hi` })
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect((await response.json()).error.reason).toBe(`CHAT_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up keeps its chat's context, and one naming another context answers 400 CHAT_INVALID and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const chat = await (await ask({ context: `recent`, text: `Why?` })).json()
    await answer(sql, chat.turnId, await endedRun(sql))
    const before = await written(sql)
    for (const context of [`none`, `run`]) {
      const response = await ask({ chatId: chat.chatId, context, text: `hi` })
      expect(response.status, context).toBe(400)
      expect((await response.json()).error.reason).toBe(`CHAT_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
    const same = await (await ask({ chatId: chat.chatId, context: `recent`, text: `same` })).json()
    await answer(sql, same.turnId, await endedRun(sql))
    expect((await ask({ chatId: chat.chatId, text: `none given` })).status).toBe(200)
    const rows = await written(sql)
    expect(rows.chats.map((row) => row.context)).toEqual([ChatContext.Recent])
    expect(rows.turns).toHaveLength(3)
  })
})

Deno.test(`a question about a run not in runs, the old instance's, a random id or no UUID, answers 404 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = createOldEngine()
    insertSample(db)
    const pass = await mirrorEngine(db, sql)
    if (!pass.success) throw new Error(`the pass failed: ${pass.error}`)
    const before = await written(sql)
    for (const runId of [RUN_ID, uuidV7(), `42`]) {
      const response = await asker(app, admin)({ runId, text: `hi` })
      expect(response.status, runId).toBe(404)
      expect((await response.json()).error.message).toBe(`No such run`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up after an answered turn adds a turn to the same chat, with or without the chat's run id`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const ask = asker(app, admin)
    const first = await (await ask({ runId: RUN.id, text: `Why?` })).json()
    await answer(sql, first.turnId, await endedRun(sql))

    const second = await ask({ chatId: first.chatId, text: `And then?` })
    expect(second.status).toBe(200)
    const secondIds = await second.json()
    expect(secondIds.chatId).toBe(first.chatId)
    await answer(sql, secondIds.turnId, await endedRun(sql))

    const third = await ask({ chatId: first.chatId, runId: RUN.id, text: `Is it fixed?` })
    expect(third.status).toBe(200)
    const thirdIds = await third.json()
    const rows = await written(sql)
    expect(rows.chats).toHaveLength(1)
    expect(rows.turns.map((turn) => [turn.id, turn.chat_id, turn.text])).toEqual([
      [first.turnId, first.chatId, `Why?`],
      [secondIds.turnId, first.chatId, `And then?`],
      [thirdIds.turnId, first.chatId, `Is it fixed?`],
    ])
    expect(rows.audit.map((row) => row.details)).toEqual([first, secondIds, thirdIds])
  })
})

Deno.test(`a follow-up naming another run than the chat's, or a run when the chat has none, answers 400 CHAT_INVALID and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const other = await endedRun(sql)
    const ask = asker(app, admin)
    const aboutRun = await (await ask({ runId: RUN.id, text: `Why?` })).json()
    const general = await (await ask({ text: `What failed?` })).json()
    await answer(sql, aboutRun.turnId, other)
    await answer(sql, general.turnId, other)
    const before = await written(sql)
    for (
      const body of [
        { chatId: aboutRun.chatId, runId: other, text: `hi` },
        { chatId: general.chatId, runId: RUN.id, text: `hi` },
      ]
    ) {
      const response = await ask(body)
      expect(response.status).toBe(400)
      expect((await response.json()).error.reason).toBe(`CHAT_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up in an unknown chat or one that is no UUID answers 404 CHAT_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const before = await written(sql)
    for (const chatId of [uuidV7(), `42`]) {
      const response = await asker(app, admin)({ chatId, text: `hi` })
      expect(response.status, chatId).toBe(404)
      expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up by another administrator in a chat about no run answers 404 CHAT_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const starter = await account(sql, UserRole.ADMIN)
    const other = await account(sql, UserRole.ADMIN)
    const first = await (await asker(app, starter)({ text: `What failed?` })).json()
    await answer(sql, first.turnId, await endedRun(sql))
    const before = await written(sql)
    const response = await asker(app, other)({ chatId: first.chatId, text: `And mine?` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up by another administrator in a busy chat about a run both see answers 404 CHAT_NOT_FOUND, not 409`, async () => {
  await withSchema(async (sql, app) => {
    const starter = await account(sql, UserRole.ADMIN)
    const other = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const first = await (await asker(app, starter)({ runId: RUN.id, text: `Why?` })).json()
    const before = await written(sql)
    const response = await asker(app, other)({ chatId: first.chatId, text: `Well?` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up in a chat whose starter is gone answers 404 CHAT_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const first = await (await asker(app, admin)({ text: `What failed?` })).json()
    await answer(sql, first.turnId, await endedRun(sql))
    await sql`UPDATE chats SET user_id = NULL WHERE id = ${first.chatId}`
    const before = await written(sql)
    const response = await asker(app, admin)({ chatId: first.chatId, text: `Again?` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up while the last turn has no run yet answers 409 CHAT_BUSY and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?` })).json()
    const before = await written(sql)
    const response = await ask({ chatId: first.chatId, text: `Well?` })
    expect(response.status).toBe(409)
    expect((await response.json()).error.reason).toBe(`CHAT_BUSY`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up while the last turn's run still runs answers 409 CHAT_BUSY and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?` })).json()
    await answer(sql, first.turnId, RUN.id)
    const before = await written(sql)
    const response = await ask({ chatId: first.chatId, text: `Well?` })
    expect(response.status).toBe(409)
    expect((await response.json()).error.reason).toBe(`CHAT_BUSY`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`two follow-ups into one chat at once: exactly one is recorded, the other answers 409 CHAT_BUSY`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?` })).json()
    await answer(sql, first.turnId, await endedRun(sql))
    let both: Promise<{ status: number }[]> = Promise.resolve([])
    // Holding the audit table makes both sends wait inside their transactions: without the chat
    // row's lock both would pass the busy check first; with it the second waits for the first.
    // Neither can answer while the table is held, so the two certainly overlap; a send that
    // settles before both wait fails the test at once.
    await sql.begin(async (tx) => {
      await tx`LOCK TABLE audit_events IN EXCLUSIVE MODE`
      let settled = false
      both = Promise.all([
        ask({ chatId: first.chatId, text: `One?` }),
        ask({ chatId: first.chatId, text: `Two?` }),
      ])
      both.then(() => settled = true, () => settled = true)
      // Only a guard against a hang, far above any wait seen under load: the loop ends as soon as
      // the server shows both sends waiting.
      const deadline = Date.now() + 120_000
      let waiting = 0
      while (waiting < 2 && !settled && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        // Read on `sql`, never on `tx`: Postgres keeps one pg_stat_activity snapshot per
        // transaction, so a read inside `tx` would see the first count it took forever.
        const [row] = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE application_name = ${schema} AND wait_event_type = 'Lock'`
        waiting = row.count
      }
      expect(settled, `no send answers while the audit table is held`).toBe(false)
      expect(waiting, `both sends wait on a lock`).toBe(2)
    })
    const statuses = (await both).map((response) => response.status).sort()
    expect(statuses).toEqual([200, 409])
    expect((await written(sql)).turns).toHaveLength(2)
  })
})

Deno.test(`a retried question with the same idempotency key answers the same and writes nothing new`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const ask = asker(app, admin)
    const body = { runId: RUN.id, text: `Why?` }
    const first = await ask(body, sameOriginHeaders, `chat-retry`)
    const after = await written(sql)
    const again = await ask(body, sameOriginHeaders, `chat-retry`)
    expect([first.status, again.status]).toEqual([200, 200])
    expect(await again.json()).toEqual(await first.json())
    expect(await written(sql)).toEqual(after)
    expect([after.chats.length, after.turns.length, after.audit.length]).toEqual([1, 1, 1])
  })
})

Deno.test(`a question of exactly 4000 characters is recorded whole, and one of 4001 is refused`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const text = `x`.repeat(4000)
    expect((await ask({ text })).status).toBe(200)
    const refused = await ask({ text: `${text}x` })
    expect(refused.status).toBe(400)
    expect((await refused.json()).error.reason).toBe(`CHAT_INVALID`)
    expect((await written(sql)).turns.map((turn) => turn.text)).toEqual([text])
  })
})

Deno.test(`below administrator, without the second factor, cross-site or signed out, a question is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await insertRun(sql, RUN)
    const before = await written(sql)
    const body = { runId: RUN.id, text: `Why?` }

    for (const who of [viewer, operator]) {
      const response = await asker(app, who)(body)
      expect(response.status).toBe(403)
      expect((await response.json()).error.reason).toBe(`ENGINE_ADMIN_ONLY`)
    }
    const pending = asker(
      app,
      admin,
      buildAuthData({
        user: { id: admin, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
        session: { secondFactor: SecondFactorStatus.Pending },
      }),
    )
    expect((await pending(body)).status).toBe(401)
    expect((await asker(app, admin)(body, crossSiteHeaders)).status).toBe(403)
    expect((await asker(app, null)(body, sameOriginWithoutCookieHeaders)).status).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a question about a run of a group the administrator is not in answers 404 RUN_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    const before = await written(sql)
    const response = await asker(app, admin)({ runId: run.id, text: `Why?` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.message).toBe(`No such run`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up in a chat about a run of a group the administrator is not in answers 404 CHAT_NOT_FOUND before any other check, and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    await insertRun(sql, RUN)
    // Asked from the host, which sees every group; its turn is not answered, so the chat is busy.
    const actor = { userId: admin, requestId: null }
    const chat = await sendChat(
      app,
      { chatId: null, runId: run.id, context: ChatContext.Run, text: `Why?` },
      actor,
      null,
      NOW,
    )
    if (chat.outcome !== `sent`) throw new Error(`the chat was not opened: ${chat.outcome}`)
    const before = await written(sql)
    for (const runId of [undefined, run.id, RUN.id]) {
      const response = await asker(app, admin)({ chatId: chat.chatId, runId, text: `hi` })
      expect(response.status, runId).toBe(404)
      expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a question and a follow-up about a run of a group the administrator is in are recorded`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const run = await otherGroupRun(sql)
    await joinEngineGroup(sql, admin, run.group)
    const ask = asker(app, admin)
    const first = await ask({ runId: run.id, text: `Why?` })
    expect(first.status).toBe(200)
    const ids = await first.json()
    await answer(sql, ids.turnId, await endedRun(sql))
    expect((await ask({ chatId: ids.chatId, text: `And then?` })).status).toBe(200)
    expect((await written(sql)).turns.map((turn) => turn.text)).toEqual([`Why?`, `And then?`])
  })
})

Deno.test(`the context migration makes a chat with no run recent and a chat with a run run`, async () => {
  await withSchema(async (sql) => {
    await insertRun(sql, RUN)
    await sql`ALTER TABLE chats DROP CONSTRAINT chats_context_check`
    await sql`ALTER TABLE chats DROP COLUMN context`
    const [general, about] = [uuidV7(), uuidV7()]
    await sql`INSERT INTO chats (id, run_id, created_at)
      VALUES (${general}, NULL, ${NOW}), (${about}, ${RUN.id}, ${NOW})`
    await applyMigrations(sql, [`t_2026_12_17_160000_chats_context.sql`])
    const rows = await sql`SELECT id, context FROM chats`
    expect(Object.fromEntries(rows.map((row) => [row.id, row.context]))).toEqual({
      [general]: ChatContext.Recent,
      [about]: ChatContext.Run,
    })
  })
})
