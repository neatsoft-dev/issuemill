/**
 * `deno task engine:land`: lands a reviewed branch onto a repository's `trunk` branch as one
 * squashed commit carrying `Issuemill-*` trailers (docs/queue-trunk.md). Wires the command to
 * Postgres (to read `queue_projects.trunk_check`), `gh`, `git`, `timeout`, and `gitleaks` through
 * `scrubbedRun` so no database credentials or tokens leak to `git`, `gitleaks` or the quick check.
 * Prints one JSON line and exits with the command's code.
 *
 * @module
 */
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
} from "@spy4x/platform/server/process"
import type { CommandSpawner } from "@spy4x/platform/server/run-command"
import { createHostSql } from "../../libs/server/db/host-sql.ts"
import {
  checkRules,
  ghCli,
  type GitHub,
  runtimeScratchFiles,
  scrubbedRun,
  trunkLandCli,
} from "../../libs/server/engine-queue/+lib.ts"
import { tempScan } from "./engine-issue.ts"

/** The `engine:land` task's exact minimal permissions; `engine-land.test.ts` holds deno.jsonc to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R=/tmp,$HOME/.local/state/issuemill/pins`,
  `-W=/tmp,$HOME/.local/state/issuemill/pins`,
  `--allow-run=gh,git,timeout,gitleaks`,
] as const

/** Build the scrubbed GitHub client for `engine:land`. */
export function landGitHub(env: EnvReader, spawn?: CommandSpawner): GitHub {
  return ghCli(scrubbedRun(env, spawn))
}

/** Runs `engine:land` and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const home = processEnv.get(`HOME`)
  if (!home) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: HOME` }))
    return 1
  }
  let sql: ReturnType<typeof createHostSql>
  try {
    sql = createHostSql(processEnv)
    if (!sql) {
      console.log(
        JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }),
      )
      return 1
    }
    const db = sql
    const run = scrubbedRun(processEnv)
    const outcome = await trunkLandCli(args, {
      github: landGitHub(processEnv),
      checkRules: () => checkRules(db),
      ports: {
        run,
        files: runtimeScratchFiles,
        home,
      },
      scan: tempScan(processEnv),
    })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  } finally {
    await sql?.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
