import { expect } from "@std/expect"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

const migration = `t_2026_12_29_013950_unlimited_project_leads.sql`
const names = migrationNames()
const { withFreshSchema } = migratedSchema({ max: 1 })

Deno.test(`upgrading keeps zero and missing limits inactive and preserves live positive caps`, async () => {
  expect(names).toContain(migration)
  await withFreshSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('zero', FALSE, now()), ('missing', FALSE, now()), ('positive', FALSE, now()),
        ('shadow', TRUE, now())`
    await sql`INSERT INTO project_lead_limits (project, max_leads)
      VALUES ('zero', 0), ('positive', 1), ('shadow', 1)`
    await applyMigrations(sql, [migration])
    expect([...await sql`SELECT project FROM queue_projects WHERE NOT shadow`])
      .toEqual([{ project: `positive` }])
  }, names.slice(0, names.indexOf(migration)))
})
