/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readSignals, startingPass } from "@server/engine-queue/dispatcher.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import type { StarterDeps } from "@server/engine-queue/starter.ts"
import { readBriefItem } from "@server/engine-queue/store.ts"
import type { StartInput } from "@server/engine-runs/lifecycle.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The dispatcher (docs/engine-queue.md, "When a pass runs") on a real Postgres with the mirror's
 * tables and the queue's, with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0021_engine_load_hold_signals.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0007_engine_queue.sql`,
  `2026_12_16_0008_tick_decision_kinds.sql`,
  `2026_12_16_0019_engine_red_main.sql`,
  `2026_12_16_0022_engine_outcomes_causes.sql`,
  `2026_12_16_0023_tick_load_holds.sql`,
  `2026_12_16_0024_engine_wakes_red_mains_releases.sql`,
  `2026_12_16_0026_tick_red_mains.sql`,
  `2026_12_16_0028_tick_releases.sql`,
  `2026_12_16_0029_tick_decision_start.sql`,
]
const NOW = new Date(`2026-11-12T05:00:00.000Z`)

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_dispatcher_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, MIGRATIONS)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** Registers `repo`, with a lead limit row of `leads` unless it is `null`. */
async function project(sql: postgres.Sql, repo: string, leads: number | null) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, 0)`
  if (leads !== null) {
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES (${name}, ${leads}, ${NOW})`
  }
}

/** Adds a run of the old engine on financy. */
async function run(sql: postgres.Sql, id: string, mode: number, status = `running`) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    VALUES (${id}, 'lead', ${mode}, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10,
      '[]', ${NOW}, ${status}, 'financy')`
}

Deno.test(`the signals count running lead and planning runs against the mirror's limits`, async () => {
  await withSchema(async (sql) => {
    expect(await readSignals(sql)).toEqual({ leads: [], settings: `[[],[],[]]`, free: false })
    // A registered project with no limit row has 0 leads, as the tick reads it.
    await project(sql, `spy4x/oko`, null)
    expect((await readSignals(sql)).free).toBe(false)
    await project(sql, `spy4x/financy`, 2)
    expect((await readSignals(sql)).free).toBe(true)
    const [lead, plan] = [uuidV7(), uuidV7()]
    await run(sql, lead, 3)
    await run(sql, uuidV7(), 1)
    await run(sql, uuidV7(), 3, `done`)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead], free: true })
    await run(sql, plan, 4)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead, plan], free: false })
    const before = (await readSignals(sql)).settings
    await sql`INSERT INTO engine_meta (key, value) VALUES ('usage_cache', '{}')`
    expect((await readSignals(sql)).settings).toBe(before)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    expect((await readSignals(sql)).settings).not.toBe(before)
  })
})

Deno.test(`a read of a mirror without its tables throws`, async () => {
  await withSchema(async (sql) => {
    await sql`DROP TABLE engine_project_limits`
    await expect(readSignals(sql)).rejects.toThrow(`engine_project_limits`)
  })
})

/** A fake `gh` with one open p1 issue on financy. */
function financyGh() {
  const fake = fakeGh()
  fake.issues.set(`spy4x/financy`, [issue(1, [`p1-critical`])])
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(`spy4x/financy#1`, fake.view(issue(1, [`p1-critical`]), `spy4x/financy`))
  return fake
}

/** A starter on `sql` whose old engine is stopped; `onStart` runs in place of the lifecycle. */
function starter(sql: postgres.Sql, onStart: (input: StartInput) => Promise<void>) {
  const calls = { state: 0 }
  const deps: StarterDeps = {
    oldEngineState: () => {
      calls.state++
      return Promise.resolve(`inactive\n`)
    },
    leadBrief: () => Promise.resolve(`The brief.`),
    readItem: (ref) => readBriefItem(sql, ref),
    start: async (input) => {
      await onStart(input)
      return { code: 0, body: { success: true, output: { id: `run-1` } } }
    },
    home: `/home/me`,
    log: () => {},
  }
  return { deps, calls }
}

Deno.test(`a pass in shadow mode records would_start, runs only gh and starts nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/financy`, 1)
    const fake = financyGh()
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
      },
      deps,
      (text) => log.push(text),
    )
    const rows = await sql<{ kind: number }[]>`SELECT kind FROM tick_decisions`
    expect(rows.some((row) => row.kind === DecisionKind.WouldStart)).toBe(true)
    expect(rows.some((row) => row.kind === DecisionKind.Start)).toBe(false)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: \{"success":true,/)
  })
})

Deno.test(`a live project's run starts only after the tick's transaction has committed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/financy`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('financy', FALSE, ${NOW})`
    const seen: { kinds: number[]; brief: string }[] = []
    const { deps } = starter(sql, async (input) => {
      // Another connection of the pool sees only what the tick has committed.
      const rows = await sql<{ kind: number }[]>`
        SELECT kind FROM tick_decisions WHERE issue = 'spy4x/financy#1'`
      seen.push({ kinds: rows.map((row) => row.kind), brief: input.brief })
    })
    const log: string[] = []
    await startingPass(
      {
        sql,
        github: ghCli(financyGh().exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
      },
      deps,
      (text) => log.push(text),
    )
    expect(seen.length).toBe(1)
    expect(seen[0].kinds).toEqual([DecisionKind.Start])
    expect(seen[0].brief).toContain(`## Your issue\n\n- Issue: spy4x/financy#1\n- Title: `)
    expect(log.length).toBe(1)
    expect(log[0]).toContain(`"kind":"start"`)
  })
})

Deno.test(`a failed pass logs the tick's error, starts nothing and throws nothing`, async () => {
  await withSchema(async (sql) => {
    await sql`DROP TABLE tick_decisions`
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fakeGh().exec),
        now: () => NOW,
        signals: signals(null, null),
        conditions: conditions(),
      },
      deps,
      (text) => log.push(text),
    )
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: \{"success":false,"error":/)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
  })
})
