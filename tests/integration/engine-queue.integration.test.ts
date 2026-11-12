/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { main } from "@server/engine-queue/cli.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { DecisionKind, QueueStatus } from "@server/engine-queue/queue.ts"
import type { Load } from "@server/engine-queue/stops.ts"
import { LIVE_LATER, tick } from "@server/engine-queue/tick.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The shadow tick (docs/engine-queue.md) on a real Postgres with the mirror's tables and its own,
 * with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0007_engine_queue.sql`,
]
const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const FINANCY = `spy4x/financy`

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_queue_test_${uuidV7().replaceAll(`-`, ``)}`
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

/** Registers `repo` with a lead limit of `leads`, as the mirror copies it. */
async function project(sql: postgres.Sql, repo: string, leads: number, position = 0) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, ${position})`
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES (${name}, ${leads}, ${NOW})`
}

const meta = (sql: postgres.Sql, key: string, value: string) =>
  sql`INSERT INTO engine_meta (key, value) VALUES (${key}, ${value})`

/** Adds a run of the old engine, running unless `status` says otherwise. */
async function run(
  sql: postgres.Sql,
  over: { mode?: number; issue?: string | null; cost?: number; status?: string; at?: Date } = {},
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, cost_micros, project)
    VALUES (${uuidV7()}, 'tick', ${over.mode ?? 3}, 'opus', 'medium', '/home/me/sync/code',
      ${over.issue ?? null}, 600, 1000000, 10, '[]', ${over.at ?? NOW},
      ${over.status ?? `running`}, ${over.cost ?? null}, 'financy')`
}

/** The fake `gh` with `issues` open in spy4x/financy, viewable, and empty tooling repositories. */
function github(...issues: ReturnType<typeof issue>[]): FakeGh {
  const fake = fakeGh()
  fake.issues.set(FINANCY, issues)
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  for (const each of issues) fake.views.set(`${FINANCY}#${each.number}`, fake.view(each, FINANCY))
  return fake
}

/** An idle machine: a load of 0.5 on 16 CPUs. */
const IDLE = { average: 0.5, cpus: 16 }

const deps = (sql: postgres.Sql, fake: FakeGh, load: Load | null = IDLE) => ({
  sql,
  github: ghCli(fake.exec),
  now: () => NOW,
  load: () => Promise.resolve(load),
})

async function decisions(sql: postgres.Sql) {
  return await sql`SELECT kind, issue, project, reason, rank, waits_on FROM tick_decisions
    ORDER BY id`
}

async function items(sql: postgres.Sql) {
  return await sql`SELECT issue, status, reason, rank, source, waits_on FROM queue_items
    ORDER BY issue`
}

Deno.test(`each stop records one stopped row, asks GitHub nothing and builds no queue`, async () => {
  const none = () => Promise.resolve()
  const cases: [string, (sql: postgres.Sql) => Promise<unknown>, Load?][] = [
    [`paused: owner away`, (sql) => meta(sql, `paused`, `owner away`)],
    [`today's $5.00 reached the $5 budget`, async (sql) => {
      await meta(sql, `daily_budget_usd`, `5`)
      await run(sql, { mode: 1, status: `done`, cost: 5_000_000 })
    }],
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
    [`session usage at 92%`, (sql) =>
      meta(
        sql,
        `usage_cache`,
        JSON.stringify({ at: NOW.getTime() - 60_000, usage: { session: 92, weekly: 10 } }),
      )],
    [`load average 17 over 16 CPUs`, none, { average: 17, cpus: 16 }],
    [
      `no registered project has a lead limit above 0; set one on the dashboard`,
      (sql) => sql`UPDATE engine_project_limits SET max_leads = 0`,
    ],
  ]
  for (const [reason, arrange, load] of cases) {
    await withSchema(async (sql) => {
      await project(sql, FINANCY, 1)
      await arrange(sql)
      const fake = github(issue(1, [`p1-critical`]))
      const result = await tick(deps(sql, fake, load))
      expect(result?.decisions.length).toBe(1)
      expect(await decisions(sql)).toEqual([{
        kind: DecisionKind.Stopped,
        issue: null,
        project: null,
        reason,
        rank: null,
        waits_on: [],
      }])
      expect(fake.calls).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`yesterday's spend and a stale usage reading stop nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    await meta(sql, `daily_budget_usd`, `5`)
    await run(sql, { mode: 1, status: `done`, cost: 9_000_000, at: new Date(`2026-11-11T12:00Z`) })
    await meta(
      sql,
      `usage_cache`,
      JSON.stringify({ at: NOW.getTime() - 3_600_000, usage: { session: 99, weekly: 99 } }),
    )
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect(result?.decisions.map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`each queued item is skipped, dropped, waiting or would start, by rank`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 2)
    await run(sql, { mode: 1, issue: `${FINANCY}#9` })
    const p1 = (n: number) => issue(n, [`p1-critical`])
    const fake = github(p1(1), p1(2), p1(3), p1(4), p1(5), p1(6), p1(7), p1(8), p1(9), p1(10))
    // 1 waits on an open issue in another repository; 2 is closed; 3 is gone.
    fake.blockedBy.set(`${FINANCY}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/spy4x/seed` },
    ])
    fake.views.set(`${FINANCY}#2`, { ...fake.view(p1(2), FINANCY), state: `CLOSED` })
    fake.views.delete(`${FINANCY}#3`)
    // 4: what blocks it is unreadable. 5 needs 11 first, open. 6 lost its claim to candidacy.
    fake.raw.set(`api repos/${FINANCY}/issues/4/dependencies/blocked_by?per_page=100`, `oops`)
    fake.views.set(`${FINANCY}#5`, { ...fake.view(p1(5), FINANCY), body: `Needs first: #11` })
    fake.views.set(`${FINANCY}#11`, fake.view(issue(11), FINANCY))
    fake.views.set(`${FINANCY}#6`, fake.view(issue(6, [`p1-critical`, `in-progress`]), FINANCY))
    const result = await tick(deps(sql, fake))
    expect(result?.decisions.length).toBe(10)
    const rows = await decisions(sql)
    const row = (kind: DecisionKind, n: number, reason: string, waitsOn: string[] = []) => ({
      kind,
      issue: `${FINANCY}#${n}`,
      project: `financy`,
      reason,
      rank: n,
      waits_on: waitsOn,
    })
    expect(rows).toEqual([
      row(DecisionKind.Waiting, 1, `blocked by spy4x/seed#4`, [`spy4x/seed#4`]),
      row(DecisionKind.Dropped, 2, `closed`),
      row(DecisionKind.Dropped, 3, `gh could not read it`),
      row(DecisionKind.Skipped, 4, `gh could not read what blocks it`),
      row(DecisionKind.Waiting, 5, `blocked by spy4x/financy#11`, [`spy4x/financy#11`]),
      row(DecisionKind.Dropped, 6, `no longer a candidate`),
      row(DecisionKind.WouldStart, 7, `next in the queue: p1`),
      row(DecisionKind.WouldStart, 8, `next in the queue: p1`),
      row(DecisionKind.Skipped, 9, `financy has 2 of 2 lead runs`),
      row(DecisionKind.Skipped, 10, `financy has 2 of 2 lead runs`),
    ])
    const queue = await items(sql)
    expect(queue.map((q) => [q.issue, q.status])).toEqual([
      [`${FINANCY}#1`, QueueStatus.Waiting],
      [`${FINANCY}#10`, QueueStatus.Queued],
      [`${FINANCY}#2`, QueueStatus.Dropped],
      [`${FINANCY}#3`, QueueStatus.Dropped],
      [`${FINANCY}#4`, QueueStatus.Queued],
      [`${FINANCY}#5`, QueueStatus.Waiting],
      [`${FINANCY}#6`, QueueStatus.Dropped],
      [`${FINANCY}#7`, QueueStatus.Queued],
      [`${FINANCY}#8`, QueueStatus.Queued],
      [`${FINANCY}#9`, QueueStatus.Queued],
    ])
  })
})

Deno.test(`an issue another run works on is skipped, and a pass that starts nothing says so`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 2)
    await run(sql, { mode: 1, issue: `${FINANCY}#1` })
    await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Skipped, `another run works on spy4x/financy#1`],
      [DecisionKind.Stopped, `1 queued item(s) skipped, none started`],
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 2)
    await tick(deps(sql, github()))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Stopped, `no queued item`],
    ])
  })
})

Deno.test(`an item naming over 50 issues it needs first is skipped without asking about each`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const needs = Array.from({ length: 51 }, (_, i) => `#${i + 100}`).join(` `)
    fake.views.set(`${FINANCY}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), FINANCY),
      body: `Needs first: ${needs}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      `it names 51 issues it needs first, over 50`,
    ])
    expect(fake.calls.filter((argv) => argv.includes(`state,url`))).toEqual([])
  })
})

Deno.test(`an item whose "Needs first" names its open parent epic is not held by it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${FINANCY}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), FINANCY),
      body: `Needs first: #50`,
    })
    fake.views.set(`${FINANCY}#50`, fake.view(issue(50, [`epic`]), FINANCY))
    fake.parents.set(`${FINANCY}#1`, {
      number: 50,
      state: `open`,
      repository_url: `https://api.github.com/repos/${FINANCY}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.waits_on])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#1`, []],
    ])
  })
})

Deno.test(`the queue keeps its order until the old engine would plan again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    // A is queued; the older X is raised from p4-low to p3-medium after the plan.
    const a = issue(5)
    const fake = github(a, issue(1, [`p4-low`]))
    const first = await tick(deps(sql, fake))
    expect(first?.lines).toEqual([`planned 1 item(s): no queued item`])
    const raised = issue(1, [`p3-medium`])
    fake.issues.set(FINANCY, [a, raised])
    fake.views.set(`${FINANCY}#1`, fake.view(raised, FINANCY))
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#5`],
    ])
    expect(second?.lines).toEqual([])
    // A new p1-critical issue plans again, and the raised X joins the plan with it.
    const urgent = issue(9, [`p1-critical`])
    fake.issues.set(FINANCY, [a, raised, urgent])
    fake.views.set(`${FINANCY}#9`, fake.view(urgent, FINANCY))
    const third = await tick(deps(sql, fake))
    expect(third?.lines).toEqual([`planned 3 item(s): the p1-critical or tooling issues changed`])
    expect(third?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#9`],
      [DecisionKind.Skipped, `${FINANCY}#1`],
      [DecisionKind.Skipped, `${FINANCY}#5`],
    ])
    expect(await sql`SELECT planned_at FROM queue_plan`).toEqual([{ planned_at: NOW }])
  })
})

Deno.test(`p2-high fixes in spy4x/dotfiles and spy4x/ringmaster are queued as tooling`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github()
    fake.issues.set(`spy4x/dotfiles`, [issue(2, [`p2-high`])])
    fake.issues.set(`spy4x/ringmaster`, [issue(3, [`p2-high`])])
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.source])).toEqual([
      [`spy4x/dotfiles#2`, `tooling`],
      [`spy4x/ringmaster#3`, `tooling`],
    ])
  })
})

Deno.test(`a would-start fills the ceiling and the pass stops there`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 5)
    await meta(sql, `max_leads`, `1`)
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#1`, `next in the queue: p1`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an exclusive item holds its project: the next item is skipped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 5)
    await tick(deps(sql, github(issue(1, [`p1-critical`, `exclusive`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${FINANCY}#2`, `financy runs alone: spy4x/financy#1`],
    ])
  })
})

Deno.test(`a waiting item's blocker in another repository is queued and would start first`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github(issue(1, [`p1-critical`]), issue(2))
    fake.blockedBy.set(`${FINANCY}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/spy4x/seed` },
    ])
    fake.views.set(`spy4x/seed#4`, fake.view(issue(4, [`p4-low`]), `spy4x/seed`))
    await tick(deps(sql, fake))
    const second = await tick(deps(sql, fake))
    expect(second?.lines).toEqual([`queued spy4x/seed#4 first: spy4x/financy#1 waits on it`])
    expect(second?.decisions.map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [
        DecisionKind.WouldStart,
        `spy4x/seed#4`,
        `spy4x/financy#1 waits on it; it runs outside its project's lead limit`,
      ],
      [DecisionKind.WouldStart, `${FINANCY}#2`, `next in the queue: backlog`],
    ])
  })
})

Deno.test(`the tick never runs anything but gh, in shadow mode or off it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 2)
    await project(sql, `spy4x/seed`, 2, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`spy4x/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`spy4x/seed#2`, fake.view(issue(2, [`p1-critical`]), `spy4x/seed`))
    const runs = await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${FINANCY}#1`, `next in the queue: p1`],
      [DecisionKind.Stopped, `spy4x/seed#2`, LIVE_LATER],
    ])
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`).toEqual(runs)
  })
})

Deno.test(`a gh list that fails or answers bad JSON fails the tick and writes nothing`, async () => {
  for (const raw of [null, `<html>rate limited</html>`]) {
    await withSchema(async (sql) => {
      await project(sql, FINANCY, 1)
      const fake = github(issue(1, [`p1-critical`]))
      if (raw === null) fake.failing.add(FINANCY)
      else fake.raw.set(`issue list -R ${FINANCY}`, raw)
      const outcome = await main([], deps(sql, fake))
      expect(outcome.code).toBe(1)
      expect(outcome.body.success).toBe(false)
      expect(await decisions(sql)).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`a planner order that is no list of refs fails the tick and writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    await meta(sql, `planner_order:${FINANCY}`, `{"not": "a list"}`)
    const outcome = await main([], deps(sql, github(issue(1, [`p1-critical`]))))
    expect(outcome).toEqual({
      code: 1,
      body: {
        success: false,
        error: `engine_meta planner_order:spy4x/financy is no list of owner/repo#n`,
      },
    })
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`a tick another tick holds back writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('engine-queue-tick'))`
      expect(await main([], deps(sql, fake))).toEqual({
        code: 0,
        body: { success: true, output: { skipped: `another tick runs` } },
      })
    })
    expect(fake.calls).toEqual([])
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`the command takes no argument and prints its decisions by name`, async () => {
  await withSchema(async (sql) => {
    await project(sql, FINANCY, 1)
    const fake = github(issue(1, [`p1-critical`]))
    expect((await main([`--dry`], deps(sql, fake))).code).toBe(2)
    expect(fake.calls).toEqual([])
    const outcome = await main([], deps(sql, fake))
    expect(outcome.code).toBe(0)
    expect(outcome.body).toMatchObject({
      success: true,
      output: { decisions: [{ kind: `would_start`, issue: `${FINANCY}#1` }] },
    })
  })
})
