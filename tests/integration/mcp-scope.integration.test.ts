import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { callTool, engineReader, type NeedsMe } from "@server/engine-mirror/tools.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readGroupScope } from "@server/engine-settings/groups.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Groups and the MCP server (https://github.com/spy4x/issuemill/issues/1137): every tool answers
 * only what the token's owner sees now (docs/mcp.md, "Who gets in"), the runs by the Runs page's
 * rule and the rest by the project's group. The reader is built as `apps/api/index.ts` builds it,
 * from `readGroupScope`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

/**
 * `shop` is on the account `own` of the engine's group (G1), `notes` on no account, `gone` on `old`
 * of a deleted group, so of no group now, and `site` on `client` of the other group (G2). Each has
 * one old-engine run, started in this order, and queue items ranked in the reverse one, so `site`
 * comes first in both the run list and the queue.
 */
const ORDER = [`shop`, `notes`, `gone`, `site`] as const
type Project = typeof ORDER[number]

/** What each project's run cost, in dollars, so a total names the projects it counts. */
const COST: Record<Project, number> = { shop: 1, notes: 4, gone: 8, site: 2 }

/** The old-engine run of `project`. */
const runId = (project: Project) => `01a1ce00-0000-7000-8000-00000000000${ORDER.indexOf(project)}`

/** A new-engine run of `notes` on G1's account `own`, so of G1 by the Runs page's rule. */
const NOTES_OWN = `01a1ce00-0000-7000-8000-000000000009`

interface World {
  app: postgres.Sql
  /** An operator below administrator, a member of G1 only. */
  operator: number
  /** An operator below administrator, in no group. */
  loner: number
  /** An administrator, a member of G1 only. */
  admin: number
  /** An administrator in no group. */
  lonerAdmin: number
}

const fixture = migratedSchema({ max: 4, appMax: 4 })

/** Runs `body` on a reset schema with a run, two queue items, an ask and a failed check each. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await onAccount(sql, `shop`, `own`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `site`, `client`)
    const [{ id: deleted }] = await sql<{ id: string }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
        owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
      INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
      SELECT ${uuidV7()}, 'Gone', id, id FROM owner RETURNING id`
    await accountInGroup(sql, `old`, deleted)
    await onAccount(sql, `gone`, `old`)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${deleted}`
    await insertRun(sql, {
      ...RUN,
      id: NOTES_OWN,
      issue: `acme/notes#9`,
      account: `own`,
      startedAt: new Date(NOW.getTime() - 60 * 60_000),
    })
    for (const [i, project] of ORDER.entries()) {
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, cost_micros, project)
        VALUES (${runId(project)}, ${`run ${project}`}, 2, 'opus', 'medium', '/work',
          ${`acme/${project}#1`}, 600, 5000000, 100, '[]'::jsonb,
          ${new Date(NOW.getTime() - (40 - i * 10) * 60_000)}, 'done',
          ${COST[project] * 1_000_000}, ${project})`
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, attempts, planned_at,
          updated_at)
        VALUES (${`acme/${project}#1`}, ${`Fix ${project}`}, 'plan', ${10 - i}, 'blocked', 1,
          '2026-11-01T00:00:00Z', '2026-11-13T00:00:00Z'),
          (${`acme/${project}#2`}, ${`Add ${project}`}, 'plan', ${10 - i}, 'queued', 0,
          '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`
      await sql`INSERT INTO engine_asks (id, project, source, kind, question, options, context,
          created_at)
        VALUES (${uuidV7()}, ${project}, 'session', 'action', ${`Rotate ${project}'s key`},
          '[]'::jsonb, '', '2026-11-12T00:00:00Z')`
      await sql`INSERT INTO waiting_checks (repo, checked_at, error)
        VALUES (${`acme/${project}`}, '2026-11-13T09:00:00Z', 'HTTP 502')`
    }
    const group = await engineGroup(sql)
    const operator = await person(sql, UserRole.OPERATOR)
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, operator, group)
    await joinEngineGroup(sql, admin, group)
    const loner = await person(sql, UserRole.OPERATOR)
    const lonerAdmin = await person(sql, UserRole.ADMIN)
    await body({ app, operator, loner, admin, lonerAdmin })
  })
}

/** A signed-in person of `role`, in no group yet. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

interface Answers {
  list_runs: { runs: { id: string }[] }
  get_run: { run: { id: string } | null }
  queue: { counts: Record<string, number>; open: { issue: string }[]; total: number }
  needs_me: NeedsMe
  spend: { projects: { project: string }[]; totalMicros: number; today: { micros: number } }
}

/** Calls tool `name` as person `userId` of `role`, with the reader `index.ts` builds for them. */
async function asPerson<T extends keyof Answers>(
  app: postgres.Sql,
  userId: number,
  role: UserRole,
  name: T,
  args: Record<string, unknown> = {},
): Promise<Answers[T]> {
  const reader = engineReader(app, await readGroupScope(app, userId, role), () => NOW)
  return await callTool(reader, name, args) as Answers[T]
}

/** What every listing tool shows: runs by id, the rest by issue, project or repository. */
interface Seen {
  runs: string[]
  queue: string[]
  counts: Record<string, number>
  total: number
  needsMe: string[]
  failures: string[]
  spend: string[]
  totalMicros: number
  todayMicros: number
}

/** What every listing tool shows person `userId` of `role`. */
async function seen(app: postgres.Sql, userId: number, role: UserRole): Promise<Seen> {
  const queue = await asPerson(app, userId, role, `queue`)
  const needsMe = await asPerson(app, userId, role, `needs_me`)
  const spend = await asPerson(app, userId, role, `spend`)
  return {
    runs: (await asPerson(app, userId, role, `list_runs`)).runs.map((run) => run.id),
    queue: queue.open.map((item) => item.issue),
    counts: queue.counts,
    total: queue.total,
    needsMe: needsMe.rows.map((row) => `${row.project} ${row.kind}`).sort(),
    failures: needsMe.failures.map((failure) => failure.repo).sort(),
    spend: spend.projects.map((row) => row.project),
    totalMicros: spend.totalMicros,
    todayMicros: spend.today.micros,
  }
}

/**
 * What {@link seen} answers for a scope that sees exactly `projects`, and also the new-engine run
 * {@link NOTES_OWN} when `notesOwn`, as an operator of G1 sees it in the run list only.
 */
function only(projects: Project[], notesOwn: boolean): Seen {
  const newest = [...ORDER].reverse().filter((project) => projects.includes(project))
  const micros = newest.reduce((sum, project) => sum + COST[project] * 1_000_000, 0)
  return {
    runs: [...newest.map(runId), ...notesOwn ? [NOTES_OWN] : []],
    queue: [
      ...newest.map((project) => `acme/${project}#1`),
      ...newest.map((project) => `acme/${project}#2`),
    ],
    counts: newest.length === 0 ? {} : { blocked: newest.length, queued: newest.length },
    total: newest.length * 2,
    needsMe: newest.flatMap((project) => [`${project} action`, `${project} blocked`]).sort(),
    failures: newest.map((project) => `acme/${project}`).sort(),
    spend: [...newest].sort((a, b) => COST[b] - COST[a]),
    totalMicros: micros,
    todayMicros: micros,
  }
}

Deno.test(`an operator in one group sees only its projects in every tool, and its account's runs of no project group in the run list`, async () => {
  await withWorld(async ({ app, operator }) => {
    expect(await seen(app, operator, UserRole.OPERATOR)).toEqual(only([`shop`], true))
  })
})

Deno.test(`an operator in no group sees nothing of any project`, async () => {
  await withWorld(async ({ app, loner }) => {
    expect(await seen(app, loner, UserRole.OPERATOR)).toEqual(only([], false))
  })
})

Deno.test(`an administrator in no group sees the projects of no group, a deleted group's too`, async () => {
  await withWorld(async ({ app, lonerAdmin }) => {
    expect(await seen(app, lonerAdmin, UserRole.ADMIN)).toEqual(only([`notes`, `gone`], false))
  })
})

Deno.test(`an administrator in one group sees its projects and those of no group, never another group's`, async () => {
  await withWorld(async ({ app, admin }) => {
    expect(await seen(app, admin, UserRole.ADMIN)).toEqual(only([`shop`, `notes`, `gone`], true))
  })
})

Deno.test(`get_run answers another group's run and a run of no group to an operator as a missing id`, async () => {
  await withWorld(async ({ app, operator }) => {
    const get = async (id: string) =>
      (await asPerson(app, operator, UserRole.OPERATOR, `get_run`, { id })).run?.id ?? null
    expect(await get(runId(`site`))).toBe(null)
    expect(await get(runId(`notes`))).toBe(null)
    expect(await get(runId(`gone`))).toBe(null)
    expect(await get(`01a1ce00-0000-7000-8000-0000000000ff`)).toBe(null)
    expect(await get(runId(`shop`))).toBe(runId(`shop`))
    expect(await get(NOTES_OWN)).toBe(NOTES_OWN)
  })
})

Deno.test(`naming another group's project answers an empty result, never an error`, async () => {
  await withWorld(async ({ app, operator }) => {
    const args = { project: `site` }
    const as = <T extends keyof Answers>(name: T) =>
      asPerson(app, operator, UserRole.OPERATOR, name, args)
    expect((await as(`list_runs`)).runs).toEqual([])
    expect(await as(`queue`)).toEqual({ counts: {}, open: [], total: 0 })
    const needsMe = await as(`needs_me`)
    expect(needsMe).toEqual({ rows: [], checkedAt: null, failures: [] })
  })
})

Deno.test(`list_runs fills its limit with seen runs though newer runs are unseen`, async () => {
  await withWorld(async ({ app, operator }) => {
    const { runs } = await asPerson(app, operator, UserRole.OPERATOR, `list_runs`, { limit: 1 })
    expect(runs.map((run) => run.id)).toEqual([runId(`shop`)])
  })
})

Deno.test(`queue fills its limit with seen items though unseen items rank first`, async () => {
  await withWorld(async ({ app, operator }) => {
    const queue = await asPerson(app, operator, UserRole.OPERATOR, `queue`, { limit: 1 })
    expect({ open: queue.open.map((item) => item.issue), total: queue.total })
      .toEqual({ open: [`acme/shop#1`], total: 2 })
  })
})
