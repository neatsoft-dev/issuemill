/**
 * A SQLite database shaped like the old engine's, for the mirror's own tests: the DDL and
 * a generic insert.
 *
 * @module
 */
import { DatabaseSync } from "node:sqlite"
import { SAMPLE_ROWS, type SampleRow } from "@server/engine-overview/testing/sample.ts"
import { OLD_ENGINE_DDL } from "./old-schema.ts"

/**
 * Opens a SQLite database at `path` (in memory by default) with the old engine's tables. Foreign
 * keys stay off, as on the old engine's connections, so an event may name a run the file lacks.
 */
export function createOldEngine(path = `:memory:`): DatabaseSync {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
  db.exec(OLD_ENGINE_DDL)
  return db
}

/** Inserts `row` into `table`. */
export function insertRow(db: DatabaseSync, table: string, row: SampleRow): void {
  const names = Object.keys(row)
  db.prepare(
    `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(`, `)}) ` +
      `VALUES (${names.map(() => `?`).join(`, `)})`,
  ).run(...names.map((name) => row[name]))
}

/** Inserts every row of {@link SAMPLE_ROWS}, or of the given set. */
export function insertSample(db: DatabaseSync, sample = SAMPLE_ROWS): void {
  for (const [table, rows] of Object.entries(sample)) {
    for (const row of rows) insertRow(db, table, row)
  }
}
