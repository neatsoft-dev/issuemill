/**
 * `deno task engine:lesson`: records or closes a lesson of the new engine (docs/engine-lessons.md).
 * Wires the command to Postgres from the `DB_*` variables. Prints one JSON line and exits with the
 * command's code. It reads no file and runs no program.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { main as lessonCli } from "../../libs/server/engine-lessons/cli.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"

/** The `engine:lesson` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`] as const

/** Runs the lesson command and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await lessonCli(args, { sql, env: processEnv, now: () => new Date() })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
