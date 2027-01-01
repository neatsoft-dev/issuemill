import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { CHAT_TOOLS_MAX, CHAT_TURNS_MAX, CHATS_MAX } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  closeRun,
  insertRun,
  keepChatImage,
  readChat,
  readChats,
  RunEventKind,
  RunStatus,
} from "@server/engine-runs/+lib.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { type GroupScope, readGroupScope } from "@server/engine-settings/+lib.ts"
import { accountInGroup, engineGroup, joinEngineGroup, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The owner's chats read back (docs/engine-runs.md, "Chat questions") on a real Postgres with
 * every migration applied: one chat with its turns and each answer's status, text, error and tool
 * calls, and the list of chats with its `run` filter, each cut to what its viewer may see
 * (https://github.com/spy4x/issuemill/issues/1134). Each read is checked through the API's
 * camelCase client and the plain one alike. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-28T12:00:00.000Z`)
const at = (minute: number) => new Date(Date.UTC(2026, 10, 28, 10, minute))

/** What an administrator in no group sees: the runs of no group, such as {@link RUN}'s account's. */
const ADMIN: GroupScope = { groups: new Set(), unassigned: true }

/** Runs `body` on a reset schema: `sql` as the engine connects, `app` as the API does (camel). */
const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

/** A signed-in person of `role`, in no group; answers their id. */
async function person(sql: postgres.Sql, role: UserRole | null, name = `Test`): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, ${name}, 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

/** The administrator who starts the chats of the tests before the groups' ones, made on first use. */
async function owner(sql: postgres.Sql): Promise<number> {
  const [found] = await sql<{ id: number }[]>`SELECT id FROM users WHERE first_name = 'Owner'`
  return found?.id ?? await person(sql, UserRole.ADMIN, `Owner`)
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
  await insertRun(sql, { ...RUN, id, startedAt: at(start) })
  if (status !== RunStatus.Running) await closeRun(sql, id, status, at(start + 1), costMicros)
  if (result !== null) await sql`UPDATE runs SET result = ${sql.json(result)} WHERE id = ${id}`
  return id
}

/**
 * A chat about `runId` created at minute `created` by `userId` ({@link owner} by default, `null`
 * for a deleted starter); answers its id.
 */
async function chat(
  sql: postgres.Sql,
  runId: string | null,
  created: number,
  userId?: number | null,
): Promise<string> {
  const id = uuidV7()
  const user = userId === undefined ? await owner(sql) : userId
  await sql`INSERT INTO chats (id, run_id, user_id, created_at, context)
    VALUES (${id}, ${runId}, ${user}, ${at(created)}, ${runId === null ? 2 : 3})`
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

/**
 * Reads chat `id` as {@link owner} through both clients, checks they agree, and answers the
 * camelCase one.
 */
async function readBoth(sql: postgres.Sql, app: postgres.Sql, id: string) {
  const viewer = await owner(sql)
  const read = await readChat(app, id, NOW, viewer, ADMIN)
  expect(await readChat(sql, id, NOW, viewer, ADMIN)).toEqual(read)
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
        {
          id: first,
          text: `what ran yesterday?`,
          askedAt: at(1).toISOString(),
          image: null,
          answer: null,
        },
        { id: second, text: `and today?`, askedAt: at(5).toISOString(), image: null, answer: null },
      ],
    })
  })
})

Deno.test(`a turn names the image attached to it by its id only, and a turn with none or an unattached image reads null`, async () => {
  await withSchema(async (sql, app) => {
    const user = await owner(sql)
    const id = await chat(sql, null, 0)
    const withImage = await turn(sql, id, `what is this?`, 1, null)
    const without = await turn(sql, id, `and this?`, 2, null)
    const IMAGE = { contentType: `image/webp`, width: 4, height: 3, bytes: new Uint8Array([1, 2]) }
    const attached = (await keepChatImage(sql, user, IMAGE, at(0)))!
    await keepChatImage(sql, user, IMAGE, at(0))
    await sql`UPDATE chat_images SET turn_id = ${withImage} WHERE id = ${attached}`
    const read = await readBoth(sql, app, id)
    expect(read!.turns.map((one) => [one.id, one.image])).toEqual([
      [withImage, { id: attached }],
      [without, null],
    ])
  })
})

Deno.test(`a turn of a chat about a run names its image to the uploader, and reads null to another administrator`, async () => {
  await withSchema(async (sql, app) => {
    const user = await owner(sql)
    const other = await person(sql, UserRole.ADMIN)
    const id = await chat(sql, await run(sql, 0, RunStatus.Failed), 1)
    const withImage = await turn(sql, id, `what is this?`, 1, null)
    const IMAGE = { contentType: `image/webp`, width: 4, height: 3, bytes: new Uint8Array([1, 2]) }
    const attached = (await keepChatImage(sql, user, IMAGE, at(0)))!
    await sql`UPDATE chat_images SET turn_id = ${withImage} WHERE id = ${attached}`
    expect((await readBoth(sql, app, id))!.turns.map((one) => one.image)).toEqual([
      { id: attached },
    ])
    const theirs = await readChat(app, id, NOW, other, ADMIN)
    expect(theirs!.turns.map((one) => [one.id, one.image])).toEqual([[withImage, null]])
    expect(await readChat(sql, id, NOW, other, ADMIN)).toEqual(theirs)
  })
})

Deno.test(`a chat of context none reads as none, in the chat and in the list`, async () => {
  await withSchema(async (sql, app) => {
    const id = uuidV7()
    const viewer = await owner(sql)
    await sql`INSERT INTO chats (id, user_id, created_at, context)
      VALUES (${id}, ${viewer}, ${at(0)}, 1)`
    await turn(sql, id, `hi`, 1, null)
    expect((await readBoth(sql, app, id))?.context).toBe(`none`)
    expect((await readChats(app, null, NOW, viewer, ADMIN)).chats.map((row) => row.context))
      .toEqual([`none`])
  })
})

Deno.test(`a chat about a run names the run and its status`, async () => {
  await withSchema(async (sql, app) => {
    const about = await run(sql, 0, RunStatus.Failed)
    const id = await chat(sql, about, 3)
    await turn(sql, id, `why did it fail?`, 3, null)
    expect((await readBoth(sql, app, id))?.about).toEqual({
      id: about,
      name: RUN.name,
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
  await withSchema(async (sql, app) => {
    const viewer = await owner(sql)
    expect(await readChats(app, null, NOW, viewer, ADMIN))
      .toEqual({ now: NOW.toISOString(), chats: [], hasMore: false })
    expect(await readChats(app, uuidV7(), NOW, viewer, ADMIN))
      .toEqual({ now: NOW.toISOString(), chats: [], hasMore: false })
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
    const viewer = await owner(sql)
    const list = await readChats(app, null, NOW, viewer, ADMIN)
    expect(await readChats(sql, null, NOW, viewer, ADMIN)).toEqual(list)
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
      (await readChats(app, runId, NOW, await owner(sql), ADMIN)).chats.map((row) => row.id)
    expect(await ids(about)).toEqual([second, first])
    expect(await ids(null)).toEqual([general, other, second, first])
  })
})

/** The groups' world: G1 (the engine's) and G2 (the other), a run of each and one of no group. */
interface World {
  sql: postgres.Sql
  app: postgres.Sql
  /** Runs on account `own` of G1, `client` of G2, and the default account of no group. */
  runs: { g1: string; g2: string; none: string }
  /** An operator below administrator and an administrator, both members of G1 only. */
  operator: number
  admin: number
}

/** Runs `body` on a reset schema holding the {@link World}. */
async function withGroups(body: (world: World) => Promise<void>): Promise<void> {
  await withSchema(async (sql, app) => {
    const g1 = await engineGroup(sql)
    await accountInGroup(sql, `own`, g1)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    const runs = { g1: uuidV7(), g2: uuidV7(), none: uuidV7() }
    await insertRun(sql, { ...RUN, id: runs.g1, account: `own` })
    await insertRun(sql, { ...RUN, id: runs.g2, account: `client` })
    await insertRun(sql, { ...RUN, id: runs.none })
    const operator = await person(sql, UserRole.OPERATOR)
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, operator, g1)
    await joinEngineGroup(sql, admin, g1)
    await body({ sql, app, runs, operator, admin })
  })
}

/**
 * Whether person `viewer` of `role` sees chat `id`, in the list and by id, with the scope the API
 * reads for them; both answers must agree.
 */
async function sees(
  app: postgres.Sql,
  id: string,
  viewer: number,
  role: UserRole | null,
): Promise<boolean> {
  const scope = await readGroupScope(app, viewer, role)
  const listed = (await readChats(app, null, NOW, viewer, scope)).chats.some((row) => row.id === id)
  const read = (await readChat(app, id, NOW, viewer, scope)) !== null
  expect(read).toBe(listed)
  return read
}

Deno.test(`a chat about no run shows to its starter, whatever their groups`, async () => {
  await withGroups(async ({ sql, app, operator }) => {
    const starter = await person(sql, UserRole.OPERATOR)
    expect(await sees(app, await chat(sql, null, 1, starter), starter, UserRole.OPERATOR))
      .toBe(true)
    expect(await sees(app, await chat(sql, null, 2, operator), operator, UserRole.OPERATOR))
      .toBe(true)
  })
})

Deno.test(`a chat about no run started by another person shows to no one else, an administrator neither`, async () => {
  await withGroups(async ({ sql, app, operator, admin }) => {
    const id = await chat(sql, null, 1, operator)
    expect(await sees(app, id, admin, UserRole.ADMIN)).toBe(false)
    expect(await sees(app, id, await person(sql, UserRole.OPERATOR), UserRole.OPERATOR)).toBe(false)
  })
})

Deno.test(`a chat about no run whose starter was deleted shows to no one`, async () => {
  await withGroups(async ({ sql, app, operator, admin }) => {
    const id = await chat(sql, null, 1, null)
    expect(await sees(app, id, operator, UserRole.OPERATOR)).toBe(false)
    expect(await sees(app, id, admin, UserRole.ADMIN)).toBe(false)
  })
})

Deno.test(`a chat about a run of a group shows to a member of it, whoever started it`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    expect(await sees(app, await chat(sql, runs.g1, 1, admin), operator, UserRole.OPERATOR))
      .toBe(true)
  })
})

Deno.test(`a chat about a run of another group shows to no one outside it, an administrator neither`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    const id = await chat(sql, runs.g2, 1, operator)
    expect(await sees(app, id, operator, UserRole.OPERATOR)).toBe(false)
    expect(await sees(app, id, admin, UserRole.ADMIN)).toBe(false)
  })
})

Deno.test(`a chat about the run of a private chat shows to that chat's starter only (#2235)`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    await sql`UPDATE runs SET name = 'chat' WHERE id = ${runs.g1}`
    await turn(sql, await chat(sql, null, 1, operator), `why?`, 1, runs.g1)
    const id = await chat(sql, runs.g1, 2, admin)
    expect(await sees(app, id, operator, UserRole.OPERATOR)).toBe(true)
    expect(await sees(app, id, admin, UserRole.ADMIN)).toBe(false)
  })
})

Deno.test(`a chat about a run of no group shows to an administrator only`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    const id = await chat(sql, runs.none, 1, operator)
    expect(await sees(app, id, admin, UserRole.ADMIN)).toBe(true)
    expect(await sees(app, id, operator, UserRole.OPERATOR)).toBe(false)
  })
})

Deno.test(`a blocked or deleted person keeps their chats about no run and sees no chat about a run`, async () => {
  await withGroups(async ({ sql, app, runs, operator }) => {
    expect(await sees(app, await chat(sql, null, 1, operator), operator, null)).toBe(true)
    expect(await sees(app, await chat(sql, runs.g1, 2, operator), operator, null)).toBe(false)
  })
})

Deno.test(`the chats about a run the viewer does not see list empty`, async () => {
  await withGroups(async ({ sql, app, runs, operator }) => {
    await chat(sql, runs.g2, 1, operator)
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    expect((await readChats(app, runs.g2, NOW, operator, scope)).chats).toEqual([])
  })
})

Deno.test(`the chats list flags only older visible chats matching the requested run`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    const ids: string[] = []
    for (let i = CHATS_MAX - 1; i >= 0; i--) ids.push(await chat(sql, runs.g1, i, admin))
    const other = await chat(sql, runs.none, CHATS_MAX, admin)

    const visible = await readChats(app, null, NOW, operator, scope)
    expect(visible.chats.map((row) => row.id)).toEqual(ids)
    expect(visible.hasMore).toBe(false)
    const adminScope = await readGroupScope(app, admin, UserRole.ADMIN)
    const filtered = await readChats(app, runs.g1, NOW, admin, adminScope)
    expect(filtered.chats.map((row) => row.id)).toEqual(ids)
    expect(filtered.hasMore).toBe(false)

    const all = await readChats(app, null, NOW, admin, adminScope)
    expect(all.chats.map((row) => row.id)).toEqual([other, ...ids.slice(0, -1)])
    expect(all.hasMore).toBe(true)
    const newest = await chat(sql, runs.g1, CHATS_MAX + 1, admin)
    const expanded = await readChats(app, runs.g1, NOW, operator, scope)
    expect(expanded.chats.map((row) => row.id)).toEqual([newest, ...ids.slice(0, -1)])
    expect(expanded.hasMore).toBe(true)
  })
})

Deno.test(`the chats list keeps the viewer's chats behind more than a page of newer ones they do not see`, async () => {
  await withGroups(async ({ sql, app, runs, operator, admin }) => {
    const general = await chat(sql, null, 1, operator)
    const run = await chat(sql, runs.g1, 2, admin)
    await sql`INSERT INTO chats (id, run_id, user_id, created_at, context)
      SELECT uuidv7(), CASE WHEN n % 2 = 0 THEN ${runs.g2}::uuid END, ${admin},
        ${at(3)}::timestamptz + n * interval '1 second', CASE WHEN n % 2 = 0 THEN 3 ELSE 2 END
      FROM generate_series(1, ${2 * CHATS_MAX}) n`
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    expect((await readChats(app, null, NOW, operator, scope)).chats.map((row) => row.id))
      .toEqual([run, general])
  })
})
