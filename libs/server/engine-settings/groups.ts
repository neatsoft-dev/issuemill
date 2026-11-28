/**
 * Groups own Claude accounts and projects (docs/engine-projects.md, "Groups"): `account_groups`
 * says which group each account belongs to, and `project_accounts` each project's account and
 * group, whose pair the database ties to `account_groups`. This module is the one place that reads
 * a project's or an account's group and the groups a person may see, so per-group limits and
 * statistics reuse it.
 *
 * @module
 */
import type postgres from "postgres"
import {
  ACCOUNT_GROUP_SET_EVENT,
  type AccountGroupChange,
  accountOutsideGroup,
  DEFAULT_ACCOUNT,
  type GroupChoice,
  type GroupRef,
  type GroupScope,
  inScope,
  noAccount,
  OTHER,
  PROJECT_GROUP_SET_EVENT,
  type ProjectGroupChange,
  WORKSPACE,
} from "@domain/engine"
import { canSteerEngine, type UserRole } from "@domain/identity"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

export { type GroupScope, inScope }

/** A project's account and group, as `project_accounts` holds them. */
export interface ProjectGroup {
  account: string
  group: GroupRef
}

/** The audit row's `entity_type` of an account's group. */
export const ACCOUNT_ENTITY = `claude_account`

/** The first key of the lock every group write takes, so moves of accounts and projects queue. */
const GROUP_LOCK = 4_900_375

/** What person `userId` of role `role` may see: their live groups, and the unassigned if admin. */
export async function readGroupScope(
  sql: postgres.Sql,
  userId: number,
  role: UserRole | null,
): Promise<GroupScope> {
  const rows = await sql<{ id: string }[]>`
    SELECT g.id FROM group_members m JOIN groups g ON g.id = m.group_id
     WHERE m.user_id = ${userId} AND g.deleted_at IS NULL`
  return { groups: new Set(rows.map((row) => row.id)), unassigned: canSteerEngine(role) }
}

/** What one read shows: the scope its rows and accounts come from, and the one its choices do. */
export interface ReadScopes {
  rows: GroupScope
  choices: GroupScope
}

/**
 * What person `userId` of role `role` reads with `group` selected: that group's rows, plus those of
 * no group for an administrator, and every group of their scope as the choices. Without `group`,
 * their whole scope for both. `null` when `group` is not one of their live groups.
 */
export async function readSelectedScope(
  sql: postgres.Sql,
  userId: number,
  role: UserRole | null,
  group: string | null,
): Promise<ReadScopes | null> {
  const choices = await readGroupScope(sql, userId, role)
  if (group === null) return { rows: choices, choices }
  if (!choices.groups.has(group)) return null
  return { rows: { groups: new Set([group]), unassigned: choices.unassigned }, choices }
}

/** Every account that belongs to a group, account to group. */
export async function readAccountGroups(sql: postgres.Sql): Promise<Map<string, GroupRef>> {
  const rows = await sql<{ account: string; id: string; name: string }[]>`
    SELECT a.account, g.id, g.name FROM account_groups a JOIN groups g ON g.id = a.group_id`
  return new Map(rows.map((row) => [row.account, { id: row.id, name: row.name }]))
}

/** Every project with an account, project to its account and group. */
export async function readProjectGroups(sql: postgres.Sql): Promise<Map<string, ProjectGroup>> {
  const rows = await sql<{ project: string; account: string; id: string; name: string }[]>`
    SELECT p.project, p.account, g.id, g.name
      FROM project_accounts p JOIN groups g ON g.id = p.group_id`
  return new Map(
    rows.map((
      row,
    ) => [row.project, { account: row.account, group: { id: row.id, name: row.name } }]),
  )
}

/**
 * The live groups `scope` sees, by name, each with its accounts the host has a sign-in for: where
 * an account or a project may move, and what Add project offers.
 */
export async function readGroupChoices(
  sql: postgres.Sql,
  scope: GroupScope | null,
): Promise<GroupChoice[]> {
  const groups = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM groups
     WHERE deleted_at IS NULL
       AND (id = ANY(${sql.array([...scope?.groups ?? []])}::uuid[]) OR ${scope === null})
       AND (${scope !== null} OR id IN (SELECT group_id FROM account_groups))
     ORDER BY name, id`
  const accounts = await sql<{ account: string; group: string }[]>`
    SELECT a.account, a.group_id AS "group" FROM account_groups a
      JOIN engine_accounts e ON e.account = a.account ORDER BY a.account`
  return groups.map((group) => ({
    ...group,
    accounts: accounts.filter((row) => row.group === group.id).map((row) => row.account),
  }))
}

/**
 * What the supervisor checks before a run of `project` starts: the project's account and group
 * and the group that account belongs to now (`null` for none), or `null` when the project has no
 * account at all. The two groups differ only if the database's tie between them was lost.
 */
export async function readProjectBinding(
  sql: postgres.Sql,
  project: string,
): Promise<{ account: string; group: string; accountGroup: string | null } | null> {
  const [row] = await sql<{ account: string; group: string; accountGroup: string | null }[]>`
    SELECT p.account, p.group_id AS "group", a.group_id AS "accountGroup"
      FROM project_accounts p LEFT JOIN account_groups a ON a.account = p.account
     WHERE p.project = ${project}`
  return row ?? null
}

/** The account a run of a project signs in as, or why nothing of that project may start. */
export type RunAccount = { account: string; problem: null } | {
  account: string | null
  problem: string
}

/**
 * The account a run of `project` signs in as: the project's own, when that account belongs to the
 * project's group. A project with no account is refused ({@link noAccount}), and so is one whose
 * account is in another group ({@link accountOutsideGroup}), never run on another account instead.
 * Only a run of no project (`~/sync/code` itself, or outside it) signs in as `personal`.
 */
export async function readRunAccount(sql: postgres.Sql, project: string): Promise<RunAccount> {
  if (project === WORKSPACE || project === OTHER) return { account: DEFAULT_ACCOUNT, problem: null }
  const binding = await readProjectBinding(sql, project)
  if (binding === null) return { account: null, problem: noAccount(project) }
  if (binding.accountGroup !== binding.group) {
    return { account: binding.account, problem: accountOutsideGroup(binding.account) }
  }
  return { account: binding.account, problem: null }
}

/** What an account's move came to: the change, or why nothing was written. */
export type SetAccountGroupOutcome =
  | { outcome: `set` | `unchanged`; change: AccountGroupChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` | `in_use` }

/**
 * Assigns `account` to `group`, or moves it there, when its group now is `expected` (`null`: none),
 * in one transaction with its `account.group_set` audit row and a change notice. `not_found`: the
 * account is neither on the host nor in a group, the group is not live, or `scope` sees neither
 * the group nor the account's group now. `unchanged`: it is in `group` already. `changed`: its
 * group now is not `expected`. `in_use`: a project still runs on it, which the database refuses
 * too. None of those writes anything.
 */
export async function setAccountGroup(
  sql: postgres.Sql,
  account: string,
  group: string,
  expected: string | null,
  actor: ProjectActor,
  scope: GroupScope | null,
): Promise<SetAccountGroupOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${GROUP_LOCK})`
    const [current] = await db<{ group: string }[]>`
      SELECT group_id AS "group" FROM account_groups WHERE account = ${account}`
    const previous = current?.group ?? null
    const [known] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!current && !known) return { outcome: `not_found` }
    if (!inScope(scope, previous) || !inScope(scope, group)) return { outcome: `not_found` }
    if (!(await liveGroup(db, group))) return { outcome: `not_found` }
    const change = { account, group, previous }
    if (previous === group) return { outcome: `unchanged`, change }
    if (previous !== expected) return { outcome: `changed`, current: previous }
    const [used] = await db`SELECT 1 FROM project_accounts WHERE account = ${account} LIMIT 1`
    if (used) return { outcome: `in_use` }
    await db`
      INSERT INTO account_groups (account, group_id, updated_by)
      VALUES (${account}, ${group}, ${actor.userId})
      ON CONFLICT (account) DO UPDATE
        SET group_id = EXCLUDED.group_id, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${ACCOUNT_GROUP_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${ACCOUNT_ENTITY},
        ${db.json({ account, old: previous, new: group })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetAccountGroupOutcome
}

/** What a project's move came to: the change, or why nothing was written. */
export type SetProjectGroupOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectGroupChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` | `group_not_found` | `other_group` | `not_offered` }

/**
 * Moves `project` to `group` on `account`, one of that group's accounts, when its group now is
 * `expected` (`null`: none), in one transaction with its `project.group_set` audit row and a
 * change notice. `not_found`: no project with a page has the name, or `scope` does not see its
 * group now. `group_not_found`: the group is not live, or `scope` does not see it. `unchanged`: it
 * is in `group` on `account` already. `changed`: its group now is not `expected`. `other_group`:
 * `account` is not one of `group`'s, which the database refuses too. `not_offered`: the host has
 * no sign-in for `account`. None of those writes anything.
 */
export async function setProjectGroup(
  sql: postgres.Sql,
  project: string,
  group: string,
  account: string,
  expected: string | null,
  actor: ProjectActor,
  scope: GroupScope | null,
): Promise<SetProjectGroupOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${GROUP_LOCK})`
    if (!(await readProjectNames(db)).includes(project)) return { outcome: `not_found` }
    const [current] = await db<{ account: string; group: string }[]>`
      SELECT account, group_id AS "group" FROM project_accounts WHERE project = ${project}`
    const previous = current?.group ?? null
    if (!inScope(scope, previous)) return { outcome: `not_found` }
    if (!inScope(scope, group) || !(await liveGroup(db, group))) {
      return { outcome: `group_not_found` }
    }
    const change = {
      name: project,
      group,
      account,
      previous,
      previousAccount: current?.account ?? null,
    }
    if (previous === group && current?.account === account) return { outcome: `unchanged`, change }
    if (previous !== expected) return { outcome: `changed`, current: previous }
    const [owned] = await db`
      SELECT 1 FROM account_groups WHERE account = ${account} AND group_id = ${group}`
    if (!owned) return { outcome: `other_group` }
    const [offered] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!offered) return { outcome: `not_offered` }
    await db`
      INSERT INTO project_accounts (project, account, group_id, updated_by)
      VALUES (${project}, ${account}, ${group}, ${actor.userId})
      ON CONFLICT (project) DO UPDATE
        SET account = EXCLUDED.account, group_id = EXCLUDED.group_id,
          updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_GROUP_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${
      db.json({
        project,
        old: previous,
        new: group,
        oldAccount: change.previousAccount,
        newAccount: account,
      })
    }
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetProjectGroupOutcome
}

/** Whether `group` is a group that is not deleted. */
async function liveGroup(db: postgres.Sql, group: string): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM groups WHERE id = ${group} AND deleted_at IS NULL`
  return row !== undefined
}
