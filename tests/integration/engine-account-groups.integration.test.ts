import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { compareMigrationFiles } from "@spy4x/server/db"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import {
  type GroupScope,
  readAccountGroupWeights,
  readGroupChoices,
  readGroupScope,
  readRunAccount,
  readSelectedScope,
  setAccountGroup,
  setAccountGroupWeight,
  setProjectAccount,
  setProjectGroup,
  sqlSettingsStore,
} from "@server/engine-settings/+lib.ts"
import { engineCalls } from "./engine-calls.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  joinEngineGroup,
  onAccount,
  OTHER_GROUP,
  otherGroup,
  otherGroupRun,
} from "./engine-groups.ts"
import { hintsDuring } from "./engine-hints.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { waitUntilBlockedBy } from "./wait-until-blocked.ts"

/**
 * Groups own accounts and projects (docs/engine-projects.md, "Groups"), on a real Postgres:
 * the migration that gives every existing account and project the owner's group, the database's
 * refusal of a project on another group's account, the commands' refusals, and that a person sees
 * and changes only their own groups' projects. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-28T10:00:00.000Z`)
const MIGRATION = `t_2026_11_27_221054_group_accounts.sql`

const { withSchema, withFreshSchema } = migratedSchema({ max: 4, appMax: 4 })
/** The migrations before {@link MIGRATION}. */
const BEFORE = migrationNames().slice(0, migrationNames().indexOf(MIGRATION))

/** A person of `role`, as the users table holds them. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

/** The engine data the servers held before the migration, in its shape. */
async function liveShaped(sql: postgres.Sql): Promise<void> {
  await sql`INSERT INTO engine_accounts (account) VALUES ('alpha'), ('neatsoft'), ('personal')`
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('seed', 'spy4x/seed', ${NOW}, 0), ('ringmaster', 'acme/ringmaster', ${NOW}, 1)`
  // The schema of then checked one login written into it, which a later migration made a setting.
  await sql`ALTER TABLE projects_added DROP CONSTRAINT projects_added_repo_check`
  await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'acme/shop')`
  await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
    VALUES ('servers', 1, 1)`
  // Two projects had an account set; the rest ran on the old default, personal.
  await sql`INSERT INTO project_accounts (project, account, updated_by)
    VALUES ('shop', 'neatsoft', 1), ('ringmaster', 'neatsoft', 1)`
}

/** Every account's and project's group after the migration, by name. */
async function groupsNow(sql: postgres.Sql) {
  return {
    accounts: await sql`
      SELECT a.account, g.name FROM account_groups a JOIN groups g ON g.id = a.group_id
       ORDER BY a.account`,
    projects: await sql`
      SELECT p.project, p.account, g.name FROM project_accounts p JOIN groups g ON g.id = p.group_id
       ORDER BY p.project`,
  }
}

const AFTER = {
  accounts: [
    { account: `alpha`, name: `Personal` },
    { account: `neatsoft`, name: `Personal` },
    { account: `personal`, name: `Personal` },
  ],
  projects: [
    { project: `ringmaster`, account: `neatsoft`, name: `Personal` },
    { project: `seed`, account: `personal`, name: `Personal` },
    { project: `servers`, account: `personal`, name: `Personal` },
    { project: `shop`, account: `neatsoft`, name: `Personal` },
  ],
}

Deno.test(`the migration puts every account and project in the owner's group, each project on the account it had`, async () => {
  await withFreshSchema(async (sql) => {
    const owner = await person(sql, UserRole.ADMIN)
    const member = await person(sql, UserRole.VIEWER)
    // A group of someone else, older than the owner's, must not be picked.
    await sql`INSERT INTO groups (id, name, owner_user_id, created_by_user_id, created_at)
      VALUES (${uuidV7()}, 'Other', ${member}, ${member}, '2020-01-01')`
    await sql`INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
      VALUES (${uuidV7()}, 'Personal', ${owner}, ${owner})`
    await liveShaped(sql)
    await applyMigrations(sql, [MIGRATION])
    expect(await groupsNow(sql)).toEqual(AFTER)
    expect(await sql`SELECT name FROM groups ORDER BY name`).toEqual([
      { name: `Other` },
      { name: `Personal` },
    ])
  }, BEFORE)
})

Deno.test(`the migration makes the owner a Personal group when they own none`, async () => {
  await withFreshSchema(async (sql) => {
    const owner = await person(sql, UserRole.ADMIN)
    await liveShaped(sql)
    await applyMigrations(sql, [MIGRATION])
    expect(await groupsNow(sql)).toEqual(AFTER)
    expect(
      await sql`
      SELECT g.name, g.owner_user_id, m.user_id, m.role
        FROM groups g JOIN group_members m ON m.group_id = g.id`,
    ).toEqual([
      { name: `Personal`, owner_user_id: owner, user_id: owner, role: 4 },
    ])
  }, BEFORE)
})

Deno.test(`the migration refuses engine data with no administrator to own it`, async () => {
  await withFreshSchema(async (sql) => {
    await liveShaped(sql)
    await expect(applyMigrations(sql, [MIGRATION])).rejects.toThrow(`no administrator`)
  }, BEFORE)
})

Deno.test(`the database refuses a project on an account of another group`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client')`
    await accountInGroup(sql, `neatsoft`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await expect(sql`
      INSERT INTO project_accounts (project, account, group_id, updated_by)
      VALUES ('shop', 'client', ${await engineGroup(sql)}, 1)`).rejects.toThrow(
      `project_accounts_account_group_fkey`,
    )
    // Moving the account a project runs on to another group fails the same way.
    await onAccount(sql, `shop`, `neatsoft`)
    await expect(sql`
      UPDATE account_groups SET group_id = ${await otherGroup(sql)} WHERE account = 'neatsoft'`)
      .rejects.toThrow(`project_accounts_account_group_fkey`)
    expect(await sql`SELECT project, account FROM project_accounts`).toEqual([
      { project: `shop`, account: `neatsoft` },
    ])
  })
})

/** Two groups with a signed-in account each, `shop` on the engine's, and an admin in it. */
async function twoGroups(sql: postgres.Sql) {
  await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client'), ('loose')`
  await sql`INSERT INTO projects_added (name, repo)
    VALUES ('shop', 'acme/shop'), ('clientapp', 'acme/clientapp')`
  await accountInGroup(sql, `neatsoft`)
  const other = await otherGroup(sql)
  await accountInGroup(sql, `client`, other)
  await onAccount(sql, `shop`, `neatsoft`)
  await sql`INSERT INTO project_accounts (project, account, group_id, updated_by)
    VALUES ('clientapp', 'client', ${other}, 1)`
  const admin = await person(sql, UserRole.ADMIN)
  await joinEngineGroup(sql, admin)
  return { admin, mine: await engineGroup(sql), other }
}

Deno.test(`membership weight defaults to one before and after migration`, async () => {
  const migration = `t_2026_12_29_145615_account_weights.sql`
  await withFreshSchema(async (sql) => {
    await accountInGroup(sql, `old`)
    await applyMigrations(sql, [migration])
    await accountInGroup(sql, `fresh`)
    expect(await sql`SELECT weight FROM account_groups`).toEqual([{ weight: 1 }, { weight: 1 }])
    await expect(sql`UPDATE account_groups SET weight = 11`).rejects.toThrow(
      `account_groups_weight_check`,
    )
  }, migrationNames().filter((name) => compareMigrationFiles(name, migration) < 0))
})

Deno.test(`weight saves every whole value only in the selected group and skips repeats`, async () => {
  await withSchema(async (sql, app, schema) => {
    const { admin, mine, other } = await twoGroups(sql)
    await accountInGroup(sql, `loose`)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    const actor = { userId: admin, requestId: uuidV7() }
    const save = (value: number) =>
      setAccountGroupWeight(app, `neatsoft`, mine, value, actor, scope)
    expect(
      await hintsDuring(sql, schema, async () => {
        for (let weight = 0; weight <= 10; weight++) {
          expect(await save(weight)).toBe(`set`)
          expect(await readAccountGroupWeights(app, mine, scope)).toEqual([
            { account: `loose`, weight: 1 },
            { account: `neatsoft`, weight },
          ])
        }
        const before = await sql`SELECT * FROM account_groups WHERE account = 'neatsoft'`
        expect(await save(10)).toBe(`unchanged`)
        expect(await sql`SELECT * FROM account_groups WHERE account = 'neatsoft'`).toEqual(before)
      }),
    ).toEqual(Array(11).fill(1))
    expect(await readAccountGroupWeights(app, other, scope)).toEqual([])
    const audit = await sql`SELECT details FROM audit_events WHERE event_kind = 'account.weight_set'
      AND actor_user_id = ${admin} AND request_id = ${actor.requestId} ORDER BY id`
    expect(audit).toHaveLength(11)
    expect(audit[0].details).toEqual({ account: `neatsoft`, group: mine, old: 1, new: 0 })
  })
})

Deno.test(`invalid weights and stale, missing or unauthorized memberships write nothing`, async () => {
  await withSchema(async (sql, app, schema) => {
    const { admin, mine, other } = await twoGroups(sql)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    const save = (value: number, account = `neatsoft`, group = mine) =>
      setAccountGroupWeight(app, account, group, value, { userId: admin, requestId: null }, scope)
    const before = await sql`SELECT * FROM account_groups ORDER BY account`
    expect(
      await hintsDuring(sql, schema, async () => {
        for (const bad of [-1, 11, 1.5, NaN, Infinity]) expect(await save(bad)).toBe(`invalid`)
        expect(await save(3, `missing`)).toBe(`not_found`)
        expect(await save(3, `client`)).toBe(`not_found`)
        await joinEngineGroup(sql, admin, other)
        expect(await save(3, `client`, other)).toBe(`not_found`)
        await sql`DELETE FROM group_members WHERE user_id = ${admin}`
        expect(await save(3)).toBe(`not_found`)
        await joinEngineGroup(sql, admin)
        await sql`UPDATE users SET role = ${UserRole.VIEWER} WHERE id = ${admin}`
        expect(await save(3)).toBe(`not_found`)
        await sql`UPDATE users SET role = ${UserRole.ADMIN}, blocked_at = now() WHERE id = ${admin}`
        expect(await save(3)).toBe(`not_found`)
        await sql`UPDATE users SET blocked_at = NULL, deleted_at = now() WHERE id = ${admin}`
        expect(await save(3)).toBe(`not_found`)
        await sql`UPDATE users SET deleted_at = NULL WHERE id = ${admin}`
        await sql`UPDATE groups SET deleted_at = now() WHERE id = ${mine}`
        expect(await save(3)).toBe(`not_found`)
        expect(await readAccountGroupWeights(app, mine, scope)).toEqual([])
      }),
    ).toEqual([])
    expect(await sql`SELECT * FROM account_groups ORDER BY account`).toEqual(before)
    expect(await sql`SELECT id FROM audit_events`).toEqual([])
  })
})

Deno.test(`a failed weight audit rolls the edit back`, async () => {
  await withFreshSchema(async (sql, app) => {
    const { admin, mine } = await twoGroups(sql)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    await sql`ALTER TABLE audit_events ADD CONSTRAINT no_weight CHECK (event_kind <> 'account.weight_set')`
    const actor = { userId: admin, requestId: null }
    await expect(setAccountGroupWeight(app, `neatsoft`, mine, 0, actor, scope)).rejects.toThrow(
      `no_weight`,
    )
    expect(await sql`SELECT weight FROM account_groups WHERE account = 'neatsoft'`).toEqual([{
      weight: 1,
    }])
  })
})

Deno.test(`both move paths reset weight only on a move and keep projects and runs`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await otherGroupRun(sql)
    const history = await sql`SELECT * FROM runs`
    await accountInGroup(sql, `loose`)
    await sql`UPDATE account_groups SET weight = 8`
    const actor = { userId: admin, requestId: null }
    const move = sqlSettingsStore(app).moveAccount
    await move(`client`, other, actor)
    await setAccountGroup(app, `loose`, mine, mine, actor, null)
    const weights = () => sql`SELECT account, weight FROM account_groups ORDER BY account`
    expect((await weights()).map((row) => row.weight)).toEqual([8, 8, 8])
    await move(`client`, mine, actor)
    await setAccountGroup(app, `loose`, other, mine, actor, null)
    expect(await weights()).toEqual([
      { account: `client`, weight: 1 },
      { account: `loose`, weight: 1 },
      { account: `neatsoft`, weight: 8 },
    ])
    expect(await sql`SELECT project, group_id FROM project_accounts WHERE account = 'client'`)
      .toEqual([{ project: `clientapp`, group_id: mine }])
    expect(await sql`SELECT * FROM runs`).toEqual(history)
  })
})

Deno.test(`a weight edit queued behind a move cannot change the new membership`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await accountInGroup(sql, `loose`)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    const actor = { userId: admin, requestId: null }
    let edit!: Promise<string>
    await sql.begin(async (tx) => {
      const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock(4900375)`
      edit = setAccountGroupWeight(app, `loose`, mine, 9, actor, scope)
      await until(async () =>
        (await sql`SELECT 1 FROM pg_stat_activity
        WHERE ${pid} = ANY(pg_blocking_pids(pid))`).length > 0, `the edit waiting for the move`)
      await tx`UPDATE account_groups SET group_id = ${other} WHERE account = 'loose'`
    })
    expect(await edit).toBe(`not_found`)
    expect(await sql`SELECT weight FROM account_groups WHERE account = 'loose'`).toEqual([{
      weight: 1,
    }])
  })
})

Deno.test(`a group's accounts and a project's offered accounts carry each one's agent`, async () => {
  await withSchema(async (sql, app) => {
    await sql`INSERT INTO engine_accounts (account, provider)
      VALUES ('neatsoft', ${Provider.Claude}), ('chatgpt', ${Provider.Codex})`
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'acme/shop')`
    await accountInGroup(sql, `neatsoft`)
    await accountInGroup(sql, `chatgpt`)
    await onAccount(sql, `shop`, `neatsoft`)
    const agents = { chatgpt: Provider.Codex, neatsoft: Provider.Claude }
    expect(await readGroupChoices(app, null)).toEqual([
      {
        id: await engineGroup(sql),
        name: `Engine tests`,
        accounts: [`chatgpt`, `neatsoft`],
        agents,
      },
    ])
    const account = (await readEngineProject(app, NOW, `shop`))?.account
    expect([account?.offered, account?.agents]).toEqual([[`chatgpt`, `neatsoft`], agents])
  })
})

/** What a refused call answered: its status and its code, reasoned or not. */
async function refusal(answer: { status: number; json(): Promise<unknown> }) {
  const { error } = await answer.json() as {
    error: { reason?: string; details?: { code?: string } }
  }
  return { status: answer.status, code: error.reason ?? error.details?.code }
}

Deno.test(`the commands refuse a project on another group's account and write nothing`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, other } = await twoGroups(sql)
    const call = engineCalls(app, admin, () => NOW)
    const before = await sql`SELECT * FROM project_accounts ORDER BY project`
    const audit = await sql`SELECT id FROM audit_events`

    expect(
      await refusal(
        await call(`engine.project.account`, {
          name: `shop`,
          value: `client`,
          expected: `neatsoft`,
        }),
      ),
    ).toEqual({ status: 400, code: `ACCOUNT_OTHER_GROUP` })
    // A move to a group the admin is no member of finds no such group.
    expect(
      await refusal(
        await call(`engine.project.group`, {
          name: `shop`,
          group: other,
          account: `client`,
          expected: await engineGroup(sql),
        }),
      ),
    ).toEqual({ status: 404, code: `GROUP_NOT_FOUND` })
    // An account still in use cannot leave its group: the project would sit on another group's.
    await joinEngineGroup(sql, admin, other)
    expect(
      await refusal(
        await call(`engine.account.group`, {
          account: `neatsoft`,
          group: other,
          expected: await engineGroup(sql),
        }),
      ),
    ).toEqual({ status: 409, code: `ACCOUNT_IN_USE` })
    expect(
      await refusal(
        await call(`engine.project.group`, {
          name: `shop`,
          group: other,
          account: `loose`,
          expected: await engineGroup(sql),
        }),
      ),
    ).toEqual({ status: 400, code: `ACCOUNT_OTHER_GROUP` })
    expect(await sql`SELECT * FROM project_accounts ORDER BY project`).toEqual(before)
    expect(await sql`SELECT id FROM audit_events`).toEqual(audit)
  })
})

Deno.test(`a project move queued behind target deletion refuses without an audit row`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    const actor = { userId: admin, requestId: null }
    let move!: Promise<string>
    await sql.begin(async (tx) => {
      const [{ pid }] = await tx`
        UPDATE groups SET deleted_at = now() WHERE id = ${other} RETURNING pg_backend_pid() AS pid`
      move = setProjectGroup(app, `shop`, other, `client`, mine, actor, null)
        .then((result) => result.outcome)
      await waitUntilBlockedBy(sql, pid, move)
    })
    expect(await move).toBe(`group_not_found`)
    expect(await sql`SELECT account, group_id FROM project_accounts WHERE project = 'shop'`)
      .toEqual([{ account: `neatsoft`, group_id: mine }])
    expect(await sql`SELECT event_kind FROM audit_events`).toEqual([])
  })
})

Deno.test(`a project moves to another group only with one of that group's accounts`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await joinEngineGroup(sql, admin, other)
    const call = engineCalls(app, admin, () => NOW)
    const moved = await call(`engine.project.group`, {
      name: `shop`,
      group: other,
      account: `client`,
      expected: mine,
    })
    expect(moved.status).toBe(200)
    expect(await sql`SELECT account, group_id FROM project_accounts WHERE project = 'shop'`)
      .toEqual([{ account: `client`, group_id: other }])
    // With no project left on it, neatsoft may move too.
    const account = await call(`engine.account.group`, {
      account: `neatsoft`,
      group: other,
      expected: mine,
    })
    expect(account.status).toBe(200)
    expect(await sql`SELECT event_kind FROM audit_events ORDER BY id`).toEqual([
      { event_kind: `project.group_set` },
      { event_kind: `account.group_set` },
    ])
  })
})

Deno.test(`Limits and Projects list the selected group's projects and accounts, with every group as the choices`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await joinEngineGroup(sql, admin, other)
    // A project on no account belongs to no group, as `loose` does among the accounts.
    await sql`INSERT INTO projects_added (name, repo) VALUES ('stray', 'acme/stray')`
    const operator = await person(sql, UserRole.OPERATOR)
    await joinEngineGroup(sql, operator)
    const list = async (userId: number, role: UserRole, group: string | null) => {
      const scope = await readSelectedScope(app, userId, role, group)
      if (scope === null) return null
      const read = await readProjectList(app, NOW, scope.rows, scope.choices)
      expect(read.projects.every((row) => !(`account` in row))).toBe(true)
      return {
        projects: read.projects.map((row) => row.name).sort(),
        accounts: (read.accounts ?? []).map((row) => row.name).sort(),
        groups: (read.groups ?? []).map((row) => row.name),
      }
    }
    const bothGroups = [OTHER_GROUP, ENGINE_GROUP]

    expect(await list(admin, UserRole.ADMIN, null)).toEqual({
      projects: [`clientapp`, `shop`, `stray`],
      accounts: [`client`, `loose`, `neatsoft`, `personal`],
      groups: bothGroups,
    })
    expect(await list(admin, UserRole.ADMIN, mine)).toEqual({
      projects: [`shop`, `stray`],
      accounts: [`loose`, `neatsoft`, `personal`],
      groups: bothGroups,
    })
    expect(await list(admin, UserRole.ADMIN, other)).toEqual({
      projects: [`clientapp`, `stray`],
      accounts: [`client`, `loose`, `personal`],
      groups: bothGroups,
    })
    // An operator below administrator sees nothing of no group, and no group they are not in.
    expect(await list(operator, UserRole.OPERATOR, mine)).toEqual({
      projects: [`shop`],
      accounts: [`neatsoft`],
      groups: [ENGINE_GROUP],
    })
    expect(await list(operator, UserRole.OPERATOR, other)).toBe(null)
    expect(await list(operator, UserRole.OPERATOR, uuidV7())).toBe(null)
    // A deleted group the person was in is refused like one they never were in.
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${other}`
    expect(await list(admin, UserRole.ADMIN, other)).toBe(null)
  })
})

Deno.test(`All groups' read without a group gives a member nothing of a group they are not in`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await joinEngineGroup(sql, admin, other)
    // The other group spends today: a done run of its account at $9.
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, issue, estimate_micros, account, result)
      VALUES (${uuidV7()}, 'lead acme/clientapp#1', 3, 'opus', 'medium', '/home/u/sync/code',
        10800, 100000000, 99999, ${NOW}, ${NOW}, 2, 'acme/clientapp#1', 9000000, 'client',
        ${sql.json({ prs: [`https://github.com/acme/clientapp/pull/1`] })})`
    const member = await person(sql, UserRole.OPERATOR)
    await joinEngineGroup(sql, member)
    // As `GET /api/engine/projects` with no `?group=` reads it (apps/api/index.ts).
    const unscoped = async (userId: number, role: UserRole) => {
      const scope = await readSelectedScope(app, userId, role, null)
      const read = await readProjectList(app, NOW, scope!.rows, scope!.choices)
      return {
        projects: read.projects.map((row) => row.name).sort(),
        accounts: (read.accounts ?? []).map((row) => [row.name, row.group?.id ?? null]).sort(),
        groups: (read.groups ?? []).map((row) => row.id),
        groupLimits: (read.groupLimits ?? []).map((row) => [row.id, row.todayMicros]),
      }
    }

    expect(await unscoped(member, UserRole.OPERATOR)).toEqual({
      projects: [`shop`],
      accounts: [[`neatsoft`, mine]],
      groups: [mine],
      groupLimits: [[mine, 0]],
    })
    // An administrator in both groups also gets the accounts of no group (`loose` and `personal`,
    // as the test above lists them), and the other group's spend.
    expect(await unscoped(admin, UserRole.ADMIN)).toEqual({
      projects: [`clientapp`, `shop`],
      accounts: [[`client`, other], [`loose`, null], [`neatsoft`, mine], [`personal`, null]],
      groups: [other, mine],
      groupLimits: [[other, 9_000_000], [mine, 0]],
    })
  })
})

Deno.test(`a run of another group's account never counts in this group's numbers`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    await joinEngineGroup(sql, admin, other)
    // One done run each, today: `neatsoft` in this group, `client` in the other, at $1 and $9.
    for (
      const [account, ref, micros, pr] of [
        [`neatsoft`, `acme/shop#1`, 1_000_000, `https://github.com/acme/shop/pull/1`],
        [`client`, `acme/clientapp#1`, 9_000_000, `https://github.com/acme/clientapp/pull/1`],
      ] as const
    ) {
      await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
          max_turns, started_at, ended_at, status, issue, estimate_micros, account, result)
        VALUES (${uuidV7()}, ${`lead ${ref}`}, 3, 'opus', 'medium', '/home/u/sync/code', 10800,
          100000000, 99999, ${NOW}, ${NOW}, 2, ${ref}, ${micros}, ${account},
          ${sql.json({ prs: [pr] })})`
    }
    // An old engine's run of the other group's project, whose table names no account.
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, result)
      VALUES (${uuidV7()}, 'old lead', 3, 'opus', 'medium', '/home/u/sync/code', 'acme/clientapp#2',
        10800, 100000000, 99999, '[]', ${NOW}, ${NOW}, 'done', 7000000,
        ${sql.json({ prs: [`https://github.com/acme/clientapp/pull/2`] })})`
    // All three PRs merged; the old run's names no account, so it counts for none.
    for (const [repo, number] of [[`shop`, 1], [`clientapp`, 1], [`clientapp`, 2]] as const) {
      await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, checked_at)
        VALUES (${`https://github.com/acme/${repo}/pull/${number}`}, ${`acme/${repo}`}, ${number},
          'MERGED', ${NOW}, ${NOW})`
    }
    const stats = async (group: string) => {
      const scope = await readSelectedScope(app, admin, UserRole.ADMIN, group)
      const read = await readProjectList(app, NOW, scope!.rows, scope!.choices)
      return Object.fromEntries((read.accounts ?? []).map((row) => [row.name, row.stats]))
    }
    const one = {
      runsToday: 1,
      runs7: 1,
      mergedToday: 1,
      merged7: 1,
      spendTodayMicros: 1_000_000,
      spend7Micros: 1_000_000,
    }
    const zero = {
      runsToday: 0,
      runs7: 0,
      mergedToday: 0,
      merged7: 0,
      spendTodayMicros: 0,
      spend7Micros: 0,
    }
    expect(await stats(mine)).toEqual({ loose: zero, neatsoft: one, personal: zero })
    // The other group's account counts its new run and the old run of its project.
    expect(await stats(other)).toEqual({
      client: {
        runsToday: 2,
        runs7: 2,
        mergedToday: 1,
        merged7: 1,
        spendTodayMicros: 16_000_000,
        spend7Micros: 16_000_000,
      },
      loose: zero,
      personal: zero,
    })
  })
})

Deno.test(`a person sees and changes only their own groups' accounts and projects`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await twoGroups(sql)
    const call = engineCalls(app, admin, () => NOW)
    // Another group's project answers exactly as a missing one does.
    expect(
      await refusal(
        await call(`engine.project.account`, {
          name: `clientapp`,
          value: `client`,
          expected: `client`,
        }),
      ),
    ).toEqual(
      await refusal(
        await call(`engine.project.account`, { name: `ghost`, value: `client`, expected: `x` }),
      ),
    )
    expect(
      await refusal(
        await call(`engine.account.group`, { account: `client`, group: mine, expected: other }),
      ),
    ).toEqual({ status: 404, code: `GROUP_NOT_FOUND` })
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(await readGroupChoices(app, scope)).toEqual([
      {
        id: mine,
        name: `Engine tests`,
        accounts: [`neatsoft`],
        agents: { neatsoft: Provider.Claude },
      },
    ])
    // A member who is no administrator sees no unassigned account and changes nothing.
    const member = await person(sql, UserRole.VIEWER)
    await joinEngineGroup(sql, member)
    expect((await readGroupScope(app, member, UserRole.VIEWER)).unassigned).toBe(false)
    // A blocked or deleted person, whose live role is `null`, keeps no group.
    expect(await readGroupScope(app, member, null)).toEqual({
      groups: new Set(),
      unassigned: false,
    })
    expect(
      (await call(`engine.project.account`, {
        name: `shop`,
        value: `neatsoft`,
        expected: `neatsoft`,
      })).status,
    ).toBe(200)
    expect(
      (await engineCalls(app, member, () => NOW)(`engine.project.account`, {
        name: `shop`,
        value: `neatsoft`,
        expected: `neatsoft`,
      })).status,
    ).toBe(403)
    expect(await sql`SELECT account FROM project_accounts WHERE project = 'clientapp'`).toEqual([
      { account: `client` },
    ])
  })
})

/** {@link twoGroups} with the other group, {@link OTHER_GROUP}, deleted: `clientapp` is its project. */
async function deletedOther(sql: postgres.Sql) {
  const groups = await twoGroups(sql)
  await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${groups.other}`
  return groups
}

Deno.test(`a project of a deleted group runs nothing, and its page names the group`, async () => {
  await withSchema(async (sql, app) => {
    await deletedOther(sql)
    const reason = `Group ${OTHER_GROUP} was deleted`
    expect(await readRunAccount(app, `clientapp`, { now: NOW }))
      .toEqual({ account: null, problem: reason })
    expect(await readRunAccount(app, `shop`, { now: NOW })).toMatchObject({ problem: null })
    const page = await readEngineProject(app, NOW, `clientapp`)
    expect(page?.account).toMatchObject({
      name: null,
      group: null,
      deletedGroup: OTHER_GROUP,
      problem: reason,
    })
    expect((await readEngineProject(app, NOW, `shop`))?.account?.deletedGroup).toBeNull()
  })
})

Deno.test(`only an administrator moves a project of a deleted group, and only to a live group`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await deletedOther(sql)
    const actor = { userId: admin, requestId: null }
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(scope.unassigned).toBe(true)
    const member = { groups: new Set([other]), unassigned: false }
    const gone = uuidV7()
    await sql`INSERT INTO groups (id, name, owner_user_id, created_by_user_id, deleted_at)
      VALUES (${gone}, 'Gone', ${admin}, ${admin}, ${NOW})`
    const move = (group: string, expected: string | null, by = scope) =>
      setProjectGroup(app, `clientapp`, group, `neatsoft`, expected, actor, by)
    const row = () =>
      sql`SELECT account, group_id FROM project_accounts WHERE project = 'clientapp'`
    const audit = () => sql`SELECT details FROM audit_events WHERE event_kind = 'project.group_set'`

    expect(await move(mine, null, member)).toEqual({ outcome: `not_found` })
    expect(await move(gone, null)).toEqual({ outcome: `group_not_found` })
    expect(await move(mine, other)).toEqual({ outcome: `changed`, current: null })
    expect(await setProjectAccount(app, `clientapp`, `neatsoft`, `client`, actor, scope))
      .toEqual({ outcome: `no_group` })
    expect(await setProjectAccount(app, `clientapp`, `neatsoft`, `client`, actor, member))
      .toEqual({ outcome: `not_found` })
    expect(await row()).toEqual([{ account: `client`, group_id: other }])
    expect(await audit()).toEqual([])

    expect((await move(mine, null)).outcome).toBe(`set`)
    expect((await move(mine, null)).outcome).toBe(`unchanged`)
    expect(await row()).toEqual([{ account: `neatsoft`, group_id: mine }])
    expect(await audit()).toEqual([{
      details: {
        project: `clientapp`,
        old: other,
        new: mine,
        oldAccount: `client`,
        newAccount: `neatsoft`,
      },
    }])
  })
})

/** Every account's and project's row, and every audit row: what a refused move must leave as is. */
async function groupRows(sql: postgres.Sql) {
  return {
    accounts: await sql`SELECT * FROM account_groups ORDER BY account`,
    projects: await sql`SELECT * FROM project_accounts ORDER BY project`,
    audit: await sql`SELECT * FROM audit_events ORDER BY id`,
  }
}

Deno.test(`an administrator assigns a deleted group's account to a live group, and every project on it moves along and runs again`, async () => {
  await withSchema(async (sql, app, schema) => {
    const { admin, mine, other } = await deletedOther(sql)
    await onAccount(sql, `clientsite`, `client`)
    const untouched = () => sql`SELECT * FROM project_accounts WHERE account <> 'client'`
    const before = await untouched()
    expect(before).toHaveLength(1)
    let answer: Awaited<ReturnType<ReturnType<typeof engineCalls>>> | undefined
    const hints = await hintsDuring(sql, schema, async () => {
      // The payload Limits sends for an account it shows under "No group".
      answer = await engineCalls(app, admin, () => NOW)(`engine.account.group`, {
        account: `client`,
        group: mine,
        expected: null,
      })
    })
    expect(answer?.status).toBe(200)
    expect(await answer?.json()).toEqual({ account: `client`, group: mine, previous: other })
    expect(hints).toEqual([1])
    expect(await sql`SELECT group_id FROM account_groups WHERE account = 'client'`)
      .toEqual([{ group_id: mine }])
    expect(
      await sql`
        SELECT project, group_id FROM project_accounts WHERE account = 'client' ORDER BY project`,
    ).toEqual([
      { project: `clientapp`, group_id: mine },
      { project: `clientsite`, group_id: mine },
    ])
    expect(await untouched()).toEqual(before)
    const moved = { old: other, new: mine, oldAccount: `client`, newAccount: `client` }
    expect(await sql`SELECT event_kind, details FROM audit_events ORDER BY id`).toEqual([
      { event_kind: `account.group_set`, details: { account: `client`, old: other, new: mine } },
      { event_kind: `project.group_set`, details: { project: `clientapp`, ...moved } },
      { event_kind: `project.group_set`, details: { project: `clientsite`, ...moved } },
    ])
    for (const project of [`clientapp`, `clientsite`]) {
      expect(await readRunAccount(app, project, { now: NOW }))
        .toMatchObject({ problem: null, pool: { group: mine } })
    }
  })
})

Deno.test(`an administrator assigns a deleted group's account that no project runs on`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await deletedOther(sql)
    await sql`DELETE FROM project_accounts WHERE account = 'client'`
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    const actor = { userId: admin, requestId: null }
    expect(await setAccountGroup(app, `client`, mine, null, actor, scope))
      .toEqual({ outcome: `set`, change: { account: `client`, group: mine, previous: other } })
    expect(await sql`SELECT group_id FROM account_groups WHERE account = 'client'`)
      .toEqual([{ group_id: mine }])
    expect(await sql`SELECT details FROM audit_events`).toEqual([
      { details: { account: `client`, old: other, new: mine } },
    ])
  })
})

Deno.test(`a deleted group's account moves only for an administrator who expects no group, and only to a live group of theirs`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await deletedOther(sql)
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    // The target and even the deleted group are in this scope: only `unassigned` is missing.
    const member = { groups: new Set([mine, other]), unassigned: false }
    const [gone, foreign] = [uuidV7(), uuidV7()]
    await sql`INSERT INTO groups (id, name, owner_user_id, created_by_user_id, deleted_at)
      VALUES (${gone}, 'Gone', ${admin}, ${admin}, ${NOW}),
        (${foreign}, 'Foreign', ${admin}, ${admin}, NULL)`
    const move = (group: string, expected: string | null, by: GroupScope | null = scope) =>
      setAccountGroup(app, `client`, group, expected, { userId: admin, requestId: null }, by)
    const before = await groupRows(sql)

    expect(await move(mine, other)).toEqual({ outcome: `changed`, current: null })
    expect(await move(mine, null, member)).toEqual({ outcome: `not_found` })
    expect(await move(mine, other, member)).toEqual({ outcome: `not_found` })
    // A `null` scope sees every group, so only the target's deletion can refuse this one.
    expect(await move(gone, null, null)).toEqual({ outcome: `not_found` })
    expect(await move(foreign, null)).toEqual({ outcome: `not_found` })
    expect(await groupRows(sql)).toEqual(before)
  })
})

Deno.test(`a person who is no administrator is refused a deleted group's account with 403`, async () => {
  await withSchema(async (sql, app) => {
    const { mine, other } = await deletedOther(sql)
    const member = await person(sql, UserRole.OPERATOR)
    await joinEngineGroup(sql, member)
    await joinEngineGroup(sql, member, other)
    const before = await groupRows(sql)
    expect(
      await refusal(
        await engineCalls(app, member, () => NOW)(`engine.account.group`, {
          account: `client`,
          group: mine,
          expected: null,
        }),
      ),
    ).toEqual({ status: 403, code: `ENGINE_ADMIN_ONLY` })
    expect(await groupRows(sql)).toEqual(before)
  })
})

Deno.test(`a deleted group's account and its projects stay where they were when one write of the move fails`, async () => {
  await withFreshSchema(async (sql, app) => {
    const { admin, mine } = await deletedOther(sql)
    // The last write of the move, a project's audit row, is refused.
    await sql`ALTER TABLE audit_events
      ADD CONSTRAINT no_project_move CHECK (event_kind <> 'project.group_set')`
    const before = await groupRows(sql)
    const actor = { userId: admin, requestId: null }
    await expect(setAccountGroup(app, `client`, mine, null, actor, null))
      .rejects.toThrow(`no_project_move`)
    expect(await groupRows(sql)).toEqual(before)
  })
})

Deno.test(`a project put on a deleted group's account while the account moves is kept, and the move is refused`, async () => {
  await withSchema(async (sql, app) => {
    const { admin, mine, other } = await deletedOther(sql)
    // Commits another writer's project after the move has read the account's projects.
    const racing = new Proxy(app, {
      get: (target, key) =>
        key !== `begin`
          ? Reflect.get(target, key)
          : (body: (tx: postgres.Sql) => unknown) =>
            target.begin((tx) =>
              body(
                new Proxy(tx as unknown as postgres.Sql, {
                  async apply(query, self, args) {
                    if (String(args[0]).includes(`DELETE FROM project_accounts`)) {
                      await onAccount(sql, `late`, `client`)
                    }
                    return await Reflect.apply(query, self, args)
                  },
                }),
              )
            ),
    })
    const actor = { userId: admin, requestId: null }
    await expect(setAccountGroup(racing, `client`, mine, null, actor, null))
      .rejects.toThrow(`project_accounts_account_group_fkey`)
    expect(
      await sql`
        SELECT project, group_id FROM project_accounts WHERE account = 'client' ORDER BY project`,
    ).toEqual([{ project: `clientapp`, group_id: other }, { project: `late`, group_id: other }])
    expect(await sql`SELECT id FROM audit_events`).toEqual([])
  })
})

/** Waits until `condition` holds, polling, or fails after five seconds. */
async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`${what} never happened`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

Deno.test(`a project's account set writes its audit row and notice, and one whose row vanishes before the write answers not_found and writes nothing`, async () => {
  await withSchema(async (sql, app, schema) => {
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      max: 1,
    })
    try {
      const { admin } = await twoGroups(sql)
      await accountInGroup(sql, `loose`)
      const seen: number[] = []
      // Only this schema's hints: integration files running in parallel announce on the same channel.
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        const notice = JSON.parse(payload)
        if (notice.schema === schema) seen.push(notice.changed)
      })
      /** Every notice so far: Postgres delivers in commit order, so after the marker, all of them. */
      const notices = async () => {
        await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, ${
          JSON.stringify({ changed: -1, schema })
        })`
        await until(() => Promise.resolve(seen.includes(-1)), `the marker notice`)
        const found = seen.filter((changed) => changed !== -1)
        seen.length = 0
        return found
      }
      const audit = () =>
        sql`SELECT details FROM audit_events WHERE event_kind = 'project.account_set'`
      const actor = { userId: admin, requestId: null }

      expect((await setProjectAccount(app, `shop`, `loose`, `neatsoft`, actor, null)).outcome)
        .toBe(`set`)
      expect(await audit()).toEqual([{
        details: { project: `shop`, old: `neatsoft`, new: `loose` },
      }])
      expect(await notices()).toEqual([1])

      // A second connection locks shop's row, so the set's reads pass and its UPDATE waits on it.
      let release!: () => void
      const released = new Promise<void>((resolve) => release = resolve)
      let holder!: (pid: number) => void
      const held = new Promise<number>((resolve) => holder = resolve)
      const remover = sql.begin(async (tx) => {
        const [{ pid }] = await tx<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid FROM project_accounts WHERE project = 'shop' FOR UPDATE`
        holder(pid)
        await released
        await tx`DELETE FROM project_accounts WHERE project = 'shop'`
      })
      const pid = await held
      const setting = setProjectAccount(app, `shop`, `neatsoft`, `loose`, actor, null)
      try {
        // Only the set's UPDATE counts, not another session the holder's open transaction blocks.
        await until(
          async () =>
            (await sql`
              SELECT 1 FROM pg_stat_activity
               WHERE ${pid} = ANY(pg_blocking_pids(pid)) AND query LIKE '%UPDATE project_accounts%'`)
              .length > 0,
          `the set waiting on the locked row`,
        )
      } finally {
        // Released on every path, so a wait that times out fails instead of holding the row lock.
        release()
      }
      await remover

      expect(await setting).toEqual({ outcome: `not_found` })
      expect(await audit()).toHaveLength(1)
      expect(await notices()).toEqual([])
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})
