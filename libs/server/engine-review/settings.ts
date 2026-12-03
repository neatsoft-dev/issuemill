/**
 * The review switch's reads (docs/engine-review.md): `project_reviews`, one row per project whose
 * daily review is on.
 *
 * @module
 */
import type postgres from "postgres"

/** Every project whose review is on, by name. */
export async function readProjectReviews(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<
    { project: string }[]
  >`SELECT project FROM project_reviews ORDER BY project`
  return rows.map((row) => row.project)
}

/** Whether `project`'s review is on. */
export async function readProjectReview(sql: postgres.Sql, project: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM project_reviews WHERE project = ${project}`
  return row !== undefined
}
