/**
 * `deno task engine:mirror`: one pass of the engine mirror (docs/engine-mirror.md). Copies the old
 * engine's tables from its SQLite file, `ENGINE_SQLITE_PATH`, opened read-only, into the `engine_*`
 * tables of the Postgres the `DB_*` variables name, then records the checkouts under
 * `ENGINE_CODE_ROOT` in `engine_checkouts`. Prints one JSON line per table and one for the
 * checkouts, and exits with 1 when either fails; a failed pass leaves the `engine_*` tables as
 * they were, and failed checkouts keep the last list.
 *
 * The only module that touches `node:sqlite`: the mirror itself takes the handle as a port.
 *
 * @module
 */
import { DatabaseSync } from "node:sqlite"
import type postgres from "postgres"
import { createSqlFromEnv } from "@spy4x/server/db"
import {
  type EnvReader,
  exitProcess,
  processEnv,
  writeStderr,
} from "@spy4x/platform/server/process"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { mirrorEngine } from "../../libs/server/engine-mirror/mirror.ts"
import {
  type CheckoutFiles,
  recordCheckouts,
  scanCheckouts,
} from "../../libs/server/engine-mirror/checkouts.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"

/** The old engine's SQLite file. Required: there is no default, so no run guesses a file. */
export function engineSqlitePath(env: EnvReader = processEnv): string {
  const path = env.get(`ENGINE_SQLITE_PATH`)
  if (!path) throw new Error(`Missing environment variable: ENGINE_SQLITE_PATH`)
  return path
}

/** Opens the old engine's file so that SQLite itself refuses every write. */
export function openEngineSqlite(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true })
}

/**
 * Records the checkouts under `ENGINE_CODE_ROOT` for "Add project" (docs/engine-mirror.md,
 * "Checkouts"); answers whether it succeeded. Unset, it records nothing, keeps the last list and
 * says so. A failure keeps the last list too.
 */
export async function mirrorCheckouts(
  env: EnvReader,
  sql: postgres.Sql,
  files: CheckoutFiles = runtimeFileSystem,
  now: () => Date = () => new Date(),
): Promise<boolean> {
  const root = env.get(`ENGINE_CODE_ROOT`)
  if (!root) {
    console.log(JSON.stringify({
      msg: `engine-mirror checkouts skipped`,
      reason: `ENGINE_CODE_ROOT is not set`,
    }))
    return true
  }
  try {
    const counts = await recordCheckouts(sql, await scanCheckouts(files, root), now())
    console.log(JSON.stringify({ msg: `engine-mirror checkouts`, ...counts }))
    return true
  } catch (error) {
    writeStderr(
      `${JSON.stringify({ msg: `engine-mirror checkouts failed`, error: String(error) })}\n`,
    )
    return false
  }
}

/** One pass, then the checkouts; answers the exit code: 1 when either failed. */
export async function main(env: EnvReader = processEnv): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(env))
  if (!sql) {
    writeStderr(`Missing environment variable: DB_HOST\n`)
    return 1
  }
  let source: DatabaseSync | undefined
  try {
    source = openEngineSqlite(engineSqlitePath(env))
    const result = await mirrorEngine(source, sql)
    for (const line of result.output) console.log(JSON.stringify({ msg: `engine-mirror`, ...line }))
    if (!result.success) {
      writeStderr(`${JSON.stringify({ msg: `engine-mirror failed`, error: result.error })}\n`)
    }
    const checkouts = await mirrorCheckouts(env, sql)
    return result.success && checkouts ? 0 : 1
  } catch (error) {
    writeStderr(`${JSON.stringify({ msg: `engine-mirror failed`, error: String(error) })}\n`)
    return 1
  } finally {
    source?.close()
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main())
