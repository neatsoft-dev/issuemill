/**
 * `deno task engine:ask`: one ask of the new engine from any session (docs/engine-asks.md). Wires
 * the command to this host as `engine:push` does: Postgres from the `DB_*` variables and the
 * engine's pusher for a new decision. Prints one JSON line and exits with the command's code. It
 * runs no program but `gitleaks`.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import {
  exitProcess,
  processArgs,
  processEnv,
  workingDirectory,
} from "@spy4x/platform/server/process"
import { main as askCli } from "../../libs/server/engine-asks/cli.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { hostPusher } from "./engine-run.ts"

/**
 * The `engine:ask` task's permissions, the same as `engine:push`'s, since a new decision pushes;
 * `tests` in this folder hold the task to them.
 */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N`, `-R`, `-W`, `--allow-run=gitleaks`] as const

/** Records one ask and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await askCli(args, {
      sql,
      push: hostPusher(sql, processEnv),
      env: processEnv,
      now: () => new Date(),
      cwd: workingDirectory(),
    })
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
