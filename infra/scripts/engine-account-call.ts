/**
 * The check behind the `codex`, `agy` and `claude-as` a run finds first on its PATH
 * (infra/scripts/account-shim.sh): given the command and its first argument, exits 0 and prints
 * nothing when the call may go on, else prints why on standard error and exits 1. It reads
 * Postgres from the `DB_*` variables, and before a `codex` call the session files the call would
 * use, to hold an account whose earlier call met its usage limit (`codex-refusal.ts`).
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { cannotTell, refusedAccountCall } from "../../libs/server/engine-runs/account-call.ts"
import { rememberCallRefusal } from "../../libs/server/engine-runs/codex-refusal.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { hostAccountFiles } from "./engine-run.ts"

/** Runs the check and answers its exit code. */
export async function main([command, argument]: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  let refusal: string | null = cannotTell(command)
  if (sql) {
    try {
      const call = {
        command,
        argument,
        codexHome: processEnv.get(`CODEX_HOME`),
        home: processEnv.get(`HOME`),
        runId: processEnv.get(`AGENT_RUN_ID`) ?? ``,
      }
      await rememberCallRefusal(sql, hostAccountFiles, call, new Date())
      refusal = await refusedAccountCall(sql, call, new Date())
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  if (refusal === null) return 0
  console.error(refusal)
  return 1
}

if (import.meta.main) exitProcess(await main(processArgs()))
