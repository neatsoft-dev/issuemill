/**
 * A project's cloud-run setting (`queue_projects.cloud_enabled`): whether its leads may run in
 * Claude Code cloud sessions. Off by default and when the project has no row.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_CLOUD_SET_EVENT, type ProjectCloudChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { writableProjects } from "./writable-projects.ts"
import { LIVE_LOCK, PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetProjectCloudOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectCloudChange }
  | { outcome: `not_found` }

/** Whether `project` may run leads in the cloud. No row is off. */
export async function readProjectCloud(sql: postgres.Sql, project: string): Promise<boolean> {
  const [row] = await sql<{ cloud_enabled: boolean }[]>`
    SELECT cloud_enabled FROM queue_projects WHERE project = ${project}`
  return row?.cloud_enabled ?? false
}

/**
 * Turns cloud runs on (`cloud` true) or off for `project`, in one transaction with its
 * `project.cloud_set` audit row (`{ project, old, new }`, both booleans) and a change notice that
 * refreshes open dashboards. A project with no page is `not_found`; a project already in that state
 * is `unchanged`. Neither writes anything, so a set sent twice logs once. Two sets of one project
 * take one lock, so the second reads the first's state. `project` reaches SQL only as a value.
 */
export async function setProjectCloud(
  sql: postgres.Sql,
  project: string,
  cloud: boolean,
  actor: ProjectActor,
): Promise<SetProjectCloudOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${LIVE_LOCK}, hashtext(${project}))`
    // Two names take different advisory locks. Lock their shared rows in the same order.
    await db`SELECT project FROM queue_projects
      WHERE repo_id = (SELECT repo_id FROM queue_projects WHERE project = ${project})
      ORDER BY project FOR UPDATE`
    if (!(await writableProjects(db, !cloud)).has(project)) return { outcome: `not_found` }
    const previous = await readProjectCloud(db, project)
    const change = { name: project, cloud, previous }
    if (cloud === previous) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO queue_projects (project, cloud_enabled, updated_at)
      VALUES (${project}, ${cloud}, now())
      ON CONFLICT (project) DO UPDATE
        SET cloud_enabled = EXCLUDED.cloud_enabled, updated_at = EXCLUDED.updated_at`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_CLOUD_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: previous, new: cloud })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetProjectCloudOutcome
}
