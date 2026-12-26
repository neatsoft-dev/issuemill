/**
 * `deno task engine:agent-run`: the `note`, `link`, `push` and `lesson` commands a lead of the new
 * engine runs (docs/engine-runs.md). Wires them to Postgres from the `DB_*` variables and to `gh`.
 * Prints one JSON line and exits with the command's code. It reads no file and runs only `gh` and,
 * for `push`, `gitleaks` on a private file in a temporary folder of `/tmp`, removed after. `push`
 * only records the push, and the run's supervisor or `finish` sends it.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { main as agentRunCli } from "../../libs/server/engine-runs/agent-run.ts"
import { ghCli } from "../../libs/server/engine-queue/+lib.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { tempScan } from "./engine-issue.ts"

/** The `engine:agent-run` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-W=/tmp`,
  `--allow-run=gh,gitleaks`,
] as const

/** Runs the command and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await agentRunCli(args, {
      sql,
      env: processEnv,
      github: ghCli((argv, { signal }) => runCommand(argv, { signal })),
      now: () => new Date(),
      scan: tempScan(processEnv),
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
