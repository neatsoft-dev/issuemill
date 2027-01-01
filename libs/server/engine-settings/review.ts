/**
 * A project's daily review switched on or off from its page or a shell (docs/engine-projects.md,
 * "Turn on the daily review"): its row in `project_reviews`, which the review job reads
 * (docs/engine-review.md). A row means the review is on.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_REVIEW_SET_EVENT, type ProjectReviewChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { writableProjects } from "./writable-projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetProjectReviewOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectReviewChange }
  | { outcome: `not_found` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const REVIEW_LOCK = 4_900_330

/**
 * Turns project `name`'s daily review on or off, in one transaction with its `project.review_set`
 * audit row (`{ project, old, new }`, both booleans) and a change notice that refreshes open
 * dashboards. A project with no page is `not_found`; a review already in that state is
 * `unchanged`. Neither writes anything, so a set sent twice logs once. Two sets of one project
 * take one lock, so the second reads the first's state. `name` reaches SQL only as a value.
 */
export async function setProjectReview(
  sql: postgres.Sql,
  { name, on }: { name: string; on: boolean },
  actor: ProjectActor,
): Promise<SetProjectReviewOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${REVIEW_LOCK}, hashtext(${name}))`
    // Use the same lock order as setProjectLive while resolving the owner and its switches.
    const registrations = await db<{ project: string }[]>`
      SELECT project FROM queue_projects
       WHERE project = ${name} OR repo_id = (SELECT repo_id FROM queue_projects WHERE project = ${name})
       ORDER BY project FOR UPDATE`
    if (!(await writableProjects(db)).has(name)) return { outcome: `not_found` }
    const names = registrations.length ? registrations.map((row) => row.project) : [name]
    const enabled = await db<{ project: string }[]>`
      SELECT project FROM project_reviews WHERE project IN ${db(names)} ORDER BY project`
    const previous = enabled.length > 0
    const change = { name, on, previous }
    if (on === previous) return { outcome: `unchanged`, change }
    if (on) {
      await db`
        INSERT INTO project_reviews (project, updated_by) VALUES (${name}, ${actor.userId})`
    } else await db`DELETE FROM project_reviews WHERE project IN ${db(names)}`
    const changed = on ? [{ project: name }] : enabled
    for (const { project } of changed) {
      await db`
        INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
        VALUES (
          ${PROJECT_REVIEW_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
          ${db.json({ project, old: previous, new: on })}
        )`
    }
    await announceEngineChange(db, changed.length)
    return { outcome: `set`, change }
  }) as SetProjectReviewOutcome
}
