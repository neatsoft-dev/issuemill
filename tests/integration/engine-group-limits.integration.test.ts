import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { GROUP_LIMIT_SET_EVENT } from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import {
  readAccountGroupHold,
  readAccountGroups,
  readGroupHolds,
  readGroupScope,
  readHeldGroups,
  readLimitsSum,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import { readBanner } from "@server/engine-overview/banner.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import { engineCalls } from "./engine-calls.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  joinEngineGroup,
  onAccount,
  OTHER_GROUP,
  otherGroup,
} from "./engine-groups.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * Each group's daily limit (docs/engine-budget.md, "A group's daily limit"), on a real Postgres:
 * the migration that gives every existing group the engine-wide budget in force, a new group's
 * limit of 0, what Limits reads, and `engine.group.limit` with its role, scope, conflict, audit
 * and Undo. The tick's refusal is in engine-queue.integration.test.ts. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-11-28T10:00:00.000Z`)
const MIGRATION = `t_2026_11_28_005316_group_daily_limits.sql`

/**
 * Runs `body` on a fresh schema with the migrations before {@link MIGRATION} applied, or every
 * migration when `all`: `sql` as the scripts connect, `app` as the API does (camel).
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
  all = true,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_group_limits_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    const names = migrationNames()
    await applyMigrations(sql, all ? names : names.slice(0, names.indexOf(MIGRATION)))
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A person of `role`, as the users table holds them. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

/** A group named `name` owned by `owner`, as the migration before this one leaves it. */
async function group(sql: postgres.Sql, name: string, owner: number): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
    VALUES (${id}, ${name}, ${owner}, ${owner})`
  return id
}

/** Every group's limit and who set it, by group name. */
const limits = (sql: postgres.Sql) =>
  sql`SELECT g.name, l.usd, l.updated_by FROM group_daily_limits l
    JOIN groups g ON g.id = l.group_id ORDER BY g.name`

Deno.test(`the migration gives every existing group the engine-wide budget in force, so tonight runs as before`, async () => {
  const cases: [string, (sql: postgres.Sql) => Promise<unknown>, number][] = [
    [
      `the budget set here`,
      (sql) => sql`INSERT INTO daily_budget (usd, updated_by) VALUES (150, 1)`,
      150,
    ],
    [
      `$300 while a project is live`,
      async (sql) => {
        await sql`INSERT INTO engine_meta (key, value) VALUES ('daily_budget_usd', '120')`
        await sql`INSERT INTO queue_projects (project, shadow, updated_at)
          VALUES ('shop', FALSE, ${NOW})`
      },
      300,
    ],
    [
      `the mirrored budget with no project live`,
      (sql) => sql`INSERT INTO engine_meta (key, value) VALUES ('daily_budget_usd', '120')`,
      120,
    ],
    [
      `$300 for a mirrored budget the pages would refuse`,
      (sql) => sql`INSERT INTO engine_meta (key, value) VALUES ('daily_budget_usd', '1001')`,
      300,
    ],
    [`$300 with nothing set`, () => Promise.resolve(), 300],
  ]
  for (const [name, before, usd] of cases) {
    await withSchema(async (sql) => {
      const owner = await person(sql, UserRole.ADMIN)
      const member = await person(sql, UserRole.VIEWER)
      await group(sql, `Personal`, owner)
      await group(sql, `Client`, member)
      await before(sql)
      await applyMigrations(sql, [MIGRATION])
      expect(await limits(sql), name).toEqual([
        { name: `Client`, usd, updated_by: member },
        { name: `Personal`, usd, updated_by: owner },
      ])
    }, false)
  }
})

Deno.test(`a group made after the migration has a limit of 0: Limits shows it and its projects start nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await person(sql, UserRole.ADMIN)
    const fresh = await group(sql, `Fresh`, admin)
    await joinEngineGroup(sql, admin, fresh)
    // A group with no account runs nothing, so Limits leaves it out.
    await joinEngineGroup(sql, admin, await group(sql, `Empty`, admin))
    await sql`INSERT INTO engine_accounts (account) VALUES ('client')`
    await accountInGroup(sql, `client`, fresh)
    await onAccount(sql, `clientapp`, `client`)

    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect((await readProjectList(app, NOW, scope)).groupLimits).toEqual([
      { id: fresh, name: `Fresh`, limitUsd: 0, todayMicros: 0 },
    ])
    expect([...await readGroupHolds(app, NOW)]).toEqual([
      [`clientapp`, `group Fresh has no daily limit set yet`],
    ])
  })
})

/** Two groups with an account each, `shop` in the engine's and `clientapp` in the other. */
async function twoGroups(sql: postgres.Sql) {
  await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client')`
  await onAccount(sql, `shop`, `neatsoft`)
  const other = await otherGroup(sql)
  await accountInGroup(sql, `client`, other)
  await onAccount(sql, `clientapp`, `client`)
  const admin = await person(sql, UserRole.ADMIN)
  await joinEngineGroup(sql, admin)
  return { admin, mine: await engineGroup(sql), other }
}

/**
 * A run of the new engine on `ref` that started at {@link NOW}, at its estimate of `usd`, on
 * `account` (the column's default, `personal`, which these tests put in no group).
 */
async function runToday(
  sql: postgres.Sql,
  ref: string,
  usd: number,
  account = `personal`,
) {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, status, issue, estimate_micros, account)
    VALUES (${uuidV7()}, ${`lead ${ref}`}, 3, 'opus', 'medium', '/home/u/sync/code', 10800,
      100000000, 99999, ${NOW}, 1, ${ref}, ${usd * 1_000_000}, ${account})`
}

Deno.test(`a run with no project counts against the group of the account it ran on`, async () => {
  await withSchema(async (sql, app) => {
    const { other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${other}`
    // A workspace run: no issue, the code folder as its directory, signed in as the client.
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, status, issue, estimate_micros, account)
      VALUES (${uuidV7()}, 'retro', 2, 'opus', 'medium', '/home/u/sync/code', 10800,
        100000000, 99999, ${NOW}, 1, NULL, 5000000, 'client')`
    expect([...await readGroupHolds(app, NOW)]).toEqual([
      [`clientapp`, `group Client spent $5.00 today, its $5 daily limit`],
    ])
    expect(await readAccountGroupHold(app, `client`, NOW)).toBe(
      `group Client spent $5.00 today, its $5 daily limit`,
    )
    expect(await readAccountGroupHold(app, `neatsoft`, NOW)).toBeNull()
    expect(await readAccountGroupHold(app, `nobody`, NOW)).toBeNull()
  })
})

Deno.test(`a run on another group's account counts against its project's group, not the account's`, async () => {
  await withSchema(async (sql, app) => {
    const { mine, other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id IN (${mine}, ${other})`
    // The project `shop` is on `neatsoft`, but this run of it signed in as the client.
    await runToday(sql, `acme/shop#1`, 5, `client`)
    expect([...await readGroupHolds(app, NOW)]).toEqual([
      [`shop`, `group ${ENGINE_GROUP} spent $5.00 today, its $5 daily limit`],
    ])
    expect(await readAccountGroupHold(app, `client`, NOW)).toBeNull()
  })
})

Deno.test(`a project moved to another group mid-day takes its earlier spend with it`, async () => {
  await withSchema(async (sql, app) => {
    const { mine, other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id IN (${mine}, ${other})`
    await runToday(sql, `acme/shop#1`, 5)
    const held = (name: string) => `group ${name} spent $5.00 today, its $5 daily limit`
    expect([...await readGroupHolds(app, NOW)]).toEqual([[`shop`, held(ENGINE_GROUP)]])

    await onAccount(sql, `shop`, `client`)
    // Sorted: `readProjectGroups` reads the projects in no fixed order.
    expect([...await readGroupHolds(app, NOW)].sort()).toEqual([
      [`clientapp`, held(OTHER_GROUP)],
      [`shop`, held(OTHER_GROUP)],
    ])
  })
})

Deno.test(`a deleted group's projects and accounts start nothing, named by that group, and run again once it is restored`, async () => {
  await withSchema(async (sql, app) => {
    const { other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${other}`
    const client = { account: `client`, group: { id: other, name: OTHER_GROUP } }
    const live = async () => {
      expect((await readProjectGroups(app)).get(`clientapp`)).toEqual(client)
      expect((await readAccountGroups(app)).get(`client`)).toEqual(client.group)
      expect([...await readGroupHolds(app, NOW)]).toEqual([])
      expect(await readAccountGroupHold(app, `client`, NOW)).toBeNull()
    }
    await live()

    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${other}`
    expect((await readProjectGroups(app)).has(`clientapp`)).toBe(false)
    expect((await readAccountGroups(app)).has(`client`)).toBe(false)
    expect([...await readGroupHolds(app, NOW)]).toEqual([
      [`clientapp`, `group ${OTHER_GROUP} was deleted`],
    ])
    expect(await readAccountGroupHold(app, `client`, NOW)).toBe(`group ${OTHER_GROUP} was deleted`)
    // The live group's account and an account in no group stay as they were.
    expect(await readAccountGroupHold(app, `neatsoft`, NOW)).toBeNull()
    expect(await readAccountGroupHold(app, `nobody`, NOW)).toBeNull()

    await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${other}`
    await live()
  })
})

Deno.test(`the limits' sum adds the live groups that own an account, and nothing stops at it`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 200 WHERE group_id = ${mine}`
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${other}`
    // A group with no account runs nothing; a deleted one counts for nothing either.
    const empty = await group(sql, `Empty`, admin)
    await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${empty}, 50, 1)`
    const gone = await group(sql, `Gone`, admin)
    await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${gone}, 70, 1)`
    await accountInGroup(sql, `old`, gone)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${gone}`
    expect(await readLimitsSum(app)).toBe(300)
    // $250 across both groups, over the old $200 budget: each stays under its own limit.
    await runToday(sql, `acme/shop#1`, 150)
    await runToday(sql, `acme/clientapp#1`, 99)
    expect([...await readGroupHolds(app, NOW)]).toEqual([])
  })
})

Deno.test(`a group is held once its spend today reaches its limit above 0, by name, engine-wide; a deleted group or a limit of 0 is not`, async () => {
  await withSchema(async (sql, app) => {
    // No group owns an account yet.
    expect(await readHeldGroups(app, NOW)).toEqual([])
    const { admin, mine, other } = await twoGroups(sql)
    await sql`UPDATE group_daily_limits SET usd = 200 WHERE group_id = ${mine}`
    // A limit of 0 holds the group, but Limits already says it is never set: no alarm here.
    await sql`UPDATE group_daily_limits SET usd = 0 WHERE group_id = ${other}`
    await runToday(sql, `acme/clientapp#1`, 5)
    // A group with no account runs nothing, so it has no spend to hold it.
    const empty = await group(sql, `Empty`, admin)
    await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${empty}, 50, 1)`
    // A deleted group past its limit, through a run with no project on its account.
    const gone = await group(sql, `Gone`, admin)
    await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${gone}, 70, 1)`
    await accountInGroup(sql, `old`, gone)
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, status, issue, estimate_micros, account)
      VALUES (${uuidV7()}, 'retro', 2, 'opus', 'medium', '/home/u/sync/code', 10800,
        100000000, 99999, ${NOW}, 1, NULL, 80000000, 'old')`
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${gone}`
    // $199.99 of $200: not yet.
    await runToday(sql, `acme/shop#1`, 199)
    await runToday(sql, `acme/shop#2`, 0.99)
    expect(await readHeldGroups(app, NOW)).toEqual([])
    // Exactly $200: held.
    await runToday(sql, `acme/shop#3`, 0.01)
    const engine = { id: mine, name: ENGINE_GROUP, limitUsd: 200, todayMicros: 200_000_000 }
    expect(await readHeldGroups(app, NOW)).toEqual([engine])
    // $250: still held.
    await runToday(sql, `acme/shop#4`, 50)
    const past = { ...engine, todayMicros: 250_000_000 }
    expect(await readHeldGroups(app, NOW)).toEqual([past])
    // Two groups held, by name.
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${other}`
    const client = { id: other, name: OTHER_GROUP, limitUsd: 5, todayMicros: 5_000_000 }
    expect(await readHeldGroups(app, NOW)).toEqual([client, past])
    // Now's banner carries them; a project's page has no banner.
    expect((await readBanner(app, NOW, 0)).held).toEqual([client, past])
    // A lead limit is what gives `shop` a page here.
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES ('shop', 0, ${NOW})`
    const page = await readEngineProject(app, NOW, `shop`)
    expect([page?.project, page?.banner]).toEqual([`shop`, null])
  })
})

/** Everything a set may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    limits: await sql`SELECT * FROM group_daily_limits ORDER BY group_id`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
  }
}

const body = (group: string, value: unknown, expected: unknown) => ({ group, value, expected })

Deno.test(`a group's limit has no business maximum: 3000 and the INT4 largest are stored, and the limits sum past INT4`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    const call = engineCalls(app, admin, () => NOW)
    const big = await call(`engine.group.limit`, body(mine, 3000, 1000))
    expect((await big.json()).limitUsd).toBe(3000)
    const top = await call(`engine.group.limit`, body(mine, 2147483647, 3000))
    expect((await top.json()).limitUsd).toBe(2147483647)
    await sql`UPDATE group_daily_limits SET usd = 2147483647 WHERE group_id = ${other}`
    expect(await readLimitsSum(app)).toBe(4294967294)
    const over = await call(`engine.group.limit`, body(mine, 2147483648, 2147483647))
    expect(over.status).toBe(400)
    await expect(sql`UPDATE group_daily_limits SET usd = -1 WHERE group_id = ${mine}`).rejects
      .toThrow()
  })
})

Deno.test(`an administrator sets their group's limit with its audit row, Limits shows today's spend against it, and Undo restores it`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine } = await twoGroups(sql)
    await runToday(sql, `acme/shop#1`, 4)
    await runToday(sql, `acme/clientapp#1`, 9)
    const call = engineCalls(app, admin, () => NOW)

    const set = await call(`engine.group.limit`, body(mine, 4, 1000))
    expect(await set.json()).toEqual({
      group: mine,
      limitUsd: 4,
      previous: 1000,
      todayMicros: 4_000_000,
    })
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect((await readProjectList(app, NOW, scope)).groupLimits).toEqual([
      { id: mine, name: ENGINE_GROUP, limitUsd: 4, todayMicros: 4_000_000 },
    ])
    expect([...await readGroupHolds(app, NOW)]).toEqual([
      [`shop`, `group ${ENGINE_GROUP} spent $4.00 today, its $4 daily limit`],
    ])

    const undo = await call(`engine.group.limit`, body(mine, 1000, 4))
    expect((await undo.json()).limitUsd).toBe(1000)
    expect([...await readGroupHolds(app, NOW)]).toEqual([])
    expect(
      await sql`SELECT event_kind, actor_user_id, entity_type, details FROM audit_events ORDER BY id`,
    ).toEqual([
      {
        event_kind: GROUP_LIMIT_SET_EVENT,
        actor_user_id: admin,
        entity_type: `engine_group`,
        details: { group: mine, old: 1000, new: 4 },
      },
      {
        event_kind: GROUP_LIMIT_SET_EVENT,
        actor_user_id: admin,
        entity_type: `engine_group`,
        details: { group: mine, old: 4, new: 1000 },
      },
    ])
  })
})

Deno.test(`a set of another group's limit, a stale expected limit, a viewer, or a pending second factor writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    const viewer = await person(sql, UserRole.VIEWER)
    await joinEngineGroup(sql, viewer)
    const before = await written(sql)
    const call = engineCalls(app, admin, () => NOW)

    const theirs = await call(`engine.group.limit`, body(other, 5, 1000))
    expect(theirs.status).toBe(404)
    expect((await theirs.json()).error.reason).toBe(`GROUP_NOT_FOUND`)
    const stale = await call(`engine.group.limit`, body(mine, 5, 300))
    expect(stale.status).toBe(409)
    expect((await stale.json()).error).toMatchObject({
      reason: `GROUP_LIMIT_CHANGED`,
      details: { current: 1000 },
    })
    expect(
      (await engineCalls(app, viewer, () => NOW)(`engine.group.limit`, body(mine, 5, 1000)))
        .status,
    ).toBe(403)
    const pending = buildAuthData({
      user: { id: admin, role: UserRole.ADMIN, mfa: UserMFAStatus.CONFIGURED },
      session: { secondFactor: SecondFactorStatus.Pending },
    })
    expect(
      (await engineCalls(app, admin, () => NOW, pending)(
        `engine.group.limit`,
        body(mine, 5, 1000),
      )).status,
    ).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})
