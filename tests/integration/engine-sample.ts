import type postgres from "postgres"
import { ColumnKind, mapValue, sqliteText } from "@server/engine-import/columns.ts"
import type { Sample } from "@server/engine-overview/testing/sample.ts"

/** The `jsonb` columns whose samples hold the JSON's text. */
const JSON_COLUMNS = new Set([
  `allow`,
  `result`,
  `waits_on`,
  `merges`,
  `watches`,
  `let_through`,
  `options`,
  `recipe`,
  `bump`,
])

/** The tables keyed by the old file's row number, which the samples leave out. */
const NUMBERED = new Set([`events`, `load_holds`])

/**
 * Stores the rows of `samples` in the `engine_*` tables, in order. The samples hold the old
 * engine's values, so dollars become millionths, JSON text becomes JSON, and text ends at a NUL.
 */
export async function seedEngine(sql: postgres.Sql, ...samples: readonly Sample[]): Promise<void> {
  const tables = new Set(samples.flatMap((sample) => Object.keys(sample)))
  for (const table of tables) {
    const rows = samples.flatMap((sample) => sample[table] ?? []).map((source, index) => {
      const row: Record<string, unknown> = NUMBERED.has(table) ? { source_rowid: index + 1 } : {}
      for (const [name, value] of Object.entries(source)) {
        if (name === `budget_usd`) row.budget_micros = mapValue(ColumnKind.Micros, value)
        else if (name === `input`) row.input = mapValue(ColumnKind.JsonText, value)
        else if (typeof value !== `string`) row[name] = value
        else row[name] = JSON_COLUMNS.has(name) ? JSON.parse(value) : sqliteText(value)
      }
      return row
    })
    const target = sql(`engine_${table}`)
    await sql`INSERT INTO ${target} SELECT * FROM jsonb_populate_recordset(NULL::${target}, ${
      JSON.stringify(rows)
    }::text::jsonb)`
  }
}
