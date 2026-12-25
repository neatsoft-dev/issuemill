/**
 * `deno task engine:settings`: reads the new engine's settings, or changes one as the owner
 * (docs/homelab-engine-jobs.md, "Read and change the settings"). Wires the command to Postgres from
 * the `DB_*` variables and to GitHub through `gh`. Prints one JSON line and exits with the command's
 * code. It reads no file and runs only `gh`; only a shell that can read the env file can run it.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { main as settingsCli, sqlSettingsStore } from "../../libs/server/engine-settings/cli.ts"
import { ghCli } from "../../libs/server/engine-queue/github.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"

/** The `engine:settings` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`, `--allow-run=gh`] as const

/** Runs the settings command and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const outcome = await settingsCli(args, {
      store: sqlSettingsStore(sql),
      github: ghCli((argv, { signal }) => runCommand(argv, { signal })),
      now: () => new Date(),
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
