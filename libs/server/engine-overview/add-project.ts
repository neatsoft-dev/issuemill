/**
 * "Add project" (docs/engine-projects.md): registers `spy4x/<name>` in this instance's own
 * `projects_added`, never in the mirrored `engine_projects`, and never in the old engine's file.
 * A project added here has no row in `engine_project_limits`, which is lead limit 0, so the lead
 * plans nothing there until its limit is raised.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_ADDED_EVENT, type ProjectCheck, projectRepo } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"

/** Who adds: the signed-in operator and the request, for the audit row. */
export interface ProjectActor {
  userId: number
  requestId: string | null
}

/** What an add came to: `added`, or why nothing changed. */
export type AddProjectOutcome = `added` | Exclude<ProjectCheck, `free`>

/** The audit row's `entity_type`. */
export const PROJECT_ENTITY = `project`

/** Any number, so two adds of the same name run one after the other. */
const ADD_LOCK = 4_900_198

/**
 * What adding `name` would come to now: `exists` when the old engine's registry (mirrored) or this
 * instance's has it, else `no_checkout` when the mirror saw no checkout of it on the host, else
 * `free`. `name` must be a `RepositoryName` already; it reaches SQL only as a value.
 */
export async function checkProject(sql: postgres.Sql, name: string): Promise<ProjectCheck> {
  const [row] = await sql<{ registered: boolean; checkout: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM engine_projects WHERE name = ${name})
        OR EXISTS (SELECT 1 FROM projects_added WHERE name = ${name}) AS registered,
      EXISTS (SELECT 1 FROM engine_checkouts WHERE name = ${name}) AS checkout`
  return row.registered ? `exists` : row.checkout ? `free` : `no_checkout`
}

/**
 * Adds `name` as `spy4x/<name>` when {@link checkProject} says `free`, in one transaction with its
 * `project.added` audit row and a change notice that refreshes open dashboards. Adding it again
 * answers `exists` and writes nothing, also when two adds race: they take one lock, and the insert
 * does nothing on a conflict.
 */
export async function addProject(
  sql: postgres.Sql,
  name: string,
  actor: ProjectActor,
): Promise<AddProjectOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ADD_LOCK})`
    const check = await checkProject(db, name)
    if (check !== `free`) return check
    const repo = projectRepo(name)
    const inserted = await db`
      INSERT INTO projects_added (name, repo, added_by) VALUES (${name}, ${repo}, ${actor.userId})
      ON CONFLICT (name) DO NOTHING
      RETURNING name`
    if (inserted.length === 0) return `exists`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_ADDED_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ name, repo })}
      )`
    await announceEngineChange(db, 1)
    return `added`
  }) as AddProjectOutcome
}
