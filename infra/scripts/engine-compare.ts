/**
 * `deno task engine:compare`: runs every dashboard view on the old engine's SQLite file,
 * `ENGINE_SQLITE_PATH` (opened read-only), and on the Postgres the `DB_*` variables name, and
 * prints one JSON line per view with the rows only one side has (docs/engine-mirror-views.md). Exits
 * with 1 when any view differs or a query fails.
 *
 * With `--tables`, it compares the transcript tables row by row instead (docs/engine-import.md,
 * "Check parity").
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
  writeStderr,
} from "@spy4x/platform/server/process"
import { compareTables, compareViews } from "../../libs/server/engine-mirror/compare.ts"
import { readTimeZone } from "../../libs/server/engine-settings/install.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { engineSqlitePath, openEngineSqlite } from "./engine-mirror.ts"

/** One comparison; answers the exit code. */
export async function main(
  env: EnvReader = processEnv,
  args: readonly string[] = processArgs(),
): Promise<number> {
  const tables = args.includes(`--tables`)
  // SQLite's date(x, 'localtime') reads the process's zone: the engine's, as the views count days.
  Deno.env.set(`TZ`, readTimeZone(env))
  const sql = createSqlFromEnv(postgresEnv(env))
  if (!sql) {
    writeStderr(`Missing environment variable: DB_HOST\n`)
    return 1
  }
  let source: ReturnType<typeof openEngineSqlite> | undefined
  try {
    source = openEngineSqlite(engineSqlitePath(env))
    const result = tables ? await compareTables(source, sql) : await compareViews(source, sql)
    for (const line of result.output) {
      console.log(JSON.stringify({ msg: `engine-compare`, ...line }))
    }
    if (result.error) {
      writeStderr(`${JSON.stringify({ msg: `engine-compare failed`, error: result.error })}\n`)
    }
    return result.success ? 0 : 1
  } catch (error) {
    writeStderr(`${JSON.stringify({ msg: `engine-compare failed`, error: String(error) })}\n`)
    return 1
  } finally {
    source?.close()
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main())
