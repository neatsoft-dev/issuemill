/**
 * Makes one Postgres table hold exactly the given rows: deletes the rows whose key is gone, then
 * upserts in chunks, rewriting only the rows that differ.
 *
 * Every name in the SQL comes from {@link ENGINE_TABLES}, never from the file, and every value
 * travels as one JSON parameter, read back with `jsonb_to_recordset`.
 *
 * @module
 */
import type postgres from "postgres"
import { ColumnKind, RECORD_TYPES } from "./columns.ts"
import type { MappedRow } from "./read-snapshot.ts"
import type { TableSpec } from "./tables.ts"

/** Rows per upsert statement. */
export const CHUNK_ROWS = 2000

/** What one table's write changed. */
export interface WriteCounts {
  inserted: number
  updated: number
  deleted: number
}

const quote = (name: string) => `"${name}"`

/** `AS r("id" uuid, ...)`: how `jsonb_to_recordset` types the given columns. */
export function recordShape(spec: TableSpec, names: readonly string[]): string {
  const types = names.map((name) => {
    const column = spec.columns.find((candidate) => candidate.name === name)!
    return `${quote(name)} ${RECORD_TYPES[column.kind]}`
  })
  return `(${types.join(`, `)})`
}

/** Deletes every row whose key is not among `$1`, a JSON array of keys. */
export function deleteSql(spec: TableSpec): string {
  const keys = spec.key.map(quote)
  return `DELETE FROM ${quote(spec.target)} WHERE (${keys.join(`, `)}) NOT IN ` +
    `(SELECT ${keys.join(`, `)} FROM jsonb_to_recordset($1::text::jsonb) AS k${
      recordShape(spec, spec.key)
    })`
}

/**
 * Inserts the rows in `$1` and updates a row whose key exists only when one of its values differs.
 * An unchanged row is filtered out before the insert, so it is neither rewritten, locked nor
 * counted: `ON CONFLICT ... DO UPDATE` locks every row it meets, and each lock is written to the
 * log. `mirrorEngine` holds `MIRROR_LOCK`, but the transcript import (`importSince`) can still
 * insert `import_since` into `engine_meta` during a pass: that row then conflicts and takes the
 * mirror's value, so the result is still right. Each returned row says whether it was new.
 */
export function upsertSql(spec: TableSpec): string {
  const names = spec.columns.map((column) => column.name)
  const values = spec.columns.map((column) =>
    column.kind === ColumnKind.Json ? `r.${quote(column.name)}::jsonb` : `r.${quote(column.name)}`
  )
  const rest = names.filter((name) => !spec.key.includes(name)).map(quote)
  const target = quote(spec.target)
  const sameKey = spec.key.map((name) => `t.${quote(name)} = r.${quote(name)}`).join(` AND `)
  const incoming = values.filter((_, index) => !spec.key.includes(names[index]))
  return `INSERT INTO ${target} (${names.map(quote).join(`, `)}) ` +
    `SELECT ${values.join(`, `)} FROM jsonb_to_recordset($1::text::jsonb) AS r${
      recordShape(spec, names)
    } ` +
    `WHERE NOT EXISTS (SELECT 1 FROM ${target} AS t WHERE ${sameKey} ` +
    `AND (${rest.map((name) => `t.${name}`).join(`, `)}) IS NOT DISTINCT FROM ` +
    `(${incoming.join(`, `)})) ` +
    `ON CONFLICT (${spec.key.map(quote).join(`, `)}) DO UPDATE SET ` +
    rest.map((name) => `${name} = excluded.${name}`).join(`, `) +
    ` RETURNING (xmax = 0) AS inserted`
}

/** Writes `rows` into the spec's table inside the caller's transaction `tx`. */
export async function writeTable(
  tx: postgres.TransactionSql,
  spec: TableSpec,
  rows: readonly MappedRow[],
): Promise<WriteCounts> {
  const keys = rows.map((row) => Object.fromEntries(spec.key.map((name) => [name, row[name]])))
  const removed = await tx.unsafe(deleteSql(spec), [JSON.stringify(keys)])
  const counts: WriteCounts = { inserted: 0, updated: 0, deleted: removed.count }
  const upsert = upsertSql(spec)
  for (let start = 0; start < rows.length; start += CHUNK_ROWS) {
    const chunk = JSON.stringify(rows.slice(start, start + CHUNK_ROWS))
    const written = await tx.unsafe<{ inserted: boolean }[]>(upsert, [chunk])
    for (const row of written) {
      if (row.inserted) counts.inserted++
      else counts.updated++
    }
  }
  return counts
}
