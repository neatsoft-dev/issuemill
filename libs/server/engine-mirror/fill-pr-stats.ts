/**
 * Fills the empty PR fields of `engine_pr_stats` from the old file's `pr_stats`. The import owns
 * that table and reads GitHub only for the PRs it sees now, so the title, merge commit and main CI
 * of older PRs come from the old file (spy4x/ringmaster-prototype#412, docs/engine-mirror.md).
 *
 * @module
 */
import type postgres from "postgres"
import { type MappedRow, recordShape } from "@server/engine-import/row.ts"
import { PR_STATS_TABLE } from "@server/engine-import/tables.ts"
import type { WriteCounts } from "./write-table.ts"

/** The columns the fill reads from the old file: the key and the three it may fill. */
const FILLED = [`url`, `title`, `merge_commit`, `main_ci`] as const

/**
 * Each matching row's values after the fill: a NULL takes the old value, and a `pending` main CI
 * takes an old final state. It updates only the rows whose values change, so a second pass
 * rewrites none, and never inserts or deletes one.
 */
const FILL_SQL = `UPDATE engine_pr_stats AS p
  SET title = f.title, merge_commit = f.merge_commit, main_ci = f.main_ci
  FROM (
    SELECT t.url,
      COALESCE(t.title, o.title) AS title,
      COALESCE(t.merge_commit, o.merge_commit) AS merge_commit,
      CASE WHEN t.main_ci IS NULL OR (t.main_ci = 'pending' AND o.main_ci <> 'pending')
        THEN o.main_ci ELSE t.main_ci END AS main_ci
    FROM engine_pr_stats AS t
    JOIN jsonb_to_recordset($1::text::jsonb) AS o${recordShape(PR_STATS_TABLE, FILLED)}
      USING (url)
  ) AS f
  WHERE p.url = f.url
    AND (p.title, p.merge_commit, p.main_ci) IS DISTINCT FROM (f.title, f.merge_commit, f.main_ci)`

/** Fills `engine_pr_stats` from the old rows inside the caller's transaction; counts the rows. */
export async function fillPrStats(
  tx: postgres.TransactionSql,
  rows: readonly MappedRow[],
): Promise<WriteCounts> {
  const old = rows.map((row) => Object.fromEntries(FILLED.map((name) => [name, row[name]])))
  const filled = await tx.unsafe(FILL_SQL, [JSON.stringify(old)])
  return { inserted: 0, updated: filled.count, deleted: 0 }
}
