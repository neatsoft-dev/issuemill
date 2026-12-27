/**
 * A row of the import's tables, and how `jsonb_to_recordset` reads it back.
 *
 * @module
 */
import { type MappedValue, RECORD_TYPES } from "./columns.ts"
import type { TableSpec } from "./tables.ts"

/** A row as Postgres takes it: column name to value. */
export type MappedRow = Record<string, MappedValue>

/** A SQLite row that is not what its table promises. Names the table and the row's key. */
export class EngineRowError extends Error {
  constructor(table: string, key: string, problem: string) {
    super(`${table} row ${key}: ${problem}`)
    this.name = `EngineRowError`
  }
}

/** `AS r("id" uuid, ...)`: how `jsonb_to_recordset` types the given columns. */
export function recordShape(spec: TableSpec, names: readonly string[]): string {
  const types = names.map((name) => {
    const column = spec.columns.find((candidate) => candidate.name === name)!
    return `"${name}" ${RECORD_TYPES[column.kind]}`
  })
  return `(${types.join(`, `)})`
}
