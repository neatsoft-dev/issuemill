import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { checkProject } from "@server/engine-overview/check-project.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readOwnProjects, registeredProjects } from "@server/engine-queue/+lib.ts"
import { onAccount } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { compareMigrationFiles } from "@spy4x/server/db"
import { applyMigrations, migrationNames } from "./migrations.ts"

const { withFreshSchema } = migratedSchema({ max: 1 })
const migration = [`t_2026_12_21_152800_own_registry.sql`]

Deno.test(`the registry survives mirror removal without changing local limits, accounts or queue rules`, async () => {
  await withFreshSchema(async (sql) => {
    await sql`INSERT INTO engine_projects (name, repo, added_at, position) VALUES
      ('old', 'acme/old', now(), 2), ('second', 'acme/second', now(), 1),
      ('local', 'acme/local', now(), 3)`
    await sql`INSERT INTO engine_project_limits VALUES
      ('old', 3, now()), ('local', 2, now()), ('history', 1, now())`
    await sql`INSERT INTO projects_added (name, repo) VALUES ('local', 'other/local')`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('local', 0, 1)`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at, repo_id)
      VALUES ('old', false, now(), 99), ('shadow', true, now(), NULL)`
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('old', 'stop', 1)`
    await onAccount(sql, `old`, `personal`)
    const accounts = await sql`SELECT * FROM project_accounts`
    const queue = await sql`SELECT * FROM queue_projects ORDER BY project`
    await applyMigrations(sql, migration)
    await sql`UPDATE engine_project_limits SET max_leads = 4`
    await applyMigrations(sql, migration)
    await sql`DELETE FROM engine_projects`
    await sql`DELETE FROM engine_project_limits`
    await sql`INSERT INTO engine_projects VALUES ('stale', 'acme/stale', now(), 0)`
    await sql`INSERT INTO engine_project_limits VALUES ('stale', 1, now())`
    // The duplicate name keeps the local repo and its (empty) position, not the mirror's 3.
    expect(await sql`SELECT repo, position FROM projects_added WHERE name = 'local'`).toEqual([
      { repo: `other/local`, position: null },
    ])
    expect(await sql`SELECT * FROM project_accounts`).toEqual(accounts)
    expect(await sql`SELECT * FROM queue_projects ORDER BY project`).toEqual(queue)
    expect(await sql`SELECT reason FROM project_stops WHERE project = 'old'`).toEqual([
      { reason: `stop` },
    ])
    await applyMigrations(
      sql,
      migrationNames().filter((name) => compareMigrationFiles(name, migration[0]) > 0),
    )
    expect(await checkProject(sql, `stale`)).toBe(`no_checkout`)
    expect(await readOwnProjects(sql)).toEqual([
      { name: `second`, repo: `acme/second`, leads: 0 },
      { name: `old`, repo: `acme/old`, leads: 3 },
      { name: `local`, repo: `other/local`, leads: 0 },
    ])
    expect(await checkProject(sql, `old`)).toBe(`exists`)
    expect(await readProjectNames(sql)).toEqual([`history`, `local`, `old`, `second`])
    expect(await registeredProjects(sql)).toEqual(new Set([`old`, `second`, `local`, `shadow`]))
  }, migrationNames().filter((name) => compareMigrationFiles(name, migration[0]) < 0))
})
