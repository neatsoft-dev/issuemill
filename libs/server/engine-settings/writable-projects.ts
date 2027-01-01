import type postgres from "postgres"
import { PROJECT_LIVE_SET_EVENT } from "@domain/engine"
import { readProjectNames } from "@server/engine-overview/projects.ts"

/** One owner per shared repository, retaining the last live name when paused. */
export function projectOwners(sql: postgres.Sql | postgres.TransactionSql) {
  return sql`
    WITH shared AS (
      SELECT repo_id, array_agg(project) AS names,
             array_agg(project) FILTER (WHERE NOT shadow) AS live
        FROM queue_projects WHERE repo_id IS NOT NULL
       GROUP BY repo_id HAVING count(*) > 1
    ), owners AS (
      SELECT repo_id, CASE
        WHEN cardinality(live) = 1 THEN live[1]
        WHEN live IS NULL THEN (
          SELECT details->>'project' FROM audit_events
           WHERE group_id IS NULL AND event_kind = ${PROJECT_LIVE_SET_EVENT}
             AND details->>'project' = ANY(names) AND details->>'new' = 'false'
           ORDER BY id DESC LIMIT 1
        )
      END AS owner FROM shared
    )`
}

/**
 * With no clear owner, the only safe change is to turn off a live registration.
 * Never expose the other names to the caller.
 */
export async function writableProjects(
  sql: postgres.Sql | postgres.TransactionSql,
  disabling = false,
): Promise<Set<string>> {
  const names = new Set(await readProjectNames(sql))
  const blocked = await sql<{ project: string }[]>`
    ${projectOwners(sql)}
    SELECT project FROM queue_projects JOIN owners USING (repo_id)
     WHERE project IS DISTINCT FROM owner AND (shadow OR NOT ${disabling})`
  for (const { project } of blocked) names.delete(project)
  return names
}
