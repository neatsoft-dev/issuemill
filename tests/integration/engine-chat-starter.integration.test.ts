import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { type ChatDeps, chatPass, chatReads } from "@server/engine-runs/chat-starter.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { addEvent, closeRun, getRun, insertRun, runEvents } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The chat starter's pass (docs/engine-runs.md, "Chat questions") on a real Postgres with every
 * migration applied: what it starts and links, that a crash between a start and its link starts
 * no second run, which earlier answer a follow-up resumes, the cap of two, and a start that fails.
 * `start` is a fake that records the run as the lifecycle's does. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-11-29T10:00:00.000Z`)
const TEMPLATES = { first: `FIRST {{question}} {{data}}`, followUp: `FOLLOW {{question}} {{data}}` }

async function withSchema(
  body: (sql: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_chat_starter_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql, schema)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A pass's ports on `sql`, with a `start` that records the run as `start` does, or fails. */
function ports(sql: postgres.Sql) {
  const started: StartInput[] = []
  const failing = { error: null as string | null }
  const deps: ChatDeps = {
    ...chatReads(sql, () => NOW),
    start: async (input): Promise<Outcome> => {
      started.push(input)
      if (failing.error) return { code: 1, body: { success: false, error: failing.error } }
      await insertRun(sql, {
        ...RUN,
        id: input.id!,
        name: input.name,
        allow: input.allow,
        startedAt: NOW,
        resumeId: input.resume ?? null,
      })
      return { code: 0, body: { success: true, output: { id: input.id } } }
    },
    templates: TEMPLATES,
    cwd: `/home/owner/apps/issuemill`,
  }
  return { deps, started, failing }
}

/** A run that ended `done`, with `turns` from claude's result event or none. */
async function endedRun(sql: postgres.Sql, turns: number | null, summary = `ok`): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, startedAt: NOW })
  await sql`UPDATE runs SET turns = ${turns}, result = ${sql.json({ summary })} WHERE id = ${id}`
  await closeRun(sql, id, RunStatus.Done, NOW)
  return id
}

/** A chat about `runId` (or none); answers its id. */
async function chat(sql: postgres.Sql, runId: string | null): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO chats (id, run_id, created_at) VALUES (${id}, ${runId}, ${NOW})`
  return id
}

/** A turn of `chatId` asked `minutes` after NOW, answered by `runId` or not; answers its id. */
async function turn(
  sql: postgres.Sql,
  chatId: string,
  minutes: number,
  text = `Why?`,
  runId: string | null = null,
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO chat_turns (id, chat_id, text, asked_at, run_id)
    VALUES (${id}, ${chatId}, ${text}, ${new Date(NOW.getTime() + minutes * 60_000)}, ${runId})`
  return id
}

const runOf = async (sql: postgres.Sql, turnId: string) =>
  (await sql<{ run_id: string | null }[]>`SELECT run_id FROM chat_turns WHERE id = ${turnId}`)[0]
    .run_id

Deno.test(`a first turn about a run starts a read run on its data, links it and announces it`, async () => {
  await withSchema(async (sql, schema) => {
    const asked = await endedRun(sql, 4, `the tests were red`)
    await addEvent(sql, asked, RunEventKind.Note, `reading the CI log`, NOW)
    const turnId = await turn(sql, await chat(sql, asked), 1, `Why did it fail?`)
    const { deps, started } = ports(sql)
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    })
    const notices: unknown[] = []
    try {
      // Only this schema's hints: integration files running in parallel announce on the same channel.
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        if (JSON.parse(payload).schema === schema) notices.push(JSON.parse(payload))
      })
      expect(await chatPass(deps)).toEqual([`chat: started run ${turnId}`])
      // A marker of its own, sent last, shows that no later hint was on its way.
      await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL},
        json_build_object('changed', 9, 'schema', current_schema())::text)`
      const deadline = Date.now() + 5000
      while (notices.length < 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      // The run's insert announces one, and the link to the turn one more.
      expect(notices).toEqual([{ changed: 1, schema }, { changed: 1, schema }, {
        changed: 9,
        schema,
      }])
    } finally {
      await listener.end({ timeout: 5 })
    }
    expect(started.map((input) => input.id)).toEqual([turnId])
    const brief = started[0].brief
    expect(brief).toContain(`Why did it fail?`)
    expect(brief).toContain(`the tests were red`)
    expect(brief).toContain(`note reading the CI log`)
    expect(await runOf(sql, turnId)).toBe(turnId)
  })
})

Deno.test(`a run's end announces one change, so the answer shows live, and a second close none`, async () => {
  await withSchema(async (sql, schema) => {
    await insertRun(sql, { ...RUN, startedAt: NOW })
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    })
    const notices: unknown[] = []
    try {
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        if (JSON.parse(payload).schema === schema) notices.push(JSON.parse(payload))
      })
      expect(await closeRun(sql, RUN.id, RunStatus.Done, NOW)).toBe(true)
      expect(await closeRun(sql, RUN.id, RunStatus.Failed, NOW)).toBe(false)
      const deadline = Date.now() + 5000
      while (notices.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      // A marker of its own, sent last, shows that no later hint was on its way.
      await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL},
        json_build_object('changed', 9, 'schema', current_schema())::text)`
      while (notices.length < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(notices).toEqual([{ changed: 1, schema }, { changed: 9, schema }])
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})

Deno.test(`a first turn about no run gets the recent runs in its brief`, async () => {
  await withSchema(async (sql) => {
    await endedRun(sql, 2, `merged spy4x/seed#12`)
    await turn(sql, await chat(sql, null), 1)
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started[0].brief).toContain(`"summary":"merged spy4x/seed#12"`)
    expect(started[0].resume).toBeUndefined()
  })
})

Deno.test(`a follow-up resumes the chat's newest earlier answer that ran claude`, async () => {
  await withSchema(async (sql) => {
    const asked = await endedRun(sql, 4)
    const chatId = await chat(sql, asked)
    const first = await endedRun(sql, 2)
    const second = await endedRun(sql, 3)
    const failed = await endedRun(sql, null)
    await turn(sql, chatId, 1, `First?`, first)
    await turn(sql, chatId, 2, `Second?`, second)
    await turn(sql, chatId, 3, `Third?`, failed)
    const followUp = await turn(sql, chatId, 4, `Fourth?`)
    const { deps, started } = ports(sql)
    expect(await chatPass(deps)).toEqual([`chat: started run ${followUp} resuming ${second}`])
    expect(started[0].resume).toBe(second)
    expect(started[0].brief).toMatch(/^FOLLOW /)
    expect((await getRun(sql, followUp))!.resumeId).toBe(second)
  })
})

Deno.test(`a follow-up whose earlier runs never ran claude gets a fresh brief`, async () => {
  await withSchema(async (sql) => {
    const chatId = await chat(sql, null)
    await turn(sql, chatId, 1, `First?`, await endedRun(sql, null))
    await turn(sql, chatId, 2, `Again?`)
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started[0].resume).toBeUndefined()
    expect(started[0].brief).toMatch(/^FIRST /)
  })
})

Deno.test(`two chat runs running start nothing, and a third turn waits for a later pass`, async () => {
  await withSchema(async (sql) => {
    const turns = [
      await turn(sql, await chat(sql, null), 1),
      await turn(sql, await chat(sql, null), 2),
      await turn(sql, await chat(sql, null), 3),
    ]
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started.map((input) => input.id)).toEqual(turns.slice(0, 2))
    await chatPass(deps)
    expect(started).toHaveLength(2)
    await closeRun(sql, turns[0], RunStatus.Done, NOW)
    await chatPass(deps)
    expect(started.map((input) => input.id)).toEqual(turns)
  })
})

Deno.test(`a run started before a crash is linked on the next pass and never started again`, async () => {
  await withSchema(async (sql) => {
    const turnId = await turn(sql, await chat(sql, null), 1)
    // The crash: the run's row is in, the turn's link is not.
    await insertRun(sql, { ...RUN, id: turnId, name: `chat`, startedAt: NOW })
    const { deps, started } = ports(sql)
    expect(await chatPass(deps)).toEqual([`chat: linked 1 run(s) started by an earlier pass`])
    expect(started).toEqual([])
    expect(await runOf(sql, turnId)).toBe(turnId)
  })
})

Deno.test(`an answered turn is left as it is`, async () => {
  await withSchema(async (sql) => {
    const answered = await endedRun(sql, 2)
    const turnId = await turn(sql, await chat(sql, null), 1, `Done?`, answered)
    const { deps, started } = ports(sql)
    expect(await chatPass(deps)).toEqual([])
    expect(started).toEqual([])
    expect(await runOf(sql, turnId)).toBe(answered)
  })
})

Deno.test(`a start that fails is recorded as a failed run on the turn, and not tried again`, async () => {
  await withSchema(async (sql) => {
    const turnId = await turn(sql, await chat(sql, null), 1)
    const { deps, started, failing } = ports(sql)
    failing.error = `no sign-in for personal`
    expect(await chatPass(deps)).toEqual([
      `chat: run ${turnId} could not start: no sign-in for personal`,
    ])
    const run = (await getRun(sql, turnId))!
    expect([run.status, run.name, run.endedAt]).toEqual([RunStatus.Failed, `chat`, NOW])
    expect((await runEvents(sql, turnId)).map(({ kind, detail }) => [kind, detail])).toEqual([
      [RunEventKind.Error, `no sign-in for personal`],
    ])
    expect(await runOf(sql, turnId)).toBe(turnId)
    await chatPass(deps)
    expect(started).toHaveLength(1)
  })
})

Deno.test(`a start that failed after recording its run keeps that run and links it`, async () => {
  await withSchema(async (sql) => {
    const turnId = await turn(sql, await chat(sql, null), 1)
    const { deps, failing } = ports(sql)
    const start = deps.start
    deps.start = async (input) => {
      await start({ ...input })
      await closeRun(sql, input.id!, RunStatus.Failed, NOW)
      await addEvent(sql, input.id!, RunEventKind.Error, `systemd-run failed`, NOW)
      failing.error = `the run could not start: systemd-run failed`
      return { code: 1, body: { success: false, error: failing.error } }
    }
    await chatPass(deps)
    expect((await runEvents(sql, turnId)).map(({ detail }) => detail)).toEqual([
      `systemd-run failed`,
    ])
    expect(await runOf(sql, turnId)).toBe(turnId)
  })
})
