import type postgres from "postgres"
import { projectNames } from "@domain/engine"
import { folderProjects, install } from "@server/engine-settings/install.ts"

/**
 * The projects that have a page ({@link projectNames}) come from runs, queue items, lead limits
 * and registrations. Read on every request so new projects are listed immediately.
 */
export async function readProjectNames(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<string[]> {
  const runs = await sql<{ issue: string | null; cwd: string }[]>`
    SELECT issue, cwd FROM engine_runs`
  const queue = await sql<{ issue: string }[]>`SELECT issue FROM engine_queue`
  const registered = await sql<{ name: string }[]>`
    SELECT project AS name FROM v_lead_limits UNION SELECT name FROM projects_added`
  return projectNames(
    runs,
    queue.map((row) => row.issue),
    registered.map((row) => row.name),
    install().codeRoot,
    folderProjects(),
  )
}
