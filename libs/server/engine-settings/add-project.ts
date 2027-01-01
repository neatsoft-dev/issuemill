/**
 * "Add project" (docs/engine-projects.md): registers `<owner>/<name>` in this instance's own
 * `projects_added`. A new project starts in shadow mode with no project cap.
 * It starts no runs until Live is enabled. Its `project_accounts` row holds the account it
 * runs on, one the host has a sign-in for, and that account's group, which the project joins.
 *
 * @module
 */
import type postgres from "postgres"
import { PROJECT_ADDED_EVENT, type ProjectCheck } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { checkProject } from "@server/engine-overview/check-project.ts"
import { GROUP_LOCK, type GroupScope, inScope, lockProjectGroup } from "./groups.ts"
import { ownerRepo } from "./install.ts"

/**
 * Who writes, for the audit row: the signed-in operator and the request, or `null` for both when
 * no signed-in person makes the write, as when a script sets a pause.
 */
export interface ProjectActor {
  userId: number | null
  requestId: string | null
}

/** What an add came to: `added`, or why nothing changed. */
export type AddProjectOutcome =
  | `added`
  | Exclude<ProjectCheck, `free`>
  | `not_offered`
  | `no_group`

/** The audit row's `entity_type`. */
export const PROJECT_ENTITY = `project`

/** Any number, so two adds of the same name run one after the other. */
const ADD_LOCK = 4_900_198

/** Shared with the corresponding setters. The second lock key is the project's name hash. */
export const LEAD_LIMIT_LOCK = 4_900_201
export const LIVE_LOCK = 4_900_220

/**
 * Adds `name` with its configured repository on `account` in that
 * account's group when {@link checkProject} says `free`, the host has a sign-in for `account`
 * and `scope` sees its group (`not_offered` otherwise; `no_group` for an account without a live
 * group), in one transaction with its `project_accounts` row, its `project.added` audit row and a
 * change notice that refreshes open dashboards. Adding it again answers `exists` and writes
 * nothing, also when two adds race: they take one lock, and the insert does nothing on a conflict.
 */
export async function addProject(
  sql: postgres.Sql,
  name: string,
  account: string,
  actor: ProjectActor,
  scope: GroupScope | null,
): Promise<AddProjectOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ADD_LOCK})`
    const check = await checkProject(db, name)
    if (check !== `free`) return check
    const [offered] = await db`SELECT 1 FROM engine_accounts WHERE account = ${account}`
    if (!offered) return `not_offered`
    await db`SELECT pg_advisory_xact_lock(${GROUP_LOCK})`
    const [owner] = await db<{ group: string }[]>`
      SELECT group_id AS "group" FROM account_groups WHERE account = ${account}`
    if (!owner) return `no_group`
    if (!inScope(scope, owner.group)) return `not_offered`
    if (!(await lockProjectGroup(db, owner.group))) return `no_group`
    // Queue history can give a project a Live switch before registration. Serialize the decision
    // with both setters so a concurrent change takes effect entirely before or after the add.
    await db`SELECT pg_advisory_xact_lock(${LEAD_LIMIT_LOCK}, hashtext(${name}))`
    await db`SELECT pg_advisory_xact_lock(${LIVE_LOCK}, hashtext(${name}))`
    const repo = ownerRepo(name)
    const inserted = await db`
      INSERT INTO projects_added (name, repo, added_by) VALUES (${name}, ${repo}, ${actor.userId})
      ON CONFLICT (name) DO NOTHING
      RETURNING name`
    if (inserted.length === 0) return `exists`
    // Do not inherit unlimited starts. Keep a live tooling project with a positive cap running.
    await db`
      UPDATE queue_projects SET shadow = TRUE, updated_at = now()
      WHERE project = ${name} AND NOT shadow AND NOT EXISTS (
        SELECT 1 FROM v_lead_limits WHERE project = ${name} AND max_leads > 0
      )`
    await db`
      INSERT INTO project_accounts (project, account, group_id, updated_by)
      VALUES (${name}, ${account}, ${owner.group}, ${actor.userId})
      ON CONFLICT (project) DO UPDATE
        SET account = EXCLUDED.account, group_id = EXCLUDED.group_id,
          updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_ADDED_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ name, repo, account, group: owner.group })}
      )`
    await announceEngineChange(db, 1)
    return `added`
  }) as AddProjectOutcome
}
