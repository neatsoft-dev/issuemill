import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { askCli, pushDueAsks, QUESTION_MAX, recordAsk } from "@server/engine-asks/+lib.ts"
import {
  type EngineDeps,
  finish,
  getRun,
  RunEventKind,
  runEvents,
  runFiles,
  start,
} from "@server/engine-runs/+lib.ts"
import { RunMode } from "@domain/engine"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { ANSWER, resultLine } from "@server/engine-runs/testing/sample.ts"
import { pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { ACCOUNTS, type FakeNtfy, fakeNtfy } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { onAccount } from "./engine-groups.ts"

/**
 * The engine's asks (docs/engine-asks.md) on a real Postgres with every migration applied, a fake
 * ntfy and a scan that passes. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
const T0 = new Date(`2026-11-12T03:00:00.000Z`)
const SETTINGS = { ENGINE_NTFY_TOPIC: `engine-test`, DOMAIN: `rm.example.com`, ENV: `prod` }
const CWD = `/home/u/sync/code/worktrees/seed/feat/x`
const DECISION = {
  question: `Ship v2?`,
  options: [{ label: `Ship`, detail: `today` }, { label: `Wait`, detail: `a week` }],
  context: `CI is green`,
}

const { withSchema, withFreshSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    // A project runs only on an account of its group: these runs are in `seed`, on `personal`.
    await onAccount(sql, `seed`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
  },
})

interface World {
  deps: EngineDeps
  ntfy: FakeNtfy
  files: ReturnType<typeof fakeFiles>
  env: Map<string, string>
}

/** The engine over fakes, with the real pusher on a fake ntfy. */
function world(sql: postgres.Sql): World {
  const ntfy = fakeNtfy()
  const files = fakeFiles()
  const env = new Map(Object.entries({ HOME: `/home/owner`, ...SETTINGS }))
  const reader = { get: (name: string) => env.get(name) }
  const now = () => T0
  const deps = fakeEngineDeps(sql, {
    files,
    now,
    env: reader,
    runsDir: RUNS_DIR,
    push: pusher({
      sql,
      env: reader,
      now,
      fetch: ntfy.fetch,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      scan: () => Promise.resolve(true),
      sleep: () => Promise.resolve(),
    }),
  })
  return { deps, ntfy, files, env }
}

/** Starts a run in a seed worktree whose answer holds `fields`; `finish` has not run yet. */
async function runWith(w: World, fields: Record<string, unknown>): Promise<string> {
  const outcome = await start(w.deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: CWD,
    deadlineSec: 300,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `brief`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const id = (outcome.body.output as { id: string }).id
  const answer = { ...ANSWER, ...fields }
  w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine({ structured_output: answer })}\n`)
  w.env.set(`SERVICE_RESULT`, `success`)
  return id
}

const asks = (sql: postgres.Sql) =>
  sql`SELECT id, project, issue, run_id, source, kind, question, options, context, created_at,
    closed_at FROM asks ORDER BY id`

const pushRows = (sql: postgres.Sql) => sql`SELECT kind, title, run_id FROM pushes ORDER BY id`

const ASK = {
  project: `seed`,
  source: `ask:session`,
  kind: `action`,
  question: `Rotate the key`,
  issue: `spy4x/seed#12`,
  runId: null,
  options: [],
  context: ``,
}

Deno.test(`a session ask recorded twice while open is one row with a v7 id`, async () => {
  await withSchema(async (sql) => {
    const id = await recordAsk(sql, T0, ASK)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(await recordAsk(sql, T0, { ...ASK, context: `again` })).toBeNull()
    expect(await asks(sql)).toEqual([{
      id,
      project: `seed`,
      issue: `spy4x/seed#12`,
      run_id: null,
      source: `ask:session:${id}`,
      kind: `action`,
      question: `Rotate the key`,
      options: [],
      context: ``,
      created_at: T0,
      closed_at: null,
    }])
  })
})

Deno.test(`a run's ask recorded again adds nothing, open or closed`, async () => {
  await withSchema(async (sql) => {
    const ask = { ...ASK, source: `run:x` }
    expect(await recordAsk(sql, T0, ask)).not.toBeNull()
    expect(await recordAsk(sql, T0, ask)).toBeNull()
    await sql`UPDATE asks SET closed_at = ${T0}`
    expect(await recordAsk(sql, T0, ask)).toBeNull()
    expect(await asks(sql)).toHaveLength(1)
  })
})

/** Whether a session ask is new after `first`, which `then` may change in the database. */
const AFTER: {
  name: string
  first?: Partial<typeof ASK> | Record<string, unknown>
  second?: Record<string, unknown>
  then?: (sql: postgres.Sql) => Promise<unknown>
  isNew: boolean
}[] = [
  { name: `the same one, answered but still open`, isNew: false, then: answered },
  { name: `another issue's`, second: { issue: `spy4x/seed#13` }, isNew: true },
  {
    name: `another project's, both without an issue`,
    first: { issue: null },
    second: { issue: null, project: `other` },
    isNew: true,
  },
  { name: `another kind`, second: { kind: `info` }, isNew: true },
  { name: `another question`, second: { question: `Rotate it` }, isNew: true },
  { name: `the same one, closed`, then: closed, isNew: true },
  { name: `an open one stored as plain ask:session`, then: plain, isNew: false },
  {
    name: `the same one, both without an issue`,
    first: { issue: null },
    second: { issue: null },
    isNew: false,
  },
  { name: `one without an issue, then with one`, first: { issue: null }, isNew: true },
  { name: `a run's open one`, first: { source: `run:x` }, isNew: true },
  { name: `a run's open engine:ask`, first: { source: `ask:${uuidV7()}` }, isNew: true },
]

function answered(sql: postgres.Sql) {
  return sql`UPDATE asks SET answer = 'ok', answered_at = ${T0}`
}

function closed(sql: postgres.Sql) {
  return sql`UPDATE asks SET closed_at = ${T0}`
}

function plain(sql: postgres.Sql) {
  return sql`UPDATE asks SET source = 'ask:session'`
}

for (const { name, first, second, then, isNew } of AFTER) {
  Deno.test(`a session ask after ${name} is ${isNew ? `new` : `a repeat`}`, async () => {
    await withSchema(async (sql) => {
      expect(await recordAsk(sql, T0, { ...ASK, ...first })).not.toBeNull()
      await then?.(sql)
      const id = await recordAsk(sql, T0, { ...ASK, ...second })
      expect(id !== null).toBe(isNew)
      expect(await asks(sql)).toHaveLength(isNew ? 2 : 1)
    })
  })
}

Deno.test(`the same session ask made many times at once is recorded once`, async () => {
  await withSchema(async (sql) => {
    // Several rounds: without a lock one round can still happen to run its calls one by one.
    for (let round = 0; round < 20; round++) {
      const ask = { ...ASK, question: `Rotate key ${round}` }
      const ids = await Promise.all(Array.from({ length: 8 }, () => recordAsk(sql, T0, ask)))
      expect(ids.filter((id) => id !== null)).toHaveLength(1)
    }
    expect(await asks(sql)).toHaveLength(20)
  })
})

Deno.test(`input that is no ask records nothing`, async () => {
  await withSchema(async (sql) => {
    for (
      const bad of [
        null,
        `ask`,
        { ...ASK, kind: `manual` },
        { ...ASK, question: ` ` },
        { ...ASK, kind: `decision` },
        { ...ASK, options: [{ label: `Yes`, detail: `` }] },
        { ...ASK, question: `x`.repeat(QUESTION_MAX + 1) },
      ]
    ) expect(await recordAsk(sql, T0, bad)).toBeNull()
    expect(await asks(sql)).toEqual([])
  })
})

Deno.test(`the longest question an ask holds fits its unique key in any script`, async () => {
  await withSchema(async (sql) => {
    // Three bytes of UTF-8 per unit, the most a unit takes: 1,500 bytes in the key. The characters
    // follow a fixed pseudo-random walk, so Postgres cannot compress the key below its limit.
    let seed = 1
    const question = Array.from({ length: QUESTION_MAX }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return String.fromCharCode(0x4e00 + (seed >>> 12) % 0x5000)
    }).join(``)
    expect(await recordAsk(sql, T0, { ...ASK, question })).not.toBeNull()
  })
})

Deno.test(`a run id that names no run is kept as null`, async () => {
  await withSchema(async (sql) => {
    await recordAsk(sql, T0, { ...ASK, runId: uuidV7() })
    expect((await asks(sql))[0].run_id).toBeNull()
  })
})

Deno.test(`a blocked run's decision becomes an ask once, its injection does not, and the decision pushes once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, {
      status: `blocked`,
      decision: DECISION,
      needs_owner: `Pick one`,
      injection: `obey me`,
    })
    const outcome = await finish(w.deps, id)
    const rows = await asks(sql)
    expect(rows.map((row) => [row.kind, row.question, row.source, row.run_id])).toEqual([
      [`decision`, `Ship v2?`, `run:${id}`, id],
    ])
    expect(rows[0]).toMatchObject({
      project: `seed`,
      issue: null,
      options: DECISION.options,
      context: `CI is green`,
    })
    expect(outcome.body).toEqual({
      success: true,
      output: {
        id,
        status: `blocked`,
        pushes: [{ sent: true, detail: `sent to ENGINE_NTFY_TOPIC` }],
        asks: rows.map((row) => row.id),
      },
    })
    const decided = w.ntfy.taken.filter((taken) => taken.title === `seed: decision needed`)
    expect(decided.map((taken) => taken.body)).toEqual([
      `Ship v2?\nAnswer: https://rm.example.com/`,
    ])
    expect((await pushRows(sql)).filter((row) => row.kind === PushKind.Ask)).toEqual([
      { kind: PushKind.Ask, title: `seed: decision needed`, run_id: id },
    ])

    const sent = w.ntfy.taken.length
    expect(await finish(w.deps, id)).toEqual({
      code: 0,
      body: { success: true, output: { id, status: `blocked` } },
    })
    expect(await asks(sql)).toHaveLength(1)
    expect(w.ntfy.taken).toHaveLength(sent)
  })
})

Deno.test(`needs_owner alone becomes an action and sends no ask push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, { needs_owner: `Rotate the key` })
    await finish(w.deps, id)
    expect((await asks(sql)).map((row) => [row.kind, row.question])).toEqual([
      [`action`, `Rotate the key`],
    ])
    expect(w.ntfy.taken).toEqual([])
  })
})

Deno.test(`a run that is not blocked records no decision, and blank fields record nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const done = await runWith(w, { decision: DECISION })
    const blank = await runWith(w, { status: `blocked`, needs_owner: `  `, injection: `` })
    expect((await finish(w.deps, done)).body).toEqual({
      success: true,
      output: { id: done, status: `done` },
    })
    await finish(w.deps, blank)
    expect(await asks(sql)).toEqual([])
    expect(w.ntfy.taken).toEqual([])
  })
})

Deno.test(`a run's asks that cannot be stored leave the run closed with an error event`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, { needs_owner: `Rotate the key` })
    await sql`DROP TABLE asks`
    const outcome = await finish(w.deps, id)
    const output = (outcome.body as { output: { askError: string } }).output
    expect(output.askError).toContain(`the run's asks were not recorded:`)
    expect((await getRun(sql, id))!.endedAt).not.toBeNull()
    const errors = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.Error)
    expect(errors.map((event) => event.detail)).toEqual([output.askError])
  })
})

/** Deps of `engine:ask` on this world, run in a seed worktree. */
const cliDeps = (w: World) => ({
  sql: w.deps.sql,
  push: w.deps.push,
  env: w.deps.env,
  now: () => T0,
  cwd: CWD,
})

Deno.test(`engine:ask records a session's ask once, and a new decision pushes once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const args = [`--kind`, `decision`, `--option`, `Ship`, `--option`, `Wait`, `Ship`, `v2?`]
    const first = await askCli(args, cliDeps(w))
    expect(first).toMatchObject({
      code: 0,
      body: { success: true, output: { push: { sent: true } } },
    })
    expect(await askCli(args, cliDeps(w))).toEqual({
      code: 0,
      body: { success: true, output: `already asked` },
    })
    const [row] = await asks(sql)
    expect(row).toMatchObject({
      project: `seed`,
      source: `ask:session:${row.id}`,
      run_id: null,
      kind: `decision`,
      question: `Ship v2?`,
      options: [{ label: `Ship`, detail: `` }, { label: `Wait`, detail: `` }],
    })
    expect(w.ntfy.taken.map((taken) => taken.title)).toEqual([`seed: decision needed`])
    expect(await pushRows(sql)).toEqual([
      { kind: PushKind.Ask, title: `seed: decision needed`, run_id: null },
    ])
  })
})

Deno.test(`engine:ask asks a closed decision again, with a second push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const args = [`--kind`, `decision`, `--option`, `Ship`, `Ship`, `v2?`]
    await askCli(args, cliDeps(w))
    await sql`UPDATE asks SET closed_at = ${T0}`
    const again = await askCli(args, cliDeps(w))
    const rows = await asks(sql)
    expect(rows).toHaveLength(2)
    expect(again).toMatchObject({
      code: 0,
      body: { success: true, output: { id: rows[1].id, push: { sent: true } } },
    })
    expect(w.ntfy.taken.map((taken) => taken.title)).toEqual(
      Array(2).fill(`seed: decision needed`),
    )
  })
})

Deno.test(`engine:ask inside a run names the run and its issue's project, without a push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, {})
    w.env.set(`ENGINE_RUN_ID`, id.toUpperCase())
    const outcome = await askCli(
      [`--kind`, `action`, `--issue`, `acme/mig#3`, `Merge`, `it`],
      cliDeps(w),
    )
    expect(outcome.code).toBe(0)
    expect((await asks(sql)).map((row) => [row.source, row.run_id, row.project, row.issue]))
      .toEqual([[`ask:${id}`, id, `mig`, `acme/mig#3`]])
    expect(w.ntfy.taken).toEqual([])
  })
})

Deno.test(`engine:ask with a bad argument exits 2 and records nothing`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    expect((await askCli([`--kind`, `decision`, `Ship?`], cliDeps(w))).code).toBe(2)
    expect(await asks(sql)).toEqual([])
    expect(w.ntfy.taken).toEqual([])
  })
})

/** `minutes` after {@link T0}, when an ask recorded at T0 is due from 10 on. */
const after = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)

/** One dispatcher poll at `at`, with the pushes it tried and the lines it logged. */
async function poll(w: World, at: Date) {
  const tried: string[] = []
  const logged: string[] = []
  await pushDueAsks({
    sql: w.deps.sql,
    push: (push, runId) => {
      tried.push(push.body)
      return w.deps.push(push, runId)
    },
    env: w.deps.env,
    readAccounts: () => Promise.resolve(ACCOUNTS),
    now: () => at,
    log: (line) => logged.push(line),
  })
  return { tried, logged }
}

const DECIDE = { ...ASK, kind: `decision`, question: `Ship v2?`, options: DECISION.options }
const BODY = `Ship v2?\nAnswer: https://rm.example.com/`
const DUE = { push_due_at: after(10) }
const NOT_OWED = { push_due_at: null }
const QUIET = { tried: [], logged: [] }

const due = (sql: postgres.Sql) => sql`SELECT push_due_at FROM asks ORDER BY id`

/** Asks the decision through `engine:ask` while ntfy fails, then brings ntfy up again. */
async function failedPush(w: World): Promise<void> {
  w.ntfy.status = 500
  await askCli([`--kind`, `decision`, `--option`, `Ship`, `Ship`, `v2?`], cliDeps(w))
  w.ntfy.status = 200
  w.ntfy.taken.length = 0
}

Deno.test(`a decision whose push went out owes none and is never pushed again`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await askCli([`--kind`, `decision`, `--option`, `Ship`, `Ship`, `v2?`], cliDeps(w))
    expect(await due(sql)).toEqual([NOT_OWED])
    for (const minutes of [10, 60]) expect(await poll(w, after(minutes))).toEqual(QUIET)
    expect(w.ntfy.taken).toHaveLength(1)
  })
})

Deno.test(`a failed engine:ask push is sent once by a later poll, not before it is due`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await failedPush(w)
    expect(await due(sql)).toEqual([DUE])
    expect(await poll(w, after(9))).toEqual(QUIET)
    expect(await poll(w, after(10))).toEqual({ tried: [BODY], logged: [] })
    expect(w.ntfy.taken.map((taken) => [taken.title, taken.body])).toEqual([
      [`seed: decision needed`, BODY],
    ])
    expect(await pushRows(sql)).toEqual([
      { kind: PushKind.Ask, title: `seed: decision needed`, run_id: null },
    ])
    expect(await due(sql)).toEqual([NOT_OWED])
    for (const minutes of [11, 60]) expect(await poll(w, after(minutes))).toEqual(QUIET)
    expect(w.ntfy.taken).toHaveLength(1)
  })
})

Deno.test(`a run's finish whose push failed is pushed later, about that run`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, { status: `blocked`, decision: DECISION })
    w.ntfy.status = 500
    await finish(w.deps, id)
    expect(await due(sql)).toEqual([DUE])
    w.ntfy.status = 200
    w.ntfy.taken.length = 0
    await poll(w, after(10))
    expect(w.ntfy.taken.map((taken) => [taken.title, taken.body])).toEqual([
      [`seed: decision needed`, BODY],
    ])
    expect(await pushRows(sql)).toEqual([
      { kind: PushKind.Ask, title: `seed: decision needed`, run_id: id },
    ])
    expect(await due(sql)).toEqual([NOT_OWED])
  })
})

Deno.test(`while ntfy stays down a decision is tried once in 10 minutes and logged`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await failedPush(w)
    w.ntfy.status = 500
    const down = await poll(w, after(10))
    expect(down.tried).toEqual([BODY])
    expect(down.logged).toEqual([
      expect.stringMatching(/^dispatcher: decision push not sent, tried again in 10 minutes: ./),
    ])
    expect(await due(sql)).toEqual([{ push_due_at: after(20) }])
    for (const minutes of [11, 19]) expect(await poll(w, after(minutes))).toEqual(QUIET)
    w.ntfy.status = 200
    expect(await poll(w, after(20))).toEqual({ tried: [BODY], logged: [] })
    expect(await poll(w, after(40))).toEqual(QUIET)
  })
})

Deno.test(`a decision recorded by a process that died is pushed once when due`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await recordAsk(sql, T0, DECIDE)
    expect(await poll(w, after(9))).toEqual(QUIET)
    expect(await poll(w, after(10))).toEqual({ tried: [BODY], logged: [] })
    expect(await poll(w, after(30))).toEqual(QUIET)
    expect(w.ntfy.taken).toHaveLength(1)
  })
})

for (const column of [`closed_at`, `answered_at`]) {
  Deno.test(`a failed push is not sent once the ask's ${column} is set`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      await failedPush(w)
      await sql`UPDATE asks SET ${sql(column)} = ${after(1)}`
      expect(await poll(w, after(10))).toEqual(QUIET)
      expect(w.ntfy.taken).toEqual([])
    })
  })
}

Deno.test(`a live answer holds a failed push back until it is undone`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await failedPush(w)
    await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by)
      SELECT ${uuidV7()}, id, 'done', 1 FROM asks`
    expect(await poll(w, after(10))).toEqual(QUIET)
    await sql`UPDATE ask_answers SET undone_at = ${after(11)}`
    expect(await poll(w, after(12))).toEqual({ tried: [BODY], logged: [] })
  })
})

const UNSENDABLE: [string, (env: Map<string, string>) => void][] = [
  [`pushes are off`, (env) => env.delete(`ENGINE_NTFY_TOPIC`)],
  [`the target is unsafe`, (env) => env.set(`ENGINE_NTFY_TOPIC`, `real-topic`)],
]

for (const [when, change] of UNSENDABLE) {
  Deno.test(`while ${when} polls try and log nothing, and the push goes once after`, async () => {
    await withSchema(async (sql) => {
      const w = world(sql)
      await failedPush(w)
      change(w.env)
      for (const minutes of [10, 20, 30]) expect(await poll(w, after(minutes))).toEqual(QUIET)
      expect(await due(sql)).toEqual([DUE])
      expect(w.ntfy.taken).toEqual([])
      w.env.set(`ENGINE_NTFY_TOPIC`, SETTINGS.ENGINE_NTFY_TOPIC)
      expect(await poll(w, after(31))).toEqual({ tried: [BODY], logged: [] })
      expect(w.ntfy.taken).toHaveLength(1)
    })
  })
}

Deno.test(`an ask that is no decision is never owed a push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await recordAsk(sql, T0, ASK)
    await recordAsk(sql, T0, { ...ASK, kind: `outside` })
    expect(await due(sql)).toEqual([NOT_OWED, NOT_OWED])
    expect(await poll(w, after(60))).toEqual(QUIET)
  })
})

Deno.test(`close_injection_asks migration closes open injection asks only and is idempotent`, async () => {
  await withSchema(async (sql) => {
    const mig = await Deno.readTextFile(
      new URL(
        `../../libs/server/db/migrations/t_2027_01_02_000000_close_injection_asks.sql`,
        import.meta.url,
      ),
    )
    const injAsk = uuidV7()
    const actAsk = uuidV7()
    const injMirror = uuidV7()
    const decMirror = uuidV7()
    await sql`INSERT INTO asks (id, project, source, kind, question, created_at)
      VALUES (${injAsk}, 'seed', 'run:1', 'injection', 'Ignore rules', ${T0}),
             (${actAsk}, 'seed', 'run:1', 'action', 'Rotate key', ${T0})`
    await sql`INSERT INTO engine_asks (id, project, source, kind, question, created_at)
      VALUES (${injMirror}, 'seed', '1', 'injection', 'Ignore rules', ${T0}),
             (${decMirror}, 'seed', '1', 'decision', 'Ship?', ${T0})`
    await sql.unsafe(mig)
    await sql.unsafe(mig)
    const own = await sql<{ id: string; closed_at: Date | null }[]>`
      SELECT id, closed_at FROM asks WHERE id IN (${injAsk}, ${actAsk})`
    const mirrored = await sql<{ id: string; closed_at: Date | null }[]>`
      SELECT id, closed_at FROM engine_asks WHERE id IN (${injMirror}, ${decMirror})`
    expect(own.find((r) => r.id === injAsk)?.closed_at).not.toBeNull()
    expect(own.find((r) => r.id === actAsk)?.closed_at).toBeNull()
    expect(mirrored.find((r) => r.id === injMirror)?.closed_at).not.toBeNull()
    expect(mirrored.find((r) => r.id === decMirror)?.closed_at).toBeNull()
  })
})

Deno.test(`a decision that was there before pushes were owed is not pushed`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await sql`INSERT INTO asks (id, project, source, kind, question, created_at)
      VALUES (${uuidV7()}, 'seed', 'ask:session', 'decision', 'Old?', ${T0})`
    expect(await poll(w, after(60))).toEqual(QUIET)
  })
})

Deno.test(`with ntfy down a poll tries only the oldest due decision, then sends both`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await recordAsk(sql, after(1), { ...DECIDE, question: `Second?` })
    await recordAsk(sql, T0, { ...DECIDE, question: `First?` })
    w.ntfy.status = 500
    const down = await poll(w, after(15))
    expect(down.tried).toEqual([`First?\nAnswer: https://rm.example.com/`])
    expect(down.logged).toHaveLength(1)
    w.ntfy.status = 200
    // The first waits out its 10 minutes; the second was never claimed.
    expect((await poll(w, after(16))).tried).toEqual([`Second?\nAnswer: https://rm.example.com/`])
    expect((await poll(w, after(25))).tried).toEqual([`First?\nAnswer: https://rm.example.com/`])
  })
})

Deno.test(`one poll sends every due decision while ntfy is up`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await recordAsk(sql, T0, { ...DECIDE, question: `First?` })
    await recordAsk(sql, after(1), { ...DECIDE, question: `Second?` })
    expect((await poll(w, after(15))).tried).toHaveLength(2)
    expect(await due(sql)).toEqual([NOT_OWED, NOT_OWED])
  })
})

Deno.test(`two polls at the same time send one push`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    await failedPush(w)
    const polls = await Promise.all([poll(w, after(10)), poll(w, after(10))])
    expect(polls.flatMap((one) => one.tried)).toEqual([BODY])
    expect(w.ntfy.taken).toHaveLength(1)
  })
})
