/**
 * A project's lead limit set from the API (docs/engine-projects.md, "Set the lead limit"): stored
 * in this instance's own `project_lead_limits`, never in the mirrored `engine_project_limits` or
 * `engine_limit_changes`, which the mirror overwrites, and never in the old engine's file. Pages
 * read the effective limit through `v_lead_limits`, and so do the dispatcher and the tick while a
 * project is live.
 *
 * @module
 */
import type postgres from "postgres"
import { LEAD_LIMIT_SET_EVENT, type LeadLimitChange } from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { readRunningByProject } from "@server/engine-overview/project-list.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetLeadLimitOutcome =
  | { outcome: `set` | `unchanged`; change: LeadLimitChange }
  | { outcome: `changed`; current: number }
  | { outcome: `not_found` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const LEAD_LIMIT_LOCK = 4_900_201

/** The lead limit a page shows for `project`: `v_lead_limits`' row, else 0. */
export async function readLeadLimit(sql: postgres.Sql, project: string): Promise<number> {
  const [row] = await sql<{ maxLeads: number }[]>`
    SELECT max_leads AS "maxLeads" FROM v_lead_limits WHERE project = ${project}`
  return row?.maxLeads ?? 0
}

/**
 * Sets `project`'s lead limit to `value` when the limit now is `expected`, in one transaction with
 * its `project.lead_limit_set` audit row (`{ project, old, new }`) and a change notice that
 * refreshes open dashboards. A project with no page is `not_found`; a `value` equal to the limit
 * now is `unchanged`, whatever `expected` says, so a retried set that landed already answers as it
 * did; any other limit that is not `expected` any more is `changed` with the limit now. None of
 * those writes anything, so a retried set logs once. Two sets of one project
 * take one lock, so the second reads the first's value. `value` must be a valid limit already;
 * `project` reaches SQL only as a value.
 */
export async function setLeadLimit(
  sql: postgres.Sql,
  project: string,
  value: number,
  expected: number,
  actor: ProjectActor,
): Promise<SetLeadLimitOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${LEAD_LIMIT_LOCK}, hashtext(${project}))`
    if (!(await readProjectNames(db)).includes(project)) return { outcome: `not_found` }
    const current = await readLeadLimit(db, project)
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (value === current) return { outcome: `unchanged`, change: await change(current) }
    if (current !== expected) return { outcome: `changed`, current }
    await db`
      INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES (${project}, ${value}, ${actor.userId})
      ON CONFLICT (project) DO UPDATE
        SET max_leads = EXCLUDED.max_leads, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${LEAD_LIMIT_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: current, new: value })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change: await change(current) }

    async function change(previous: number): Promise<LeadLimitChange> {
      const running = (await readRunningByProject(db)).get(project) ?? 0
      return { name: project, leadLimit: value, previous, running }
    }
  }) as SetLeadLimitOutcome
}
