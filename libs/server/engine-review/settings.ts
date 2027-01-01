/**
 * The review switch's reads (docs/engine-review.md): `project_reviews`, one row per project whose
 * daily review is on.
 *
 * @module
 */
import type postgres from "postgres"
import { projectOwners } from "@server/engine-settings/writable-projects.ts"

/** Only shared, verified ids need an owner. Leave ambiguous switches stored but unscheduled. */
function reviewNames(sql: postgres.Sql) {
  return sql`
    ${projectOwners(sql)}
    SELECT DISTINCT coalesce(owner, r.project) AS project
      FROM project_reviews r LEFT JOIN queue_projects q USING (project)
      LEFT JOIN owners o USING (repo_id)
     WHERE o.repo_id IS NULL OR owner IS NOT NULL`
}

/** Every project whose review is on, by name. */
export async function readProjectReviews(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ project: string }[]>`${reviewNames(sql)} ORDER BY project`
  return rows.map((row) => row.project)
}

/** Whether `project`'s review is on. */
export async function readProjectReview(sql: postgres.Sql, project: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM (${reviewNames(sql)}) reviews WHERE project = ${project}`
  return row !== undefined
}
