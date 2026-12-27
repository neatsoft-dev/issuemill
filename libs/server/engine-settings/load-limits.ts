/**
 * The new engine's own load-hold limit set from the API (docs/engine-queue.md, "Set the load
 * limits"): the CPU pressure above which no new work starts, stored in this instance's one-row `engine_load_limits`, never in the
 * mirrored `engine_meta`, which the mirror overwrites. A pass with a live project obeys it
 * through `ownInputs` (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { LOAD_LIMITS_SET_EVENT, type LoadLimits, type LoadLimitsChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readOwnLoadLimits as readLoadLimits } from "@server/engine-queue/own-settings.ts"
import type { ProjectActor } from "./add-project.ts"

export { readLoadLimits }

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetLoadLimitsOutcome =
  | { outcome: `set` | `unchanged`; change: LoadLimitsChange }
  | { outcome: `changed`; current: LoadLimits }

/** The audit row's `entity_type`. */
export const LOAD_LIMITS_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const LOAD_LIMITS_LOCK = 4_900_271

/**
 * Sets the CPU limit to `value` when the limit now is `expected`, in one transaction with
 * their `engine.load_limits_set` audit row (`{ old, new }`) and a change notice that refreshes open
 * dashboards. A `value` equal to the limit now is `unchanged`, whatever `expected` says, so a
 * retried set that landed already answers as it did; any other limit that is not `expected` is
 * `changed` with the limit now. Neither writes anything, so a retried set logs once. Two sets take
 * one lock, so the second reads the first's limit. `value` must be valid already.
 */
export async function setLoadLimits(
  sql: postgres.Sql,
  value: LoadLimits,
  expected: LoadLimits,
  actor: ProjectActor,
): Promise<SetLoadLimitsOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${LOAD_LIMITS_LOCK})`
    const current = await readLoadLimits(db)
    const limits = { ...value }
    const change = { limits, previous: current }
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (value.pressure === current.pressure) return { outcome: `unchanged`, change }
    if (current.pressure !== expected.pressure) return { outcome: `changed`, current }
    await db`
      INSERT INTO engine_load_limits (pressure, updated_by)
      VALUES (${limits.pressure}, ${actor.userId})
      ON CONFLICT (id) DO UPDATE
        SET pressure = EXCLUDED.pressure, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${LOAD_LIMITS_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${LOAD_LIMITS_ENTITY},
        ${db.json({ old: { ...current }, new: limits })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetLoadLimitsOutcome
}
