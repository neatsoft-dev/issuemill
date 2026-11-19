/**
 * The new engine's own load-hold limits set from the API (docs/engine-queue.md, "Set the load
 * limits"): the CPU pressure and CI backlog limits, their lower "only the focus starts" limits and
 * the finishing-run cap, stored in this instance's one-row `engine_load_limits`, never in the
 * mirrored `engine_meta`, which the mirror overwrites. A pass with a live project obeys them
 * through `ownInputs` (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { LOAD_LIMITS_SET_EVENT, type LoadLimits, type LoadLimitsChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import {
  CI_KEY,
  CI_OTHER_KEY,
  FINISH_CAP_KEY,
  PRESSURE_KEY,
  PRESSURE_OTHER_KEY,
} from "@server/engine-queue/load-hold.ts"
import { loadLimitsOf } from "@server/engine-queue/mirror.ts"
import { readOwnLoadLimits } from "@server/engine-queue/own-settings.ts"
import type { ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetLoadLimitsOutcome =
  | { outcome: `set` | `unchanged`; change: LoadLimitsChange }
  | { outcome: `changed`; current: LoadLimits }

/** The audit row's `entity_type`. */
export const LOAD_LIMITS_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const LOAD_LIMITS_LOCK = 4_900_271

const KEYS = [PRESSURE_KEY, CI_KEY, PRESSURE_OTHER_KEY, CI_OTHER_KEY, FINISH_CAP_KEY]

/** Whether `a` and `b` hold the same five limits. */
const same = (a: LoadLimits, b: LoadLimits) =>
  a.pressure === b.pressure && a.ci === b.ci && a.pressureOther === b.pressureOther &&
  a.ciOther === b.ciOther && a.finishCap === b.finishCap

/**
 * The load limits in force on a live pass: the ones set here, else the mirrored ones, each invalid
 * or missing mirrored key read as the tick reads it (`loadLimitsOf`).
 */
export async function readLoadLimits(sql: postgres.Sql): Promise<LoadLimits> {
  const own = await readOwnLoadLimits(sql)
  if (own) return own
  const rows = await sql<{ key: string; value: string }[]>`
    SELECT key, value FROM engine_meta WHERE key IN ${sql(KEYS)}`
  return loadLimitsOf(new Map(rows.map((row) => [row.key, row.value])))
}

/**
 * Sets the load limits to `value` when the limits now are `expected`, in one transaction with
 * their `engine.load_limits_set` audit row (`{ old, new }`) and a change notice that refreshes open
 * dashboards. A `value` equal to the limits now is `unchanged`, whatever `expected` says, so a
 * retried set that landed already answers as it did; any other limits that are not `expected` are
 * `changed` with the limits now. Neither writes anything, so a retried set logs once. Two sets take
 * one lock, so the second reads the first's limits. `value` must be valid limits already.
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
    if (same(value, current)) return { outcome: `unchanged`, change }
    if (!same(current, expected)) return { outcome: `changed`, current }
    await db`
      INSERT INTO engine_load_limits (pressure, ci, pressure_other, ci_other, finish_cap, updated_by)
      VALUES (
        ${limits.pressure}, ${limits.ci}, ${limits.pressureOther}, ${limits.ciOther},
        ${limits.finishCap}, ${actor.userId}
      )
      ON CONFLICT (id) DO UPDATE
        SET pressure = EXCLUDED.pressure, ci = EXCLUDED.ci,
            pressure_other = EXCLUDED.pressure_other, ci_other = EXCLUDED.ci_other,
            finish_cap = EXCLUDED.finish_cap, updated_by = EXCLUDED.updated_by, updated_at = now()`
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
