/**
 * "Add project" (docs/engine-projects.md): registers `spy4x/<name>` in this instance's own
 * `projects_added`, never in the mirrored `engine_projects`, and never in the old engine's file.
 * A project added here has no row in `engine_project_limits`, which is lead limit 0, so the lead
 * plans nothing there until its limit is raised. Its `project_accounts` row holds the account it
 * runs on, one the host has a sign-in for.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_ADDED_EVENT, type ProjectCheck, projectRepo } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { checkProject } from "@server/engine-overview/check-project.ts"

/**
 * Who writes, for the audit row: the signed-in operator and the request, or `null` for both when
 * the engine writes on its own (it pauses itself after two failed lead runs).
 */
export interface ProjectActor {
  userId: number | null
  requestId: string | null
}

/** What an add came to: `added`, or why nothing changed. */
export type AddProjectOutcome = `added` | Exclude<ProjectCheck, `free`> | `not_offered`

/** The audit row's `entity_type`. */
export const PROJECT_ENTITY = `project`

/** Any number, so two adds of the same name run one after the other. */
const ADD_LOCK = 4_900_198

/**
 * Adds `name` as `spy4x/<name>` on `account` when {@link checkProject} says `free` and the host has
 * a sign-in for `account` (`not_offered` otherwise), in one transaction with its `project_accounts`
 * row, its `project.added` audit row and a change notice that refreshes open dashboards. Adding
 * it again answers `exists` and writes nothing, also when two adds race: they take one lock, and
 * the insert does nothing on a conflict.
 */
export async function addProject(
  sql: postgres.Sql,
  name: string,
  account: string,
  actor: ProjectActor,
): Promise<AddProjectOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ADD_LOCK})`
    const check = await checkProject(db, name)
    if (check !== `free`) return check
    const [offered] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!offered) return `not_offered`
    const repo = projectRepo(name)
    const inserted = await db`
      INSERT INTO projects_added (name, repo, added_by) VALUES (${name}, ${repo}, ${actor.userId})
      ON CONFLICT (name) DO NOTHING
      RETURNING name`
    if (inserted.length === 0) return `exists`
    await db`
      INSERT INTO project_accounts (project, account, updated_by)
      VALUES (${name}, ${account}, ${actor.userId})
      ON CONFLICT (project) DO UPDATE
        SET account = EXCLUDED.account, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_ADDED_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ name, repo, account })}
      )`
    await announceEngineChange(db, 1)
    return `added`
  }) as AddProjectOutcome
}
