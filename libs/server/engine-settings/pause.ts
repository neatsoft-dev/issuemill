/**
 * The new engine's own pause set from the API (docs/engine-pause.md): stored in this instance's
 * one-row `engine_pause`, never in the mirrored `engine_meta`, which the mirror overwrites, and
 * never in the old engine's file. A pass with a live project obeys it, and the pages and the report
 * read it through `readPassPause` (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { PAUSE_SET_EVENT, type PauseChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { liftIdleHolds, readActivePause } from "@server/engine-queue/+lib.ts"
import type { AccountPause } from "./account-pause.ts"
import type { ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetPauseOutcome =
  | { outcome: `set` | `unchanged`; change: PauseChange }
  | { outcome: `changed`; current: string | null }

/** The audit row's `entity_type`. */
export const PAUSE_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const PAUSE_LOCK = 4_900_216

const iso = (date: Date | null) => date?.toISOString() ?? null

/**
 * Pauses the engine for the reason `value` until `until` (`null`: no end), or resumes it on `null`,
 * when the pause in force at `at` is `expected` (`null`: none), in one transaction with its
 * `engine.pause_set` audit row (`{ old, new, oldUntil, until }`) and a change notice that refreshes
 * open dashboards. A pause whose end is at or before `at` counts as none. A reason or end that is
 * not the expected one any more is `changed` with the reason now; the reason and the end it has
 * already are `unchanged`. Neither
 * writes anything, so a retried set logs once. Two sets take one lock, so the second reads the
 * first's reason. `value` must be a valid reason already, and `until` is ignored on a resume. A
 * resume also ends every idle hold (`liftIdleHolds`), even when nothing was paused.
 */
export async function setPause(
  sql: postgres.Sql,
  value: string | null,
  expected: AccountPause | null,
  actor: ProjectActor,
  until: Date | null = null,
  at = new Date(),
): Promise<SetPauseOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${PAUSE_LOCK})`
    const active = await readActivePause(db, at)
    const current = active?.reason ?? null
    if (
      current !== (expected?.reason ?? null) ||
      active?.until?.getTime() !== expected?.until?.getTime()
    ) return { outcome: `changed`, current }
    // A resume ends every idle hold too, as the old `unpause`, even when nothing was paused.
    if (value === null) await liftIdleHolds(db, at)
    const oldUntil = iso(active?.until ?? null)
    const newUntil = value === null ? null : iso(until)
    const change = { reason: value, previous: current, until: newUntil }
    if (value === current && newUntil === oldUntil) return { outcome: `unchanged`, change }
    if (value === null) await db`DELETE FROM engine_pause`
    else {
      await db`
        INSERT INTO engine_pause (reason, until) VALUES (${value}, ${newUntil})
        ON CONFLICT (id) DO UPDATE
          SET reason = EXCLUDED.reason, until = EXCLUDED.until, updated_at = now()`
    }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PAUSE_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PAUSE_ENTITY},
        ${db.json({ old: current, new: value, oldUntil, until: newUntil })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetPauseOutcome
}
