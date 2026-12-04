/**
 * A project's check rule set from the API or the settings CLI (docs/engine-projects.md, "Set a
 * project's checks"): the checks a pull request's head must have green by name, whether a head
 * with no checks may merge, and whether merge on green merges at all, on its row in
 * `queue_projects`, which merge on green reads (docs/engine-queue.md, "Merge on green").
 *
 * @module
 */
import type postgres from "postgres"
import {
  PROJECT_CHECKS_SET_EVENT,
  type ProjectChecks,
  type ProjectChecksChange,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { PROJECT_ENTITY, type ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetProjectChecksOutcome =
  | { outcome: `set` | `unchanged`; change: ProjectChecksChange }
  | { outcome: `not_found` }

/** The first key of the per-project lock; the second is the hash of the project's name. */
const CHECKS_LOCK = 4_900_221

/**
 * `project`'s check rule; a project without a row lists no check, needs CI and does not merge on
 * green.
 */
export async function readProjectChecks(
  sql: postgres.Sql,
  project: string,
): Promise<ProjectChecks> {
  const [row] = await sql<ProjectChecks[]>`
    SELECT required_checks AS required, merge_without_ci AS "withoutCi", merge_on_green AS merging
      FROM queue_projects WHERE project = ${project}`
  return row
    ? { required: row.required, withoutCi: row.withoutCi, merging: row.merging }
    : { required: [], withoutCi: false, merging: false }
}

const same = (a: ProjectChecks, b: ProjectChecks) =>
  a.withoutCi === b.withoutCi && a.merging === b.merging &&
  a.required.length === b.required.length && a.required.every((name, i) => name === b.required[i])

/**
 * Sets `project`'s check rule to `rule`, its names without repeats in their order, in one
 * transaction with its `project.checks_set` audit row (`{ project, old, new }`) and a change
 * notice. A `rule` without `merging` keeps the project's merge on green switch as it is. A project
 * with no page is `not_found`; the same rule again is `unchanged`. Neither writes anything, so a
 * set sent twice logs once. A new row stays in shadow mode. Two sets of one project take one lock.
 * `project` and the names reach SQL only as values.
 */
export async function setProjectChecks(
  sql: postgres.Sql,
  project: string,
  rule: { required: readonly string[]; withoutCi: boolean; merging?: boolean },
  actor: ProjectActor,
): Promise<SetProjectChecksOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${CHECKS_LOCK}, hashtext(${project}))`
    if (!(await readProjectNames(db)).includes(project)) return { outcome: `not_found` }
    const previous = await readProjectChecks(db, project)
    const next: ProjectChecks = {
      required: [...new Set(rule.required)],
      withoutCi: rule.withoutCi,
      merging: rule.merging ?? previous.merging,
    }
    const change = { name: project, ...next, previous }
    if (same(previous, next)) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO queue_projects
        (project, updated_at, required_checks, merge_without_ci, merge_on_green)
      VALUES (${project}, now(), ${next.required}::text[], ${next.withoutCi}, ${next.merging})
      ON CONFLICT (project) DO UPDATE SET required_checks = EXCLUDED.required_checks,
        merge_without_ci = EXCLUDED.merge_without_ci, merge_on_green = EXCLUDED.merge_on_green,
        updated_at = EXCLUDED.updated_at`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PROJECT_CHECKS_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PROJECT_ENTITY},
        ${db.json({ project, old: { ...previous }, new: { ...next } })}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetProjectChecksOutcome
}
