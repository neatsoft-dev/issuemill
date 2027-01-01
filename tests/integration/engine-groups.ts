import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { closeRun, insertRun, RunStatus } from "@server/engine-runs/+lib.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"

/**
 * What the engine integration tests share about groups (docs/engine-projects.md, "Groups"): one
 * group that owns the engine's accounts and projects, made on first use with the highest daily
 * limit, and a project put on one of its accounts the way `engine.project.account` leaves it.
 */

/** The name of the group {@link engineGroup} makes. */
export const ENGINE_GROUP = `Engine tests`

/** The name of the group {@link otherGroup} makes. */
export const OTHER_GROUP = `Client`

/** The id of the group named {@link ENGINE_GROUP}, made with an owner of its own when missing. */
export const engineGroup = (sql: postgres.Sql): Promise<string> => namedGroup(sql, ENGINE_GROUP)

/** A second group, {@link OTHER_GROUP}, made with an owner of its own when missing. */
export const otherGroup = (sql: postgres.Sql): Promise<string> => namedGroup(sql, OTHER_GROUP)

/** The id of the group called `name`, made with an owner of its own when missing. */
async function namedGroup(sql: postgres.Sql, name: string): Promise<string> {
  const [found] = await sql<{ id: string }[]>`SELECT id FROM groups WHERE name = ${name}`
  if (found) return found.id
  const id = uuidV7()
  await sql`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
      owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
    INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
    SELECT ${id}, ${name}, id, id FROM owner`
  // A limit as high as any, so the engine tests run as before the limit; a test of it sets its own.
  await sql`INSERT INTO group_daily_limits (group_id, usd, updated_by) VALUES (${id}, 1000, 1)`
  return id
}

/** Puts `account` in `group` (the engine's by default), unless it is in a group already. */
export async function accountInGroup(
  sql: postgres.Sql,
  account: string,
  group?: string,
): Promise<void> {
  const id = group ?? await engineGroup(sql)
  await sql`
    INSERT INTO account_groups (account, group_id, updated_by) VALUES (${account}, ${id}, 1)
    ON CONFLICT (account) DO NOTHING`
}

/** Puts `project` on `account`, both in the account's group (the engine's when it has none). */
export async function onAccount(
  sql: postgres.Sql,
  project: string,
  account: string,
): Promise<void> {
  await accountInGroup(sql, account)
  await sql`
    INSERT INTO project_accounts (project, account, group_id, updated_by)
    SELECT ${project}, account, group_id, 1 FROM account_groups WHERE account = ${account}
    ON CONFLICT (project) DO UPDATE SET account = EXCLUDED.account, group_id = EXCLUDED.group_id`
}

/** Puts `project` in `group` (the engine's by default) with no stored account. */
export async function inGroup(sql: postgres.Sql, project: string, group?: string): Promise<void> {
  const id = group ?? await engineGroup(sql)
  await sql`
    INSERT INTO project_accounts (project, group_id, updated_by) VALUES (${project}, ${id}, 1)
    ON CONFLICT (project) DO UPDATE SET account = NULL, group_id = EXCLUDED.group_id`
}

/**
 * A new run of the new engine, of no project, on the account `client` of the {@link otherGroup},
 * so it belongs to that group; ended with `status` unless that is running. Answers its id and its
 * group's.
 */
export async function otherGroupRun(
  sql: postgres.Sql,
  status = RunStatus.Running,
): Promise<{ id: string; group: string }> {
  const group = await otherGroup(sql)
  await accountInGroup(sql, `client`, group)
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, account: `client` })
  if (status !== RunStatus.Running) await closeRun(sql, id, status, RUN.startedAt)
  return { id, group }
}

/**
 * A running run of the new engine on the issue `acme/shop#1`, whose project `shop` is on the
 * account `neatsoft` of the {@link engineGroup}, though the run itself ran on the account `client`
 * of the {@link otherGroup}, as a project moved to another account since leaves it. A run's project
 * decides its group before its account does, so it belongs to the engine's group. Answers its id,
 * its project's group and its account's.
 */
export async function movedProjectRun(
  sql: postgres.Sql,
): Promise<{ id: string; project: string; account: string }> {
  await onAccount(sql, `shop`, `neatsoft`)
  const account = await otherGroup(sql)
  await accountInGroup(sql, `client`, account)
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, issue: `acme/shop#1`, account: `client` })
  return { id, project: await engineGroup(sql), account }
}

/**
 * Makes `userId` a member of `group` (the engine's by default), so its accounts and projects are
 * in their scope.
 */
export async function joinEngineGroup(
  sql: postgres.Sql,
  userId: number,
  group?: string,
): Promise<void> {
  group ??= await engineGroup(sql)
  await sql`
    INSERT INTO group_members (group_id, user_id, role, added_by_user_id)
    SELECT ${group}, ${userId}, 2, owner_user_id FROM groups WHERE id = ${group}
    ON CONFLICT (group_id, user_id) DO NOTHING`
}
