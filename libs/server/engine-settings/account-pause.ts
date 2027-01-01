/**
 * The owner's pause of one account (docs/engine-pause.md, "Pause one account"): stored in
 * `engine_account_pauses`, never in `engine_account_holds`, whose rows the engine's automatic holds
 * overwrite and delete.
 *
 * @module
 */
import type postgres from "postgres"
import {
  ACCOUNT_PAUSE_SET_EVENT,
  DEFAULT_ACCOUNT,
  type PauseChange,
  type Provider,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import type { ProjectActor } from "./add-project.ts"
import { ACCOUNT_ENTITY, type GroupScope, inScope } from "./groups.ts"

/** An account's pause: its reason and its end, `null` for none. */
export interface AccountPause {
  reason: string
  until: Date | null
}

/** What a set came to: the change (or no change), not found in scope, or the reason in force instead. */
export type SetAccountPauseOutcome =
  | { outcome: `set` | `unchanged`; change: PauseChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` }

/** Any number, so two sets run one after the other. */
const ACCOUNT_PAUSE_LOCK = 4_902_125

const iso = (date: Date | null) => date?.toISOString() ?? null

/**
 * Each account's pause in force at `now`, by account: one whose `until` is at or before `now` has
 * ended, though its row stays.
 */
export async function readAccountPauses(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, AccountPause>> {
  const rows = await sql<(AccountPause & { account: string })[]>`
    SELECT account, reason, until FROM engine_account_pauses
     WHERE until IS NULL OR until > ${now} ORDER BY account`
  return new Map(rows.map(({ account, reason, until }) => [account, { reason, until }]))
}

/** A pause in force and its account's coding agent, `null` when the account lost its sign-in. */
export interface GroupAccountPause extends AccountPause {
  account: string
  provider: Provider | null
}

/**
 * The pauses in force at `now` ({@link readAccountPauses}) of the accounts in `account`'s group,
 * by account. The accounts of no group count as one group.
 */
export async function readGroupAccountPauses(
  sql: postgres.Sql,
  account: string,
  now: Date,
): Promise<GroupAccountPause[]> {
  const rows = await sql<GroupAccountPause[]>`
    SELECT p.account, e.provider, p.reason, p.until FROM engine_account_pauses p
      LEFT JOIN engine_accounts e ON e.account = p.account
      LEFT JOIN account_groups a ON a.account = p.account
     WHERE (p.until IS NULL OR p.until > ${now})
       AND a.group_id IS NOT DISTINCT FROM
         (SELECT group_id FROM account_groups WHERE account = ${account})
     ORDER BY p.account`
  return [...rows]
}

/**
 * Pauses `account` for the reason `value` until `until` (`null`: no end), or resumes it on `null`,
 * when the pause in force at `at` is `expected` (`null`: none), in one transaction with its
 * `account.pause_set` audit row and a change notice that refreshes open dashboards. A reason or end
 * that is not the expected one any more is `changed` with the reason now; the reason and the end it
 * has already are `unchanged`. Neither writes anything, so a retried set logs once. `value` must be
 * a valid reason already, and `until` is ignored on a resume.
 */
export async function setAccountPause(
  sql: postgres.Sql,
  account: string,
  value: string | null,
  expected: AccountPause | null,
  actor: ProjectActor,
  until: Date | null = null,
  at = new Date(),
  scope: GroupScope | null = null,
): Promise<SetAccountPauseOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_PAUSE_LOCK})`
    const active = (await readAccountPauses(db, at)).get(account)
    if (scope !== null) {
      const [groupRow] = await db<{ group: string }[]>`
        SELECT g.id AS "group" FROM account_groups a
          JOIN groups g ON g.id = a.group_id
         WHERE a.account = ${account} AND g.deleted_at IS NULL`
      const groupId = groupRow?.group ?? null
      if (!inScope(scope, groupId)) return { outcome: `not_found` }
      if (!groupRow && !active && account !== DEFAULT_ACCOUNT) {
        const [known] = await db`
          SELECT 1 FROM engine_accounts WHERE account = ${account}
          UNION ALL
          SELECT 1 FROM project_accounts WHERE account = ${account}
          LIMIT 1`
        if (!known) return { outcome: `not_found` }
      }
    }
    const current = active?.reason ?? null
    if (
      current !== (expected?.reason ?? null) ||
      active?.until?.getTime() !== expected?.until?.getTime()
    ) return { outcome: `changed`, current }
    const oldUntil = iso(active?.until ?? null)
    const newUntil = value === null ? null : iso(until)
    const change = { reason: value, previous: current, until: newUntil }
    if (value === current && newUntil === oldUntil) return { outcome: `unchanged`, change }
    if (value === null) await db`DELETE FROM engine_account_pauses WHERE account = ${account}`
    else {
      await db`
        INSERT INTO engine_account_pauses (account, reason, until, updated_by)
        VALUES (${account}, ${value}, ${newUntil}, ${actor.userId})
        ON CONFLICT (account) DO UPDATE
          SET reason = EXCLUDED.reason, until = EXCLUDED.until, updated_by = EXCLUDED.updated_by,
              updated_at = now()`
    }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${ACCOUNT_PAUSE_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${ACCOUNT_ENTITY},
        ${db.json({ account, old: current, new: value, oldUntil, until: newUntil })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetAccountPauseOutcome
}
