/**
 * `deno task engine:mirror`: one pass of the engine mirror (docs/engine-mirror.md). Copies the old
 * engine's tables from its SQLite file, `ENGINE_SQLITE_PATH`, opened read-only, into the `engine_*`
 * tables of the Postgres the `DB_*` variables name. Prints one JSON line per table, and exits with
 * 1 when the pass fails, leaving Postgres as it was.
 *
 * The only module that touches `node:sqlite`: the mirror itself takes the handle as a port.
 *
 * @module
 */
import { DatabaseSync } from "node:sqlite"
import { createSqlFromEnv } from "@spy4x/server/db"
import { type EnvReader, exitProcess, processEnv, writeStderr } from "@spy4x/platform/server/process"
import { mirrorEngine } from "../../libs/server/engine-mirror/mirror.ts"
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

/** One pass; answers the exit code. */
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
      return 1
    }
    return 0
  } catch (error) {
    writeStderr(`${JSON.stringify({ msg: `engine-mirror failed`, error: String(error) })}\n`)
    return 1
  } finally {
    source?.close()
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main())
