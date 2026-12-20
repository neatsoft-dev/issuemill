import type postgres from "postgres"
import { projectNames } from "@domain/engine"
import { folderProjects, install } from "@server/engine-settings/install.ts"

/**
 * The projects that have a page ({@link projectNames}): from the runs, the queue, the lead limits
 * (this instance's and the mirrored ones) and the registered projects, the old engine's (mirrored) and those added here. Read on
 * every request, so a project added a moment ago is listed.
 */
export async function readProjectNames(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<string[]> {
  const runs = await sql<{ issue: string | null; cwd: string }[]>`
    SELECT issue, cwd FROM engine_runs`
  const queue = await sql<{ issue: string }[]>`SELECT issue FROM engine_queue`
  const registered = await sql<{ name: string }[]>`
    SELECT project AS name FROM v_lead_limits UNION SELECT name FROM engine_projects
    UNION SELECT name FROM projects_added`
  return projectNames(
    runs,
    queue.map((row) => row.issue),
    registered.map((row) => row.name),
    install().codeRoot,
    folderProjects(),
  )
}
