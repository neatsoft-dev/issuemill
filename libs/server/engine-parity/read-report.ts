/**
 * Reads the report section's inputs (`report.ts`): the old engine's daily reports of one UTC day
 * from its SQLite file, which the mirror does not copy, and for each the new engine's text of the
 * same window from the mirror's `engine_*` tables. Read only.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { checked } from "@server/engine-queue/shadow-report-cli.ts"
import { digestText } from "@server/engine-report/digest.ts"
import { readDigest } from "@server/engine-report/read.ts"
import type { DigestInputs } from "./report.ts"

const DigestRows = type({
  id: `string`,
  at: `string.date.iso.parse`,
  since: `string.date.iso.parse`,
  text: `string`,
}).array()

const IssueRows = type({ issue: `string` }).array()

/**
 * `day`'s old reports, `at` in the UTC day, ordered by `at` and id, each with the new engine's text
 * of its window as the mirror held it at `at`, and the issues whose queue row changed since. An old
 * file without a `digests` table reads as no reports. Throws when a query fails or a row is
 * unreadable.
 */
export async function readReport(
  source: SqliteDriver,
  sql: postgres.Sql,
  day: string,
): Promise<DigestInputs> {
  const tables = await (await source.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'digests'`,
  )).all()
  if (tables.length === 0) return { day, table: false, digests: [] }
  const rows = checked(
    `digests`,
    DigestRows,
    await (await source.prepare(
      `SELECT id, at, since, text FROM digests WHERE at >= ? AND at < ? ORDER BY at, id`,
    )).all(dayStart(day).toISOString(), dayEnd(day).toISOString()),
  )
  const digests = []
  for (const row of rows) {
    const facts = await readDigest(sql, row.since, row.at)
    const changed = checked(
      `engine_queue`,
      IssueRows,
      await sql`SELECT issue FROM engine_queue WHERE updated_at >= ${row.at} ORDER BY issue`,
    )
    digests.push({
      at: row.at,
      since: row.since,
      old: row.text,
      new: digestText({ ...facts, obstacles: [] }),
      changed: changed.map((r) => r.issue),
    })
  }
  return { day, table: true, digests }
}
