import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * `queue_items.blocked_at`, which a trigger keeps as the time an item's block began
 * (spy4x/issuemill#2272), and its migration on a table that already holds items. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const MIGRATION = `t_2026_12_25_170000_queue_items_blocked_at.sql`
const T0 = new Date(`2026-11-12T09:00:00.000Z`)
const T1 = new Date(`2026-11-12T10:00:00.000Z`)
const T2 = new Date(`2026-11-12T11:00:00.000Z`)
/** What every statement passes for `blocked_at`, which the trigger must overwrite. */
const PASSED = new Date(`2020-01-01T00:00:00.000Z`)

const { withSchema, withFreshSchema } = migratedSchema({ max: 1 })
const names = migrationNames()

const { Queued, Waiting, Blocked } = QueueStatus

type State = [status: QueueStatus, reason: string | null, updatedAt: Date]

/** Each row: the operation, the row before (`null` inserts), the row written, the new time. */
const ROWS: [string, State | null, State, Date | null][] = [
  [`an insert that is not blocked has no time`, null, [Queued, `a`, T1], null],
  [`an insert that is blocked takes its updated_at`, null, [Blocked, `a`, T1], T1],
  [`becoming blocked takes the new updated_at`, [Queued, null, T0], [Blocked, `a`, T1], T1],
  [`leaving blocked clears the time`, [Blocked, `a`, T0], [Queued, `a`, T1], null],
  [`a write with the same reason keeps the time`, [Blocked, `a`, T0], [Blocked, `a`, T1], T0],
  [`a write with no reason before or after keeps it`, [Blocked, null, T0], [Blocked, null, T1], T0],
  [`another reason in a later write is a new block`, [Blocked, `a`, T0], [Blocked, `b`, T1], T1],
  [`a first reason in a later write is a new block`, [Blocked, null, T0], [Blocked, `b`, T1], T1],
  [`another reason at the same updated_at keeps it`, [Blocked, `a`, T0], [Blocked, `b`, T0], T0],
  [`a write of an item not blocked has no time`, [Queued, `a`, T0], [Waiting, `b`, T1], null],
]

for (const [name, before, after, expected] of ROWS) {
  Deno.test(`blocked_at: ${name}`, async () => {
    await withSchema(async (sql) => {
      const insert = ([status, reason, updatedAt]: State) =>
        sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
            planned_at, updated_at, blocked_at)
          VALUES (${uuidV7()}, 'acme/shop#1', 'shop', 't', 'p1', 1, ${status}, ${reason},
            ${T0}, ${updatedAt}, ${PASSED})`
      await insert(before ?? after)
      if (before) {
        const [status, reason, updatedAt] = after
        await sql`UPDATE queue_items SET status = ${status}, reason = ${reason},
          updated_at = ${updatedAt}, blocked_at = ${PASSED}`
      }
      expect(await sql`SELECT blocked_at FROM queue_items`).toEqual([{ blocked_at: expected }])
    })
  })
}

Deno.test(`the migration gives each blocked item its updated_at and any other item no time`, async () => {
  expect(names).toContain(MIGRATION)
  await withFreshSchema(async (sql) => {
    const queue = (issue: string, status: QueueStatus) =>
      sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
          updated_at)
        VALUES (${uuidV7()}, ${issue}, 'shop', 't', 'p1', 1, ${status}, ${T0}, ${T2})`
    await queue(`acme/shop#1`, Blocked)
    await queue(`acme/shop#2`, Queued)

    await applyMigrations(sql, [MIGRATION])

    expect(await sql`SELECT issue, blocked_at FROM queue_items ORDER BY issue`).toEqual([
      { issue: `acme/shop#1`, blocked_at: T2 },
      { issue: `acme/shop#2`, blocked_at: null },
    ])
  }, names.slice(0, names.indexOf(MIGRATION)))
})
