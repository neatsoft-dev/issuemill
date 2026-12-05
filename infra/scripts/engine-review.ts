/**
 * `deno task engine:review`: the daily product review's trigger (docs/engine-review.md). Wires the
 * command to Postgres from the `DB_*` variables and the run lifecycle `engine:run` uses. It may run
 * `systemctl` (the old engine's state), `systemd-run` (a review run's unit), `deno` (a product's
 * `deno task signals`, in its checkout) and, for a dry run only, `claude` in the foreground. Both
 * `deno` and `claude` get a cleared environment, so the database password never reaches a
 * product's task or an agent. Prints the outcome and exits with its code.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { oldEngineState } from "../../libs/server/engine-queue/starter.ts"
import { deployMarkerPath, deployRefusalAt } from "../../libs/server/engine-queue/deploy-marker.ts"
import {
  main as reviewCli,
  REVIEW_DEADLINE_SEC,
  reviewReads,
  SIGNALS_TIMEOUT_MS,
} from "../../libs/server/engine-review/review.ts"
import { readProjectReviews } from "../../libs/server/engine-review/settings.ts"
import { start } from "../../libs/server/engine-runs/lifecycle.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { clearEnvSpawner, hostEngineDeps } from "./engine-run.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"

/** The `engine:review` task's permissions; `engine-review.test.ts` holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=systemctl,systemd-run,deno,claude`,
] as const

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/**
 * The only settings a review's commands get: `HOME` and `PATH`. The product's signals task reads
 * its own settings from its checkout, and no secret of the engine's reaches it or the run.
 */
export const reviewEnv = (get: (name: string) => string | undefined): Record<string, string> => ({
  HOME: get(`HOME`) ?? ``,
  PATH: get(`PATH`) ?? `/usr/bin:/bin`,
})

/** Runs `argv` in `cwd` with only {@link reviewEnv} set, and answers its code and output. */
async function answer(argv: string[], cwd: string, timeoutMs: number) {
  const env = reviewEnv((name) => processEnv.get(name))
  const result = await runCommand(argv, {
    cwd,
    env,
    spawn: clearEnvSpawner,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return {
    code: result.code,
    text: result.success ? result.stdout : `${result.stdout}\n${result.stderr}`,
  }
}

/** Runs the review or its dry run and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const home = processEnv.get(`HOME`)
  if (!home) {
    console.log(`Missing environment variable: HOME`)
    return 1
  }
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const engine = hostEngineDeps(sql, processEnv)
    const now = () => new Date()
    const outcome = await reviewCli(args, {
      oldEngineState: () =>
        oldEngineState((argv) =>
          runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })
        ),
      deployRefusal: () =>
        deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
      ...reviewReads(sql, now),
      reviews: () => readProjectReviews(sql),
      readText: (path) => runtimeFileSystem.readText(path),
      exists: (path) => runtimeFileSystem.exists(path),
      signals: (cwd, out) =>
        answer([`deno`, `task`, `signals`, `--days`, `1`, `--out`, out], cwd, SIGNALS_TIMEOUT_MS),
      start: (input) => start(engine, input),
      ask: (argv, brief, cwd) =>
        answer([`claude`, `-p`, brief, ...argv], cwd, REVIEW_DEADLINE_SEC * 1000),
      now,
      home,
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`the review could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
