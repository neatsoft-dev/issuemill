/**
 * Reads the old engine's tables from SQLite, validated and mapped for Postgres.
 *
 * @module
 */
import { type } from "arktype"
import type { SqliteDriver } from "@spy4x/server/db/sqlite"
import { columnValidator, mapValue } from "@server/engine-import/columns.ts"
import { EngineRowError, type MappedRow } from "@server/engine-import/row.ts"
import type { TableSpec } from "@server/engine-import/tables.ts"

/** One table's rows, read in the same snapshot as the others. */
export interface TableRows {
  spec: TableSpec
  rows: MappedRow[]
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
