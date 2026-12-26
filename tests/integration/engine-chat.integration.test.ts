import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import {
  CHAT_IMAGE_EXPIRY_MINUTES,
  CHAT_IMAGE_MESSAGES,
  CHAT_QUESTION_ASKED_EVENT,
  ChatContext,
  type ChatImage,
} from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertSample, RUN_ID } from "@server/engine-mirror/testing/old-engine.ts"
import { keepChatImage } from "@server/engine-runs/chat-images.ts"
import { sendChat } from "@server/engine-runs/chat-request.ts"
import { readChat } from "@server/engine-runs/chat-read.ts"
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
import { migratedSchema } from "./migrated-schema.ts"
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
const IMAGE: ChatImage = {
  contentType: `image/webp`,
  width: 4,
  height: 3,
  bytes: new Uint8Array([1, 2, 3]),
}

/**
 * Runs `body` on a reset schema: `sql` as the engine connects, `app` as the API does (camel). The
 * API's connections carry the schema as their application name, so a test can see them wait.
 */
const { withSchema, withFreshSchema } = migratedSchema({ max: 4, appMax: 8 })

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
    images: await sql`SELECT id, user_id, turn_id FROM chat_images ORDER BY id`,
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
      database: schema,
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
    // Without the chat row's lock both sends would pass the busy check.
    const both = await sendBothHeld(sql, schema, () => [
      ask({ chatId: first.chatId, text: `One?` }),
      ask({ chatId: first.chatId, text: `Two?` }),
    ])
    expect(both.map((response) => response.status).sort()).toEqual([200, 409])
    expect((await written(sql)).turns).toHaveLength(2)
  })
})

/**
 * Sends the two requests of `send` so that their transactions certainly overlap. Holding the audit
 * table makes both wait inside their transactions, on the table or on the first one's row lock.
 * Neither can answer while the table is held; the first send to settle before both wait fails the
 * test at once.
 */
async function sendBothHeld(
  sql: postgres.Sql,
  schema: string,
  send: () => ReturnType<ReturnType<typeof asker>>[],
) {
  let both: Promise<Awaited<ReturnType<ReturnType<typeof asker>>>[]> = Promise.resolve([])
  await sql.begin(async (tx) => {
    await tx`LOCK TABLE audit_events IN EXCLUSIVE MODE`
    let settled = false
    const sends = send()
    both = Promise.all(sends)
    // Handled here too: a failed check below throws before `both` is awaited.
    both.catch(() => {})
    Promise.race(sends).then(() => settled = true, () => settled = true)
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
  return await both
}

/** A fresh image of `userId`, kept as the upload route keeps it, `minutesOld` before `NOW`. */
async function keepImage(sql: postgres.Sql, userId: number, minutesOld = 0): Promise<string> {
  const id = await keepChatImage(
    sql,
    userId,
    IMAGE,
    new Date(NOW.getTime() - minutesOld * 60_000),
  )
  return id!
}

const imageTurn = async (sql: postgres.Sql, id: string) =>
  (await sql<{ turn_id: string | null }[]>`SELECT turn_id FROM chat_images WHERE id = ${id}`)[0]
    .turn_id

Deno.test(`a question with the asker's fresh image on a new chat attaches it to the first turn, audits its id and reads back on that turn only`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const imageId = await keepImage(sql, admin)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What is this?`, imageId: imageId.toUpperCase() }))
      .json()
    expect(await imageTurn(sql, imageId)).toBe(first.turnId)
    expect((await written(sql)).audit).toEqual([{
      event_kind: CHAT_QUESTION_ASKED_EVENT,
      actor_user_id: admin,
      entity_type: `chat`,
      entity_id: first.chatId,
      details: { chatId: first.chatId, turnId: first.turnId, imageId },
    }])
    await answer(sql, first.turnId, await endedRun(sql))
    const second = await (await ask({ chatId: first.chatId, text: `And now?` })).json()
    const scope = { groups: new Set<string>(), unassigned: true }
    const chat = await readChat(app, first.chatId, NOW, admin, scope)
    expect(chat!.turns.map((turn) => [turn.id, turn.image])).toEqual([
      [first.turnId, { id: imageId }],
      [second.turnId, null],
    ])
  })
})

Deno.test(`a follow-up with the asker's fresh image attaches it to the follow-up turn`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?` })).json()
    await answer(sql, first.turnId, await endedRun(sql))
    const imageId = await keepImage(sql, admin)
    const second = await (await ask({ chatId: first.chatId, text: `See?`, imageId })).json()
    expect(await imageTurn(sql, imageId)).toBe(second.turnId)
  })
})

Deno.test(`an image exactly at the expiry limit still attaches`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const imageId = await keepImage(sql, admin, CHAT_IMAGE_EXPIRY_MINUTES)
    const sent = await (await asker(app, admin)({ text: `Late?`, imageId })).json()
    expect(await imageTurn(sql, imageId)).toBe(sent.turnId)
  })
})

Deno.test(`a question with an image that is no UUID, unknown, another person's, attached already or expired answers 404 CHAT_IMAGE_NOT_FOUND and writes nothing, for a new chat`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const other = await account(sql, UserRole.ADMIN)
    const attached = await keepImage(sql, admin)
    await (await asker(app, admin)({ text: `First`, imageId: attached })).json()
    const cases: [string, unknown][] = [
      [`no UUID`, `not-a-uuid`],
      [`a number`, 5],
      [`unknown`, uuidV7()],
      [`another person's`, await keepImage(sql, other)],
      [`attached already`, attached],
      [`expired`, await keepImage(sql, admin, CHAT_IMAGE_EXPIRY_MINUTES + 1)],
    ]
    const before = await written(sql)
    for (const [name, imageId] of cases) {
      const response = await asker(app, admin)({ text: `Look`, imageId })
      expect(response.status, name).toBe(404)
      const error = (await response.json()).error
      expect(error.reason, name).toBe(`CHAT_IMAGE_NOT_FOUND`)
      expect(error.message, name).toBe(CHAT_IMAGE_MESSAGES.CHAT_IMAGE_NOT_FOUND)
      expect(await written(sql), name).toEqual(before)
    }
  })
})

Deno.test(`a new chat about an unknown run with a malformed image id answers 404 RUN_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const ask = asker(app, await account(sql, UserRole.ADMIN))
    const before = await written(sql)
    const response = await ask({ runId: uuidV7(), text: `Look`, imageId: `42` })
    expect(response.status).toBe(404)
    // A missing run carries no reason, only its message.
    expect((await response.json()).error.message).toBe(`No such run`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up into an unknown chat with a malformed image id answers 404 CHAT_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const ask = asker(app, await account(sql, UserRole.ADMIN))
    const before = await written(sql)
    const response = await ask({ chatId: uuidV7(), text: `Look`, imageId: `42` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a follow-up with an image that is no UUID, unknown, another person's, attached already or expired answers 404 CHAT_IMAGE_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const other = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?`, imageId: await keepImage(sql, admin) }))
      .json()
    await answer(sql, first.turnId, await endedRun(sql))
    const attached = (await sql<{ id: string }[]>`SELECT id FROM chat_images`)[0].id
    const cases = [
      `not-a-uuid`,
      5,
      uuidV7(),
      await keepImage(sql, other),
      attached,
      await keepImage(sql, admin, CHAT_IMAGE_EXPIRY_MINUTES + 1),
    ]
    const before = await written(sql)
    for (const imageId of cases) {
      const response = await ask({ chatId: first.chatId, text: `Look`, imageId })
      expect(response.status, String(imageId)).toBe(404)
      expect((await response.json()).error.reason).toBe(`CHAT_IMAGE_NOT_FOUND`)
      expect(await written(sql), String(imageId)).toEqual(before)
    }
  })
})

Deno.test(`a follow-up with a valid, unknown or malformed image id on a busy chat answers 409 CHAT_BUSY and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const ask = asker(app, admin)
    const first = await (await ask({ text: `What failed?` })).json()
    const imageId = await keepImage(sql, admin)
    const before = await written(sql)
    for (const named of [imageId, uuidV7(), `42`]) {
      const response = await ask({ chatId: first.chatId, text: `Well?`, imageId: named })
      expect(response.status, named).toBe(409)
      expect((await response.json()).error.reason, named).toBe(`CHAT_BUSY`)
      expect(await written(sql), named).toEqual(before)
    }
    expect(await imageTurn(sql, imageId)).toBeNull()
  })
})

Deno.test(`two questions at once with one image: exactly one is recorded, the other answers 404 CHAT_IMAGE_NOT_FOUND`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    const imageId = await keepImage(sql, admin)
    const ask = asker(app, admin)
    // Without the image row's lock both sends would find the image free and record a question.
    const both = await sendBothHeld(sql, schema, () => [
      ask({ text: `One?`, imageId }),
      ask({ text: `Two?`, imageId }),
    ])
    expect(both.map((response) => response.status).sort()).toEqual([200, 404])
    const refused = both.find((response) => response.status === 404)!
    expect((await refused.json()).error.reason).toBe(`CHAT_IMAGE_NOT_FOUND`)
    const rows = await written(sql)
    expect(rows.chats.length).toBe(1)
    expect(rows.turns.length).toBe(1)
    expect(rows.audit.length).toBe(1)
    expect(await imageTurn(sql, imageId)).toBe(rows.turns[0].id)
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
      { chatId: null, runId: run.id, context: ChatContext.Run, imageId: null, text: `Why?` },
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

/** A run that answered a chat about no run `starter` opened, so only they may read it. */
async function privateRun(sql: postgres.Sql, app: postgres.Sql, starter: number) {
  const { turnId } = await (await asker(app, starter)({ text: `What failed?` })).json()
  const id = await endedRun(sql)
  await sql`UPDATE runs SET name = 'chat' WHERE id = ${id}`
  await answer(sql, turnId, id)
  return id
}

Deno.test(`a question about the run of another administrator's private chat answers 404 RUN_NOT_FOUND and writes nothing, and its starter's is recorded (#2235)`, async () => {
  await withSchema(async (sql, app) => {
    const [admin, other] = [
      await account(sql, UserRole.ADMIN),
      await account(sql, UserRole.ADMIN),
    ]
    const runId = await privateRun(sql, app, other)
    const before = await written(sql)
    const response = await asker(app, admin)({ runId, text: `What does it say?` })
    expect(response.status).toBe(404)
    expect((await response.json()).error.message).toBe(`No such run`)
    expect(await written(sql)).toEqual(before)
    expect((await asker(app, other)({ runId, text: `What does it say?` })).status).toBe(200)
  })
})

Deno.test(`a follow-up and a retry in a chat about the run of another administrator's private chat answer 404 CHAT_NOT_FOUND and write nothing (#2235)`, async () => {
  await withSchema(async (sql, app) => {
    const [admin, other] = [
      await account(sql, UserRole.ADMIN),
      await account(sql, UserRole.ADMIN),
    ]
    const runId = await privateRun(sql, app, other)
    // Asked from the host, which reads every run.
    const chat = await sendChat(
      app,
      { chatId: null, runId, context: ChatContext.Run, imageId: null, text: `Why?` },
      { userId: admin, requestId: null },
      null,
      NOW,
    )
    if (chat.outcome !== `sent`) throw new Error(`the chat was not opened: ${chat.outcome}`)
    await answer(sql, chat.turnId, await endedWith(sql, RunStatus.Failed))
    const before = await written(sql)
    const followUp = await asker(app, admin)({ chatId: chat.chatId, text: `And then?` })
    expect(followUp.status).toBe(404)
    expect((await followUp.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    const retried = await retrier(app, admin)({ turnId: chat.turnId })
    expect(retried.status).toBe(404)
    expect((await retried.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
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
  await withFreshSchema(async (sql) => {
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

/** `engine.chat.retry` on `app` as `userId` (or signed out), with its headers. */
function retrier(app: postgres.Sql, userId: number | null) {
  const call = engineCalls(app, userId, () => NOW)
  return (payload: unknown, headers: Readonly<Record<string, string>> = sameOriginHeaders) =>
    call(`engine.chat.retry`, payload, { headers })
}

/** A run of the new engine that ended with `status`. */
async function endedWith(sql: postgres.Sql, status: RunStatus): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id })
  if (status !== RunStatus.Running) await closeRun(sql, id, status, NOW)
  return id
}

/** A new chat by `userId` whose one turn was answered by a run that ended with `status`. */
async function answeredChat(
  sql: postgres.Sql,
  app: postgres.Sql,
  userId: number,
  status: RunStatus,
) {
  const first = await (await asker(app, userId)({ text: `What failed?` })).json() as {
    chatId: string
    turnId: string
  }
  const runId = await endedWith(sql, status)
  await answer(sql, first.turnId, runId)
  return { ...first, runId }
}

const turnRow = async (sql: postgres.Sql, id: string) =>
  (await sql<{ run_id: string | null; retry_id: string | null }[]>`
    SELECT run_id, retry_id FROM chat_turns WHERE id = ${id}`)[0]

const auditKinds = async (sql: postgres.Sql) =>
  (await sql<{ event_kind: string }[]>`SELECT event_kind FROM audit_events ORDER BY id`)
    .map((row) => row.event_kind)

Deno.test(`a retry of the last turn, whose run ended with any status but done, clears its run, sets a retry id, audits it and announces one change`, async () => {
  const statuses = [
    RunStatus.Failed,
    RunStatus.Timeout,
    RunStatus.Budget,
    RunStatus.Turns,
    RunStatus.Stopped,
    RunStatus.Parked,
    RunStatus.Blocked,
    RunStatus.Waiting,
    RunStatus.Limited,
  ]
  for (const status of statuses) {
    await withSchema(async (sql, app, schema) => {
      const admin = await account(sql, UserRole.ADMIN)
      const chat = await answeredChat(sql, app, admin, status)
      const listener = postgres({
        ...buildPostgresOptions(requireDbConnection()),
        database: schema,
        max: 1,
        onnotice: () => {},
      })
      const notices: string[] = []
      try {
        await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
          if (JSON.parse(payload).schema === schema) notices.push(payload)
        })
        const response = await retrier(app, admin)({ turnId: chat.turnId })
        expect(response.status, RunStatus[status]).toBe(200)
        expect(await response.json()).toEqual({ chatId: chat.chatId, turnId: chat.turnId })
        const row = await turnRow(sql, chat.turnId)
        expect(row.run_id).toBeNull()
        expect(row.retry_id).toMatch(UUID)
        expect(row.retry_id).not.toBe(chat.runId)
        const [audit] = (await written(sql)).audit.slice(-1)
        expect(audit).toEqual({
          event_kind: `chat.question_retried`,
          actor_user_id: admin,
          entity_type: `chat`,
          entity_id: chat.chatId,
          details: { chatId: chat.chatId, turnId: chat.turnId, replacedRunId: chat.runId },
        })
        expect(JSON.stringify(audit)).not.toContain(`What failed?`)
        expect(await sql`SELECT 1 FROM runs WHERE id = ${chat.runId}`).toHaveLength(1)
        const deadline = Date.now() + 5000
        while (notices.length < 1 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        expect(notices.map((payload) => JSON.parse(payload).changed)).toEqual([1])
      } finally {
        await listener.end({ timeout: 5 })
      }
    })
  }
})

Deno.test(`a retry of a turn answered done, or that is not its chat's last, answers 400 CHAT_INVALID and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const done = await answeredChat(sql, app, admin, RunStatus.Done)
    const failed = await answeredChat(sql, app, admin, RunStatus.Failed)
    // A follow-up after the failed turn makes it not the last.
    const next = await (await asker(app, admin)({ chatId: failed.chatId, text: `Again?` })).json()
    await sql`UPDATE chat_turns SET asked_at = asked_at + interval '1 minute' WHERE id = ${next.turnId}`
    const before = await written(sql)
    for (const turnId of [done.turnId, failed.turnId]) {
      const response = await retrier(app, admin)({ turnId })
      expect(response.status).toBe(400)
      expect((await response.json()).error.reason).toBe(`CHAT_INVALID`)
    }
    expect(await written(sql)).toEqual(before)
    expect((await turnRow(sql, failed.turnId)).retry_id).toBeNull()
  })
})

Deno.test(`a retry of a turn with no run linked yet, or whose run still runs, answers 409 CHAT_BUSY and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const unlinked = await (await asker(app, admin)({ text: `What failed?` })).json()
    const running = await answeredChat(sql, app, admin, RunStatus.Running)
    const before = await written(sql)
    for (const turnId of [unlinked.turnId, running.turnId]) {
      const response = await retrier(app, admin)({ turnId })
      expect(response.status).toBe(409)
      expect((await response.json()).error.reason).toBe(`CHAT_BUSY`)
    }
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a second retry of the same turn, after the first or at the same time, is 409 CHAT_BUSY and changes nothing: one new run is charged`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const chat = await answeredChat(sql, app, admin, RunStatus.Failed)
    const retry = retrier(app, admin)
    const both = await Promise.all([retry({ turnId: chat.turnId }), retry({ turnId: chat.turnId })])
    expect(both.map((response) => response.status).sort()).toEqual([200, 409])
    const once = await turnRow(sql, chat.turnId)
    const after = await retry({ turnId: chat.turnId })
    expect(after.status).toBe(409)
    expect((await after.json()).error.reason).toBe(`CHAT_BUSY`)
    expect(await turnRow(sql, chat.turnId)).toEqual(once)
    expect((await auditKinds(sql)).filter((kind) => kind === `chat.question_retried`)).toHaveLength(
      1,
    )
  })
})

Deno.test(`a retry of an unknown turn, no UUID, another person's chat or a chat of a group the administrator is not in answers 404 CHAT_NOT_FOUND and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const other = await account(sql, UserRole.ADMIN)
    const mine = await answeredChat(sql, app, admin, RunStatus.Failed)
    const run = await otherGroupRun(sql, RunStatus.Failed)
    const chat = await sendChat(
      app,
      { chatId: null, runId: run.id, context: ChatContext.Run, imageId: null, text: `Why?` },
      { userId: admin, requestId: null },
      null,
      NOW,
    )
    if (chat.outcome !== `sent`) throw new Error(`the chat was not opened: ${chat.outcome}`)
    await answer(sql, chat.turnId, await endedWith(sql, RunStatus.Failed))
    const before = await written(sql)
    const cases = [
      [admin, uuidV7()],
      [admin, `42`],
      [other, mine.turnId],
      [admin, chat.turnId],
    ] as const
    for (const [who, turnId] of cases) {
      const response = await retrier(app, who)({ turnId })
      expect(response.status, turnId).toBe(404)
      expect((await response.json()).error.reason).toBe(`CHAT_NOT_FOUND`)
    }
    expect(await written(sql)).toEqual(before)
    expect((await turnRow(sql, mine.turnId)).retry_id).toBeNull()
  })
})

Deno.test(`below administrator, without a same-origin request, signed out, or with an extra key, a retry is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const operator = await account(sql, UserRole.OPERATOR)
    const chat = await answeredChat(sql, app, admin, RunStatus.Failed)
    const before = await written(sql)
    const body = { turnId: chat.turnId }
    const refused = await retrier(app, operator)(body)
    expect(refused.status).toBe(403)
    expect((await refused.json()).error.reason).toBe(`ENGINE_ADMIN_ONLY`)
    expect((await retrier(app, admin)(body, crossSiteHeaders)).status).toBe(403)
    expect((await retrier(app, null)(body, sameOriginWithoutCookieHeaders)).status).toBe(401)
    const extra = await retrier(app, admin)({ ...body, extra: 1 })
    expect(extra.status).toBe(400)
    expect((await extra.json()).error.reason).toBe(`CHAT_INVALID`)
    expect(await written(sql)).toEqual(before)
    expect((await turnRow(sql, chat.turnId)).retry_id).toBeNull()
  })
})
