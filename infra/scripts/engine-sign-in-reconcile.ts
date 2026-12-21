/**
 * `deno task engine:sign-in-reconcile [--dry-run]`: sets the failed runs that a sign-in refusal
 * ended to `limited` and gives their queue items the attempts back (docs/engine-runs.md). Wires
 * the reconcile to Postgres from the `DB_*` variables and to the runs folder's events files. Prints
 * one JSON line and exits with the command's code.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { reconcileSignInRefusals } from "../../libs/server/engine-queue/sign-in-reconcile.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { hostFiles, runsDir } from "./engine-run.ts"

/** The `engine:sign-in-reconcile` task's permissions; its test holds the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`, `-R`] as const

/** Runs the reconcile and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const output = await reconcileSignInRefusals(
      sql,
      hostFiles,
      runsDir(processEnv),
      new Date(),
      args.includes(`--dry-run`),
    )
    console.log(JSON.stringify({ success: true, output }))
    return 0
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
