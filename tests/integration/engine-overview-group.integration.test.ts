import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DAILY_DAYS, type EngineOverview } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import {
  createOldEngine,
  insertSample,
  SAMPLE_ROWS,
  type SqliteRow,
} from "@server/engine-mirror/testing/old-engine.ts"
import { localDays } from "@server/engine-overview/days.ts"
import { readEngineOverview, viewerOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import {
  FIXTURE_NOW,
  insertProjectFixture,
  spend,
} from "@server/engine-overview/testing/fixture.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Now for one group (`GET /api/engine/overview?group=`, docs/engine-overview.md, "Who sees what")
 * on a Postgres the mirror just filled: group A owns `seed`, group B owns `zond`, each with runs,
 * spend today, a queue item and a "Needs you" row, and one of A's queue items waits on B's issue.
 * A narrowed answer's totals are checked against the Spend page's read for the same scope, which
 * has its own tests. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing.
 */

const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const NOW = new Date(FIXTURE_NOW)

const ZOND_SESSION = spend(
  `01a1cc70-0000-7000-8000-0000000000f9`,
  `-home-u-sync-code-zond`,
  `2026-11-11T19:40:00.000Z`,
  5_000_000,
)

/** B's rows: a $7 run today, a session today, a queued item and an ask; and A's item on B's. */
const GROUP_ROWS: Record<string, SqliteRow[]> = {
  runs: [{
    ...SAMPLE_ROWS.runs[0],
    id: `01a1b000-0000-7000-8000-0000000000f1`,
    issue: `acme/zond#1`,
    project: `zond`,
    cwd: `/home/u/sync/code/zond`,
    started_at: `2026-11-11T20:00:00.000Z`,
    ended_at: `2026-11-11T20:30:00.000Z`,
    status: `done`,
    cost_micros: 7_000_000,
  }],
  queue: [{
    ...SAMPLE_ROWS.queue[0],
    issue: `acme/zond#3`,
    title: `Zond secret title`,
    status: `queued`,
    reason: null,
    waits_on: null,
    run_id: null,
  }, {
    ...SAMPLE_ROWS.queue[0],
    issue: `acme/seed#11`,
    title: `Seed item`,
    status: `waiting`,
    reason: `waits for acme/zond#3`,
    waits_on: `["acme/zond#3"]`,
    run_id: null,
  }],
  asks: [{
    ...SAMPLE_ROWS.asks[0],
    id: `0190f5c2-0000-7000-8000-0000000000a9`,
    project: `zond`,
    issue: `acme/zond#3`,
    run_id: null,
    source: `github`,
    question: `Zond secret question`,
  }],
  sessions: [ZOND_SESSION.session],
  api_calls: [ZOND_SESSION.call],
}

interface Groups {
  a: string
  b: string
  /** A group that owns no project and no account. */
  empty: string
}

/**
 * Runs `body` on the project fixture and {@link GROUP_ROWS}, with `seed` in group A ($100 a day)
 * and `zond` in group B ($5); every other project is of no group.
 */
async function withGroups(
  body: (sql: postgres.Sql, app: postgres.Sql, groups: Groups) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql, app) => {
    const db = createOldEngine()
    insertProjectFixture(db)
    insertSample(db, GROUP_ROWS)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    if (!result.success) throw new Error(`the pass failed: ${result.error}`)
    const a = await engineGroup(sql)
    const b = await otherGroup(sql)
    await accountInGroup(sql, `client`, b)
    await onAccount(sql, `seed`, `neatsoft`)
    await onAccount(sql, `zond`, `client`)
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${a}`
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${b}`
    const empty = uuidV7()
    await sql`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
        owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
      INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
      SELECT ${empty}, 'Empty', id, id FROM owner`
    await body(sql, app, { a, b, empty })
  })
}

/** A new person of `role`, a member of each of `groups`. */
async function member(sql: postgres.Sql, role: UserRole, ...groups: string[]): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, role) SELECT id, ${role} FROM auth_user RETURNING id`
  for (const group of groups) await joinEngineGroup(sql, id, group)
  return id
}

/**
 * Now as the API's overview dependency reads it for person `id` of `role` with `group` selected,
 * and how often it asked the shared cache, which holds the host's overview.
 */
async function nowOf(
  app: postgres.Sql,
  id: number,
  role: UserRole,
  group: string | null,
): Promise<{ overview: EngineOverview | null; shared: number }> {
  let shared = 0
  const host = () => {
    shared++
    return readEngineOverview(app, NOW)
  }
  return { overview: await viewerOverview(app, host, { id, role }, NOW, group), shared }
}

/** Whether `overview`'s JSON names B's project, its issues, their titles or B itself. */
const namesB = (overview: EngineOverview | null, b: string) =>
  /zond/i.test(JSON.stringify(overview)) || JSON.stringify(overview).includes(b)

/** Spend's read of Now's 30 days for `scope`, whose totals the narrowed Now must match. */
async function spendOf(app: postgres.Sql, groups: string[], unassigned: boolean) {
  const days = localDays(NOW, DAILY_DAYS)
  return await readEngineSpend(app, NOW, { from: days[0], to: days.at(-1)! }, {
    groups: new Set(groups),
    unassigned,
  })
}

Deno.test(`a member of one group gets only its rows and totals on Now, and nothing that names another group's work`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readEngineOverview(app, NOW)
    const { overview, shared } = await nowOf(
      app,
      await member(sql, UserRole.OPERATOR, a),
      UserRole.OPERATOR,
      null,
    )
    const seen = overview!
    const spend = await spendOf(app, [a], false)
    expect(shared).toBe(0)
    expect(seen.projects).toEqual([`seed`])
    expect(seen.runs.map((run) => run.project)).toEqual(
      host.runs.filter((run) => run.project === `seed`).map((run) => run.project),
    )
    expect(seen.waiting.rows.map((row) => row.project)).toEqual([`seed`])
    expect(seen.queue.open.map((item) => item.issue).sort()).toEqual([
      `acme/seed#11`,
      `acme/seed#7`,
    ])
    // Today's spend is seed's run only: not zond's $7 nor ringmaster's, which no group owns.
    expect([seen.todayMicros, seen.banner.todayMicros]).toEqual([120_000_000, 120_000_000])
    expect(host.todayMicros).toBe(128_250_000)
    expect(seen.banner.limitsUsd).toBe(100)
    expect(seen.kpis).toEqual(spend.kpis)
    expect(seen.kpis).not.toEqual(host.kpis)
    expect(seen.daily).toEqual(spend.daily)
    expect(seen.daily).not.toEqual(host.daily)
    expect(seen.queue.counts).toEqual({ blocked: 1, waiting: 1 })
    expect(host.queue.counts).toMatchObject({ queued: 1 })
    expect(seen.acrossProjects?.outcomes).toEqual([])
    expect(host.acrossProjects?.outcomes).not.toEqual([])
    expect(namesB(seen, b)).toBe(false)
    expect(namesB(host, b)).toBe(true)
  })
})

Deno.test(`an operator in two groups who selects one gets that group's Now, as its only member does`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const only = await nowOf(app, await member(sql, UserRole.OPERATOR, a), UserRole.OPERATOR, null)
    const both = await member(sql, UserRole.OPERATOR, a, b)
    const selected = await nowOf(app, both, UserRole.OPERATOR, a)
    expect(selected).toEqual(only)
    expect(namesB(selected.overview, b)).toBe(false)
    // Without the selection, the same person sees both groups' work.
    expect(namesB((await nowOf(app, both, UserRole.OPERATOR, null)).overview, b)).toBe(true)
  })
})

Deno.test(`Now of a group the person is not in, or one deleted, is null, read without the overview`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const onlyA = await member(sql, UserRole.OPERATOR, a)
    expect(await nowOf(app, onlyA, UserRole.OPERATOR, b)).toEqual({ overview: null, shared: 0 })
    const both = await member(sql, UserRole.OPERATOR, a, b)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${b}`
    expect(await nowOf(app, both, UserRole.OPERATOR, b)).toEqual({ overview: null, shared: 0 })
  })
})

Deno.test(`an administrator in every group with no group selected gets the shared read, engine totals and all`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readEngineOverview(app, NOW)
    const admin = await member(sql, UserRole.ADMIN, a, b)
    const { overview, shared } = await nowOf(app, admin, UserRole.ADMIN, null)
    expect(shared).toBe(1)
    expect(overview).toEqual(host)
  })
})

Deno.test(`an administrator who selects a group gets its rows and totals plus those of no group`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readEngineOverview(app, NOW)
    const admin = await member(sql, UserRole.ADMIN, a, b)
    const { overview, shared } = await nowOf(app, admin, UserRole.ADMIN, a)
    const seen = overview!
    const spend = await spendOf(app, [a], true)
    expect(shared).toBe(0)
    expect(seen.projects).toEqual(host.projects.filter((project) => project !== `zond`))
    expect(seen.runs.map((run) => run.project)).toContain(`ringmaster`)
    // Seed's and ringmaster's runs today, without zond's $7.
    expect(seen.todayMicros).toBe(121_250_000)
    expect([seen.kpis, seen.daily, seen.banner.limitsUsd])
      .toEqual([spend.kpis, spend.daily, spend.limitsUsd])
    expect(seen.queue.counts).toEqual({ blocked: 1, waiting: 2, done: 2 })
    expect(seen.acrossProjects?.outcomes).toEqual([])
    expect(namesB(seen, b)).toBe(false)
  })
})

Deno.test(`Now of a group that owns no project is empty, with every total zero`, async () => {
  await withGroups(async (sql, app, { empty }) => {
    const id = await member(sql, UserRole.OPERATOR, empty)
    const seen = (await nowOf(app, id, UserRole.OPERATOR, empty)).overview!
    expect([seen.projects, seen.runs, seen.running, seen.waiting.rows]).toEqual([[], [], [], []])
    expect(seen.queue).toEqual({ counts: {}, open: [] })
    expect([seen.todayMicros, seen.banner.todayMicros, seen.banner.limitsUsd]).toEqual([0, 0, 0])
    expect(Object.values(seen.kpis).every((value) => value === 0)).toBe(true)
    expect(seen.daily.kinds).toEqual({})
  })
})
