import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { ChatContext, DEFAULT_ACCOUNT, Provider, RunMode } from "@domain/engine"
import { INSTALL_DIR, runProject } from "@server/engine-runs/harness.ts"
import { runTarget } from "@server/engine-runs/lifecycle.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { type ChatDeps, chatPass, chatReads } from "@server/engine-runs/chat-starter.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { addEvent, closeRun, getRun, insertRun, runEvents } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { UserRole } from "@domain/identity"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The chat starter's pass (docs/engine-runs.md, "Chat questions") on a real Postgres with every
 * migration applied: what it starts and links, that a crash between a start and its link starts
 * no second run, which earlier answer a follow-up resumes, the cap of two, and a start that fails.
 * `start` is a fake that records the run as the lifecycle's does. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-11-29T10:00:00.000Z`)
const TEMPLATES = {
  first: `FIRST {{question}} {{data}}`,
  followUp: `FOLLOW {{question}} {{data}}`,
  general: `GENERAL {{question}}`,
}

const { withSchema } = migratedSchema({ max: 4 })

/** A pass's ports on `sql`, with a `start` that records the run as `start` does, or fails. */
function ports(sql: postgres.Sql) {
  const started: StartInput[] = []
  const failing = { error: null as string | null }
  const deps: ChatDeps = {
    ...chatReads(sql, () => NOW),
    target: () => Promise.resolve({ account: DEFAULT_ACCOUNT, provider: Provider.Claude }),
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
    runsDir: `/state/runs`,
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

/** A chat about `runId` (or none), started by `userId` (or nobody left); answers its id. */
async function chat(
  sql: postgres.Sql,
  runId: string | null,
  userId: number | null = null,
  context = runId === null ? ChatContext.Recent : ChatContext.Run,
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO chats (id, run_id, user_id, created_at, context)
    VALUES (${id}, ${runId}, ${userId}, ${NOW}, ${context})`
  return id
}

/** A person of `role`, as the users table holds them; answers their id. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Asker', ${role} FROM auth_user RETURNING id`
  return id
}

/** A run on `account` started `minutes` after NOW and ended `done`; answers its id. */
async function runOn(sql: postgres.Sql, account: string, minutes: number): Promise<string> {
  const id = uuidV7()
  const startedAt = new Date(NOW.getTime() + minutes * 60_000)
  await insertRun(sql, { ...RUN, id, account, startedAt })
  await closeRun(sql, id, RunStatus.Done, NOW)
  return id
}

/** The brief a pass starts for one new chat about no run, asked by `userId`. */
async function generalBrief(sql: postgres.Sql, userId: number | null): Promise<string> {
  await turn(sql, await chat(sql, null, userId), 1)
  const { deps, started } = ports(sql)
  await chatPass(deps)
  return started[0].brief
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

/** Attaches an image of `bytes` to turn `turnId`, uploaded by a new person. */
async function attach(sql: postgres.Sql, turnId: string, bytes: number[]) {
  await sql`INSERT INTO chat_images
    (id, user_id, turn_id, content_type, width, height, bytes, created_at)
    VALUES (${uuidV7()}, ${await person(sql, UserRole.ADMIN)}, ${turnId}, 'image/webp', 1, 1,
      ${new Uint8Array(bytes)}, ${NOW})`
}

Deno.test(`each run gets its own turn's image and none when its turn has none`, async () => {
  await withSchema(async (sql) => {
    const first = await turn(sql, await chat(sql, null), 1)
    const second = await turn(sql, await chat(sql, null), 2)
    await attach(sql, first, [1, 2, 3])
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started.map((input) => input.id)).toEqual([first, second])
    expect([...started[0].image ?? []]).toEqual([1, 2, 3])
    expect(started[0].brief).toContain(`comes with an image`)
    expect(started[1].image).toBeUndefined()
    expect(started[1].brief).not.toContain(`image.webp`)
  })
})

Deno.test(`a retried turn's image goes to its retry's run folder`, async () => {
  await withSchema(async (sql) => {
    const { turnId, retryId } = await retriedTurn(sql)
    await attach(sql, turnId, [4, 5])
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect([...started[0].image ?? []]).toEqual([4, 5])
    expect(started[0].brief).toContain(`/state/runs/${retryId}/image.webp`)
  })
})

const runOf = async (sql: postgres.Sql, turnId: string) =>
  (await sql<{ run_id: string | null }[]>`SELECT run_id FROM chat_turns WHERE id = ${turnId}`)[0]
    .run_id

Deno.test(`a first turn about a run starts a read run on its data, links it and announces it`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const asked = await endedRun(sql, 4, `the tests were red`)
    await addEvent(sql, asked, RunEventKind.Note, `reading the CI log`, NOW)
    const turnId = await turn(sql, await chat(sql, asked), 1, `Why did it fail?`)
    const { deps, started } = ports(sql)
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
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
  await withSchema(async (sql, _app, schema) => {
    await insertRun(sql, { ...RUN, startedAt: NOW })
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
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

Deno.test(`a first turn about no run gets the recent runs, of no group for an administrator, in its brief`, async () => {
  await withSchema(async (sql) => {
    await endedRun(sql, 2, `merged spy4x/seed#12`)
    await turn(sql, await chat(sql, null, await person(sql, UserRole.ADMIN)), 1)
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started[0].brief).toContain(`"summary":"merged spy4x/seed#12"`)
    expect(started[0].resume).toBeUndefined()
  })
})

Deno.test(`a chat of context none starts a run with no tools and a brief with no run, even for a deleted asker`, async () => {
  await withSchema(async (sql) => {
    await endedRun(sql, 2, `merged spy4x/seed#12`)
    await turn(sql, await chat(sql, null, null, ChatContext.None), 1)
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started).toHaveLength(1)
    expect(started[0].noTools).toBe(true)
    expect(started[0].brief).toContain(`GENERAL`)
    expect(started[0].brief).not.toContain(`merged spy4x/seed#12`)
  })
})

Deno.test(`a chat about no run briefs the runs of its asker's groups only, not a newer one of another`, async () => {
  await withSchema(async (sql) => {
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, admin)
    await accountInGroup(sql, `mine`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    const mine = await runOn(sql, `mine`, 1)
    const theirs = await runOn(sql, `client`, 2)
    const brief = await generalBrief(sql, admin)
    expect(brief).toContain(mine)
    expect(brief).not.toContain(theirs)
  })
})

Deno.test(`a chat about no run briefs its asker's own chat runs, never another person's nor the digest's summary (#2235)`, async () => {
  await withSchema(async (sql) => {
    const [admin, other] = [await person(sql, UserRole.ADMIN), await person(sql, UserRole.ADMIN)]
    // A group the asker is not in, so the digest is not theirs to read.
    await otherGroup(sql)
    for (const [starter, summary] of [[admin, `my answer`], [other, `their answer`]] as const) {
      const run = await endedRun(sql, 2, summary)
      await sql`UPDATE runs SET name = 'chat' WHERE id = ${run}`
      await turn(sql, await chat(sql, null, starter), 0, `Why?`, run)
    }
    const digest = await endedRun(sql, 2, `every group's work`)
    await sql`UPDATE runs SET name = 'digest-summary' WHERE id = ${digest}`
    const brief = await generalBrief(sql, admin)
    expect(brief).toContain(`my answer`)
    expect(brief).not.toContain(`their answer`)
    expect(brief).not.toContain(`every group's work`)
  })
})

Deno.test(`a chat about no run still finds its asker's runs behind more than a page of newer runs of another group`, async () => {
  await withSchema(async (sql) => {
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, admin)
    await accountInGroup(sql, `mine`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    const mine = await runOn(sql, `mine`, 1)
    // Every newer run starts at the same moment, so the pages part on the id alone.
    for (let i = 0; i < 230; i++) await runOn(sql, `client`, 2)
    expect(await generalBrief(sql, admin)).toContain(mine)
  })
})

Deno.test(`a chat about no run finds its asker's run that shares its start with the page boundary`, async () => {
  await withSchema(async (sql) => {
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, admin)
    await accountInGroup(sql, `mine`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    // Made first, so its id is the lowest of the runs that start at this moment: only the id
    // in the keyset reaches it past the first page.
    const mine = await runOn(sql, `mine`, 2)
    for (let i = 0; i < 230; i++) await runOn(sql, `client`, 2)
    expect(await generalBrief(sql, admin)).toContain(mine)
  })
})

for (const [state, set] of [[`blocked`, `blocked_at`], [`waiting to be deleted`, `deleted_at`]]) {
  Deno.test(`a chat about no run whose asker is ${state} briefs none of their groups' runs`, async () => {
    await withSchema(async (sql) => {
      const admin = await person(sql, UserRole.ADMIN)
      await joinEngineGroup(sql, admin)
      await accountInGroup(sql, `mine`)
      const mine = await runOn(sql, `mine`, 1)
      await sql`UPDATE users SET ${sql(set)} = ${NOW} WHERE id = ${admin}`
      expect(await generalBrief(sql, admin)).not.toContain(mine)
    })
  })
}

Deno.test(`a chat about no run whose asker is gone briefs no run`, async () => {
  await withSchema(async (sql) => {
    await endedRun(sql, 2, `merged spy4x/seed#12`)
    expect(await generalBrief(sql, null)).not.toContain(`"id":`)
  })
})

Deno.test(`a chat about no run reads its asker's groups when its run starts, not when it was asked`, async () => {
  await withSchema(async (sql) => {
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, admin)
    await accountInGroup(sql, `mine`)
    const mine = await runOn(sql, `mine`, 1)
    await turn(sql, await chat(sql, null, admin), 1)
    await sql`DELETE FROM group_members WHERE user_id = ${admin}`
    const { deps, started } = ports(sql)
    await chatPass(deps)
    expect(started[0].brief).not.toContain(mine)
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

/** A turn whose first run failed, retried: no run linked, `retry_id` set; answers both ids. */
async function retriedTurn(sql: postgres.Sql, text = `Why?`) {
  const failed = uuidV7()
  await insertRun(sql, { ...RUN, id: failed, name: `chat`, startedAt: NOW })
  await closeRun(sql, failed, RunStatus.Failed, NOW)
  const turnId = await turn(sql, await chat(sql, null), 1, text, failed)
  const retryId = uuidV7()
  await sql`UPDATE chat_turns SET run_id = NULL, retry_id = ${retryId} WHERE id = ${turnId}`
  return { turnId, failed, retryId }
}

Deno.test(`a retried turn starts one run under its retry id, links it and keeps the replaced run`, async () => {
  await withSchema(async (sql) => {
    const { turnId, failed, retryId } = await retriedTurn(sql)
    const { deps, started } = ports(sql)
    expect(await chatPass(deps)).toEqual([`chat: started run ${retryId}`])
    expect(started.map((input) => input.id)).toEqual([retryId])
    expect(await runOf(sql, turnId)).toBe(retryId)
    expect((await getRun(sql, failed))?.status).toBe(RunStatus.Failed)
    expect(await chatPass(deps)).toEqual([])
    expect(started).toHaveLength(1)
  })
})

Deno.test(`a run a retry started before a crash is linked by its retry id and never started again`, async () => {
  await withSchema(async (sql) => {
    const { turnId, retryId } = await retriedTurn(sql)
    await insertRun(sql, { ...RUN, id: retryId, name: `chat`, startedAt: NOW })
    const { deps, started } = ports(sql)
    expect(await chatPass(deps)).toEqual([`chat: linked 1 run(s) started by an earlier pass`])
    expect(started).toEqual([])
    expect(await runOf(sql, turnId)).toBe(retryId)
  })
})

Deno.test(`a retried turn whose start fails records the failed run under its retry id beside the old one`, async () => {
  await withSchema(async (sql) => {
    const { turnId, failed, retryId } = await retriedTurn(sql)
    const { deps, failing } = ports(sql)
    failing.error = `no eligible account in the group pool for read`
    await chatPass(deps)
    expect((await getRun(sql, retryId))?.status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, retryId)).map(({ detail }) => detail)).toEqual([
      failing.error,
    ])
    expect(await runOf(sql, turnId)).toBe(retryId)
    expect((await runEvents(sql, failed)).length).toBe(0)
  })
})

/** The project every chat run is of: they all start in the install folder. */
const CHAT_PROJECT = runProject(null, INSTALL_DIR)

/** {@link ports} whose target is `start`'s own choice, as `engine:chat` wires it. */
function realPorts(sql: postgres.Sql) {
  const made = ports(sql)
  made.deps.target = async () =>
    (await runTarget(sql, { mode: RunMode.Read, cwd: INSTALL_DIR }, NOW)).target
  return made
}

/** A run that ran claude on `account` and answered `summary`; answers its id. */
async function answeredOn(sql: postgres.Sql, account: string, summary: string): Promise<string> {
  const id = await endedRun(sql, 2, summary)
  await sql`UPDATE runs SET account = ${account} WHERE id = ${id}`
  return id
}

Deno.test(`a follow-up resumes on the same account and starts fresh with the history once the project moves to another`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, CHAT_PROJECT, `one`)
    const chatId = await chat(sql, null)
    const first = await answeredOn(sql, `one`, `the first answer`)
    await turn(sql, chatId, 1, `First?`, first)
    await turn(sql, chatId, 2, `Second?`)
    const { deps, started } = realPorts(sql)
    await chatPass(deps)
    expect(started[0].resume).toBe(first)
    expect(started[0].brief).toMatch(/^FOLLOW /)
    await onAccount(sql, CHAT_PROJECT, `two`)
    await turn(sql, chatId, 3, `Third?`)
    await chatPass(deps)
    expect(started[1].resume).toBeUndefined()
    expect(started[1].brief).toMatch(/^FIRST /)
    expect(started[1].brief).toContain(`Question: First?\nAnswer: the first answer`)
    expect(started[1].brief).toContain(`Question: Second?\nAnswer: (not answered)`)
    expect(started[1].brief).not.toContain(`Question: Third?`)
  })
})

Deno.test(`a follow-up after the account went to another and back starts fresh, never resuming the older session`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, CHAT_PROJECT, `one`)
    const chatId = await chat(sql, null)
    await turn(sql, chatId, 1, `First?`, await answeredOn(sql, `one`, `from one`))
    await turn(sql, chatId, 2, `Second?`, await answeredOn(sql, `two`, `from two`))
    await turn(sql, chatId, 3, `Third?`)
    const { deps, started } = realPorts(sql)
    await chatPass(deps)
    expect(started[0].resume).toBeUndefined()
    expect(started[0].brief).toContain(`Answer: from one`)
    expect(started[0].brief).toContain(`Answer: from two`)
  })
})

Deno.test(`a refused turn retried on the new account starts without resume and without listing itself`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, CHAT_PROJECT, `two`)
    const chatId = await chat(sql, null)
    await turn(sql, chatId, 1, `First?`, await answeredOn(sql, `one`, `from one`))
    const refused = await runOn(sql, `two`, 2)
    const turnId = await turn(sql, chatId, 2, `Again?`, refused)
    const retryId = uuidV7()
    await sql`UPDATE chat_turns SET run_id = NULL, retry_id = ${retryId} WHERE id = ${turnId}`
    const { deps, started } = realPorts(sql)
    await chatPass(deps)
    expect(started.map((input) => [input.id, input.resume])).toEqual([[retryId, undefined]])
    expect(started[0].brief).toContain(`Answer: from one`)
    expect(started[0].brief).not.toContain(`Question: Again?`)
  })
})

/** Runs `body` with `one` and `two` in a pool of the engine's group whose Claude login is `two`. */
async function withPool(sql: postgres.Sql, body: () => Promise<void>) {
  await sql`INSERT INTO engine_accounts (account) VALUES ('one'), ('two')`
  await onAccount(sql, CHAT_PROJECT, `one`)
  await accountInGroup(sql, `two`)
  setInstall({
    ...TEST_INSTALL,
    groupPools: [{ group: await engineGroup(sql), accounts: [`one`, `two`], claude: `two` }],
  })
  try {
    await body()
  } finally {
    setInstall(TEST_INSTALL)
  }
}

/** Holds `account` at its usage limit for an hour from NOW. */
const holdUntilLater = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_account_holds (account, until, run_id)
    VALUES (${account}, ${new Date(NOW.getTime() + 3_600_000)}, ${uuidV7()})`

Deno.test(`a follow-up starts fresh when the project's account is held and the pool's Claude takes over`, async () => {
  await withSchema((sql) =>
    withPool(sql, async () => {
      const chatId = await chat(sql, null)
      await turn(sql, chatId, 1, `First?`, await answeredOn(sql, `one`, `from one`))
      await holdUntilLater(sql, `one`)
      await turn(sql, chatId, 2, `Second?`)
      const { deps, started } = realPorts(sql)
      await chatPass(deps)
      expect(started[0].resume).toBeUndefined()
      expect(started[0].brief).toContain(`Answer: from one`)
    })
  )
})

/** The account and provider of the run a failed start records for one new chat turn. */
async function failedStartOn(sql: postgres.Sql) {
  const turnId = await turn(sql, await chat(sql, null), 1)
  const { deps, failing } = realPorts(sql)
  failing.error = `no eligible account in the group pool for read`
  await chatPass(deps)
  const run = (await getRun(sql, turnId))!
  return [run.account, run.provider]
}

Deno.test(`a failed start with no account placeable records the project's Claude account`, async () => {
  await withSchema((sql) =>
    withPool(sql, async () => {
      await holdUntilLater(sql, `one`)
      await holdUntilLater(sql, `two`)
      expect(await failedStartOn(sql)).toEqual([`one`, Provider.Claude])
    })
  )
})

Deno.test(`a failed start of a Codex project records the pool's Claude account when none can be placed`, async () => {
  await withSchema((sql) =>
    withPool(sql, async () => {
      await sql`UPDATE engine_accounts SET provider = ${Provider.Codex} WHERE account = 'one'`
      await holdUntilLater(sql, `two`)
      expect(await failedStartOn(sql)).toEqual([`two`, Provider.Claude])
    })
  )
})

Deno.test(`a failed start of a Codex project with no pool records its own account and agent`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account, provider) VALUES ('codex', ${Provider.Codex})`
    await onAccount(sql, CHAT_PROJECT, `codex`)
    expect(await failedStartOn(sql)).toEqual([`codex`, Provider.Codex])
  })
})

Deno.test(`a failed start of a project with no account records the default one`, async () => {
  await withSchema(async (sql) => {
    expect(await failedStartOn(sql)).toEqual([DEFAULT_ACCOUNT, Provider.Claude])
  })
})
