/**
 * The owner's pause of one group (docs/engine-pause.md, "Pause a group"): stored in
 * `engine_group_pauses`, separate from its accounts' own pauses and its daily limit.
 *
 * @module
 */
import type postgres from "postgres"
import { GROUP_PAUSE_SET_EVENT, type GroupRef, type PauseChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import type { AccountPause } from "./account-pause.ts"
import type { ProjectActor } from "./add-project.ts"
import { GROUP_ENTITY, type GroupScope, inScope } from "./groups.ts"

/** What a set came to: the change (or no change), not found in scope, or the reason in force instead. */
export type SetGroupPauseOutcome =
  | { outcome: `set` | `unchanged`; change: PauseChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` }

/** Any number, so two sets run one after the other. */
const GROUP_PAUSE_LOCK = 4_902_126

const iso = (date: Date | null) => date?.toISOString() ?? null

/**
 * Each live group's pause in force at `now`, by group id: one whose `until` is at or before `now`
 * has ended, though its row stays.
 */
export async function readGroupPauses(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, AccountPause>> {
  const rows = await sql<(AccountPause & { group: string })[]>`
    SELECT p.group_id AS "group", p.reason, p.until
      FROM engine_group_pauses p
      JOIN groups g ON g.id = p.group_id AND g.deleted_at IS NULL
     WHERE p.until IS NULL OR p.until > ${now}
     ORDER BY p.group_id`
  return new Map(rows.map(({ group, reason, until }) => [group, { reason, until }]))
}

/**
 * The live group of `account` and its active pause at `now`, or `null` when it belongs to no live
 * group or that group is not paused.
 */
export async function readAccountGroupPause(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  now: Date,
): Promise<{ group: GroupRef; pause: AccountPause } | null> {
  const [row] = await sql<{ id: string; name: string; reason: string; until: Date | null }[]>`
    SELECT g.id, g.name, p.reason, p.until
      FROM account_groups a
      JOIN groups g ON g.id = a.group_id AND g.deleted_at IS NULL
      JOIN engine_group_pauses p ON p.group_id = g.id
     WHERE a.account = ${account}
       AND (p.until IS NULL OR p.until > ${now})`
  return row
    ? { group: { id: row.id, name: row.name }, pause: { reason: row.reason, until: row.until } }
    : null
}

/**
 * The live group of `project` and its active pause at `now`, or `null` when it belongs to no live
 * group or that group is not paused.
 */
export async function readProjectGroupPause(
  sql: postgres.Sql | postgres.TransactionSql,
  project: string,
  now: Date,
): Promise<{ group: GroupRef; pause: AccountPause } | null> {
  const [row] = await sql<{ id: string; name: string; reason: string; until: Date | null }[]>`
    SELECT g.id, g.name, p.reason, p.until
      FROM project_accounts pa
      JOIN groups g ON g.id = pa.group_id AND g.deleted_at IS NULL
      JOIN engine_group_pauses p ON p.group_id = g.id
     WHERE pa.project = ${project}
       AND (p.until IS NULL OR p.until > ${now})`
  return row
    ? { group: { id: row.id, name: row.name }, pause: { reason: row.reason, until: row.until } }
    : null
}

/**
 * Pauses `group` for the reason `value` until `until` (`null`: no end), or resumes it on `null`,
 * when the pause in force at `at` is `expected` (`null`: none), in one transaction with its
 * `group.pause_set` audit row and a change notice that refreshes open dashboards. A group that is
 * not live or outside `scope` is `not_found`. A reason or end that is not the expected one any more
 * is `changed` with the reason now; the reason and the end it has already are `unchanged`. Neither
 * writes anything, so a retried set logs once. `value` must be a valid reason already, and `until`
 * is ignored on a resume.
 */
export async function setGroupPause(
  sql: postgres.Sql,
  group: string,
  value: string | null,
  expected: AccountPause | null,
  actor: ProjectActor,
  until: Date | null = null,
  at = new Date(),
  scope: GroupScope | null = null,
): Promise<SetGroupPauseOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${GROUP_PAUSE_LOCK})`
    const [live] = await db`SELECT 1 FROM groups WHERE id = ${group} AND deleted_at IS NULL`
    if (!inScope(scope, group) || !live) return { outcome: `not_found` }
    const active = (await readGroupPauses(db, at)).get(group)
    const current = active?.reason ?? null
    if (
      current !== (expected?.reason ?? null) ||
      active?.until?.getTime() !== expected?.until?.getTime()
    ) return { outcome: `changed`, current }
    const oldUntil = iso(active?.until ?? null)
    const newUntil = value === null ? null : iso(until)
    const change = { reason: value, previous: current, until: newUntil }
    if (value === current && newUntil === oldUntil) return { outcome: `unchanged`, change }
    if (value === null) await db`DELETE FROM engine_group_pauses WHERE group_id = ${group}`
    else {
      await db`
        INSERT INTO engine_group_pauses (group_id, reason, until, updated_by)
        VALUES (${group}, ${value}, ${newUntil}, ${actor.userId})
        ON CONFLICT (group_id) DO UPDATE
          SET reason = EXCLUDED.reason, until = EXCLUDED.until, updated_by = EXCLUDED.updated_by,
              updated_at = now()`
    }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${GROUP_PAUSE_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${GROUP_ENTITY},
        ${db.json({ group, old: current, new: value, oldUntil, until: newUntil })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetGroupPauseOutcome
}
