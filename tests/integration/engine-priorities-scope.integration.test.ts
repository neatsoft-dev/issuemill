import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import {
  CEILING_SET_EVENT,
  type EngineProjectList,
  LEAD_LIMIT_SET_EVENT,
  LOAD_LIMITS_SET_EVENT,
  PAUSE_SET_EVENT,
  type Priorities,
  PROJECT_LIVE_SET_EVENT,
  RunMode,
} from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { PLAN_ORDER_MAX } from "@server/engine-overview/plan-orders.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { type GroupScope, readGroupScope } from "@server/engine-settings/groups.ts"
import { readPriorities, setPriorities } from "@server/engine-settings/priorities.ts"
import { engineCalls } from "./engine-calls.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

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

const fixture = migratedSchema({ max: 4, appMax: 4 })

/** Runs `body` on a reset schema holding {@link HOST_FULL}, set by the host. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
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
  })
}

/** A signed-in person, an administrator by default, in no group yet. */
async function administrator(sql: postgres.Sql, role = UserRole.ADMIN): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${role} FROM auth_user RETURNING id`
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

/** A done planning run of `repo` that answered `order`. */
async function planRun(sql: postgres.Sql, repo: string, order: string[]): Promise<void> {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result)
    VALUES (${uuidV7()}, ${`plan ${repo}`}, ${RunMode.Plan}, 'opus', 'medium', '/home/u/sync/code',
      600, 1000000, 10, ${NOW}, ${NOW}, ${RunStatus.Done}, ${sql.json({ order })})`
}

/** The planning orders of `list`, repository to issues. */
const plansOf = (list: EngineProjectList) =>
  Object.fromEntries(list.plans!.map((plan) => [plan.repo, plan.order]))

/**
 * Who reads the projects, and the projects whose planning orders, issues and setting changes they
 * get: `shop` is in the engine's group, `client-site` in another, `notes` in none.
 */
const READERS: {
  reader: string
  /** `null`: the host. */
  role: UserRole | null
  groups: ((sql: postgres.Sql) => Promise<string>)[]
  sees: string[]
}[] = [
  { reader: `the host`, role: null, groups: [], sees: [`client-site`, `notes`, `shop`] },
  {
    reader: `an administrator in one group`,
    role: UserRole.ADMIN,
    groups: [engineGroup],
    sees: [`notes`, `shop`],
  },
  {
    reader: `an operator in one group`,
    role: UserRole.OPERATOR,
    groups: [engineGroup],
    sees: [`shop`],
  },
  {
    reader: `an administrator in every group`,
    role: UserRole.ADMIN,
    groups: [engineGroup, otherGroup],
    sees: [`client-site`, `notes`, `shop`],
  },
  { reader: `an operator in no group`, role: UserRole.OPERATOR, groups: [], sees: [] },
]

for (const { reader, role, groups, sees } of READERS) {
  Deno.test(`the project list gives ${reader} the planning orders, issues and setting changes of ${sees.join(`, `) || `no project`} only (#1975)`, async () => {
    await withWorld(async ({ sql, app }) => {
      const projects = [`client-site`, `notes`, `shop`]
      for (const name of projects) {
        await planRun(sql, `acme/${name}`, projects.map((ref) => `acme/${ref}#1`))
        for (const kind of [LEAD_LIMIT_SET_EVENT, PROJECT_LIVE_SET_EVENT]) {
          await sql`INSERT INTO audit_events (event_kind, details)
            VALUES (${kind}, ${sql.json({ project: name })})`
        }
      }
      for (const kind of [PAUSE_SET_EVENT, CEILING_SET_EVENT, LOAD_LIMITS_SET_EVENT]) {
        await sql`INSERT INTO audit_events (event_kind) VALUES (${kind})`
      }
      let scope: GroupScope | null = null
      if (role !== null) {
        const id = await administrator(sql, role)
        for (const group of groups) await joinEngineGroup(sql, id, await group(sql))
        scope = await readGroupScope(app, id, role)
      }
      const list = await readProjectList(app, NOW, scope)
      const order = sees.map((name) => `acme/${name}#1`)
      expect(plansOf(list)).toEqual(Object.fromEntries(sees.map((name) => [`acme/${name}`, order])))
      const { leadLimit, live, ...engineWide } = list.changes!
      expect({ leadLimit: Object.keys(leadLimit).sort(), live: Object.keys(live).sort() })
        .toEqual({ leadLimit: sees, live: sees })
      const change = { at: expect.any(String), by: null, engine: true }
      expect(engineWide).toEqual({ pause: change, ceiling: change, loadLimits: change })
    })
  })
}

Deno.test(`a planning order whose issues are all of another group's projects stays, empty`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    await planRun(sql, `acme/shop`, [`acme/client-site#1`, `acme/client-api#2`])
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(plansOf(await readProjectList(app, NOW, scope))).toEqual({ "acme/shop": [] })
  })
})

Deno.test(`a repository or issue written in other letter case counts as its project`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    await planRun(sql, `acme/Client-Site`, [`acme/shop#1`])
    await planRun(sql, `acme/Shop`, [`acme/CLIENT-API#1`, `acme/SHOP#2`, `acme/Client-Site#3`])
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    // An operator sees no project of no group, so a name that matched none would be hidden.
    for (const reader of [scope, { ...scope, unassigned: false }]) {
      expect(plansOf(await readProjectList(app, NOW, reader))).toEqual({
        "acme/Shop": [`acme/SHOP#2`],
      })
    }
  })
})

Deno.test(`of two projects that differ only in letter case, each planning order counts as its own`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    await onAccount(sql, `Shop`, `client`)
    await onAccount(sql, `Client-Site`, `own`)
    const refs = [`acme/shop#1`, `acme/Shop#2`, `acme/client-site#3`, `acme/Client-Site#4`]
    // This spelling is no project's own, and one of the two it may mean is hidden.
    await planRun(sql, `acme/blog`, [...refs, `acme/CLIENT-SITE#5`])
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(plansOf(await readProjectList(app, NOW, scope)))
      .toEqual({ "acme/blog": [`acme/shop#1`, `acme/Client-Site#4`] })
  })
})

Deno.test(`a project of no group shows only to who sees it and every project whose name differs only in letter case`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    for (const name of [`Shop`, `Client-Site`]) {
      await sql`INSERT INTO projects_added (name, repo) VALUES (${name}, ${`acme/${name}`})`
    }
    const refs = [`acme/shop#1`, `acme/Shop#2`, `acme/client-site#3`, `acme/Client-Site#4`]
    await planRun(sql, `acme/blog`, refs)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    const shown = async (reader: GroupScope) =>
      plansOf(await readProjectList(app, NOW, reader))[`acme/blog`]
    expect(await shown({ ...scope, unassigned: false })).toEqual([`acme/shop#1`])
    expect(await shown(scope)).toEqual([`acme/shop#1`, `acme/Shop#2`])
  })
})

Deno.test(`more than ${PLAN_ORDER_MAX} hidden issues before a visible one do not push it out`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    const hidden = Array.from({ length: PLAN_ORDER_MAX + 1 }, (_, n) => `acme/client-site#${n + 1}`)
    await planRun(sql, `acme/shop`, [...hidden, `acme/shop#1`])
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(plansOf(await readProjectList(app, NOW, scope)))
      .toEqual({ "acme/shop": [`acme/shop#1`] })
  })
})

Deno.test(`the planning orders and setting changes follow every group the reader may choose, not only the selected one`, async () => {
  await withWorld(async ({ sql, app, admin, group }) => {
    await joinEngineGroup(sql, admin, await otherGroup(sql))
    await planRun(sql, `acme/client-site`, [`acme/client-site#1`, `acme/shop#2`])
    await sql`INSERT INTO audit_events (event_kind, details)
      VALUES (${LEAD_LIMIT_SET_EVENT}, ${sql.json({ project: `client-site` })})`
    const choices = await readGroupScope(app, admin, UserRole.ADMIN)
    const rows = { groups: new Set([group]), unassigned: false }
    const list = await readProjectList(app, NOW, rows, choices)
    expect(plansOf(list)).toEqual({ "acme/client-site": [`acme/client-site#1`, `acme/shop#2`] })
    expect(Object.keys(list.changes!.leadLimit)).toEqual([`client-site`])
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
