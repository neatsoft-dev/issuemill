/**
 * A project stopped from the API (docs/engine-projects.md, "Stop a project"): its row in
 * `project_stops`, which a pass with a live project reads (`ownInputs`,
 * `@server/engine-queue/own-settings.ts`) to start no run in it. Runs already going go on.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_STOP_SET_EVENT, type ProjectStopChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetProjectStopOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectStopChange }
  | { outcome: `changed`; current: string | null }
  | { outcome: `not_found` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const STOP_LOCK = 4_900_325

/** Why `project` is stopped, or `null` when it is not. */
export async function readProjectStop(sql: postgres.Sql, project: string): Promise<string | null> {
  const [row] = await sql<{ reason: string }[]>`
    SELECT reason FROM project_stops WHERE project = ${project}`
  return row?.reason ?? null
}

/**
 * Stops `project` for the reason `value`, or clears its stop on `null`, when its reason now is
 * `expected`, in one transaction with its `project.stop_set` audit row (`{ project, old, new }`,
 * reasons or `null`) and a change notice that refreshes open dashboards. A project with no page is
 * `not_found`; a reason that is not `expected` any more is `changed` with the reason now; the reason
 * it has already is `unchanged`. None of them writes anything, so a retried set logs once. Two sets
 * of one project take one lock, so the second reads the first's reason. `value` must be a valid
 * reason already; `project` reaches SQL only as a value.
 */
export async function setProjectStop(
  sql: postgres.Sql,
  project: string,
  value: string | null,
  expected: string | null,
  actor: ProjectActor,
): Promise<SetProjectStopOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${STOP_LOCK}, hashtext(${project}))`
    if (!(await readProjectNames(db)).includes(project)) return { outcome: `not_found` }
    const current = await readProjectStop(db, project)
    if (current !== expected) return { outcome: `changed`, current }
    const change = { name: project, reason: value, previous: current }
    if (value === current) return { outcome: `unchanged`, change }
    if (value === null) await db`DELETE FROM project_stops WHERE project = ${project}`
    else {
      await db`
        INSERT INTO project_stops (project, reason, updated_by) VALUES (${project}, ${value}, ${actor.userId})
        ON CONFLICT (project) DO UPDATE
          SET reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = now()`
    }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_STOP_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetProjectStopOutcome
}
