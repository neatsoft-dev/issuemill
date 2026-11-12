/**
 * Maps the import's rows into the values Postgres stores, through the mirror's column kinds
 * (`TRANSCRIPT_TABLES`), so an imported row equals the row the mirror copied from the old file.
 *
 * @module
 */
import { type Type, type } from "arktype"
import {
  type Column,
  columnValidator,
  type MappedValue,
  mapValue,
  sqliteText,
} from "@server/engine-mirror/columns.ts"
import { EngineRowError, type MappedRow } from "@server/engine-mirror/read-snapshot.ts"
import { type TableSpec, TRANSCRIPT_TABLES } from "@server/engine-mirror/tables.ts"

/** A transcript table by its old name. */
export function tableSpec(source: string): TableSpec {
  const spec = TRANSCRIPT_TABLES.find((candidate) => candidate.source === source)
  if (!spec) throw new Error(`no transcript table ${source}`)
  return spec
}

const validators = new Map<Column, Type>()

function validatorOf(column: Column): Type {
  let validator = validators.get(column)
  if (!validator) validators.set(column, validator = columnValidator(column))
  return validator
}

/**
 * Maps the columns `raw` names, given as the old engine would have stored them, to Postgres
 * values: text as SQLite would read it back ({@link sqliteText}), then the mirror's checks and
 * conversions. Throws {@link EngineRowError}, naming the table and key, for a value the mirror
 * would have refused: the import's parsing lets none through, so it marks a bug.
 */
export function mapColumns(spec: TableSpec, raw: Record<string, unknown>): MappedRow {
  const row: MappedRow = {}
  for (const [name, value] of Object.entries(raw)) {
    const column = spec.columns.find((candidate) => candidate.name === name)
    if (!column) throw new Error(`${spec.source} has no column ${name}`)
    const stored = typeof value === `string` ? sqliteText(value) : value ?? null
    const checked = validatorOf(column)(stored)
    if (checked instanceof type.errors) {
      const key = spec.key.map((part) => `${part}=${JSON.stringify(raw[part])}`).join(`, `)
      throw new EngineRowError(spec.source, key, `${name} ${checked.summary}`)
    }
    row[name] = mapValue(column.kind, stored) as MappedValue
  }
  return row
}
