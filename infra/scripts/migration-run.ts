/**
 * Tells a migration run that failed before anything was applied from one that may have applied
 * something: `db-migrate.ts` exits {@link NOTHING_APPLIED} for the first, and `deploy-migrate.ts`
 * then lifts the hold it put on the engine.
 *
 * @module
 */
import type { MigrationDriver } from "@spy4x/server/db"

/** The exit code of a failed migration run that certainly applied nothing. */
export const NOTHING_APPLIED = 3

/**
 * Wraps `driver` to note what a run may have applied. `failureCode` is the exit code for a run
 * that failed. A migration outside a transaction counts from its start, since it can stop halfway.
 * One inside a transaction counts once it passed, or when it failed with anything but Postgres's
 * own error: a connection lost during `COMMIT` leaves it unknown whether it committed.
 */
export function trackMigrations(driver: MigrationDriver) {
  let applied = false
  const tracked: MigrationDriver = {
    withLock: (run) => driver.withLock(run),
    createHistoryTable: () => driver.createHistoryTable(),
    appliedMigrations: () => driver.appliedMigrations(),
    async applyInTransaction(migration) {
      try {
        await driver.applyInTransaction(migration)
      } catch (error) {
        if (!(error instanceof Error && error.name === `PostgresError`)) applied = true
        throw error
      }
      applied = true
    },
    applyWithoutTransaction(migration) {
      applied = true
      return driver.applyWithoutTransaction(migration)
    },
  }
  return { driver: tracked, failureCode: () => applied ? 1 : NOTHING_APPLIED }
}
