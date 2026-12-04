/**
 * `deno task engine:parity --day <yyyy-mm-dd> [--markdown]`: the parity report for one UTC day, old
 * engine against new (docs/engine-parity.md). Reads the old engine's SQLite file,
 * `ENGINE_SQLITE_PATH` (opened read-only), and the Postgres the `DB_*` variables name; writes
 * nothing and runs no program. Prints one JSON line, or the Markdown report, and exits with the
 * report's code.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { engineTimeZone } from "../../libs/server/engine-settings/install.ts"
import { readReportInputs } from "../../libs/server/engine-queue/shadow-report-cli.ts"
import { main as parityCli, readViews } from "../../libs/server/engine-parity/cli.ts"
import { readLoadHolds } from "../../libs/server/engine-parity/read-holds.ts"
import { readPushes } from "../../libs/server/engine-parity/read-pushes.ts"
import { readRedMain } from "../../libs/server/engine-parity/read-red-main.ts"
import { readReleases } from "../../libs/server/engine-parity/read-releases.ts"
import { readReport } from "../../libs/server/engine-parity/read-report.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { engineSqlitePath, openEngineSqlite } from "./engine-mirror.ts"

/** The `engine:parity` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R=$ENGINE_SQLITE_PATH`,
] as const

/** Prints the report for `args` and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  // SQLite's date(x, 'localtime') reads the process's zone: the engine's, as the views count days.
  Deno.env.set(`TZ`, engineTimeZone())
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  let source: ReturnType<typeof openEngineSqlite> | undefined
  // Opened on first use, so a bad argument opens nothing, and shared by the views and the report.
  const open = () => source ??= openEngineSqlite(engineSqlitePath(processEnv))
  try {
    const outcome = await parityCli(args, {
      now: () => new Date(),
      views: (day) => readViews(open(), sql, day),
      shadow: (day) => readReportInputs(sql, day),
      holds: (day) => readLoadHolds(sql, day),
      releases: () => readReleases(sql),
      pushes: (day) => readPushes(sql, day),
      redMain: (day) => readRedMain(sql, day),
      report: (day) => readReport(open(), sql, day),
    })
    console.log(outcome.markdown ?? JSON.stringify(outcome.body))
    return outcome.code
  } finally {
    source?.close()
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
