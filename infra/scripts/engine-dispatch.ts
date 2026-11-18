/**
 * `deno task engine:dispatch`: the new engine's dispatcher (docs/engine-queue.md, "When a pass
 * runs"). Polls the mirror and runs one shadow tick per pass in this process, wired as
 * `engine:tick` wires it, on one Postgres pool. Runs until SIGINT or SIGTERM, then stops after the
 * current pass and closes the pool. It runs no program but `gh` and `/usr/bin/cat`: the task holds
 * the tick's permissions, `--allow-run=gh,/usr/bin/cat` only.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { shutdownSignal } from "@spy4x/platform/server/shutdown-signal"
import { dispatch, readSignals, shadowPass } from "../../libs/server/engine-queue/dispatcher.ts"
import { ghCli } from "../../libs/server/engine-queue/github.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { hostConditionReads, hostSignals } from "./engine-tick.ts"

/** Runs the dispatcher until `signal` aborts and answers the exit code. */
export async function main(signal: AbortSignal): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.error(`dispatcher: Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const tick = {
      sql,
      github: ghCli((argv, { signal }) => runCommand(argv, { signal })),
      now: () => new Date(),
      signals: hostSignals(),
      conditions: hostConditionReads(),
    }
    await dispatch({
      read: () => readSignals(sql),
      pass: () => shadowPass(tick, console.log),
      now: () => Date.now(),
      // An abort ends the wait early; the loop then sees the signal and stops.
      sleep: (ms) => delay(ms, { signal }).catch(() => {}),
      log: console.error,
    }, signal)
    console.error(`dispatcher: stopped`)
    return 0
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(shutdownSignal()))
