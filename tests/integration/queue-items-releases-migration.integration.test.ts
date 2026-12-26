import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The migration that gives each queue item its own list of releases (spy4x/issuemill#2255), on a
 * database where items already wait on releases. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const MIGRATION = `t_2026_12_26_035633_queue_items_releases.sql`
const EARLIER = new Date(`2026-11-07T20:13:20.958Z`)
const LATER = new Date(`2026-12-20T18:03:28.469Z`)
const WAITING = `its PRs merged; the tick cuts its release`

const { withFreshSchema } = migratedSchema({ max: 1 })
const names = migrationNames()
const before = names.slice(0, names.indexOf(MIGRATION))

Deno.test(`the migration gives a waiting item the releases of its newest landing only`, async () => {
  expect(names).toContain(MIGRATION)
  await withFreshSchema(async (sql) => {
    const queue = (issue: string, status: number, reason: string) =>
      sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
          planned_at, updated_at)
        VALUES (${uuidV7()}, ${issue}, 'shop', 't', 'p1', 1, ${status}, ${reason}, ${EARLIER},
          ${EARLIER})`
    const release = (issue: string, source: string, after: string | null, at: Date) =>
      sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, stage, after,
          created_at, updated_at)
        VALUES (${uuidV7()}, ${source}, 'acme/lib', ${issue}, 'minor', ${sql.json({})}, 'done',
          ${after}, ${at}, ${at})`
    await queue(`acme/shop#1`, 1, WAITING)
    await release(`acme/shop#1`, `acme/lib#1`, `old step`, EARLIER)
    await release(`acme/shop#1`, `acme/lib#2`, `new step`, LATER)
    await release(`acme/shop#1`, `acme/lib#3`, null, LATER)
    await queue(`acme/shop#2`, 1, `its PRs merged; steps after the merge are left`)
    await release(`acme/shop#2`, `acme/lib#4`, `a step`, LATER)
    await queue(`acme/shop#3`, 6, WAITING)
    await release(`acme/shop#3`, `acme/lib#5`, `a step`, LATER)

    await applyMigrations(sql, [MIGRATION])

    expect([...await sql`SELECT issue, releases FROM queue_items ORDER BY issue`]).toEqual([
      {
        issue: `acme/shop#1`,
        releases: [
          { source: `acme/lib#2`, after: `new step` },
          { source: `acme/lib#3`, after: null },
        ],
      },
      { issue: `acme/shop#2`, releases: null },
      { issue: `acme/shop#3`, releases: null },
    ])
  }, before)
})
