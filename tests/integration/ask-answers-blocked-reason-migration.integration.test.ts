import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The migration that gives an answer to a blocked item the reason the owner saw
 * (spy4x/issuemill#1727), on a database that already holds answers. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const MIGRATION = `t_2026_12_21_090700_ask_answers_blocked_reason.sql`
const SINCE = new Date(`2026-11-07T20:13:20.958Z`)
const OTHER = new Date(`2026-12-20T18:03:28.469Z`)

const { withFreshSchema } = migratedSchema({ max: 1 })
const names = migrationNames()
const before = names.slice(0, names.indexOf(MIGRATION))

Deno.test(`the migration gives each blocked-item answer the reason of its queue item, else of its old queue row`, async () => {
  expect(names).toContain(MIGRATION)
  await withFreshSchema(async (sql) => {
    const queue = (issue: string, reason: string | null, updatedAt: Date) =>
      sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
          planned_at, updated_at)
        VALUES (${uuidV7()}, ${issue}, 'shop', 't', 'p1', 1, 5, ${reason}, ${SINCE}, ${updatedAt})`
    const old = (issue: string, reason: string | null, updatedAt: Date) =>
      sql`INSERT INTO engine_queue (issue, title, source, rank, status, reason, planned_at,
          updated_at)
        VALUES (${issue}, 't', 'p1', 1, 'blocked', ${reason}, ${SINCE}, ${updatedAt})`
    const answer = (issue: string | null, askId: string | null) =>
      sql`INSERT INTO ask_answers (id, ask_id, issue, blocked_since, kind, answered_by)
        VALUES (${uuidV7()}, ${askId}, ${issue}, ${issue ? SINCE : null}, 'done', 1)`
    await queue(`acme/shop#1`, `from queue`, SINCE)
    await old(`acme/shop#1`, `from old queue`, SINCE)
    await old(`acme/shop#2`, `from old queue`, SINCE)
    await queue(`acme/shop#3`, null, SINCE)
    await old(`acme/shop#3`, `from old queue`, SINCE)
    await queue(`acme/shop#4`, `moved on`, OTHER)
    for (const number of [1, 2, 3, 4, 5]) await answer(`acme/shop#${number}`, null)
    await answer(null, uuidV7())

    await applyMigrations(sql, [MIGRATION])

    expect(
      await sql`SELECT issue, blocked_reason FROM ask_answers ORDER BY issue NULLS LAST`,
    ).toEqual([
      { issue: `acme/shop#1`, blocked_reason: `from queue` },
      { issue: `acme/shop#2`, blocked_reason: `from old queue` },
      { issue: `acme/shop#3`, blocked_reason: null },
      { issue: `acme/shop#4`, blocked_reason: null },
      { issue: `acme/shop#5`, blocked_reason: null },
      { issue: null, blocked_reason: null },
    ])
  }, before)
})
