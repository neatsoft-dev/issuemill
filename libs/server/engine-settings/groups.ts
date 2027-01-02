/**
 * Groups own accounts and projects (docs/engine-projects.md, "Groups"): `account_groups`
 * says which group each account belongs to, and `project_accounts` each project's group and the
 * account it may store, whose pair the database ties to `account_groups`. This module is the one
 * place that reads a project's, an account's or a run's group and the groups a person may see, so
 * per-group limits and statistics reuse it.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import {
  ACCOUNT_GROUP_SET_EVENT,
  type AccountGroupChange,
  CEILING_SET_EVENT,
  deletedGroupStop,
  GROUP_LIMIT_SET_EVENT,
  type GroupChoice,
  groupDeleted,
  type GroupLimit,
  type GroupLimitChange,
  groupLimitStop,
  groupPauseStop,
  type GroupRef,
  type GroupScope,
  inScope,
  noAccount,
  OTHER,
  PROJECT_GROUP_SET_EVENT,
  type ProjectGroupChange,
  type Provider,
  reachedLimit,
  WORKSPACE,
} from "@domain/engine"
import { type GroupPool, readGroupPools } from "./project-pool.ts"
import { readGroupPauses } from "./group-pause.ts"
import { codeProject } from "./install.ts"
import { canSteerEngine, UserRole } from "@domain/identity"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { writableProjects } from "./writable-projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"
import { CEILING_ENTITY, readCeiling } from "./ceiling.ts"

export { type GroupScope, inScope }

/** A project's account (`null` for none stored) and group, as `project_accounts` holds them. */
export interface ProjectGroup {
  account: string | null
  group: GroupRef
}

/** The audit row's `entity_type` of an account's group. */
export const ACCOUNT_ENTITY = `claude_account`

/** The audit row's `entity_type` of a group's daily limit. */
export const GROUP_ENTITY = `engine_group`

/** The first key of the lock every group write takes, so moves of accounts and projects queue. */
export const GROUP_LOCK = 4_900_375

/** The daily limit, in whole dollars, of the first group on a fresh installation. */
export const FIRST_GROUP_LIMIT_USD = 10

/** The lead ceiling a fresh installation starts with: one lead run at a time. */
export const FIRST_CEILING = 1

/**
 * A fresh installation's careful defaults (docs/engine-budget.md, "A fresh installation"), set in
 * the caller's transaction when the first account joins a group, before its `account_groups` row
 * is written. That comes before any project can be added, since a project runs on an account of a
 * group. `group` gets a daily limit of {@link FIRST_GROUP_LIMIT_USD} unless it has one, and the
 * lead ceiling becomes {@link FIRST_CEILING} while none is set, each with its own audit row, as if
 * `actor` had set it. Once any account is in a group it does nothing, so an installation that runs
 * already keeps its limits and ceiling.
 */
async function firstRunDefaults(db: postgres.Sql, group: string, actor: ProjectActor) {
  const [grouped] = await db`SELECT 1 FROM account_groups LIMIT 1`
  if (grouped) return
  const audit = (kind: string, entity: string, details: Record<string, string | number>) =>
    db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (${kind}, ${actor.userId}, ${actor.requestId}, ${entity}, ${db.json(details)})`
  const limit = await db`
    INSERT INTO group_daily_limits (group_id, usd, updated_by)
    VALUES (${group}, ${FIRST_GROUP_LIMIT_USD}, ${actor.userId})
    ON CONFLICT (group_id) DO NOTHING
    RETURNING usd`
  if (limit.length > 0) {
    await audit(GROUP_LIMIT_SET_EVENT, GROUP_ENTITY, { group, old: 0, new: FIRST_GROUP_LIMIT_USD })
  }
  if ((await readCeiling(db)) !== 0) return
  const ceiling = await db`
    INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (${FIRST_CEILING}, ${actor.userId})
    ON CONFLICT (id) DO NOTHING
    RETURNING max_leads`
  if (ceiling.length > 0) {
    await audit(CEILING_SET_EVENT, CEILING_ENTITY, { old: 0, new: FIRST_CEILING })
  }
}

/**
 * What person `userId` of role `role` may see: their live groups, and the unassigned if admin.
 * Nothing for `null`, the live role of a blocked or deleted person, whose memberships stay.
 */
export async function readGroupScope(
  sql: postgres.Sql,
  userId: number,
  role: UserRole | null,
): Promise<GroupScope> {
  if (role === null) return { groups: new Set(), unassigned: false }
  const rows = await sql<{ id: string }[]>`
    SELECT g.id FROM group_members m JOIN groups g ON g.id = m.group_id
     WHERE m.user_id = ${userId} AND g.deleted_at IS NULL`
  return { groups: new Set(rows.map((row) => row.id)), unassigned: canSteerEngine(role) }
}

/**
 * What `token`, a personal API token or an app its owner approved, reads for that owner of live
 * role `role`. An approval names no group (`null`) and reads all {@link readGroupScope} answers. A
 * token made for a group reads that group alone, never the projects of no group, and nothing once
 * the group is not its owner's or is deleted.
 */
export async function readTokenScope(
  sql: postgres.Sql,
  token: { userId: number; groupId: string | null },
  role: UserRole | null,
): Promise<GroupScope> {
  const { groupId } = token
  const scope = await readGroupScope(sql, token.userId, role)
  if (groupId === null) return scope
  return { groups: new Set(scope.groups.has(groupId) ? [groupId] : []), unassigned: false }
}

/**
 * Whether `scope` sees every live group, those that own no project too, and the projects of no
 * group: what a host-wide text, like a stored digest, needs before it may be read.
 */
export async function seesEveryGroup(sql: postgres.Sql, scope: GroupScope): Promise<boolean> {
  if (!scope.unassigned) return false
  const rows = await sql<{ id: string }[]>`SELECT id FROM groups WHERE deleted_at IS NULL`
  return rows.every((row) => scope.groups.has(row.id))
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

/**
 * Every account that belongs to a live group, account to group. An account of a deleted group is
 * not here: it belongs to none until the group is restored ({@link readAccountGroupHold} holds it).
 */
export async function readAccountGroups(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, GroupRef>> {
  const rows = await sql<{ account: string; id: string; name: string }[]>`
    SELECT a.account, g.id, g.name FROM account_groups a JOIN groups g ON g.id = a.group_id
     WHERE g.deleted_at IS NULL`
  return new Map(rows.map((row) => [row.account, { id: row.id, name: row.name }]))
}

/**
 * Every project of a live group, project to its account and group. A project of a deleted group is
 * not here: it shows no group, and {@link readGroupHolds} holds it.
 */
export async function readProjectGroups(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, ProjectGroup>> {
  const rows = await sql<{ project: string; account: string | null; id: string; name: string }[]>`
    SELECT p.project, p.account, g.id, g.name
      FROM project_accounts p JOIN groups g ON g.id = p.group_id
     WHERE g.deleted_at IS NULL`
  return new Map(
    rows.map((
      row,
    ) => [row.project, { account: row.account, group: { id: row.id, name: row.name } }]),
  )
}

/** The group of project `name` now; `null` when it has none, or no project has the name. */
export async function readProjectGroup(sql: postgres.Sql, name: string): Promise<string | null> {
  return (await readProjectGroups(sql)).get(name)?.group.id ?? null
}

/** What decides a run's group: its issue and folder (its project), and its account. */
export interface RunOwner {
  issue: string | null
  cwd: string
  /** `null` for an old engine's run: its table names no account. */
  account: string | null
}

/**
 * The group of `run` now, by id: its project's group, else, for a project of no group, the group
 * of the account it ran on; `null` for neither. `owners` and `accounts` are what
 * {@link readProjectGroups} and {@link readAccountGroups} read.
 */
export function runGroup(
  run: RunOwner,
  owners: ReadonlyMap<string, ProjectGroup>,
  accounts: ReadonlyMap<string, GroupRef>,
  ownerOf: (name: string) => string = (name) => name,
): string | null {
  return owners.get(ownerOf(codeProject(run.issue, run.cwd)))?.group.id ??
    (run.account === null ? null : accounts.get(run.account)?.id ?? null)
}

/** The group of `run` now ({@link runGroup}), read with `sql`, such as a write's transaction. */
export async function readRunGroup(sql: postgres.Sql, run: RunOwner): Promise<string | null> {
  return runGroup(run, await readProjectGroups(sql), await readAccountGroups(sql))
}

/**
 * Whether `scope` sees a run: whether it sees the run's group now ({@link runGroup}), with the
 * projects' and accounts' groups read once with `sql`, such as a read's snapshot.
 */
export async function readRunScope(
  sql: postgres.Sql,
  scope: GroupScope,
  ownerOf: (name: string) => string = (name) => name,
): Promise<(run: RunOwner) => boolean> {
  const owners = await readProjectGroups(sql)
  const accounts = await readAccountGroups(sql)
  return (run) => inScope(scope, runGroup(run, owners, accounts, ownerOf))
}

/**
 * The live groups `scope` sees, by name, each with its accounts the host has a sign-in for and
 * each account's coding agent: where an account or a project may move, and what Add project offers.
 */
export async function readGroupChoices(
  sql: postgres.Sql,
  scope: GroupScope | null,
): Promise<GroupChoice[]> {
  const groups = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM groups
     WHERE deleted_at IS NULL
       AND (id = ANY(${[...scope?.groups ?? []]}::uuid[]) OR ${scope === null})
       AND (${scope !== null} OR id IN (SELECT group_id FROM account_groups))
     ORDER BY name, id`
  const accounts = await sql<{ account: string; group: string; provider: Provider }[]>`
    SELECT a.account, a.group_id AS "group", e.provider FROM account_groups a
      JOIN engine_accounts e ON e.account = a.account ORDER BY a.account`
  return groups.map((group) => {
    const own = accounts.filter((row) => row.group === group.id)
    return {
      ...group,
      accounts: own.map((row) => row.account),
      agents: Object.fromEntries(own.map((row) => [row.account, row.provider])),
    }
  })
}

/**
 * What the supervisor checks before a run of `project` starts: the project's group, its name, and
 * that name again as `deletedGroup` when the group is deleted (else `null`), or `null` when the
 * project belongs to no group.
 */
export async function readProjectBinding(
  sql: postgres.Sql | postgres.TransactionSql,
  project: string,
): Promise<ProjectBinding | null> {
  const [row] = await sql<ProjectBinding[]>`
    SELECT p.group_id AS "group", g.name,
      CASE WHEN g.deleted_at IS NOT NULL THEN g.name END AS "deletedGroup"
      FROM project_accounts p JOIN groups g ON g.id = p.group_id
     WHERE p.project = ${project}`
  return row ?? null
}

/** A project's group as {@link readProjectBinding} reads it. */
interface ProjectBinding {
  group: string
  name: string
  deletedGroup: string | null
}

/**
 * Where a run takes its account from: its project's group's pool, or outside a project the named
 * account; else why nothing of it may start.
 */
export type RunAccount =
  | { problem: null; account: null; pool: GroupPool }
  | { problem: null; account: string; pool?: undefined }
  | { problem: string; account: null; pool?: undefined }

/**
 * The pool a run of `project` is placed on: its group's at `launch.now` ({@link readGroupPools}),
 * whatever account the project stores. A project of no group is refused ({@link noAccount}), and
 * so is one whose group is deleted ({@link groupDeleted}) until it moves. Outside a project only
 * the explicit `launch.account` is eligible.
 */
export async function readRunAccount(
  sql: postgres.Sql | postgres.TransactionSql,
  project: string,
  launch: { now: Date; account?: string },
): Promise<RunAccount> {
  if (project === WORKSPACE || project === OTHER) {
    return launch.account
      ? { account: launch.account, problem: null }
      : { account: null, problem: `a run outside a project needs --account <name>` }
  }
  const binding = await readProjectBinding(sql, project)
  if (binding === null) return { account: null, problem: noAccount(project) }
  // Only a deleted group has no pool.
  const pool = (await readGroupPools(sql, launch.now)).get(binding.group)
  if (!pool) return { account: null, problem: groupDeleted(binding.name) }
  return { account: null, problem: null, pool }
}

/** The account weights of one live group within the caller's scope. */
export async function readAccountGroupWeights(sql: postgres.Sql, group: string, scope: GroupScope) {
  if (!inScope(scope, group)) return []
  return await sql<{ account: string; weight: number }[]>`
    SELECT a.account, a.weight FROM account_groups a JOIN groups g ON g.id = a.group_id
     WHERE a.group_id = ${group} AND g.deleted_at IS NULL ORDER BY a.account`
}

const accountWeight = type(`0 <= number.integer <= 10`)

/**
 * Serialize edits with moves and hold the actor's live authorization until commit.
 * A stale scope cannot authorize a former member or retarget a moved account.
 */
export async function setAccountGroupWeight(
  sql: postgres.Sql,
  account: string,
  group: string,
  weight: number,
  actor: ProjectActor,
  scope: GroupScope,
): Promise<`invalid` | `not_found` | `unchanged` | `set`> {
  if (!accountWeight.allows(weight)) return `invalid`
  if (!inScope(scope, group)) return `not_found`
  return await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(${GROUP_LOCK})`
    const [current] = await tx<{ weight: number }[]>`
      SELECT a.weight FROM account_groups a
        JOIN groups g ON g.id = a.group_id
        JOIN group_members m ON m.group_id = g.id
        JOIN users u ON u.id = m.user_id
       WHERE a.account = ${account} AND a.group_id = ${group} AND g.deleted_at IS NULL
         AND u.id = ${actor.userId} AND u.role >= ${UserRole.ADMIN}
         AND u.deleted_at IS NULL AND u.blocked_at IS NULL
       FOR UPDATE OF a FOR SHARE OF g, m, u`
    if (!current) return `not_found` as const
    if (current.weight === weight) return `unchanged` as const
    await tx`
      UPDATE account_groups SET weight = ${weight}, updated_by = ${actor.userId}, updated_at = now()
       WHERE account = ${account} AND group_id = ${group}`
    await tx`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES ('account.weight_set', ${actor.userId}, ${actor.requestId}, ${ACCOUNT_ENTITY},
        ${tx.json({ account, group, old: current.weight, new: weight })})`
    await announceEngineChange(tx, 1)
    return `set` as const
  })
}

/** What an account's move came to: the change, or why nothing was written. */
export type SetAccountGroupOutcome =
  | { outcome: `set` | `unchanged`; change: AccountGroupChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` | `in_use` }

/**
 * Assigns `account` to `group`, or moves it there, when its group now is `expected` (`null`: none),
 * in one transaction with its `account.group_set` audit row and a change notice. An account whose
 * group is deleted counts as one of no group here, so only an administrator (`scope.unassigned`)
 * moves it, and every project on it moves along ({@link writeAccountMove}), while the change and
 * the audit rows keep the deleted group's id as the old one. `not_found`: the account is neither on
 * the host nor in a group, the group is not live, or `scope` does not see both the group and the
 * account's group now. `unchanged`: it is in `group` already. `changed`: its group now is not
 * `expected` (`current` is `null` for a deleted group). `in_use`: a project still runs on it in a
 * live group. None of those writes anything. The first account in any group also sets a fresh
 * installation's defaults ({@link firstRunDefaults}).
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
    const [current] = await db<{ group: string; live: boolean }[]>`
      SELECT a.group_id AS "group", g.deleted_at IS NULL AS live
        FROM account_groups a JOIN groups g ON g.id = a.group_id
       WHERE a.account = ${account}`
    const previous = current?.group ?? null
    // A deleted group counts as none: an administrator may move its accounts to a live group.
    const owner = current?.live ? current.group : null
    const [known] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!current && !known) return { outcome: `not_found` }
    if (!inScope(scope, owner) || !inScope(scope, group)) return { outcome: `not_found` }
    if (!(await liveGroup(db, group))) return { outcome: `not_found` }
    const change = { account, group, previous }
    if (previous === group) return { outcome: `unchanged`, change }
    if (owner !== expected) return { outcome: `changed`, current: owner }
    const projects = await projectsOn(db, account)
    if (owner !== null && projects.length > 0) return { outcome: `in_use` }
    await writeAccountMove(db, { ...change, projects }, actor)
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
 * change notice. A project whose group is deleted counts as one of no group here, so only an
 * administrator (`scope.unassigned`) moves it, while the change and its audit row keep the deleted
 * group's id as the old one. `not_found`: no project with a page has the name, or `scope` does not
 * see its group now. `group_not_found`: the group is not live, or `scope` does not see it.
 * `unchanged`: it is in `group` on `account` already. `changed`: its group now is not `expected`
 * (`current` is `null` for a deleted group). `other_group`:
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
    if (!(await writableProjects(db)).has(project)) return { outcome: `not_found` }
    const [current] = await db<{ account: string; group: string; live: boolean }[]>`
      SELECT p.account, p.group_id AS "group", g.deleted_at IS NULL AS live
        FROM project_accounts p LEFT JOIN groups g ON g.id = p.group_id
       WHERE p.project = ${project}`
    const previous = current?.group ?? null
    // A deleted group counts as none: an administrator may move its projects to a live group.
    const owner = current?.live ? current.group : null
    if (!inScope(scope, owner)) return { outcome: `not_found` }
    if (!inScope(scope, group) || !(await lockProjectGroup(db, group))) {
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
    if (owner !== expected) return { outcome: `changed`, current: owner }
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

/** Hold a live project's destination against soft deletion until the add or move commits. */
export async function lockProjectGroup(db: postgres.Sql, group: string): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM groups WHERE id = ${group} AND deleted_at IS NULL FOR SHARE`
  return row !== undefined
}

/** Whether `group` is a group that is not deleted. */
async function liveGroup(db: postgres.Sql, group: string): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM groups WHERE id = ${group} AND deleted_at IS NULL`
  return row !== undefined
}

/** The first key of the lock every group limit set takes, so two sets queue. */
const GROUP_LIMIT_LOCK = 4_900_399

/**
 * What the runs of each group that started on `now`'s engine day cost, in micros, by group id:
 * both engines' runs, each at its cost or, without one, at its estimate, as the engine-wide
 * `spentToday` counts them. A run's project comes from its issue and folder (`projectOf`), and its
 * group is that project's group now. A new engine's run of a project of no group, such as the
 * daily retro or a run in `<code root>` itself, counts for the group of the account it ran on, so
 * no run escapes every limit. An old engine's run of such a project counts for none: its table
 * names no account.
 */
export async function readGroupSpendToday(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, number>> {
  const runs = await sql<
    { issue: string | null; cwd: string; account: string | null; micros: string | null }[]
  >`
    SELECT issue, cwd, account, micros::int8 AS micros FROM (
      SELECT issue, cwd, NULL::text AS account, cost_micros AS micros, started_at FROM engine_runs
      UNION ALL
      SELECT issue, cwd, account, COALESCE(cost_micros, estimate_micros), started_at FROM runs
    ) spend WHERE engine_local_day(started_at) = engine_local_day(${now})`
  const owners = await readProjectGroups(sql)
  const accounts = await readAccountGroups(sql)
  const spend = new Map<string, number>()
  for (const run of runs) {
    const group = runGroup(run, owners, accounts)
    if (group === null || run.micros === null) continue
    spend.set(group, (spend.get(group) ?? 0) + Number(run.micros))
  }
  return spend
}

/** Each group's daily limit in whole dollars, by id; a group not here has 0. */
async function readLimitsByGroup(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, number>> {
  const rows = await sql<{ group: string; usd: number }[]>`
    SELECT group_id AS "group", usd FROM group_daily_limits`
  return new Map(rows.map((row) => [row.group, row.usd]))
}

/**
 * The sum of the daily limits of the live groups that own an account, in whole dollars: what
 * Now and Spend show today's spend against, of the groups `scope` sees (all for `null`). Nothing
 * stops at it; each group stops at its own.
 */
export async function readLimitsSum(
  sql: postgres.Sql,
  scope: GroupScope | null = null,
): Promise<number> {
  const [{ usd }] = await sql<{ usd: string }[]>`
    SELECT COALESCE(SUM(l.usd), 0)::int8 AS usd FROM group_daily_limits l
      JOIN groups g ON g.id = l.group_id
     WHERE g.deleted_at IS NULL AND l.group_id IN (SELECT group_id FROM account_groups)
       AND ${scope === null ? sql`TRUE` : sql`l.group_id = ANY(${[...scope.groups]}::uuid[])`}`
  return Number(usd)
}

/**
 * Those of `groups` that own an account, in their order, each with its daily limit and its
 * projects' spend on `now`'s day. A group with no account runs nothing, so it has no limit to show.
 */
export async function readGroupLimits(
  sql: postgres.Sql,
  groups: readonly GroupRef[],
  now: Date,
): Promise<GroupLimit[]> {
  const owning = new Set(
    (await sql<{ group: string }[]>`SELECT DISTINCT group_id AS "group" FROM account_groups`)
      .map((row) => row.group),
  )
  const limits = await readLimitsByGroup(sql)
  const spend = await readGroupSpendToday(sql, now)
  const pauses = await readGroupPauses(sql, now)
  return groups.filter(({ id }) => owning.has(id)).map(({ id, name }) => {
    const pause = pauses.get(id)
    return {
      id,
      name,
      limitUsd: limits.get(id) ?? 0,
      todayMicros: spend.get(id) ?? 0,
      pause: pause ? { reason: pause.reason, until: pause.until?.toISOString() ?? null } : null,
    }
  })
}

/**
 * The live groups that own an account and are held at `now`: a daily limit above 0 that
 * their projects' spend today has reached ({@link reachedLimit}), by name. A limit of 0 holds too,
 * but Limits already shows it as never set, so it is not here; nor is a group with no account,
 * which runs nothing.
 */
export async function readHeldGroups(sql: postgres.Sql, now: Date): Promise<GroupLimit[]> {
  const groups = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM groups
     WHERE deleted_at IS NULL AND id IN (SELECT group_id FROM account_groups)
     ORDER BY name, id`
  const limits = await readLimitsByGroup(sql)
  const spend = await readGroupSpendToday(sql, now)
  return groups
    .map(({ id, name }) => ({
      id,
      name,
      limitUsd: limits.get(id) ?? 0,
      todayMicros: spend.get(id) ?? 0,
    }))
    .filter((group) => group.limitUsd > 0 && reachedLimit(group.todayMicros, group.limitUsd))
}

/**
 * Why nothing of each project starts at `now`, by project, for the projects whose group's spend
 * today has reached its daily limit (`groupLimitStop`); a project of another group is not here.
 * A group with no limit set has 0, so its projects start nothing. A project whose group is
 * deleted starts nothing either (`deletedGroupStop`): no limit counts for it any more.
 */
export async function readGroupHolds(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, string>> {
  const owners = await readProjectGroups(sql)
  const limits = await readLimitsByGroup(sql)
  const spend = await readGroupSpendToday(sql, now)
  const pauses = await readGroupPauses(sql, now)
  const holds = new Map<string, string>()
  for (const [project, { group }] of owners) {
    const pause = pauses.get(group.id)
    const stop = pause
      ? groupPauseStop(group.name, pause.reason, pause.until?.toISOString() ?? null)
      : groupLimitStop(group.name, spend.get(group.id) ?? 0, limits.get(group.id) ?? 0)
    if (stop !== null) holds.set(project, stop)
  }
  for (const [project, stop] of await readDeletedGroupStops(sql)) holds.set(project, stop)
  return holds
}

/** Each project whose group is deleted, with why it stops (`deletedGroupStop`). */
export async function readDeletedGroupStops(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Map<string, string>> {
  const orphans = await sql<{ project: string; name: string }[]>`
    SELECT p.project, g.name FROM project_accounts p JOIN groups g ON g.id = p.group_id
     WHERE g.deleted_at IS NOT NULL`
  return new Map(orphans.map(({ project, name }) => [project, deletedGroupStop(name)]))
}

/**
 * Why nothing that signs in as account `account` starts at `now` (`groupLimitStop`, or
 * `deletedGroupStop` when its group is deleted), or `null`: its group's spend today has not
 * reached that group's daily limit, or it is in no group. A run of no project, such as the retro,
 * is held by it.
 */
export async function readAccountGroupHold(
  sql: postgres.Sql,
  account: string,
  now: Date,
): Promise<string | null> {
  const group = (await readAccountGroups(sql)).get(account)
  if (group === undefined) {
    const [deleted] = await sql<{ name: string }[]>`
      SELECT g.name FROM account_groups a JOIN groups g ON g.id = a.group_id
       WHERE a.account = ${account} AND g.deleted_at IS NOT NULL`
    return deleted ? deletedGroupStop(deleted.name) : null
  }
  return await limitStopOf(sql, group, now)
}

/**
 * {@link readAccountGroupHold} by the group of `project`, for a job that has no account yet, such
 * as the retro; `null` for a project of no group.
 */
export async function readProjectGroupHold(
  sql: postgres.Sql,
  project: string,
  now: Date,
): Promise<string | null> {
  const binding = await readProjectBinding(sql, project)
  if (binding === null) return null
  if (binding.deletedGroup !== null) return deletedGroupStop(binding.deletedGroup)
  return await limitStopOf(sql, { id: binding.group, name: binding.name }, now)
}

/** Why live `group` starts nothing at `now` for its pause or daily limit, or `null`. */
async function limitStopOf(sql: postgres.Sql, group: GroupRef, now: Date): Promise<string | null> {
  const pause = (await readGroupPauses(sql, now)).get(group.id)
  if (pause) return groupPauseStop(group.name, pause.reason, pause.until?.toISOString() ?? null)
  const limit = (await readLimitsByGroup(sql)).get(group.id) ?? 0
  return groupLimitStop(group.name, (await readGroupSpendToday(sql, now)).get(group.id) ?? 0, limit)
}

/** What a group limit set came to: the change, or why nothing was written. */
export type SetGroupLimitOutcome =
  | { outcome: `set` | `unchanged`; change: GroupLimitChange }
  | { outcome: `changed`; current: number }
  | { outcome: `not_found` }

/**
 * Sets the daily limit of `group` to `value` when it is `expected` now, in one transaction with
 * its `group.limit_set` audit row (`{ group, old, new }`) and a change notice. `not_found`: the
 * group is not live, or `scope` does not see it. `changed`: its limit now is not `expected`, with
 * the limit now. `unchanged`: `value` is its limit now. None of those writes anything, so a
 * retried set logs once. Two sets take one lock, so the second reads the first's value. `value`
 * must be a valid limit already.
 */
export async function setGroupLimit(
  sql: postgres.Sql,
  group: string,
  value: number,
  expected: number,
  actor: ProjectActor,
  scope: GroupScope | null,
  now: Date,
): Promise<SetGroupLimitOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${GROUP_LIMIT_LOCK})`
    if (!inScope(scope, group) || !(await liveGroup(db, group))) return { outcome: `not_found` }
    const current = (await readLimitsByGroup(db)).get(group) ?? 0
    if (current !== expected) return { outcome: `changed`, current }
    const change = {
      group,
      limitUsd: value,
      previous: current,
      todayMicros: (await readGroupSpendToday(db, now)).get(group) ?? 0,
    }
    if (value === current) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO group_daily_limits (group_id, usd, updated_by)
      VALUES (${group}, ${value}, ${actor.userId})
      ON CONFLICT (group_id) DO UPDATE
        SET usd = EXCLUDED.usd, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${GROUP_LIMIT_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${GROUP_ENTITY},
        ${db.json({ group, old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetGroupLimitOutcome
}

/** One live group as `engine:settings` prints it: its accounts, projects, daily limit and pause. */
export interface EngineGroupSummary {
  id: string
  name: string
  accounts: string[]
  projects: string[]
  /** The daily limit in whole dollars; 0 (a new group's) starts nothing. */
  limitUsd: number
  /** What the runs of its projects that started on `now`'s engine day cost, in micros. */
  todayMicros: number
  /** The active pause on the group, or `null` when not paused. */
  pause: { reason: string; until: string | null } | null
}

/** Every live group by name, each with its accounts, projects, limit, spend and pause on `now`'s day. */
export async function readGroupSummaries(
  sql: postgres.Sql,
  now: Date,
): Promise<EngineGroupSummary[]> {
  const groups = await sql<{ id: string; name: string }[]>`
    SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name, id`
  const accounts = [...await readAccountGroups(sql)].sort(([a], [b]) => a.localeCompare(b))
  const projects = [...await readProjectGroups(sql)].sort(([a], [b]) => a.localeCompare(b))
  const limits = await readLimitsByGroup(sql)
  const spend = await readGroupSpendToday(sql, now)
  const pauses = await readGroupPauses(sql, now)
  return groups.map(({ id, name }) => {
    const pause = pauses.get(id)
    return {
      id,
      name,
      accounts: accounts.filter(([, group]) => group.id === id).map(([account]) => account),
      projects: projects.filter(([, owner]) => owner.group.id === id).map(([project]) => project),
      limitUsd: limits.get(id) ?? 0,
      todayMicros: spend.get(id) ?? 0,
      pause: pause ? { reason: pause.reason, until: pause.until?.toISOString() ?? null } : null,
    }
  })
}

/** The projects on `account`, by name. */
async function projectsOn(db: postgres.Sql, account: string): Promise<string[]> {
  const rows = await db<{ project: string }[]>`
    SELECT project FROM project_accounts WHERE account = ${account} ORDER BY project`
  return rows.map((row) => row.project)
}

/**
 * Writes an account's move with `projects`, all those on it, in the caller's transaction: the rows,
 * an `account.group_set` audit row, a `project.group_set` row per project and one change notice.
 * The projects keep their account. The pair (account, group) a project points at must exist at
 * every statement, so the projects' rows are taken out, the account moved, and the rows put back
 * with the new group; no other session sees the step between. A project put on the account since
 * `projects` was read keeps its row, so the database refuses the whole move.
 */
async function writeAccountMove(
  db: postgres.Sql,
  { account, group, previous, projects }: AccountGroupChange & { projects: string[] },
  actor: ProjectActor,
): Promise<void> {
  await db`
    DELETE FROM project_accounts WHERE account = ${account} AND project = ANY(${projects}::text[])`
  await firstRunDefaults(db, group, actor)
  await db`
    INSERT INTO account_groups (account, group_id, updated_by)
    VALUES (${account}, ${group}, ${actor.userId})
    ON CONFLICT (account) DO UPDATE
      SET group_id = EXCLUDED.group_id, weight = DEFAULT,
          updated_by = EXCLUDED.updated_by, updated_at = now()`
  for (const project of projects) {
    await db`
      INSERT INTO project_accounts (project, account, group_id, updated_by)
      VALUES (${project}, ${account}, ${group}, ${actor.userId})`
  }
  const audit = (kind: string, entity: string, details: Record<string, string | null>) =>
    db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (${kind}, ${actor.userId}, ${actor.requestId}, ${entity}, ${db.json(details)})`
  await audit(ACCOUNT_GROUP_SET_EVENT, ACCOUNT_ENTITY, { account, old: previous, new: group })
  for (const project of projects) {
    await audit(PROJECT_GROUP_SET_EVENT, PROJECT_ENTITY, {
      project,
      old: previous,
      new: group,
      oldAccount: account,
      newAccount: account,
    })
  }
  await announceEngineChange(db, 1)
}

/** What an account's move with its projects came to: the change, or why nothing was written. */
export type MoveAccountOutcome =
  | { outcome: `set` | `unchanged`; change: AccountGroupChange & { projects: string[] } }
  | { outcome: `not_found` | `group_not_found` }

/**
 * Moves `account` and every project on it to `group`, in one transaction with an
 * `account.group_set` audit row, a `project.group_set` row per project and one change notice
 * ({@link writeAccountMove}). `not_found`: the account is neither on the host nor in a group.
 * `group_not_found`: the group is not live. `unchanged`: it is in `group` already. None of those
 * writes anything. The first account in any group also sets a fresh installation's defaults
 * ({@link firstRunDefaults}). For the operator on the host, who sees every group.
 */
export async function moveAccountWithProjects(
  sql: postgres.Sql,
  account: string,
  group: string,
  actor: ProjectActor,
): Promise<MoveAccountOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${GROUP_LOCK})`
    const [current] = await db<{ group: string }[]>`
      SELECT group_id AS "group" FROM account_groups WHERE account = ${account}`
    const previous = current?.group ?? null
    const [known] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!current && !known) return { outcome: `not_found` }
    if (!(await liveGroup(db, group))) return { outcome: `group_not_found` }
    const change = { account, group, previous, projects: await projectsOn(db, account) }
    if (previous === group) return { outcome: `unchanged`, change }
    await writeAccountMove(db, change, actor)
    return { outcome: `set`, change }
  }) as MoveAccountOutcome
}

/** What a group's creation came to: the group made, or the live group of that name already. */
export interface CreateGroupOutcome {
  outcome: `created` | `exists`
  group: GroupRef
}

/**
 * Makes a group called `name`, owned by `ownerId` with them as its owner member, through the
 * groups repository, so its audit row and change log are the ones a group made on the page gets.
 * A live group of that name already is answered as `exists`, and nothing is written. `name` must
 * be a valid group name already (`parseGroupName`).
 */
export async function createGroup(
  sql: postgres.Sql,
  name: string,
  ownerId: number,
  requestId: string,
): Promise<CreateGroupOutcome> {
  const [found] = await sql<GroupRef[]>`
    SELECT id, name FROM groups WHERE name = ${name} AND deleted_at IS NULL ORDER BY id LIMIT 1`
  if (found) return { outcome: `exists`, group: found }
  const made = await new PostgresGroupRepository(sql).create(
    { id: uuidV7(), name, requestId },
    ownerId,
  )
  return { outcome: `created`, group: { id: made.group.id, name: made.group.name } }
}
