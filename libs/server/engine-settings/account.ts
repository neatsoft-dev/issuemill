/**
 * The Claude account each project runs on (docs/engine-projects.md, "Set the account"): stored in
 * this instance's own `project_accounts`; a project without a row runs on `personal`. The accounts
 * on offer are `engine_accounts`, the profiles whose token file the dispatcher last found on the
 * host. Only names live here: the token stays in its file on the host.
 *
 * @module
 */
import type postgres from "postgres"
import {
  DEFAULT_ACCOUNT,
  PROJECT_ACCOUNT_SET_EVENT,
  type ProjectAccountChange,
} from "@domain/engine"
export { accountOf } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetAccountOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectAccountChange }
  | { outcome: `changed`; current: string }
  | { outcome: `not_found` | `not_offered` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const ACCOUNT_LOCK = 4_900_358

/** Every `project_accounts` row, project to account. */
export async function readProjectAccounts(sql: postgres.Sql): Promise<Map<string, string>> {
  const rows = await sql<{ project: string; account: string }[]>`
    SELECT project, account FROM project_accounts`
  return new Map(rows.map((row) => [row.project, row.account]))
}

/** The account `project` runs on: its `project_accounts` row, else `personal`. */
export async function readProjectAccount(sql: postgres.Sql, project: string): Promise<string> {
  const [row] = await sql<{ account: string }[]>`
    SELECT account FROM project_accounts WHERE project = ${project}`
  return row?.account ?? DEFAULT_ACCOUNT
}

/** The accounts on offer, by name: the profiles with a non-empty token file on the host. */
export async function readOfferedAccounts(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ account: string }[]>`
    SELECT account FROM engine_accounts ORDER BY account`
  return rows.map((row) => row.account)
}

/**
 * Replaces the accounts on offer with `accounts` when the set differs, in one transaction with a
 * change notice so open pages show it; the same set writes nothing. Run by the dispatcher on the
 * host, the only process that can see the token files. Each name must be an `AccountName`.
 */
export async function saveOfferedAccounts(
  sql: postgres.Sql,
  accounts: readonly string[],
  now: Date,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_LOCK})`
    const before = await readOfferedAccounts(db)
    const after = [...new Set(accounts)].sort()
    if (before.join(`\n`) === after.join(`\n`)) return false
    await db`DELETE FROM engine_accounts WHERE NOT (account = ANY(${db.array(after)}::text[]))`
    if (after.length > 0) {
      await db`
        INSERT INTO engine_accounts ${db(after.map((account) => ({ account, seen_at: now })))}
        ON CONFLICT (account) DO NOTHING`
    }
    await announceEngineChange(db, 1)
    return true
  }) as boolean
}

/**
 * Sets `project`'s account to `value` when the account now is `expected`, in one transaction with
 * its `project.account_set` audit row (`{ project, old, new }`) and a change notice. A project with
 * no page is `not_found`; a `value` equal to the account now is `unchanged`, whatever `expected`
 * says, so a retried set answers as it did; another account than `expected` is `changed` with the
 * account now; a `value` the host has no sign-in for is `not_offered`. None of those writes
 * anything. Two sets of one project take one lock. `value` must be an `AccountName` already.
 */
export async function setProjectAccount(
  sql: postgres.Sql,
  project: string,
  value: string,
  expected: string,
  actor: ProjectActor,
): Promise<SetAccountOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_LOCK}, hashtext(${project}))`
    if (!(await readProjectNames(db)).includes(project)) return { outcome: `not_found` }
    const current = await readProjectAccount(db, project)
    const change = { name: project, account: value, previous: current }
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (value === current) return { outcome: `unchanged`, change }
    if (current !== expected) return { outcome: `changed`, current }
    if (!(await readOfferedAccounts(db)).includes(value)) return { outcome: `not_offered` }
    await db`
      INSERT INTO project_accounts (project, account, updated_by)
      VALUES (${project}, ${value}, ${actor.userId})
      ON CONFLICT (project) DO UPDATE
        SET account = EXCLUDED.account, updated_by = EXCLUDED.updated_by, updated_at = now()`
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
