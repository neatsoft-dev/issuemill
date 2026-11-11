/**
 * Reads the old engine's tables from SQLite, validated and mapped for Postgres.
 *
 * @module
 */
import { type } from "arktype"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { columnValidator, type MappedValue, mapValue } from "./columns.ts"
import type { TableSpec } from "./tables.ts"

/** A row as Postgres takes it: column name to value. */
export type MappedRow = Record<string, MappedValue>

/** One table's rows, read in the same snapshot as the others. */
export interface TableRows {
  spec: TableSpec
  rows: MappedRow[]
}

/** A SQLite row that is not what its table promises. Names the table and the row's key. */
export class EngineRowError extends Error {
  constructor(table: string, key: string, problem: string) {
    super(`${table} row ${key}: ${problem}`)
    this.name = `EngineRowError`
  }
}

/** The SQL that reads a table's columns, in rowid order so a run reads the same way each time. */
export function selectSql(spec: TableSpec): string {
  const columns = spec.columns.map((column) => `"${column.source ?? column.name}"`)
  return `SELECT ${columns.join(`, `)} FROM "${spec.source}" ORDER BY rowid`
}

/** Validates one SQLite row and maps it; throws {@link EngineRowError} when it does not fit. */
export function mapRow(
  spec: TableSpec,
  validate: (row: unknown) => unknown,
  raw: Record<string, unknown>,
): MappedRow {
  const checked = validate(raw)
  if (checked instanceof type.errors) {
    throw new EngineRowError(spec.source, describeKey(spec, raw), checked.summary)
  }
  const row: MappedRow = {}
  for (const column of spec.columns) {
    row[column.name] = mapValue(column.kind, raw[column.source ?? column.name])
  }
  return row
}

/**
 * Reads every table in `tables` inside one read transaction, so they come from one consistent
 * moment of the file even while the old engine writes. Throws on the first row that does not
 * validate, and on a missing table or column, so nothing is written from a file that is not the
 * engine's.
 */
export async function readSnapshot(
  db: SqliteDriver,
  tables: readonly TableSpec[],
): Promise<TableRows[]> {
  await db.exec(`BEGIN`)
  try {
    const snapshot: TableRows[] = []
    for (const spec of tables) {
      const validate = type.raw(
        Object.fromEntries(
          spec.columns.map((column) => [column.source ?? column.name, columnValidator(column)]),
        ),
      )
      const statement = await db.prepare(selectSql(spec))
      const raws = await statement.all() as Record<string, unknown>[]
      snapshot.push({ spec, rows: raws.map((raw) => mapRow(spec, validate, raw)) })
    }
    return snapshot
  } finally {
    await db.exec(`ROLLBACK`)
  }
}

function describeKey(spec: TableSpec, raw: Record<string, unknown>): string {
  const sourceOf = (name: string) =>
    spec.columns.find((column) => column.name === name)?.source ?? name
  return spec.key.map((name) => `${sourceOf(name)}=${JSON.stringify(raw[sourceOf(name)])}`)
    .join(`, `)
}
