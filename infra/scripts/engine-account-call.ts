/**
 * The check behind the `codex`, `agy` and `claude-as` a run finds first on its PATH
 * (infra/scripts/account-shim.sh): given the command and its first argument, exits 0 and prints
 * nothing when the call may go on, else prints why on standard error and exits 1. It reads
 * Postgres from the `DB_*` variables and nothing else.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { cannotTell, refusedAccountCall } from "../../libs/server/engine-runs/account-call.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"

/** Runs the check and answers its exit code. */
export async function main([command, argument]: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  let refusal: string | null = cannotTell(command)
  if (sql) {
    try {
      refusal = await refusedAccountCall(sql, {
        command,
        argument,
        codexHome: processEnv.get(`CODEX_HOME`),
        home: processEnv.get(`HOME`),
        runId: processEnv.get(`AGENT_RUN_ID`) ?? ``,
      }, new Date())
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  if (refusal === null) return 0
  console.error(refusal)
  return 1
}

if (import.meta.main) exitProcess(await main(processArgs()))
