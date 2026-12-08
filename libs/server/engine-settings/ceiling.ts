/**
 * The new engine's own lead ceiling set from the API (docs/engine-projects.md, "Set the lead
 * ceiling"): the most lead runs at once across all projects, stored in this instance's one-row
 * `engine_ceiling`, never in the mirrored `engine_meta`, which the mirror overwrites, and never in
 * the old engine's file. A pass with a live project obeys it through `ownInputs` and the
 * dispatcher's signals (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { CEILING_SET_EVENT, type CeilingChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { ceilingOf } from "@server/engine-queue/mirror.ts"
import { readOwnCeiling } from "@server/engine-queue/own-settings.ts"
import type { ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetCeilingOutcome =
  | { outcome: `set` | `unchanged`; change: CeilingChange }
  | { outcome: `changed`; current: number }

/** The audit row's `entity_type`. */
export const CEILING_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const CEILING_LOCK = 4_900_219

/**
 * The ceiling in force on a live pass, 0 for none: the one set here, else the mirrored
 * `max_leads`, which reads as none when it is unset or no whole number from 1.
 */
export async function readCeiling(sql: postgres.Sql): Promise<number> {
  return ceilingOver(sql, await readOwnCeiling(sql))
}

/** The ceiling in force given the own one `own` ({@link readOwnCeiling}), 0 for none. */
async function ceilingOver(sql: postgres.Sql, own: number | null | undefined): Promise<number> {
  if (own !== undefined) return own ?? 0
  const [row] = await sql<{ value: string }[]>`
    SELECT value FROM engine_meta WHERE key = 'max_leads'`
  return ceilingOf(row?.value) ?? 0
}

/**
 * Sets the ceiling to `value` (0 for none) when the ceiling now is `expected`, in one transaction
 * with its `engine.ceiling_set` audit row (`{ old, new }`) and a change notice that refreshes open
 * dashboards. A `value` equal to the ceiling now is `unchanged`, whatever `expected` says, so a
 * retried set that landed already answers as it did; any other ceiling that is not `expected` is
 * `changed` with the ceiling now. Neither writes an audit row or a notice, so a retried set logs
 * once, and `changed` writes nothing. An `unchanged` set with no own row stores `value` as the own
 * ceiling, so a later change of the mirrored one no longer moves it. Two sets take one lock, so the
 * second reads the first's value. `value` must be a valid ceiling already.
 */
export async function setCeiling(
  sql: postgres.Sql,
  value: number,
  expected: number,
  actor: ProjectActor,
): Promise<SetCeilingOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${CEILING_LOCK})`
    const own = await readOwnCeiling(db)
    const current = await ceilingOver(db, own)
    const change = { ceiling: value, previous: current }
    const store = () =>
      db`
        INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (${value}, ${actor.userId})
        ON CONFLICT (id) DO UPDATE
          SET max_leads = EXCLUDED.max_leads, updated_by = EXCLUDED.updated_by, updated_at = now()`
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (value === current) {
      // The mirrored ceiling becomes the own one, so a later mirror change no longer moves it.
      if (own === undefined) await store()
      return { outcome: `unchanged`, change }
    }
    if (current !== expected) return { outcome: `changed`, current }
    await store()
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${CEILING_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${CEILING_ENTITY},
        ${db.json({ old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetCeilingOutcome
}
