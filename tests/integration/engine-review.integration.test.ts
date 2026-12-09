import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DEFAULT_ACCOUNT, RunMode } from "@domain/engine"
import {
  main as reviewCli,
  REVIEW_BUDGET_MICROS,
  reviewAllow,
  reviewReads,
  SIGNALS_BRIEF,
} from "@server/engine-review/review.ts"
import { DIRECTION_NAME, directionReads } from "@server/engine-review/direction.ts"
import { readProjectReview, readProjectReviews } from "@server/engine-review/settings.ts"
import { start } from "@server/engine-runs/lifecycle.ts"
import { runFiles, RunStatus } from "@server/engine-runs/run.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { onAccount } from "./engine-groups.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The daily product review (docs/engine-review.md) on a real Postgres with every migration
 * applied: its setting's table, its reads of `runs` and its start through the real lifecycle over
 * a fake runner. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md);
 * it fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-12-02T00:00:00.000Z`)
const HOUR = 3_600_000
const HOME = `/home/u`
const SEED = `${TEST_INSTALL.codeRoot}/seed`
const RUNS_DIR = `/state/runs`
const BRIEF = `# Improve this product\n`

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_review_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** The real lifecycle over a fake runner and fake files, at `now`. */
const engine = (sql: postgres.Sql, now: Date, files = fakeFiles()) =>
  fakeEngineDeps(sql, {
    files,
    now: () => now,
    env: { get: (name) => name === `SERVICE_RESULT` ? `success` : undefined },
    runsDir: RUNS_DIR,
  })

/**
 * Starts a run named `name` in `cwd` at `at`, by default as a review run starts (read mode, the
 * review's tools), then gives it `status` and `cost` when given.
 */
async function run(
  sql: postgres.Sql,
  { name = `review`, cwd = SEED, at = T0, status, cost, mode = RunMode.Read, allow }: {
    name?: string
    cwd?: string
    at?: Date
    status?: RunStatus
    cost?: number
    mode?: RunMode
    allow?: string[]
  } = {},
): Promise<string> {
  const outcome = await start(engine(sql, at), {
    name,
    mode,
    model: `haiku`,
    effort: `low`,
    cwd,
    deadlineSec: 60,
    budgetMicros: REVIEW_BUDGET_MICROS,
    maxTurns: 5,
    allow: allow ?? reviewAllow(`seed`),
    brief: `x`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const { id } = outcome.body.output as { id: string }
  if (status !== undefined) {
    await sql`UPDATE runs SET status = ${status}, ended_at = started_at,
      cost_micros = ${cost ?? 0} WHERE id = ${id}`
  }
  return id
}

/** The review command on `sql` at `now`, wired as `engine:review` wires it, the signals faked. */
function review(
  sql: postgres.Sql,
  now: Date,
  files = fakeFiles(),
  signals = () => Promise.resolve({ code: 0, text: `written` }),
) {
  return reviewCli([], {
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ...reviewReads(sql, () => now),
    reviews: () => readProjectReviews(sql),
    readText: (path) => Promise.resolve(path === `${SEED}/${SIGNALS_BRIEF}` ? BRIEF : null),
    exists: () => Promise.resolve(true),
    signals,
    start: (input) => start(engine(sql, now, files), input),
    ask: () => Promise.reject(new Error(`the job asked claude`)),
    now: () => now,
    home: HOME,
  })
}

Deno.test(`the review switch's table keeps one row per project whose review is on`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO project_reviews (project, updated_by)
      VALUES (${`seed`}, 1), (${`ledger`}, 1)`
    expect(await readProjectReviews(sql)).toEqual([`ledger`, `seed`])
    expect(await readProjectReview(sql, `seed`)).toBe(true)
    expect(await readProjectReview(sql, `ringmaster`)).toBe(false)
    await expect(
      sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`,
    ).rejects.toThrow(/duplicate/)
  })
})

Deno.test(`the last review counts only review runs in that checkout that did not fail or hit the limit`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await onAccount(sql, `ledger`, DEFAULT_ACCOUNT)
    const { lastReview } = reviewReads(sql, () => T0)
    expect(await lastReview(SEED)).toBeNull()
    await run(sql, { name: `retro`, at: new Date(T0.getTime() - HOUR) })
    await run(sql, { cwd: `${TEST_INSTALL.codeRoot}/ledger`, at: new Date(T0.getTime() - HOUR) })
    await run(sql, { at: new Date(T0.getTime() - 2 * HOUR), status: RunStatus.Failed })
    await run(sql, { at: new Date(T0.getTime() - 3 * HOUR), status: RunStatus.Limited })
    expect(await lastReview(SEED)).toBeNull()
    await run(sql, { at: new Date(T0.getTime() - 5 * HOUR), status: RunStatus.Done })
    expect(await lastReview(SEED)).toEqual(new Date(T0.getTime() - 5 * HOUR))
  })
})

Deno.test(`the day's review cost sums finished reviews' cost and running ones' budget, for 24 hours`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { dayCost } = reviewReads(sql, () => T0)
    expect(await dayCost()).toBe(0)
    await run(sql, { at: new Date(T0.getTime() - HOUR), status: RunStatus.Done, cost: 700_000 })
    await run(sql, { at: new Date(T0.getTime() - 2 * HOUR) })
    await run(sql, { at: new Date(T0.getTime() - 25 * HOUR), status: RunStatus.Done, cost: 9 })
    await run(sql, { name: `retro`, at: T0, status: RunStatus.Done, cost: 5_000_000 })
    expect(await dayCost()).toBe(700_000 + REVIEW_BUDGET_MICROS)
  })
})

Deno.test(`the last direction review counts only direction reviews in that checkout that did not fail or hit the limit`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await onAccount(sql, `ledger`, DEFAULT_ACCOUNT)
    const { lastDirectionReview } = directionReads(sql, () => T0)
    const name = DIRECTION_NAME
    await run(sql, { at: new Date(T0.getTime() - HOUR) })
    await run(sql, { name, cwd: `${TEST_INSTALL.codeRoot}/ledger`, at: T0 })
    await run(sql, { name, at: new Date(T0.getTime() - 24 * HOUR), status: RunStatus.Failed })
    await run(sql, { name, at: new Date(T0.getTime() - 25 * HOUR), status: RunStatus.Limited })
    expect(await lastDirectionReview(SEED)).toBeNull()
    await run(sql, { name, at: new Date(T0.getTime() - 120 * HOUR), status: RunStatus.Done })
    expect(await lastDirectionReview(SEED)).toEqual(new Date(T0.getTime() - 120 * HOUR))
  })
})

Deno.test(`the week's direction cost sums finished direction reviews' cost and running ones' budget, for 7 days`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { weekCost } = directionReads(sql, () => T0)
    const name = DIRECTION_NAME
    expect(await weekCost()).toBe(0)
    await run(sql, {
      name,
      at: new Date(T0.getTime() - 6 * 24 * HOUR),
      status: RunStatus.Done,
      cost: 3_100_000,
    })
    await run(sql, { name, at: new Date(T0.getTime() - HOUR) })
    await run(sql, {
      name,
      at: new Date(T0.getTime() - 8 * 24 * HOUR),
      status: RunStatus.Done,
      cost: 9,
    })
    await run(sql, { at: T0, status: RunStatus.Done, cost: 5_000_000 })
    expect(await weekCost()).toBe(3_100_000 + REVIEW_BUDGET_MICROS)
  })
})

Deno.test(`a run named review that is not a review run (write mode, or no review push) counts neither as the last review nor toward the cap`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    const { lastReview, dayCost } = reviewReads(sql, () => T0)
    const unmarked = [
      { mode: RunMode.Write },
      { allow: reviewAllow(`seed`).filter((rule) => !rule.includes(`agent-run push`)) },
    ]
    const at = new Date(T0.getTime() - HOUR)
    for (const shape of unmarked) {
      await run(sql, { ...shape, at })
      await run(sql, { ...shape, at, status: RunStatus.Done, cost: 9 })
    }
    expect(await lastReview(SEED)).toBeNull()
    expect(await dayCost()).toBe(0)
  })
})

Deno.test(`two reviews of one project run one after the other inside the lock`, async () => {
  await withSchema(async (sql) => {
    const { exclusive } = reviewReads(sql, () => T0)
    const order: string[] = []
    let release = () => {}
    const held = new Promise<void>((resolve) => release = resolve)
    const first = exclusive(`seed`, async () => {
      order.push(`first in`)
      await held
      order.push(`first out`)
    })
    while (order.length === 0) await new Promise((resolve) => setTimeout(resolve, 10))
    const second = exclusive(`seed`, () => Promise.resolve(order.push(`second in`)))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(order).toEqual([`first in`])
    release()
    await Promise.all([first, second])
    expect(order).toEqual([`first in`, `first out`, `second in`])
  })
})

Deno.test(`reviews of different projects do not wait on each other`, async () => {
  await withSchema(async (sql) => {
    const { exclusive } = reviewReads(sql, () => T0)
    let release = () => {}
    const held = new Promise<void>((resolve) => release = resolve)
    let entered = false
    const first = exclusive(`seed`, async () => {
      entered = true
      await held
    })
    while (!entered) await new Promise((resolve) => setTimeout(resolve, 10))
    expect(await exclusive(`ledger`, () => Promise.resolve(`ran`))).toBe(`ran`)
    release()
    await first
  })
})

Deno.test(`two jobs started at the same moment start one review`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    // Each job's signals task waits until both jobs passed their stop check, or one second: without
    // the lock both pass it before either starts, with it the second waits for the first's start.
    let arrived = 0
    const both = async () => {
      arrived++
      const until = Date.now() + 1_000
      while (arrived < 2 && Date.now() < until) await new Promise((ok) => setTimeout(ok, 10))
      return { code: 0, text: `written` }
    }
    const outcomes = await Promise.all([
      review(sql, T0, fakeFiles(), both),
      review(sql, T0, fakeFiles(), both),
    ])
    expect(outcomes.map((outcome) => outcome.code)).toEqual([0, 0])
    expect(outcomes.filter((outcome) => outcome.text.includes(`started`)).length).toBe(1)
    expect(outcomes.filter((outcome) => outcome.text.includes(`one already ran`)).length).toBe(1)
    const [{ count }] = await sql`SELECT count(*)::int AS count FROM runs`
    expect(count).toBe(1)
  })
})

Deno.test(`the job starts one review run in the project's checkout, then holds it for 20 hours`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `seed`, DEFAULT_ACCOUNT)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES (${`seed`}, 1)`
    const files = fakeFiles()
    const outcome = await review(sql, T0, files)
    expect(outcome.code).toBe(0)
    expect(outcome.text).toMatch(/^review seed: started \{"id":"/)
    const [row] = await sql`SELECT id, name, mode, cwd, budget_micros FROM runs`
    expect(row).toMatchObject({ name: `review`, mode: RunMode.Read, cwd: SEED })
    expect(Number(row.budget_micros)).toBe(REVIEW_BUDGET_MICROS)
    const brief = files.text(runFiles(RUNS_DIR, row.id).prompt) ?? ``
    expect(brief.startsWith(BRIEF)).toBe(true)
    expect(brief).toContain(`Project \`seed\``)
    const later = new Date(T0.getTime() + 19 * HOUR)
    expect(await review(sql, later)).toEqual({
      code: 0,
      text: `review seed: one already ran at ${T0.toISOString()}`,
    })
  })
})
