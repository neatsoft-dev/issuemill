/**
 * Runs every dashboard view on the old engine's SQLite file and on the mirror's Postgres, and
 * reports the rows that differ (docs/engine-mirror-views.md, "Compare the views"), leaving out
 * the columns and rows Postgres gives differently by design. Compares the transcript tables row
 * by row too (docs/engine-import.md, "Check parity").
 *
 * @module
 */
import type postgres from "postgres"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { ColumnKind } from "./columns.ts"
import { readSnapshot } from "./read-snapshot.ts"
import { IMPORTED_TABLES, type TableSpec } from "./tables.ts"

/** Every view the dashboard reads, in the order the report lists them. */
export const ENGINE_VIEWS: readonly string[] = [
  `v_session_kind`,
  `v_sessions`,
  `v_session_rollup`,
  `v_daily_spend`,
  `v_tool_stats`,
  `v_slow_steps`,
  `v_stalls`,
  `v_ci_waits`,
  `v_waste`,
  `v_output`,
  `v_red_main`,
  `v_goal`,
]

/**
 * The zone SQLite's `date(x, 'localtime')` must use for its days to match `engine_local_day` in
 * the migration. The caller sets it as the process's `TZ` before reading SQLite.
 */
export { ENGINE_TIME_ZONE } from "@domain/engine"

/**
 * Columns whose numbers may differ in their last bits: SQLite sums doubles with compensation and
 * Postgres without, so a sum of dollar amounts can end a few units apart in the 16th digit.
 */
const TOLERANT: Record<string, readonly string[]> = { v_session_rollup: [`tree_cost_usd`] }

/**
 * Columns Postgres counts differently by design, so they are not compared: `v_goal.red_main`
 * counts red periods, one per run of red merges in a repository, where the old engine counts
 * every red merge (spy4x/ringmaster#445).
 */
const BY_DESIGN: Record<string, readonly string[]> = { v_goal: [`red_main`] }

/** The names of the repository renamed on 2026-11-28, before and after, and of the prototype. */
const RENAMED_REPO = /^spy4x\/ringmaster(-next|-prototype)?$/

/**
 * Rows Postgres names differently by design, left out on both sides: `v_red_main` reads the
 * repositories renamed on 2026-11-28 under today's names, one row per PR (`v_pr_stats`), where the
 * old file keeps the names it checked them under (docs/engine-mirror-views.md).
 */
const ROWS_BY_DESIGN: Record<string, (row: ViewRow) => boolean> = {
  v_red_main: (row) => RENAMED_REPO.test(String(row.repo)),
}

/** How far apart a tolerant number may be, relative to its size. */
export const RELATIVE_TOLERANCE = 1e-9

/** Columns holding a comma-separated set: SQLite's `group_concat(DISTINCT)` order is its scan's. */
const AS_SET: Record<string, readonly string[]> = { v_sessions: [`models`] }

/** Postgres type ids read as numbers, and the one read as a time. */
const NUMBER_TYPES = new Set([20, 21, 23, 700, 701, 1700])
const TIMESTAMPTZ = 1184

/** A row as compared: column name to a value in one shared form. */
export type ViewRow = Record<string, string | number | null>

/** One view's line of the report. */
export interface ViewReport {
  /** The view, or the Postgres table when tables are compared. */
  view: string
  /** Rows in SQLite and in Postgres. */
  sqlite: number
  postgres: number
  /** Rows only one side has, after normalizing; a changed row shows on both. */
  onlySqlite: ViewRow[]
  onlyPostgres: ViewRow[]
  /** Each side's columns, set only when they differ: the view's rows are then not compared. */
  columns?: { sqlite: string[]; postgres: string[] }
  /** Every row the caller asked to keep for this view, from each side (see `compareViews`). */
  kept?: { sqlite: ViewRow[]; postgres: ViewRow[] }
}

/** Per view, which rows `compareViews` keeps whole in its report, beside the differing ones. */
export type KeepRows = Record<string, (row: ViewRow) => boolean>

/** The outcome: `success` is false when a view differs or a query fails. */
export interface CompareResult {
  success: boolean
  output: ViewReport[]
  error?: string
}

type Kind = `time` | `number` | `set` | `text`

/**
 * One value in the shared form: times as ISO 8601 in UTC with milliseconds, numbers as numbers
 * (Postgres sends 64-bit integers and NUMERIC as text), and sets sorted.
 */
function normalize(value: unknown, kind: Kind): string | number | null {
  if (value === null || value === undefined) return null
  if (kind === `time`) return new Date(value as string | Date).toISOString()
  if (kind === `number`) return Number(value)
  const text = String(value)
  return kind === `set` ? text.split(`,`).sort().join(`,`) : text
}

function close(a: unknown, b: unknown): boolean {
  if (typeof a !== `number` || typeof b !== `number`) return a === b
  return Math.abs(a - b) <= RELATIVE_TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * The rows only one side has, compared as multisets: the views' `ORDER BY` leaves ties in any
 * order, so the order is not compared. Tolerant columns are matched within
 * {@link RELATIVE_TOLERANCE}, columns counted differently by design are not compared, and every
 * other value must be equal. Rows named differently by design are left out on both sides.
 */
export function diffRows(
  view: string,
  allSqlite: ViewRow[],
  allPostgres: ViewRow[],
): { onlySqlite: ViewRow[]; onlyPostgres: ViewRow[] } {
  const compared = (row: ViewRow) => !ROWS_BY_DESIGN[view]?.(row)
  const sqlite = allSqlite.filter(compared)
  const postgres = allPostgres.filter(compared)
  const tolerant = TOLERANT[view] ?? []
  const skipped = [...tolerant, ...BY_DESIGN[view] ?? []]
  const keyOf = (row: ViewRow) =>
    JSON.stringify(Object.entries(row).map(([name, value]) => skipped.includes(name) ? 0 : value))
  const buckets = new Map<string, ViewRow[]>()
  for (const row of sqlite) buckets.set(keyOf(row), [...buckets.get(keyOf(row)) ?? [], row])
  const onlyPostgres: ViewRow[] = []
  for (const row of postgres) {
    const bucket = buckets.get(keyOf(row)) ?? []
    const match = bucket.findIndex((other) =>
      tolerant.every((name) => close(row[name], other[name]))
    )
    if (match === -1) onlyPostgres.push(row)
    else bucket.splice(match, 1)
  }
  return { onlySqlite: [...buckets.values()].flat(), onlyPostgres }
}

/** Runs one view on Postgres: its rows in the shared form, and each column's kind for SQLite's. */
async function postgresRows(
  tx: postgres.TransactionSql,
  view: string,
): Promise<{ rows: ViewRow[]; kinds: Map<string, Kind> }> {
  const result = await tx.unsafe(`SELECT * FROM "${view}"`)
  const kinds = new Map<string, Kind>(result.columns.map((column) => [
    column.name,
    AS_SET[view]?.includes(column.name)
      ? `set`
      : column.type === TIMESTAMPTZ
      ? `time`
      : NUMBER_TYPES.has(column.type)
      ? `number`
      : `text`,
  ]))
  return { rows: result.map((row) => shared(row, kinds)), kinds }
}

function shared(row: Record<string, unknown>, kinds: Map<string, Kind>): ViewRow {
  return Object.fromEntries(
    [...kinds].map(([name, kind]) => [name, normalize(row[name], kind)]),
  )
}

/**
 * Runs every view in `views` on both databases, SQLite inside one read transaction and Postgres
 * inside one read-only snapshot, and reports each view's differing rows. A SQLite view whose
 * columns are not the Postgres view's is reported with both column lists and no rows compared,
 * and the comparison goes on with the next view. The rows of a view in `keep` that its predicate
 * accepts are reported whole too, from the same snapshot.
 */
export async function compareViews(
  source: SqliteDriver,
  sql: postgres.Sql,
  views: readonly string[] = ENGINE_VIEWS,
  keep: KeepRows = {},
): Promise<CompareResult> {
  try {
    const output = await sql.begin(`isolation level repeatable read read only`, async (tx) => {
      await source.exec(`BEGIN`)
      try {
        const reports: ViewReport[] = []
        for (const view of views) {
          const target = await postgresRows(tx, view)
          const statement = await source.prepare(`SELECT * FROM "${view}"`)
          const raws = await statement.all() as Record<string, unknown>[]
          const names = [...target.kinds.keys()]
          const counts = { view, sqlite: raws.length, postgres: target.rows.length }
          const theirs = raws.length ? Object.keys(raws[0]) : names
          if (theirs.join() !== names.join()) {
            const columns = { sqlite: theirs, postgres: names }
            reports.push({ ...counts, onlySqlite: [], onlyPostgres: [], columns })
            continue
          }
          const rows = raws.map((raw) => shared(raw, target.kinds))
          const wanted = keep[view]
          reports.push({
            ...counts,
            ...diffRows(view, rows, target.rows),
            ...wanted
              ? { kept: { sqlite: rows.filter(wanted), postgres: target.rows.filter(wanted) } }
              : {},
          })
        }
        return reports
      } finally {
        await source.exec(`ROLLBACK`)
      }
    })
    return { success: !output.some(differs), output }
  } catch (error) {
    return {
      success: false,
      output: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Whether a view's or table's line shows a difference: rows only one side has, or its columns. */
export const differs = (report: ViewReport): boolean =>
  !!(report.columns || report.onlySqlite.length || report.onlyPostgres.length)

/** The kind a table column is compared as. */
function kindOf(kind: ColumnKind): Kind {
  if (kind === ColumnKind.Timestamp) return `time`
  const numbers = [ColumnKind.Int4, ColumnKind.Int8, ColumnKind.Float8, ColumnKind.Micros]
  return numbers.includes(kind) ? `number` : `text`
}

/**
 * Reads every table in `tables` from SQLite, mapped as the mirror maps it, and from its Postgres
 * table, and reports each table's differing rows under the Postgres table's name. For the
 * tables the import writes, whose columns hold no JSONB: it checks that the import stored what
 * the old engine's import stored. Both sides are read inside one snapshot each.
 */
export async function compareTables(
  source: SqliteDriver,
  sql: postgres.Sql,
  tables: readonly TableSpec[] = IMPORTED_TABLES,
): Promise<CompareResult> {
  try {
    const snapshot = await readSnapshot(source, tables)
    const output = await sql.begin(`isolation level repeatable read read only`, async (tx) => {
      const reports: ViewReport[] = []
      for (const { spec, rows } of snapshot) {
        const kinds = new Map(spec.columns.map((column) => [column.name, kindOf(column.kind)]))
        const names = spec.columns.map((column) => `"${column.name}"`).join(`, `)
        const target = await tx.unsafe(`SELECT ${names} FROM "${spec.target}"`)
        const theirs = target.map((row) => shared(row, kinds))
        const ours = rows.map((row) => shared(row, kinds))
        reports.push({
          view: spec.target,
          sqlite: ours.length,
          postgres: theirs.length,
          ...diffRows(spec.target, ours, theirs),
        })
      }
      return reports
    })
    return { success: !output.some(differs), output }
  } catch (error) {
    return {
      success: false,
      output: [],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
