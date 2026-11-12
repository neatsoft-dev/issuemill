/**
 * `deno task engine:shadow-report --day <yyyy-mm-dd> [--markdown]`: compares one UTC day of the new
 * engine's shadow tick with the old engine's lead starts (docs/engine-queue.md, "Compare with the
 * old engine"). Reads Postgres from the `DB_*` variables, writes nothing and runs no program.
 * Prints one JSON line, or the Markdown report, and exits with the report's code.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import {
  main as reportCli,
  readReportInputs,
} from "../../libs/server/engine-queue/shadow-report-cli.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"

/** The `engine:shadow-report` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`] as const

/** Prints the report for `args` and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await reportCli(args, { read: (day) => readReportInputs(sql, day) })
    console.log(outcome.markdown ?? JSON.stringify(outcome.body))
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
