/**
 * A project set live or back to shadow mode from the API (docs/engine-projects.md, "Set a project
 * live"): its row in `queue_projects`, which the tick and the dispatcher read. A live project gets
 * real runs; a project in shadow mode, or without a row, only has its decisions recorded.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_LIVE_SET_EVENT, type ProjectLiveChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { writableProjects } from "./writable-projects.ts"
import { LIVE_LOCK, PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetProjectLiveOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectLiveChange }
  | { outcome: `not_found` }

/** Whether `project` is live: its `queue_projects` row is out of shadow mode. No row is shadow. */
export async function readProjectLive(sql: postgres.Sql, project: string): Promise<boolean> {
  const [row] = await sql<{ shadow: boolean }[]>`
    SELECT shadow FROM queue_projects WHERE project = ${project}`
  return row !== undefined && !row.shadow
}

/**
 * Sets `project` live (`live` true) or back to shadow mode, in one transaction with its
 * `project.live_set` audit row (`{ project, old, new }`, both booleans) and a change notice that
 * refreshes open dashboards. A project with no page is `not_found`; a project already in that state
 * is `unchanged`. Neither writes anything, so a set sent twice logs once. Two sets of one project
 * take one lock, so the second reads the first's state. `project` reaches SQL only as a value.
 */
export async function setProjectLive(
  sql: postgres.Sql,
  project: string,
  live: boolean,
  actor: ProjectActor,
): Promise<SetProjectLiveOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${LIVE_LOCK}, hashtext(${project}))`
    // Two names take different advisory locks. Lock their shared rows in the same order.
    await db`SELECT project FROM queue_projects
      WHERE repo_id = (SELECT repo_id FROM queue_projects WHERE project = ${project})
      ORDER BY project FOR UPDATE`
    if (!(await writableProjects(db, !live)).has(project)) return { outcome: `not_found` }
    const previous = await readProjectLive(db, project)
    const change = { name: project, live, previous }
    if (live === previous) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${project}, ${!live}, now())
      ON CONFLICT (project) DO UPDATE SET shadow = EXCLUDED.shadow, updated_at = EXCLUDED.updated_at`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_LIVE_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: previous, new: live })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetProjectLiveOutcome
}
