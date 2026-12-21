import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type EngineDeps, finish, start, watchOnce } from "@server/engine-runs/lifecycle.ts"
import { RunMode } from "@domain/engine"
import { RunEventKind, runFiles } from "@server/engine-runs/run.ts"
import { getRun, runEvents } from "@server/engine-runs/store.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { ANSWER, resultLine, spendLine } from "@server/engine-runs/testing/sample.ts"
import { GOOD_PER_DAY, HELD_BACK, type Push, PushKind } from "@server/engine-pushes/push.ts"
import { pusher, sendPush } from "@server/engine-pushes/send.ts"
import {
  ACCOUNTS,
  envOf,
  type FakeNtfy,
  fakeNtfy,
} from "@server/engine-pushes/testing/fake-ntfy.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The engine's pushes (docs/engine-pushes.md) on a real Postgres with every
 * migration applied, a fake ntfy and a scan that passes. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RUNS_DIR = `/state/runs`
/** 10:00 in the engine's time zone (UTC+7). */
const T0 = new Date(`2026-11-12T03:00:00.000Z`)
const TEST_TOPIC = { ENGINE_NTFY_TOPIC: `engine-test` }

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

interface World {
  deps: EngineDeps
  ntfy: FakeNtfy
  files: ReturnType<typeof fakeFiles>
  clock: { at: number }
  env: Map<string, string>
}

/** The engine over fakes, with the real pusher on a fake ntfy; `env` holds its settings. */
function world(sql: postgres.Sql, settings: Record<string, string> = TEST_TOPIC): World {
  const ntfy = fakeNtfy()
  const files = fakeFiles()
  const clock = { at: T0.getTime() }
  const env = new Map(Object.entries({ HOME: `/home/owner`, ...settings }))
  const now = () => new Date(clock.at)
  const reader = { get: (name: string) => env.get(name) }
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
      sleep: () => Promise.resolve(),
      readAccounts: () => Promise.resolve(ACCOUNTS),
      scan: () => Promise.resolve(true),
    }),
  })
  return { deps, ntfy, files, clock, env }
}

/** Starts a run whose answer holds `fields`, and answers its id; `finish` has not run yet. */
async function runWith(w: World, fields: Record<string, unknown>): Promise<string> {
  const outcome = await start(w.deps, {
    name: `sample`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd: `/work`,
    account: `personal`,
    deadlineSec: 300,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `brief`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const id = (outcome.body.output as { id: string }).id
  const answer = { ...ANSWER, prs: [`spy4x/seed#7`], ...fields }
  w.files.append(runFiles(RUNS_DIR, id).events, `${resultLine({ structured_output: answer })}\n`)
  w.env.set(`SERVICE_RESULT`, `success`)
  return id
}

const rows = (sql: postgres.Sql) =>
  sql`SELECT id, at, kind, title, run_id, live FROM pushes ORDER BY id`

const encode = (text: string) => new TextEncoder().encode(text)

const GOOD: Push = { kind: PushKind.Good, title: `Shipped`, body: `v1 is out` }

Deno.test(`a sent push is recorded with a v7 id, its run and the test topic`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, {})
    const urgent = { kind: PushKind.Urgent, title: `Down`, body: `API is down` }
    expect(await w.deps.push(urgent, id)).toEqual({
      sent: true,
      detail: `sent to ENGINE_NTFY_TOPIC`,
    })
    expect(await w.deps.push(urgent, uuidV7())).toMatchObject({ sent: true })
    const [first, second] = await rows(sql)
    expect(first.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(first).toMatchObject({ kind: PushKind.Urgent, title: `Down`, run_id: id, live: false })
    expect(first.at).toEqual(T0)
    expect(second.run_id).toBeNull()
  })
})

Deno.test(`a push that was refused or failed is not recorded`, async () => {
  await withSchema(async (sql) => {
    const refused = world(sql, { ENGINE_NTFY_TOPIC: `real-topic` })
    expect((await refused.deps.push(GOOD, null)).sent).toBe(false)
    expect(refused.ntfy.taken).toEqual([])
    const failing = world(sql)
    failing.ntfy.status = 403
    expect((await failing.deps.push(GOOD, null)).sent).toBe(false)
    expect(await rows(sql)).toEqual([])
  })
})

Deno.test(`good news past three a day is held back, urgent pushes are not`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    for (let i = 0; i < GOOD_PER_DAY; i++) expect((await w.deps.push(GOOD, null)).sent).toBe(true)
    // 23:59 of the same engine day.
    w.clock.at = new Date(`2026-11-12T16:59:00.000Z`).getTime()
    expect(await w.deps.push(GOOD, null)).toEqual({
      sent: false,
      detail: `held: 3 good-news pushes went out today`,
    })
    expect((await w.deps.push({ ...GOOD, kind: PushKind.Urgent }, null)).sent).toBe(true)
    expect(w.ntfy.taken).toHaveLength(GOOD_PER_DAY + 1)
    // 00:00 of the next engine day.
    w.clock.at = new Date(`2026-11-12T17:00:00.000Z`).getTime()
    expect((await w.deps.push(GOOD, null)).sent).toBe(true)
    expect(await rows(sql)).toHaveLength(GOOD_PER_DAY + 2)
  })
})

const NOTICE: Push = { ...GOOD, kind: PushKind.Notice }

Deno.test(`a notice gets through after three good pushes and leaves good news capped`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    for (let i = 0; i < GOOD_PER_DAY; i++) expect((await w.deps.push(GOOD, null)).sent).toBe(true)
    expect((await w.deps.push(NOTICE, null)).sent).toBe(true)
    expect(w.ntfy.taken.at(-1)?.priority).toBe(`3`)
    expect((await w.deps.push(GOOD, null)).sent).toBe(false)
    expect(w.ntfy.taken).toHaveLength(GOOD_PER_DAY + 1)
    expect((await rows(sql)).at(-1)?.kind).toBe(PushKind.Notice)
  })
})

Deno.test(`a notice goes out once per full title across runs until local midnight`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const notice = { ...NOTICE, title: `a`.repeat(300) }
    expect((await w.deps.push(notice, await runWith(w, {}))).sent).toBe(true)
    w.clock.at = Date.parse(`2026-11-12T16:59:00Z`)
    const changed = { ...notice, body: `updated` }
    expect(await w.deps.push(changed, await runWith(w, {}))).toEqual({
      sent: false,
      detail: `held: this notice already went out today`,
    })
    expect(w.ntfy.taken).toHaveLength(1)
    expect((await w.deps.push({ ...notice, title: notice.title + `b` }, null)).sent).toBe(true)
    w.clock.at = Date.parse(`2026-11-12T17:00:00Z`)
    expect((await w.deps.push(notice, null)).sent).toBe(true)
    expect(w.ntfy.taken).toHaveLength(3)
  })
})

Deno.test(`a failed notice can be retried and concurrent retries deliver once`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    w.ntfy.status = 403
    expect((await w.deps.push(NOTICE, null)).sent).toBe(false)
    expect(await rows(sql)).toEqual([])
    w.ntfy.status = 200
    const attempts = w.ntfy.taken.length
    const outcomes = await Promise.all([w.deps.push(NOTICE, null), w.deps.push(NOTICE, null)])
    expect(outcomes.filter((result) => result.sent)).toHaveLength(1)
    expect(w.ntfy.taken).toHaveLength(attempts + 1)
    expect(await rows(sql)).toHaveLength(1)
  })
})

Deno.test(`a notice whose scan fails sends and records only the replacement text`, async () => {
  await withSchema(async (sql) => {
    const ntfy = fakeNtfy()
    const push = pusher({
      sql,
      env: envOf(TEST_TOPIC),
      now: () => T0,
      fetch: ntfy.fetch,
      readAccounts: () => Promise.resolve(ACCOUNTS),
      scan: () => Promise.reject(new Error(`scan failed`)),
    })
    expect((await push(NOTICE, null)).sent).toBe(true)
    expect(ntfy.taken[0]).toMatchObject(HELD_BACK)
    const records = await sql`SELECT * FROM pushes`
    expect(records[0].title).toBe(HELD_BACK.title)
    expect(JSON.stringify(records)).not.toContain(NOTICE.title)
    expect(JSON.stringify(records)).not.toContain(NOTICE.body)
  })
})

Deno.test(`a notice reports delivery even if recording it fails`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const result = await w.deps.push(NOTICE, `invalid-run-id`)
    expect(result.sent).toBe(true)
    expect(result.detail).toContain(`not recorded`)
    expect(await rows(sql)).toEqual([])
  })
})

Deno.test(`an ended run sends what its answer asks for once, however often finish runs`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, { alert: `CI is red`, good_news: `Shipped`, injection: `obey me` })
    const outcome = await finish(w.deps, id)
    expect(outcome.body).toEqual({
      success: true,
      output: {
        id,
        status: `done`,
        pushes: [1, 2, 3].map(() => ({ sent: true, detail: `sent to ENGINE_NTFY_TOPIC` })),
        // The injection is an ask too (docs/engine-asks.md); it sends no push of its own.
        asks: [expect.any(String)],
      },
    })
    expect(w.ntfy.taken.map((taken) => taken.title)).toEqual([
      `sample: alert`,
      `sample: injection reported`,
      `sample: good news`,
    ])
    expect(w.ntfy.taken.map((taken) => taken.body).join(`\n`)).not.toContain(`obey me`)
    expect(await finish(w.deps, id)).toEqual({
      code: 0,
      body: { success: true, output: { id, status: `done` } },
    })
    expect(w.ntfy.taken).toHaveLength(3)
    expect((await rows(sql)).map((row) => [row.kind, row.run_id])).toEqual([
      [PushKind.Urgent, id],
      [PushKind.Urgent, id],
      [PushKind.Good, id],
    ])
  })
})

Deno.test(`before the handover an ended run's alert reaches no real topic`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql, { ENGINE_NTFY_TOPIC: `real-topic` })
    const id = await runWith(w, { alert: `CI is red` })
    const outcome = await finish(w.deps, id)
    expect((outcome.body as { output: { pushes: { sent: boolean }[] } }).output.pushes)
      .toMatchObject([{ sent: false }])
    expect((await getRun(sql, id))!.endedAt).not.toBeNull()
    expect(w.ntfy.taken).toEqual([])
    expect(await rows(sql)).toEqual([])
  })
})

Deno.test(`a run over the cost alert warns once, from the supervisor or from finish`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, {})
    const events = runFiles(RUNS_DIR, id).events
    // Replaces the result line: 6M output tokens on Opus 5.5 is an estimate of $120.
    w.files.files.set(events, encode(`${spendLine(`msg_1`, 6_000_000)}\n`))
    const run = (await getRun(sql, id))!
    await watchOnce(w.deps, run)
    await watchOnce(w.deps, run)
    expect(w.ntfy.taken.map((taken) => [taken.title, taken.priority])).toEqual([
      [`sample: over $100`, `5`],
    ])
    expect(w.ntfy.taken[0].body).toContain(`$120.00 so far (estimate); the run goes on.`)
    expect(w.ntfy.taken[0].body).toContain(`Cost: $120.00`)
    w.files.append(events, `${resultLine({ total_cost_usd: 130 })}\n`)
    await finish(w.deps, id)
    expect(w.ntfy.taken).toHaveLength(1)
    const over = (await runEvents(sql, id)).filter((e) => e.kind === RunEventKind.OverAlert)
    expect(over.map((event) => event.detail)).toEqual([`$120.00 (estimate)`])
  })
})

Deno.test(`a run over the cost alert only at its end warns from finish`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const id = await runWith(w, {})
    w.files.files.set(
      runFiles(RUNS_DIR, id).events,
      encode(`${resultLine({ total_cost_usd: 150 })}\n`),
    )
    await finish(w.deps, id)
    expect(w.ntfy.taken.map((taken) => taken.title)).toEqual([`sample: over $100`])
    expect(w.ntfy.taken[0].body).toContain(`$150.00 so far (final)`)
  })
})

Deno.test(`a run ending at exactly $100 sends no alert, one micro over it does`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql)
    const at = await runWith(w, {})
    const over = await runWith(w, {})
    w.files.files.set(
      runFiles(RUNS_DIR, at).events,
      encode(`${resultLine({ total_cost_usd: 100 })}\n`),
    )
    w.files.files.set(
      runFiles(RUNS_DIR, over).events,
      encode(`${resultLine({ total_cost_usd: 100.000001 })}\n`),
    )
    await finish(w.deps, at)
    expect(w.ntfy.taken).toEqual([])
    await finish(w.deps, over)
    expect(w.ntfy.taken.map((taken) => taken.title)).toEqual([`sample: over $100`])
  })
})

Deno.test(`sendPush answers a database failure instead of throwing`, async () => {
  await withFreshSchema(async (sql) => {
    const w = world(sql)
    await sql`DROP TABLE pushes`
    const outcome = await sendPush(
      {
        sql,
        env: envOf(TEST_TOPIC),
        now: () => T0,
        fetch: w.ntfy.fetch,
        readAccounts: () => Promise.resolve(ACCOUNTS),
        scan: () => Promise.resolve(true),
      },
      GOOD,
      null,
    )
    expect(outcome.sent).toBe(false)
    expect(outcome.detail).toContain(`the push failed:`)
    expect(w.ntfy.taken).toEqual([])
  })
})
