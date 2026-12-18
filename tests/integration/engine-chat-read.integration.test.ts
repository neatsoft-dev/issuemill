import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { CHAT_TOOLS_MAX, CHAT_TURNS_MAX } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readChat, readChats } from "@server/engine-runs/chat-read.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { closeRun, insertRun } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The owner's chats read back (docs/engine-runs.md, "Chat questions") on a real Postgres with
 * every migration applied: one chat with its turns and each answer's status, text, error and tool
 * calls, and the list of chats with its `run` filter. Each read is checked through the API's
 * camelCase client and the plain one alike. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-28T12:00:00.000Z`)
const at = (minute: number) => new Date(Date.UTC(2026, 10, 28, 10, minute))

/** Runs `body` on a fresh schema: `sql` as the engine connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_chat_read_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, ...options, max: 4 })
  const app = postgres({ ...settings, ...options, max: 2, transform: postgres.camel })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A run started at minute `start`, ended with `status` at `start + 1` unless running. */
async function run(
  sql: postgres.Sql,
  start: number,
  status: RunStatus,
  costMicros: number | null = null,
  result: Record<string, string> | null = null,
): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, name: `chat`, startedAt: at(start) })
  if (status !== RunStatus.Running) await closeRun(sql, id, status, at(start + 1), costMicros)
  if (result !== null) await sql`UPDATE runs SET result = ${sql.json(result)} WHERE id = ${id}`
  return id
}

/** A chat about `runId` created at minute `created`; answers its id. */
async function chat(sql: postgres.Sql, runId: string | null, created: number): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO chats (id, run_id, created_at, context)
    VALUES (${id}, ${runId}, ${at(created)}, ${runId === null ? 2 : 3})`
  return id
}

/** A turn of `chatId` asked at minute `asked`, answered by `runId`; answers its id. */
async function turn(
  sql: postgres.Sql,
  chatId: string,
  text: string,
  asked: number,
  runId: string | null,
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO chat_turns (id, chat_id, text, asked_at, run_id)
    VALUES (${id}, ${chatId}, ${text}, ${at(asked)}, ${runId})`
  return id
}

/**
 * Events of `kind` with `details` for run `runId` at minute `minute`, their ids rising in the
 * order given: Postgres's `uuidv7()` keeps one session's ids in order, which two `uuidV7()` calls
 * in the same millisecond need not.
 */
async function events(
  sql: postgres.Sql,
  runId: string,
  kind: RunEventKind,
  details: string[],
  minute: number,
): Promise<void> {
  await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
    SELECT uuidv7(), ${runId}, ${at(minute)}, ${kind}, detail
    FROM unnest(${details}::text[]) WITH ORDINALITY AS d(detail, n) ORDER BY n`
}

/** Reads chat `id` through both clients, checks they agree, and answers the camelCase one. */
async function readBoth(sql: postgres.Sql, app: postgres.Sql, id: string) {
  const read = await readChat(app, id, NOW)
  expect(await readChat(sql, id, NOW)).toEqual(read)
  return read
}

Deno.test(`a chat that does not exist reads as null`, async () => {
  await withSchema(async (sql, app) => {
    expect(await readBoth(sql, app, uuidV7())).toBeNull()
  })
})

Deno.test(`a chat about no run reads with no run, its turns oldest first, unanswered ones with no answer`, async () => {
  await withSchema(async (sql, app) => {
    const id = await chat(sql, null, 0)
    const second = await turn(sql, id, `and today?`, 5, null)
    const first = await turn(sql, id, `what ran yesterday?`, 1, null)
    expect(await readBoth(sql, app, id)).toEqual({
      now: NOW.toISOString(),
      id,
      createdAt: at(0).toISOString(),
      context: `recent`,
      about: null,
      turns: [
        { id: first, text: `what ran yesterday?`, askedAt: at(1).toISOString(), answer: null },
        { id: second, text: `and today?`, askedAt: at(5).toISOString(), answer: null },
      ],
    })
  })
})

Deno.test(`a chat of context none reads as none, in the chat and in the list`, async () => {
  await withSchema(async (sql, app) => {
    const id = uuidV7()
    await sql`INSERT INTO chats (id, created_at, context) VALUES (${id}, ${at(0)}, 1)`
    await turn(sql, id, `hi`, 1, null)
    expect((await readBoth(sql, app, id))?.context).toBe(`none`)
    expect((await readChats(app, null, NOW)).chats.map((row) => row.context)).toEqual([`none`])
  })
})

Deno.test(`a chat about a run names the run and its status`, async () => {
  await withSchema(async (sql, app) => {
    const about = await run(sql, 0, RunStatus.Failed)
    const id = await chat(sql, about, 3)
    await turn(sql, id, `why did it fail?`, 3, null)
    expect((await readBoth(sql, app, id))?.about).toEqual({
      id: about,
      name: `chat`,
      issue: null,
      title: null,
      status: `failed`,
    })
  })
})

Deno.test(`an answering run that runs has no text and no end yet`, async () => {
  await withSchema(async (sql, app) => {
    const answering = await run(sql, 2, RunStatus.Running)
    const id = await chat(sql, null, 1)
    await turn(sql, id, `what now?`, 1, answering)
    expect((await readBoth(sql, app, id))?.turns[0].answer).toEqual({
      runId: answering,
      status: `running`,
      startedAt: at(2).toISOString(),
      endedAt: null,
      costMicros: null,
      text: null,
      error: null,
      tools: [],
      unavailable: false,
    })
  })
})

Deno.test(`a done answering run answers its summary and its cost`, async () => {
  await withSchema(async (sql, app) => {
    const answering = await run(sql, 2, RunStatus.Done, 123_456, {
      summary: `Three runs, all done.`,
      subtype: `success`,
    })
    const id = await chat(sql, null, 1)
    await turn(sql, id, `what ran?`, 1, answering)
    expect((await readBoth(sql, app, id))?.turns[0].answer).toMatchObject({
      status: `done`,
      endedAt: at(3).toISOString(),
      costMicros: 123_456,
      text: `Three runs, all done.`,
      error: null,
    })
  })
})

Deno.test(`a done answering run whose result has no summary answers no text`, async () => {
  await withSchema(async (sql, app) => {
    const answering = await run(sql, 2, RunStatus.Done, 10, { subtype: `success` })
    const id = await chat(sql, null, 1)
    await turn(sql, id, `what ran?`, 1, answering)
    expect((await readBoth(sql, app, id))?.turns[0].answer?.text).toBeNull()
  })
})

Deno.test(`a failed answering run answers its newest error`, async () => {
  await withSchema(async (sql, app) => {
    const answering = await run(sql, 2, RunStatus.Failed)
    await events(sql, answering, RunEventKind.Error, [
      `no sign-in token`,
      `the project has no account`,
    ], 2)
    const id = await chat(sql, null, 1)
    await turn(sql, id, `what ran?`, 1, answering)
    const answer = (await readBoth(sql, app, id))?.turns[0].answer
    expect(answer).toMatchObject({ status: `failed`, text: null })
    expect(answer?.error).toBe(`the project has no account`)
    expect(answer?.unavailable).toBe(true)
  })
})

Deno.test(`an answer is unavailable only when its run failed with no start event`, async () => {
  await withSchema(async (sql, app) => {
    const id = await chat(sql, null, 1)
    const cases = [
      [RunStatus.Failed, false, true],
      [RunStatus.Failed, true, false],
      [RunStatus.Done, false, false],
      [RunStatus.Done, true, false],
      [RunStatus.Running, true, false],
    ] as const
    for (const [index, [status, launched]] of cases.entries()) {
      const answering = await run(sql, 2 + index, status)
      if (launched) await events(sql, answering, RunEventKind.Start, [`brief`], 2 + index)
      await turn(sql, id, `question ${index}`, 2 + index, answering)
    }
    await turn(sql, id, `no run yet`, 20, null)
    const turns = (await readBoth(sql, app, id))!.turns
    expect(turns.map((t) => t.answer?.unavailable ?? null)).toEqual([
      ...cases.map(([, , unavailable]) => unavailable),
      null,
    ])
  })
})

Deno.test(`an answer lists its run's newest tool calls, oldest first, and no other events`, async () => {
  await withSchema(async (sql, app) => {
    const answering = await run(sql, 2, RunStatus.Running)
    const other = await run(sql, 2, RunStatus.Running)
    const reads = Array.from({ length: CHAT_TOOLS_MAX + 2 }, (_, i) => `Read ${i}`)
    await events(sql, answering, RunEventKind.Tool, reads, 2)
    await events(sql, answering, RunEventKind.Note, [`a note`], 2)
    await events(sql, other, RunEventKind.Tool, [`Grep elsewhere`], 2)
    const id = await chat(sql, null, 1)
    await turn(sql, id, `what ran?`, 1, answering)
    const tools = (await readBoth(sql, app, id))?.turns[0].answer?.tools ?? []
    expect(tools).toHaveLength(CHAT_TOOLS_MAX)
    expect(tools[0]).toEqual({ at: at(2).toISOString(), detail: `Read 2` })
    expect(tools.at(-1)?.detail).toBe(`Read ${CHAT_TOOLS_MAX + 1}`)
  })
})

Deno.test(`a chat answers its newest turns only, oldest first`, async () => {
  await withSchema(async (sql, app) => {
    const id = await chat(sql, null, 0)
    await sql`INSERT INTO chat_turns (id, chat_id, text, asked_at)
      SELECT uuidv7(), ${id}, 'question ' || n, ${at(0)}::timestamptz + n * interval '1 second'
      FROM generate_series(1, ${CHAT_TURNS_MAX + 1}) n`
    const turns = (await readBoth(sql, app, id))?.turns ?? []
    expect(turns).toHaveLength(CHAT_TURNS_MAX)
    expect(turns[0].text).toBe(`question 2`)
    expect(turns.at(-1)?.text).toBe(`question ${CHAT_TURNS_MAX + 1}`)
  })
})

Deno.test(`the chats list is empty without chats`, async () => {
  await withSchema(async (_sql, app) => {
    expect(await readChats(app, null, NOW)).toEqual({ now: NOW.toISOString(), chats: [] })
    expect(await readChats(app, uuidV7(), NOW)).toEqual({ now: NOW.toISOString(), chats: [] })
  })
})

Deno.test(`the chats list answers those asked in last first, with their first question, turns and cost`, async () => {
  await withSchema(async (sql, app) => {
    const about = await run(sql, 0, RunStatus.Done)
    const paid = await run(sql, 10, RunStatus.Done, 1_000)
    const paidToo = await run(sql, 20, RunStatus.Done, 2_500)
    const unpaid = await run(sql, 30, RunStatus.Running)
    const older = await chat(sql, about, 5)
    await turn(sql, older, `q`.repeat(300), 5, paid)
    await turn(sql, older, `and then?`, 40, paidToo)
    const newer = await chat(sql, null, 30)
    await turn(sql, newer, `what ran?`, 30, unpaid)
    const list = await readChats(app, null, NOW)
    expect(await readChats(sql, null, NOW)).toEqual(list)
    expect(list.chats).toEqual([
      {
        id: older,
        runId: about,
        context: `run`,
        createdAt: at(5).toISOString(),
        firstQuestion: `q`.repeat(200),
        lastAskedAt: at(40).toISOString(),
        turns: 2,
        costMicros: 3_500,
      },
      {
        id: newer,
        runId: null,
        context: `recent`,
        createdAt: at(30).toISOString(),
        firstQuestion: `what ran?`,
        lastAskedAt: at(30).toISOString(),
        turns: 1,
        costMicros: null,
      },
    ])
  })
})

Deno.test(`the chats list keeps only the chats about the run asked for, newest first`, async () => {
  await withSchema(async (sql, app) => {
    const about = await run(sql, 0, RunStatus.Done)
    const elsewhere = await run(sql, 0, RunStatus.Done)
    const first = await chat(sql, about, 1)
    await turn(sql, first, `one`, 1, null)
    const second = await chat(sql, about, 2)
    await turn(sql, second, `two`, 2, null)
    const other = await chat(sql, elsewhere, 3)
    await turn(sql, other, `three`, 3, null)
    const general = await chat(sql, null, 4)
    await turn(sql, general, `four`, 4, null)
    const ids = async (runId: string | null) =>
      (await readChats(app, runId, NOW)).chats.map((row) => row.id)
    expect(await ids(about)).toEqual([second, first])
    expect(await ids(null)).toEqual([general, other, second, first])
  })
})
