/**
 * A project's check rule set from the API or the settings CLI (docs/engine-projects.md, "Set a
 * project's checks"): the checks a pull request's head must have green by name, whether a head
 * with no checks may merge, and whether merge on green merges at all, on its row in
 * `queue_projects`, which merge on green reads (docs/queue-merge.md, "Merge on green").
 *
 * @module
 */
import type postgres from "postgres"
import {
  PROJECT_CHECKS_SET_EVENT,
  type ProjectChecks,
  type ProjectChecksChange,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { writableProjects } from "./writable-projects.ts"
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
    SELECT required_checks AS required, merge_without_ci AS "withoutCi", merge_on_green AS merging,
           merge_all AS "mergeAll", manual_only AS "manualOnly", restart_main AS "restartMain",
           reserve_files AS "reserveFiles", approval_checks AS approvals,
           trunk_check AS "trunkCheck"
      FROM queue_projects WHERE project = ${project}`
  return row
    ? {
      required: row.required,
      withoutCi: row.withoutCi,
      merging: row.merging,
      ...(row.mergeAll && { mergeAll: true }),
      ...(row.manualOnly && { manualOnly: true }),
      ...(row.restartMain && { restartMain: true }),
      ...(row.reserveFiles && { reserveFiles: true }),
      ...(row.approvals?.length && { approvals: row.approvals }),
      ...(row.trunkCheck && { trunkCheck: row.trunkCheck }),
    }
    : { required: [], withoutCi: false, merging: false }
}

const sameNames = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((name, i) => name === b[i])

const same = (a: ProjectChecks, b: ProjectChecks) =>
  a.withoutCi === b.withoutCi && a.merging === b.merging && a.mergeAll === b.mergeAll &&
  a.manualOnly === b.manualOnly && a.restartMain === b.restartMain &&
  a.reserveFiles === b.reserveFiles && a.trunkCheck === b.trunkCheck &&
  sameNames(a.required, b.required) && sameNames(a.approvals ?? [], b.approvals ?? [])

/** The fields of a check rule a set changes; a missing field keeps the project's value. */
export interface CheckRuleChange {
  required?: readonly string[]
  withoutCi?: boolean
  merging?: boolean
  mergeAll?: boolean
  manualOnly?: boolean
  restartMain?: boolean
  reserveFiles?: boolean
  approvals?: readonly string[]
  trunkCheck?: string | null
}

/**
 * Sets the fields `rule` has of `project`'s check rule, its names without repeats in their order,
 * in one transaction with its `project.checks_set` audit row (`{ project, old, new }`) and a change
 * notice. A field `rule` leaves out keeps the value read under the project's lock, so two sets of
 * different fields at once both stay. A project with no page is `not_found`; the same rule again
 * is `unchanged`. Neither writes anything, so a set sent twice logs once. A new row stays in shadow
 * mode. `project` and the names reach SQL only as values.
 */
export async function setProjectChecks(
  sql: postgres.Sql,
  project: string,
  rule: CheckRuleChange,
  actor: ProjectActor,
): Promise<SetProjectChecksOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${CHECKS_LOCK}, hashtext(${project}))`
    if (!(await writableProjects(db)).has(project)) return { outcome: `not_found` }
    const previous = await readProjectChecks(db, project)
    const approvals = [...new Set(rule.approvals ?? previous.approvals)]
    const trunkCheck = rule.trunkCheck === undefined
      ? previous.trunkCheck
      : (rule.trunkCheck ?? undefined)
    const next: ProjectChecks = {
      required: [...new Set(rule.required ?? previous.required)],
      withoutCi: rule.withoutCi ?? previous.withoutCi,
      merging: rule.merging ?? previous.merging,
      ...((rule.mergeAll ?? previous.mergeAll) && { mergeAll: true }),
      ...((rule.manualOnly ?? previous.manualOnly) && { manualOnly: true }),
      ...((rule.restartMain ?? previous.restartMain) && { restartMain: true }),
      ...((rule.reserveFiles ?? previous.reserveFiles) && { reserveFiles: true }),
      ...(approvals.length && { approvals }),
      ...(trunkCheck && { trunkCheck }),
    }
    const change = { name: project, ...next, previous }
    if (same(previous, next)) return { outcome: `unchanged`, change }
    await db`
      INSERT INTO queue_projects
        (project, updated_at, required_checks, merge_without_ci, merge_on_green, merge_all,
         manual_only, restart_main, reserve_files, approval_checks, trunk_check)
      VALUES (${project}, now(), ${next.required}::text[], ${next.withoutCi}, ${next.merging},
                ${next.mergeAll ?? false}, ${next.manualOnly ?? false}, ${
      next.restartMain ?? false
    }, ${next.reserveFiles ?? false}, ${approvals}::text[], ${next.trunkCheck ?? null})
      ON CONFLICT (project) DO UPDATE SET required_checks = EXCLUDED.required_checks,
        merge_without_ci = EXCLUDED.merge_without_ci, merge_on_green = EXCLUDED.merge_on_green,
        merge_all = EXCLUDED.merge_all, manual_only = EXCLUDED.manual_only,
        restart_main = EXCLUDED.restart_main, reserve_files = EXCLUDED.reserve_files,
        approval_checks = EXCLUDED.approval_checks, trunk_check = EXCLUDED.trunk_check,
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
