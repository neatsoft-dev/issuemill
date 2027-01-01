/**
 * The account each project runs on (docs/engine-projects.md, "Set the account"): stored in
 * this instance's own `project_accounts`, together with the project's group; a project without a
 * row belongs to no group and runs nothing. The account must be one of that group's
 * ("Groups", `./groups.ts`). The accounts on offer are `engine_accounts`, the profiles whose token
 * file the dispatcher last found on the host. Only names live here: the token stays in its file on
 * the host.
 *
 * @module
 */
import type postgres from "postgres"
import {
  type OfferedAccount,
  PROJECT_ACCOUNT_SET_EVENT,
  type ProjectAccountChange,
  Provider,
} from "@domain/engine"
export { accountOf } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { writableProjects } from "./writable-projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"
import { type GroupScope, inScope } from "./groups.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetAccountOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectAccountChange }
  | { outcome: `changed`; current: string }
  | { outcome: `not_found` | `not_offered` | `no_group` | `other_group` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const ACCOUNT_LOCK = 4_900_358

/** The account stored on each project that stores one, project to account. */
export async function readProjectAccounts(sql: postgres.Sql): Promise<Map<string, string>> {
  const rows = await sql<{ project: string; account: string }[]>`
    SELECT project, account FROM project_accounts WHERE account IS NOT NULL`
  return new Map(rows.map((row) => [row.project, row.account]))
}

/** The account stored on `project` (`project_accounts`), or `null` when it stores none. */
export async function readProjectAccount(
  sql: postgres.Sql,
  project: string,
): Promise<string | null> {
  const [row] = await sql<{ account: string | null }[]>`
    SELECT account FROM project_accounts WHERE project = ${project}`
  return row?.account ?? null
}

/** The accounts on offer, by name: the profiles with a non-empty token file on the host. */
export async function readOfferedAccounts(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ account: string }[]>`
    SELECT account FROM engine_accounts ORDER BY account`
  return rows.map((row) => row.account)
}

/** The coding agent of each account on offer, by name (docs/engine-providers.md). */
export async function readAccountProviders(sql: postgres.Sql): Promise<Map<string, Provider>> {
  const rows = await sql<{ account: string; provider: number }[]>`
    SELECT account, provider FROM engine_accounts`
  return new Map(rows.map((row) => [row.account, row.provider as Provider]))
}

/** The coding agent `account` signs in to: its offered row's, else Claude Code. */
export async function readAccountProvider(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
): Promise<Provider> {
  const [row] = await sql<{ provider: number }[]>`
    SELECT provider FROM engine_accounts WHERE account = ${account}`
  return (row?.provider ?? Provider.Claude) as Provider
}

/** An account signed in on the host, with what only the host can tell about it. */
export interface HostAccount extends OfferedAccount {
  /** Within this provider, aliases use the primary account's quota. Others use their own. */
  quotaPrimary?: string
}

/**
 * Replaces the accounts on offer with `accounts` when the set, a provider or a quota mapping
 * differs, in one transaction with a change notice so open pages show it; the same set writes
 * nothing. Run by the
 * dispatcher on the host, the only process that can see the sign-in files. Each name must be an
 * `AccountName` and appear once (`accountsRecorder` drops a name under two providers).
 */
export async function saveOfferedAccounts(
  sql: postgres.Sql,
  accounts: readonly HostAccount[],
  now: Date,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_LOCK})`
    const key = (a: { account: string; provider: number; quota_primary: string | null }) =>
      `${a.account}:${a.provider}:${a.quota_primary ?? ``}`
    const before = (await db<{ account: string; provider: number; primary: string | null }[]>`
      SELECT account, provider, quota_primary AS "primary" FROM engine_accounts`)
      .map(({ primary, ...row }) => key({ ...row, quota_primary: primary })).sort()
    const after = [...new Map(accounts.map((a) => [a.account, a]))]
      .map(([account, a]) => ({
        account,
        provider: a.provider,
        quota_primary: a.quotaPrimary ?? null,
      }))
      .sort((a, b) => a.account < b.account ? -1 : 1)
    // Both sides sorted by key: `agy-one:` sorts before `agy:`, unlike the names.
    if (before.join(`\n`) === after.map(key).sort().join(`\n`)) return false
    const names = after.map((a) => a.account)
    await db`DELETE FROM engine_accounts WHERE NOT (account = ANY(${names}::text[]))`
    if (after.length > 0) {
      await db`
        INSERT INTO engine_accounts ${db(after.map((a) => ({ ...a, seen_at: now })))}
        ON CONFLICT (account) DO UPDATE SET provider = EXCLUDED.provider,
          quota_primary = EXCLUDED.quota_primary`
    }
    await announceEngineChange(db, 1)
    return true
  }) as boolean
}

/**
 * Sets `project`'s account to `value` when the account now is `expected`, in one transaction with
 * its `project.account_set` audit row (`{ project, old, new }`) and a change notice. A project with
 * no page, whose group `scope` does not see, or whose account row is gone by the time it is
 * written, is `not_found`; one with no account yet belongs to
 * no group and is `no_group` (it gets one by a move, `setProjectGroup`), and so is one whose group
 * is deleted, which only an administrator (`scope.unassigned`) sees; a `value` equal to the
 * account now is `unchanged`, whatever `expected` says, so a retried set answers as it did; another
 * account than `expected` is `changed` with the account now; a `value` the host has no sign-in for
 * is `not_offered`; a signed-in `value` outside the project's group is `other_group`, which the
 * database refuses too. None of those writes anything. Two sets of one project take one lock. `value` must
 * be an `AccountName` already.
 */
export async function setProjectAccount(
  sql: postgres.Sql,
  project: string,
  value: string,
  expected: string,
  actor: ProjectActor,
  scope: GroupScope | null,
): Promise<SetAccountOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_LOCK}, hashtext(${project}))`
    if (!(await writableProjects(db)).has(project)) return { outcome: `not_found` }
    const [found] = await db<{ account: string; group: string; live: boolean }[]>`
      SELECT p.account, p.group_id AS "group", g.deleted_at IS NULL AS live
        FROM project_accounts p LEFT JOIN groups g ON g.id = p.group_id
       WHERE p.project = ${project}`
    // A project of a deleted group counts as one of no group: it gets a live one by a move.
    const row = found?.live ? found : undefined
    if (!inScope(scope, row?.group ?? null)) return { outcome: `not_found` }
    if (!row) return { outcome: `no_group` }
    const current = row.account
    const change = { name: project, account: value, previous: current }
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (value === current) return { outcome: `unchanged`, change }
    if (current !== expected) return { outcome: `changed`, current }
    if (!(await readOfferedAccounts(db)).includes(value)) return { outcome: `not_offered` }
    const [owned] = await db`
      SELECT 1 FROM account_groups WHERE account = ${value} AND group_id = ${row.group}`
    if (!owned) return { outcome: `other_group` }
    const updated = await db`
      UPDATE project_accounts
         SET account = ${value}, updated_by = ${actor.userId}, updated_at = now()
       WHERE project = ${project}`
    // Its row went between the read above and this write: nothing to set, so nothing to record.
    if (updated.count === 0) return { outcome: `not_found` }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_ACCOUNT_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetAccountOutcome
}
