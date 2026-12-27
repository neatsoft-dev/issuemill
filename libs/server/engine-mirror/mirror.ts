/**
 * The engine mirror: one pass that makes the `engine_*` tables in Postgres equal to the old
 * engine's SQLite tables (docs/engine-mirror.md).
 *
 * @module
 */
import type postgres from "postgres"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { fillPrStats } from "./fill-pr-stats.ts"
import { readSnapshot } from "./read-snapshot.ts"
import { PR_STATS_TABLE, type TableSpec } from "@server/engine-import/tables.ts"
import { ENGINE_TABLES } from "./tables.ts"
import { type WriteCounts, writeTable } from "./write-table.ts"

/** One table's line of the report. */
export interface TableReport extends WriteCounts {
  table: string
  /** Rows in SQLite. */
  source: number
  /** Rows in Postgres after the write. */
  target: number
}

/** The outcome of one pass. On failure Postgres is left as it was before the pass. */
export interface MirrorResult {
  success: boolean
  output: TableReport[]
  error?: string
}

/** Any number, so two passes started together run one after the other. */
export const MIRROR_LOCK = 4_900_049

/**
 * Reads every table from `source` in one snapshot and writes all of them to `sql` in one
 * transaction. Unless `tables` copies `pr_stats` whole, the same snapshot's `pr_stats` only
 * fills the empty fields of `engine_pr_stats`, which the import owns ({@link fillPrStats}).
 * A pass that changed any row announces it on `ENGINE_CHANGE_CHANNEL` at its commit. A row that
 * does not validate, or a write Postgres refuses, fails the whole pass and changes nothing.
 */
export async function mirrorEngine(
  source: SqliteDriver,
  sql: postgres.Sql,
  tables: readonly TableSpec[] = ENGINE_TABLES,
): Promise<MirrorResult> {
  try {
    const output = await sql.begin(async (tx) => {
      // Locked before the read, so a pass never writes a snapshot older than the last one written.
      await tx`SELECT pg_advisory_xact_lock(${MIRROR_LOCK})`
      const fills = tables.includes(PR_STATS_TABLE) ? [] : [PR_STATS_TABLE]
      const snapshot = await readSnapshot(source, [...tables, ...fills])
      const reports: TableReport[] = []
      for (const { spec, rows } of snapshot) {
        const counts = fills.includes(spec)
          ? await fillPrStats(tx, rows)
          : await writeTable(tx, spec, rows)
        const [{ count }] = await tx.unsafe<{ count: number }[]>(
          `SELECT count(*)::int AS count FROM "${spec.target}"`,
        )
        reports.push({ table: spec.source, source: rows.length, target: count, ...counts })
      }
      const changed = reports.reduce(
        (sum, report) => sum + report.inserted + report.updated + report.deleted,
        0,
      )
      await announceEngineChange(tx, changed)
      return reports
    })
    return { success: true, output }
  } catch (error) {
    return {
      success: false,
      output: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
