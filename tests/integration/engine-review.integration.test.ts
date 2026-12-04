/// <reference lib="deno.ns" />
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
  reviewReads,
  SIGNALS_BRIEF,
} from "@server/engine-review/review.ts"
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

/** Starts a run named `name` in `cwd` at `at`, then gives it `status` and `cost` when given. */
async function run(
  sql: postgres.Sql,
  { name = `review`, cwd = SEED, at = T0, status, cost }: {
    name?: string
    cwd?: string
    at?: Date
    status?: RunStatus
    cost?: number
  } = {},
): Promise<string> {
  const outcome = await start(engine(sql, at), {
    name,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `low`,
    cwd,
    deadlineSec: 60,
    budgetMicros: REVIEW_BUDGET_MICROS,
    maxTurns: 5,
    allow: [],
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
function review(sql: postgres.Sql, now: Date, files = fakeFiles()) {
  return reviewCli([], {
    oldEngineState: () => Promise.resolve(`inactive\n`),
    deployRefusal: () => Promise.resolve(null),
    ...reviewReads(sql, () => now),
    reviews: () => readProjectReviews(sql),
    readText: (path) => Promise.resolve(path === `${SEED}/${SIGNALS_BRIEF}` ? BRIEF : null),
    exists: () => Promise.resolve(true),
    signals: () => Promise.resolve({ code: 0, text: `written` }),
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
