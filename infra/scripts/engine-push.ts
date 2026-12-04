/**
 * `deno task engine:push`: one push of the new engine from any session (docs/engine-pushes.md).
 * Wires the command to this host as `engine:run` does: Postgres from the `DB_*` variables, the
 * account tokens file, `gitleaks` and the runs folder. Prints one JSON line and exits with the
 * command's code. It runs no program but `gitleaks`.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv, processStdin } from "@spy4x/platform/server/process"
import { main as pushCli } from "../../libs/server/engine-pushes/cli.ts"
import { readBounded } from "../../libs/server/engine-runs/files.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { hostPusher } from "./engine-run.ts"

/**
 * The `engine:push` task's permissions; `tests` in this folder hold the task to them. The network
 * is whole because the ntfy server is named in a setting (`ENGINE_NTFY_URL`, or the account tokens
 * file), not here.
 */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N`, `-R`, `-W`, `--allow-run=gitleaks`] as const

/** Sends one push and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await pushCli(args, {
      push: hostPusher(sql, processEnv),
      env: processEnv,
      readStdin: (max) => readBounded((buffer) => processStdin.read(buffer), max),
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
