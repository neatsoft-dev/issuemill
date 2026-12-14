import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import type { Priorities } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readGroupScope } from "@server/engine-settings/groups.ts"
import { readPriorities, setPriorities } from "@server/engine-settings/priorities.ts"
import { engineCalls } from "./engine-calls.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Groups and the priorities (docs/engine-queue.md, "Set the priorities", issue
 * https://github.com/spy4x/issuemill/issues/1232): an administrator reads and sets the order,
 * weights and focus of the projects their groups and the unassigned ones hold, and never moves,
 * focuses or learns the name of another group's project. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)
/** `shop` and `blog` are in the engine's group, `notes` in none, the `client-` ones in another. */
const CLIENT = [`client-site`, `client-api`]
const HOST_FULL: Priorities = {
  order: [`shop`, `client-site`, `notes`, `blog`, `client-api`],
  weights: { shop: 1, "client-site": 3, notes: 1, blog: 1, "client-api": 2 },
  focus: [`client-site`],
  mode: `share`,
  waitHours: 6,
}
/** What an administrator in the engine's group only reads of {@link HOST_FULL}. */
const VIEW: Priorities = {
  order: [`shop`, `notes`, `blog`],
  weights: { shop: 1, notes: 1, blog: 1 },
  focus: [],
  mode: `share`,
  waitHours: 6,
}
/** The administrator's new priorities: blog first, its weight and focus changed. */
const MOVED: Priorities = {
  order: [`blog`, `notes`, `shop`],
  weights: { shop: 5, notes: 1, blog: 7 },
  focus: [`blog`],
  mode: `share`,
  waitHours: 6,
}

interface World {
  sql: postgres.Sql
  app: postgres.Sql
  /** An administrator who is a member of the engine's group only. */
  admin: number
  group: string
}

/** Runs `body` on a fresh schema holding {@link HOST_FULL}, set by the host. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const root = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_priorities_scope_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await root`CREATE SCHEMA ${root(schema)}`
    await applyMigrations(sql)
    for (const name of HOST_FULL.order) {
      await sql`INSERT INTO projects_added (name, repo) VALUES (${name}, ${`acme/${name}`})`
    }
    await onAccount(sql, `shop`, `own`)
    await onAccount(sql, `blog`, `own`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    for (const name of CLIENT) await onAccount(sql, name, `client`)
    const admin = await administrator(sql)
    // The host (no scope) sets the full priorities, recorded as the administrator's.
    const expected = await readPriorities(app, NOW)
    const host = { userId: admin, requestId: null }
    expect((await setPriorities(app, HOST_FULL, expected, host, null, NOW)).outcome).toBe(`set`)
    const group = await engineGroup(sql)
    await joinEngineGroup(sql, admin, group)
    await body({ sql, app, admin, group })
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await root`DROP SCHEMA IF EXISTS ${root(schema)} CASCADE`
    await root.end({ timeout: 5 })
  }
}

/** A signed-in administrator, in no group yet. */
async function administrator(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return id
}

/** Everything a set may write, to compare before and after. */
async function written(sql: postgres.Sql) {
  return {
    rows: await sql`
      SELECT project, position, weight, focus_until FROM project_priorities ORDER BY position`,
    policy: await sql`SELECT mode, wait_hours FROM engine_priority_policy`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
  }
}

/** The other group's rows: name, place, weight and end of focus. */
async function clientRows(sql: postgres.Sql) {
  return await sql`
    SELECT project, position, weight, focus_until FROM project_priorities
     WHERE project IN ${sql(CLIENT)} ORDER BY project`
}

/** `engine.priorities.set` as user `id`. */
const set = (world: World, id: number, value: unknown, expected: unknown) =>
  engineCalls(world.app, id, () => NOW)(`engine.priorities.set`, { value, expected })

/** Whether `body` names a project of the other group. */
const namesClient = (body: unknown) => CLIENT.some((name) => JSON.stringify(body).includes(name))

Deno.test(`an administrator in one group moves its projects, and the other group's keep their place, weight and focus`, async () => {
  await withWorld(async (world) => {
    const before = await clientRows(world.sql)
    const answer = await set(world, world.admin, MOVED, VIEW)
    expect(answer.status).toBe(200)
    expect((await readPriorities(world.app, NOW)).order)
      .toEqual([`blog`, `client-site`, `notes`, `shop`, `client-api`])
    expect(await clientRows(world.sql)).toEqual(before)
    expect((await readPriorities(world.app, NOW)).weights).toMatchObject({ shop: 5, blog: 7 })
  })
})

Deno.test(`the answer to a scoped set names no project of another group`, async () => {
  await withWorld(async (world) => {
    const body = await (await set(world, world.admin, MOVED, VIEW)).json()
    expect(body).toEqual({ priorities: MOVED, previous: VIEW })
    expect(namesClient(body)).toBe(false)
  })
})

Deno.test(`a value naming another group's project is 400 PRIORITIES_INVALID, naming none and writing nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const reordered = { ...HOST_FULL, order: [...HOST_FULL.order].reverse() }
    const answer = await set(world, world.admin, reordered, VIEW)
    expect(answer.status).toBe(400)
    const body = await answer.json()
    expect(body.error.reason).toBe(`PRIORITIES_INVALID`)
    expect(namesClient(body)).toBe(false)
    expect(await written(world.sql)).toEqual(before)
  })
})

Deno.test(`a stale expected is 409 PRIORITIES_CHANGED with only the writer's projects in its details`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const answer = await set(world, world.admin, MOVED, { ...VIEW, waitHours: 12 })
    expect(answer.status).toBe(409)
    const body = await answer.json()
    expect(body.error.details).toEqual({ code: `PRIORITIES_CHANGED`, current: VIEW })
    expect(namesClient(body)).toBe(false)
    expect(await written(world.sql)).toEqual(before)
  })
})

Deno.test(`the project list gives a writer the priorities of every group they may choose, not only the selected one`, async () => {
  await withWorld(async (world) => {
    const choices = await readGroupScope(world.app, world.admin, UserRole.ADMIN)
    const rows = { groups: new Set([world.group]), unassigned: false }
    const list = await readProjectList(world.app, NOW, rows, choices)
    expect(list.priorities).toEqual(VIEW)
  })
})

Deno.test(`an administrator who sees every group sets the full priorities as before`, async () => {
  await withWorld(async (world) => {
    await joinEngineGroup(world.sql, world.admin, await otherGroup(world.sql))
    const value: Priorities = {
      order: [`client-api`, `blog`, `shop`, `notes`, `client-site`],
      weights: { shop: 2, "client-site": 0, notes: 4, blog: 1, "client-api": 9 },
      focus: [`notes`],
      mode: `strict`,
      waitHours: 0,
    }
    const answer = await set(world, world.admin, value, HOST_FULL)
    expect(await answer.json()).toEqual({ priorities: value, previous: HOST_FULL })
    expect(await readPriorities(world.app, NOW)).toEqual(value)
  })
})
