/**
 * Applies every pending migration under `libs/server/db/migrations` to Postgres.
 *
 * The deploy checks the staged image first and repeats the guard at apply time. The mechanics
 * (locking, checksums, history table) live in the package. It runs on Deno, Node and Bun: the
 * Node and Bun images run it from a bundle (`apps/api/dockerfile.node`, `apps/api/dockerfile.bun`).
 * A failed run exits 3 when it certainly applied nothing, else 1 (migration-run.ts).
 */
import { createSqlFromEnv, PostgresMigrationDriver, runMigrations } from "@spy4x/server/db"
import { exitProcess, processEnv } from "@spy4x/platform/server/process"
import { postgresEnv } from "../../libs/server/db/postgres-env.ts"
import { trackMigrations } from "./migration-run.ts"

const migrationsFolder = "./libs/server/db/migrations"

const sql = createSqlFromEnv(postgresEnv())
if (!sql) {
  console.error("❌ Missing environment variable: DB_HOST")
  exitProcess(1)
}

const tracked = trackMigrations(new PostgresMigrationDriver({ sql }))
// Throwing from beforeApply releases the lock without running any pending SQL.
const checked = new Error("Migration check complete")
try {
  const report = await runMigrations(tracked.driver, {
    folder: migrationsFolder,
    beforeApply({ missing, pending }) {
      if (missing.length) {
        const names = missing.map((name) => JSON.stringify(name)).join("\n")
        console.error(`Recorded migrations missing from this release:\n${names}`)
        if (processEnv.get("MIGRATION_ROLLBACK") !== "reviewed") {
          throw new Error(
            "Restore the missing files or review rollback safety before deploying with --allow-missing-migrations.",
          )
        }
      }
      if (processEnv.get("MIGRATION_CHECK_ONLY") === "1") {
        console.log(`MIGRATION_PENDING_COUNT=${pending.length}`)
        throw checked
      }
      return Promise.resolve()
    },
  })

  if (report.applied.length) {
    console.log(`Applied ${report.applied.length} migration(s):`)
    for (const name of report.applied) {
      console.log("- " + name)
    }
  } else {
    console.log("✅ No new migrations to apply.")
  }

  console.log("\n✅ Migrations successfully applied.")
} catch (err) {
  if (err === checked) {
    console.log("Migration check passed. No pending migrations applied.")
  } else {
    console.error("\n❌ Failed to apply migrations\n", err)
    exitProcess(tracked.failureCode())
  }
} finally {
  await sql.end({ timeout: 5 })
}
