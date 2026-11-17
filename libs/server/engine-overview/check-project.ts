/**
 * The "Add project" page's check as you type (docs/engine-projects.md). Adding is
 * `engine.project.add` (`@server/engine-settings/add-project.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import type { ProjectCheck } from "@domain/engine"

/**
 * What adding `name` would come to now: `exists` when the old engine's registry (mirrored) or this
 * instance's has it, else `no_checkout` when the mirror saw no checkout of it on the host, else
 * `free`. `name` must be a `RepositoryName` already; it reaches SQL only as a value.
 */
export async function checkProject(sql: postgres.Sql, name: string): Promise<ProjectCheck> {
  const [row] = await sql<{ registered: boolean; checkout: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM engine_projects WHERE name = ${name})
        OR EXISTS (SELECT 1 FROM projects_added WHERE name = ${name}) AS registered,
      EXISTS (SELECT 1 FROM engine_checkouts WHERE name = ${name}) AS checkout`
  return row.registered ? `exists` : row.checkout ? `free` : `no_checkout`
}
