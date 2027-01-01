import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserMFAStatus, UserRole } from "@domain/identity"
import {
  CEILING_SET_EVENT,
  LOAD_LIMITS_SET_EVENT,
  type LoadLimits,
  type Priorities,
  PRIORITIES_SET_EVENT,
  PROJECT_CHECKS_SET_EVENT,
  PROJECT_LIVE_SET_EVENT,
  PROJECT_STOP_SET_EVENT,
} from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { readCeiling, readLoadLimits, readPriorities } from "@server/engine-settings/+lib.ts"
import { checkRules, liveProjects } from "@server/engine-queue/+lib.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  crossSiteHeaders,
  sameOriginWithoutCookieHeaders,
} from "../../apps/api/_testing/mutation-requests.ts"
import { type EngineCallOptions, engineCalls } from "./engine-calls.ts"
import { engineGroup, joinEngineGroup, onAccount } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Setting a project live or back to shadow mode (`engine.project.live`), stopping a project or
 * clearing its stop (`engine.project.stop`), setting the engine's own
 * lead ceiling (`engine.ceiling.set`), docs/engine-projects.md, and its own load-hold limit
 * (`engine.load_limits.set`) and project priorities (`engine.priorities.set`), docs/queue-limits.md,
 * on a real Postgres with every
 * migration applied: what each set writes, what each refusal leaves untouched and who may set.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)

type Call = ReturnType<typeof engineCalls>

/** What each test works with: both clients, an administrator, its calls and the notices so far. */
interface World {
  sql: postgres.Sql
  app: postgres.Sql
  admin: number
  call: (name: string, payload: unknown, options?: EngineCallOptions) => ReturnType<Call>
  notices: () => Promise<unknown[]>
}

const fixture = migratedSchema({ max: 4, appMax: 4 })

Deno.test(`live settings ignore later mirror writes even before the first edit`, async () => {
  await withWorld(async ({ sql }) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES
      ('max_leads', '3'), ('cpu_pressure_percent', '70')`
    await sql`INSERT INTO engine_project_priorities (project, weight, updated_at)
      VALUES ('dotfiles', 7, now())`
    expect(await readCeiling(sql)).toBe(0)
    expect(await readLoadLimits(sql)).toEqual(DEFAULTS)
    expect((await readPriorities(sql)).weights.dotfiles).toBe(1)
  })
})

/** Runs `body` on a reset schema where `dotfiles` has a page and no `queue_projects` row. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  await fixture.withSchema(async (sql, app, schema) => {
    const settings = buildPostgresOptions(requireDbConnection())
    const listener = postgres({ ...settings, database: schema, max: 1, onnotice: () => {} })
    try {
      await sql`INSERT INTO projects_added (name, repo) VALUES ('dotfiles', 'acme/dotfiles')`
      const seen: { changed: number; schema: string }[] = []
      // Only this schema's hints: integration files running in parallel announce on the same channel.
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        const notice = JSON.parse(payload)
        if (notice.schema === schema) seen.push(notice)
      })
      /** Every notice so far: once a marker sent now arrives, every earlier commit's has too. */
      const notices = async () => {
        const marker = { changed: -1, schema }
        await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, ${JSON.stringify(marker)})`
        const deadline = Date.now() + 5000
        while (!seen.some((notice) => notice.changed === -1)) {
          if (Date.now() > deadline) throw new Error(`the marker notice never arrived`)
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        const found = seen.filter((notice) => notice.changed !== -1)
        seen.length = 0
        return found
      }
      const id = await account(sql, UserRole.ADMIN)
      const call = engineCalls(app, id, () => NOW)
      await body({ sql, app, admin: id, call, notices })
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
}

/** A signed-in account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${role} FROM auth_user RETURNING id`
  return id
}

/** Everything either set may write, to compare before and after a call that must write nothing. */
async function written(sql: postgres.Sql) {
  return {
    projects: await sql`
      SELECT project, shadow, required_checks, merge_without_ci FROM queue_projects ORDER BY project`,
    ceiling: await sql`SELECT max_leads, updated_by FROM engine_ceiling`,
    loadLimits: await sql`SELECT * FROM engine_load_limits`,
    priorities: await sql`SELECT * FROM project_priorities ORDER BY project`,
    policy: await sql`SELECT * FROM engine_priority_policy`,
    stops: await sql`SELECT * FROM project_stops ORDER BY project`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    meta: await sql`SELECT * FROM engine_meta ORDER BY key`,
  }
}

/** The audit rows of `event`, oldest first. */
const audits = (sql: postgres.Sql, event: string) =>
  sql`
    SELECT actor_user_id, request_id, entity_type, details
    FROM audit_events WHERE event_kind = ${event} ORDER BY id`

const live = (name: unknown, value: unknown) => ({ name, live: value })
const ceiling = (value: unknown, expected: unknown) => ({ value, expected })
const limits = (value: unknown, expected: unknown) => ({ value, expected })
const stop = (value: unknown, expected: unknown) => ({ name: `dotfiles`, value, expected })

/** The default CPU limit: what a schema with no limits set anywhere reads. */
const DEFAULTS: LoadLimits = { pressure: 40 }
const BUSIER: LoadLimits = { pressure: 60 }

Deno.test(`an administrator sets dotfiles live and back to shadow, with an audit row and a notice each time`, async () => {
  await withWorld(async (world) => {
    const on = await world.call(`engine.project.live`, live(`dotfiles`, true))
    expect(on.status).toBe(200)
    expect(await on.json()).toEqual({ name: `dotfiles`, live: true, previous: false })
    expect([...await liveProjects(world.sql)]).toEqual([`dotfiles`])

    const off = await world.call(`engine.project.live`, live(`dotfiles`, false))
    expect(await off.json()).toEqual({ name: `dotfiles`, live: false, previous: true })
    expect([...await liveProjects(world.sql)]).toEqual([])
    expect(await world.sql`SELECT project, shadow FROM queue_projects WHERE project = 'dotfiles'`)
      .toEqual([{ project: `dotfiles`, shadow: true }])

    const row = (old: boolean, next: boolean) => ({
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `project`,
      details: { project: `dotfiles`, old, new: next },
    })
    expect(await audits(world.sql, PROJECT_LIVE_SET_EVENT)).toEqual([
      row(false, true),
      row(true, false),
    ])
    expect(await world.notices()).toHaveLength(2)
  })
})

Deno.test(`setting a project to the state it is in writes nothing and answers 200`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const response = await world.call(`engine.project.live`, live(`dotfiles`, false))
    expect(await response.json()).toEqual({ name: `dotfiles`, live: false, previous: false })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a project without a page is 404 and an invalid body is 400, and neither writes anything`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    expect((await world.call(`engine.project.live`, live(`ghost`, true))).status).toBe(404)
    const invalid = await world.call(`engine.project.live`, live(`dotfiles`, `yes`))
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error.reason).toBe(`PROJECT_LIVE_INVALID`)
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

const checks = (name: unknown, required: unknown, withoutCi: unknown) => ({
  name,
  required,
  withoutCi,
})

// A fresh database registers no `ringmaster`, so the migrations leave it no checks rule
// (spy4x/issuemill#873); engine-safe-first-night covers an installation that registers it.
Deno.test(`a fresh database lists no project's checks rule and no live project`, async () => {
  await withWorld(async (world) => {
    expect(await checkRules(world.sql)).toEqual(new Map())
    expect([...await liveProjects(world.sql)]).toEqual([])
  })
})

Deno.test(`an administrator sets a project's required checks and merge without CI, with an audit row and a notice, keeping it in shadow`, async () => {
  await withWorld(async (world) => {
    const set = await world.call(`engine.project.checks`, checks(`dotfiles`, [`ci`, `ci`], false))
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({
      name: `dotfiles`,
      required: [`ci`],
      withoutCi: false,
      merging: false,
      previous: { required: [], withoutCi: false, merging: false },
    })
    const none = await world.call(`engine.project.checks`, checks(`dotfiles`, [], true))
    expect((await none.json()).previous).toEqual({
      required: [`ci`],
      withoutCi: false,
      merging: false,
    })

    expect((await checkRules(world.sql)).get(`dotfiles`)).toEqual({
      required: [],
      withoutCi: true,
      merging: false,
    })
    expect([...await liveProjects(world.sql)]).toEqual([])
    const row = (old: unknown, next: unknown) => ({
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `project`,
      details: { project: `dotfiles`, old, new: next },
    })
    expect(await audits(world.sql, PROJECT_CHECKS_SET_EVENT)).toEqual([
      row({ required: [], withoutCi: false, merging: false }, {
        required: [`ci`],
        withoutCi: false,
        merging: false,
      }),
      row({ required: [`ci`], withoutCi: false, merging: false }, {
        required: [],
        withoutCi: true,
        merging: false,
      }),
    ])
    expect(await world.notices()).toHaveLength(2)
  })
})

Deno.test(`the same check rule again, a project without a page and an invalid body write nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const same = await world.call(`engine.project.checks`, checks(`dotfiles`, [], false))
    expect(await same.json()).toMatchObject({ name: `dotfiles`, required: [], withoutCi: false })
    expect((await world.call(`engine.project.checks`, checks(`ghost`, [], true))).status)
      .toBe(404)
    const invalid = await world.call(`engine.project.checks`, checks(`dotfiles`, [``], false))
    expect(invalid.status).toBe(400)
    expect((await invalid.json()).error.reason).toBe(`PROJECT_CHECKS_INVALID`)
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`an administrator sets the lead ceiling with its audit row, and 0 takes it off`, async () => {
  await withWorld(async (world) => {
    const set = await world.call(`engine.ceiling.set`, ceiling(2, 0))
    expect(await set.json()).toEqual({ ceiling: 2, previous: 0 })
    expect(await readCeiling(world.sql)).toBe(2)

    const off = await world.call(`engine.ceiling.set`, ceiling(0, 2))
    expect(await off.json()).toEqual({ ceiling: 0, previous: 2 })
    expect(await world.sql`SELECT max_leads, updated_by FROM engine_ceiling`)
      .toEqual([{ max_leads: 0, updated_by: world.admin }])

    const row = (old: number, next: number) => ({
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `engine`,
      details: { old, new: next },
    })
    expect(await audits(world.sql, CEILING_SET_EVENT)).toEqual([row(0, 2), row(2, 0)])
    expect(await world.notices()).toHaveLength(2)
  })
})

Deno.test(`a stale expected is 409 CEILING_CHANGED writing nothing`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (3, ${world.admin})`
    const before = await written(world.sql)

    const stale = await world.call(`engine.ceiling.set`, ceiling(2, 0))
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `CEILING_CHANGED`,
      details: { code: `CEILING_CHANGED`, current: 3 },
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`with no ceiling anywhere a set of 0 stores an own 0, with no audit row or notice`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const none = await world.call(`engine.ceiling.set`, ceiling(0, 5))
    expect(await none.json()).toEqual({ ceiling: 0, previous: 0 })
    expect(await written(world.sql))
      .toEqual({ ...before, ceiling: [{ max_leads: 0, updated_by: world.admin }] })
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a set equal to the own ceiling writes nothing, whatever expected says`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_meta (key, value) VALUES ('max_leads', '5')`
    // Set by someone else, so a rewrite of the row would show in `updated_by`.
    const other = await account(world.sql, UserRole.ADMIN)
    await world.sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (3, ${other})`
    const before = await written(world.sql)

    const equal = await world.call(`engine.ceiling.set`, ceiling(3, 0))
    expect(await equal.json()).toEqual({ ceiling: 3, previous: 3 })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`an administrator sets the CPU limit over the default, with who set them, one audit row and one notice`, async () => {
  await withWorld(async (world) => {
    // No own row yet: `expected` holds the default.
    const set = await world.call(`engine.load_limits.set`, limits(BUSIER, DEFAULTS))
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({ limits: BUSIER, previous: DEFAULTS })
    expect(await readLoadLimits(world.sql)).toEqual(BUSIER)
    expect(
      await world.sql`SELECT pressure, updated_by FROM engine_load_limits`,
    ).toEqual([{ pressure: 60, updated_by: world.admin }])
    expect(await audits(world.sql, LOAD_LIMITS_SET_EVENT)).toEqual([{
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `engine`,
      details: { old: DEFAULTS, new: BUSIER },
    }])
    expect(await world.notices()).toHaveLength(1)
    // A second set updates the one row.
    const back = await world.call(`engine.load_limits.set`, limits(DEFAULTS, BUSIER))
    expect(await back.json()).toEqual({ limits: DEFAULTS, previous: BUSIER })
    expect(await world.sql`SELECT count(*)::int AS rows FROM engine_load_limits`)
      .toEqual([{ rows: 1 }])
  })
})

Deno.test(`a set to the CPU limit in force writes nothing`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_load_limits (pressure, updated_by)
      VALUES (70, ${world.admin})`
    const own = { pressure: 70 }
    expect(await readLoadLimits(world.sql)).toEqual(own)
    const before = await written(world.sql)

    const same = await world.call(`engine.load_limits.set`, limits(own, BUSIER))
    expect(same.status).toBe(200)
    expect(await same.json()).toEqual({ limits: own, previous: own })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a stale expected is 409 LOAD_LIMITS_CHANGED with the limit now, writing nothing`, async () => {
  await withWorld(async (world) => {
    await world.sql`INSERT INTO engine_load_limits (pressure, updated_by)
      VALUES (70, ${world.admin})`
    const before = await written(world.sql)
    const stale = await world.call(`engine.load_limits.set`, limits(BUSIER, DEFAULTS))
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `LOAD_LIMITS_CHANGED`,
      details: {
        code: `LOAD_LIMITS_CHANGED`,
        current: { pressure: 70 },
      },
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a CPU limit out of range, not whole, missing or with an extra key is 400 LOAD_LIMITS_INVALID, writing nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    for (
      const payload of [
        limits({ pressure: 101 }, DEFAULTS),
        limits({ pressure: 2.5 }, DEFAULTS),
        limits({}, DEFAULTS),
        limits({ ...BUSIER, ci: 8 }, DEFAULTS),
        limits(BUSIER, { pressure: -1 }),
        { value: BUSIER, expected: DEFAULTS, more: true },
      ]
    ) {
      const response = await world.call(`engine.load_limits.set`, payload)
      expect(response.status, JSON.stringify(payload)).toBe(400)
      expect((await response.json()).error.reason).toBe(`LOAD_LIMITS_INVALID`)
    }
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

/** The priorities a schema with `dotfiles` and `seed` registered and nothing set anywhere reads. */
const PRIORITY_DEFAULTS: Priorities = {
  order: [`dotfiles`, `seed`],
  weights: { dotfiles: 1, seed: 1 },
  waitHours: 6,
}
/** Seed first, both weights and the longest wait changed. */
const SEED_FIRST: Priorities = {
  order: [`seed`, `dotfiles`],
  weights: { dotfiles: 3, seed: 10 },
  waitHours: 0,
}
const priorities = (value: unknown, expected: unknown) => ({ value, expected })

/** An old name with the same verified id as seed, beside independent dotfiles. */
async function renamed(sql: postgres.Sql) {
  await sql`INSERT INTO projects_added (name, repo) VALUES ('old', 'acme/old')`
  await sql`INSERT INTO queue_projects (project, shadow, repo_id, updated_at)
    VALUES ('seed', false, 11, now()), ('old', true, 11, now()), ('dotfiles', true, 12, now())`
}

Deno.test(`a renamed project refuses every setting on the stale page without side effects`, async () => {
  await withSeed(async ({ sql, call, notices, admin }) => {
    await joinEngineGroup(sql, admin)
    await sql`INSERT INTO engine_accounts (account) VALUES ('main')`
    await renamed(sql)
    const before = await written(sql)
    const statuses = []
    for (
      const [setting, payload] of Object.entries({
        review: { on: true },
        checks: checks(`old`, [`ci`], false),
        stop: { value: `paused`, expected: null },
        "lead-limit": { value: 3, expected: 0 },
        account: { value: `other`, expected: `main` },
        group: { group: await engineGroup(sql), account: `main`, expected: null },
        live: { live: true },
      })
    ) {
      statuses.push((await call(`engine.project.${setting}`, { name: `old`, ...payload })).status)
    }
    expect(statuses).toEqual([404, 404, 404, 404, 404, 404, 404])
    expect(await written(sql)).toEqual(before)
    expect(await notices()).toEqual([])
  })
})

Deno.test(`a renamed project keeps the live account, order and weights across retries`, async () => {
  await withSeed(async ({ sql, call, notices, admin }) => {
    await joinEngineGroup(sql, admin)
    await onAccount(sql, `seed`, `main`)
    const set = (value: Priorities, expected: Priorities) =>
      call(`engine.priorities.set`, priorities(value, expected))
    expect((await set(SEED_FIRST, PRIORITY_DEFAULTS)).status).toBe(200)
    await renamed(sql)
    await notices()
    const before = await written(sql)
    const stale = {
      ...SEED_FIRST,
      order: [`old`, `seed`, `dotfiles`],
      weights: { ...SEED_FIRST.weights, old: 8 },
    }
    expect((await set(stale, await readPriorities(sql))).status).toBe(400)
    expect((await set(SEED_FIRST, PRIORITY_DEFAULTS)).status).toBe(200)
    expect((await call(`engine.project.live`, live(`seed`, true))).status).toBe(200)
    expect(await readPriorities(sql)).toEqual(SEED_FIRST)
    expect(await sql`SELECT project, account FROM project_accounts`).toEqual([{
      project: `seed`,
      account: `main`,
    }])
    expect(await written(sql)).toEqual(before)
    expect(await notices()).toEqual([])
  })
})

Deno.test(`a renamed project can resume under its own name alone after going to shadow`, async () => {
  await withSeed(async ({ sql, call, admin }) => {
    await joinEngineGroup(sql, admin)
    await renamed(sql)
    await onAccount(sql, `seed`, `main`)
    expect((await call(`engine.project.live`, live(`seed`, false))).status).toBe(200)
    const results = await Promise.all(
      [`old`, `seed`].map((name) => call(`engine.project.live`, live(name, true))),
    )
    expect(results.map((r) => r.status)).toEqual([404, 200])
    expect([...await liveProjects(sql)]).toEqual([`seed`])
  })
})

Deno.test(`a renamed project with ambiguous registrations refuses unsafe writes but can stop`, async () => {
  await withSeed(async ({ sql, call }) => {
    await renamed(sql)
    await sql`UPDATE queue_projects SET shadow = true WHERE project = 'seed'`
    const start = await call(`engine.project.live`, live(`seed`, true))
    await sql`UPDATE queue_projects SET shadow = false WHERE repo_id = 11`
    const edit = await call(`engine.project.review`, { name: `old`, on: true })
    expect((await call(`engine.project.live`, live(`old`, false))).status).toBe(200)
    expect([edit.status, start.status]).toEqual([404, 404])
  })
})

/** A world with `seed` registered beside `dotfiles`. */
const withSeed = (body: (world: World) => Promise<void>) =>
  withWorld(async (world) => {
    await world.sql`INSERT INTO projects_added (name, repo) VALUES ('seed', 'spy4x/seed')`
    await body(world)
  })

/** The own priority rows, first first, and the policy row. */
const ownPriorities = async (sql: postgres.Sql) => ({
  rows: await sql`
    SELECT project, position, weight, updated_by
      FROM project_priorities ORDER BY position`,
  policy: await sql`SELECT wait_hours, updated_by FROM engine_priority_policy`,
})

Deno.test(`an administrator sets the priorities over the mirrored ones, with every row, who set them, one audit row and one notice`, async () => {
  await withSeed(async (world) => {
    const set = await world.call(`engine.priorities.set`, priorities(SEED_FIRST, PRIORITY_DEFAULTS))
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({ priorities: SEED_FIRST, previous: PRIORITY_DEFAULTS })
    expect(await readPriorities(world.sql)).toEqual(SEED_FIRST)
    expect(await ownPriorities(world.sql)).toEqual({
      rows: [
        { project: `seed`, position: 0, weight: 10, updated_by: world.admin },
        { project: `dotfiles`, position: 1, weight: 3, updated_by: world.admin },
      ],
      policy: [{ wait_hours: 0, updated_by: world.admin }],
    })
    expect(await audits(world.sql, PRIORITIES_SET_EVENT)).toEqual([{
      actor_user_id: world.admin,
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      entity_type: `engine`,
      details: { old: PRIORITY_DEFAULTS, new: SEED_FIRST },
    }])
    expect(await world.notices()).toHaveLength(1)
  })
})

Deno.test(`a set gives a project known only from a lead limit its weight, saved in its own row`, async () => {
  await withSeed(async (world) => {
    await world.sql`
      INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES ('servers', 1, 1)`
    const current: Priorities = {
      ...PRIORITY_DEFAULTS,
      order: [`dotfiles`, `seed`, `servers`],
      weights: { dotfiles: 1, seed: 1, servers: 1 },
    }
    expect(await readPriorities(world.sql)).toEqual(current)
    const value: Priorities = {
      ...current,
      order: [`servers`, `dotfiles`, `seed`],
      weights: { dotfiles: 1, seed: 1, servers: 3 },
    }
    const set = await world.call(`engine.priorities.set`, priorities(value, current))
    expect(set.status).toBe(200)
    expect(await readPriorities(world.sql)).toEqual(value)
    expect((await ownPriorities(world.sql)).rows[0]).toEqual({
      project: `servers`,
      position: 0,
      weight: 3,
      updated_by: world.admin,
    })
  })
})

Deno.test(`priorities set to the ones in force write nothing and answer 200, whatever expected says`, async () => {
  await withSeed(async (world) => {
    const before = await written(world.sql)
    const same = await world.call(
      `engine.priorities.set`,
      priorities(PRIORITY_DEFAULTS, SEED_FIRST),
    )
    expect(same.status).toBe(200)
    expect(await same.json()).toEqual({
      priorities: PRIORITY_DEFAULTS,
      previous: PRIORITY_DEFAULTS,
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a stale expected is 409 PRIORITIES_CHANGED with the priorities now, writing nothing`, async () => {
  await withSeed(async (world) => {
    await world.call(`engine.priorities.set`, priorities(SEED_FIRST, PRIORITY_DEFAULTS))
    await world.notices()
    const before = await written(world.sql)
    const stale = await world.call(
      `engine.priorities.set`,
      priorities({ ...PRIORITY_DEFAULTS, waitHours: 12 }, PRIORITY_DEFAULTS),
    )
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `PRIORITIES_CHANGED`,
      details: { code: `PRIORITIES_CHANGED`, current: SEED_FIRST },
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`priorities that miss, repeat or add a project, or break a bound, are 400 PRIORITIES_INVALID, writing nothing`, async () => {
  await withSeed(async (world) => {
    const before = await written(world.sql)
    const { waitHours: _, ...missing } = SEED_FIRST
    const weighted = (weights: unknown) => priorities({ ...SEED_FIRST, weights }, PRIORITY_DEFAULTS)
    const ordered = (order: unknown) => priorities({ ...SEED_FIRST, order }, PRIORITY_DEFAULTS)
    for (
      const payload of [
        ordered([`seed`]),
        ordered([`seed`, `dotfiles`, `shop`]),
        ordered([`seed`, `seed`]),
        ordered([`seed`, `dotfiles`, `seed`]),
        weighted({ dotfiles: 3, seed: 11 }),
        weighted({ dotfiles: 3, seed: -1 }),
        weighted({ dotfiles: 3, seed: 1.5 }),
        weighted({ dotfiles: 3 }),
        weighted({ dotfiles: 3, seed: 1, shop: 1 }),
        priorities({ ...SEED_FIRST, waitHours: 49 }, PRIORITY_DEFAULTS),
        priorities({ ...SEED_FIRST, focus: [], mode: `share` }, PRIORITY_DEFAULTS),
        priorities(missing, PRIORITY_DEFAULTS),
        priorities({ ...SEED_FIRST, extra: 1 }, PRIORITY_DEFAULTS),
        { value: SEED_FIRST, expected: PRIORITY_DEFAULTS, more: true },
      ]
    ) {
      const response = await world.call(`engine.priorities.set`, payload)
      expect(response.status, JSON.stringify(payload)).toBe(400)
      expect((await response.json()).error.reason).toBe(`PRIORITIES_INVALID`)
    }
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

for (const role of [UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR]) {
  Deno.test(`role ${role} is 403 ENGINE_ADMIN_ONLY on every set, the priorities' too, and writes nothing`, async () => {
    await withWorld(async (world) => {
      const call = engineCalls(world.app, await account(world.sql, role), () => NOW)
      const before = await written(world.sql)
      for (
        const [name, payload] of [
          [`engine.project.live`, live(`dotfiles`, true)],
          [`engine.ceiling.set`, ceiling(2, 0)],
          [`engine.load_limits.set`, limits(BUSIER, DEFAULTS)],
          [`engine.priorities.set`, priorities(SEED_FIRST, PRIORITY_DEFAULTS)],
          [`engine.priorities.set`, priorities(SEED_FIRST, PRIORITY_DEFAULTS)],
        ] as const
      ) {
        const response = await call(name, payload)
        expect(response.status, name).toBe(403)
        expect((await response.json()).error.reason, name).toBe(`ENGINE_ADMIN_ONLY`)
      }
      expect(await written(world.sql)).toEqual(before)
      expect(await world.notices()).toEqual([])
    })
  })
}

/** The audit row of a stop set by the administrator, from `old` to `next`. */
const stopAudit = (world: World, old: string | null, next: string | null) => ({
  actor_user_id: world.admin,
  request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  entity_type: `project`,
  details: { project: `dotfiles`, old, new: next },
})

Deno.test(`an administrator stops dotfiles, changes the reason and clears the stop, with who set it, an audit row and a notice each time`, async () => {
  await withWorld(async (world) => {
    const on = await world.call(`engine.project.stop`, stop(`broken CI`, null))
    expect(on.status).toBe(200)
    expect(await on.json()).toEqual({ name: `dotfiles`, reason: `broken CI`, previous: null })
    expect(await world.sql`SELECT project, reason, updated_by FROM project_stops`)
      .toEqual([{ project: `dotfiles`, reason: `broken CI`, updated_by: world.admin }])

    const other = await world.call(`engine.project.stop`, stop(`owner away`, `broken CI`))
    expect(await other.json()).toEqual({
      name: `dotfiles`,
      reason: `owner away`,
      previous: `broken CI`,
    })
    expect(await world.sql`SELECT reason FROM project_stops`).toEqual([{ reason: `owner away` }])

    const off = await world.call(`engine.project.stop`, stop(null, `owner away`))
    expect(await off.json()).toEqual({ name: `dotfiles`, reason: null, previous: `owner away` })
    expect(await world.sql`SELECT * FROM project_stops`).toEqual([])

    expect(await audits(world.sql, PROJECT_STOP_SET_EVENT)).toEqual([
      stopAudit(world, null, `broken CI`),
      stopAudit(world, `broken CI`, `owner away`),
      stopAudit(world, `owner away`, null),
    ])
    expect(await world.notices()).toHaveLength(3)
  })
})

Deno.test(`a stop set to the reason it has, or a clear of no stop, writes nothing and answers 200`, async () => {
  await withWorld(async (world) => {
    const empty = await written(world.sql)
    const none = await world.call(`engine.project.stop`, stop(null, null))
    expect(await none.json()).toEqual({ name: `dotfiles`, reason: null, previous: null })
    expect(await written(world.sql)).toEqual(empty)
    expect(await world.notices()).toEqual([])

    await world.call(`engine.project.stop`, stop(`broken CI`, null))
    await world.notices()
    const before = await written(world.sql)
    const same = await world.call(`engine.project.stop`, stop(`broken CI`, `broken CI`))
    expect(await same.json()).toEqual({
      name: `dotfiles`,
      reason: `broken CI`,
      previous: `broken CI`,
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a stale expected is 409 PROJECT_STOP_CHANGED with the reason now or null, writing nothing`, async () => {
  await withWorld(async (world) => {
    const unset = await world.call(`engine.project.stop`, stop(`broken CI`, `x`))
    expect(unset.status).toBe(409)
    expect((await unset.json()).error).toMatchObject({
      reason: `PROJECT_STOP_CHANGED`,
      details: { code: `PROJECT_STOP_CHANGED`, current: null },
    })
    expect((await written(world.sql)).stops).toEqual([])

    await world.call(`engine.project.stop`, stop(`broken CI`, null))
    await world.notices()
    const before = await written(world.sql)
    const stale = await world.call(`engine.project.stop`, stop(`owner away`, null))
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `PROJECT_STOP_CHANGED`,
      details: { code: `PROJECT_STOP_CHANGED`, current: `broken CI` },
    })
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`a stop of a project without a page is 404 and an invalid reason or body is 400 PROJECT_STOP_INVALID, writing nothing`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const ghost = { name: `ghost`, value: `broken CI`, expected: null }
    expect((await world.call(`engine.project.stop`, ghost)).status).toBe(404)
    const bodies: unknown[] = [
      stop(``, null),
      stop(`   `, null),
      stop(`x`.repeat(301), null),
      stop(`a\0b`, null),
      stop(5, null),
      { name: `dotfiles`, value: `broken CI` },
      { name: `dotfiles`, value: `broken CI`, expected: null, until: null },
    ]
    for (const body of bodies) {
      const response = await world.call(`engine.project.stop`, body)
      expect(response.status, JSON.stringify(body).slice(0, 60)).toBe(400)
      expect((await response.json()).error.reason).toBe(`PROJECT_STOP_INVALID`)
    }
    expect(await written(world.sql)).toEqual(before)
    expect(await world.notices()).toEqual([])
  })
})

Deno.test(`without the second factor (401), cross-site (403) or signed out (401), no set writes anything, the priorities' neither`, async () => {
  await withWorld(async (world) => {
    const before = await written(world.sql)
    const pending = engineCalls(
      world.app,
      world.admin,
      () => NOW,
      buildAuthData({
        user: { id: world.admin, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
        session: { secondFactor: SecondFactorStatus.Pending },
      }),
    )
    const signedOut = engineCalls(world.app, null, () => NOW)
    const cookieless = { headers: sameOriginWithoutCookieHeaders }
    for (
      const [name, payload] of [
        [`engine.project.live`, live(`dotfiles`, true)],
        [`engine.project.stop`, stop(`broken CI`, null)],
        [`engine.ceiling.set`, ceiling(2, 0)],
        [`engine.load_limits.set`, limits(BUSIER, DEFAULTS)],
        [`engine.priorities.set`, priorities(SEED_FIRST, PRIORITY_DEFAULTS)],
      ] as const
    ) {
      expect((await pending(name, payload)).status, name).toBe(401)
      expect((await world.call(name, payload, { headers: crossSiteHeaders })).status, name)
        .toBe(403)
      expect((await signedOut(name, payload, cookieless)).status, name).toBe(401)
    }
    expect(await written(world.sql)).toEqual(before)
  })
})
