/**
 * `deno task engine:retro`: the new engine's daily retro in shadow mode (docs/engine-lessons.md).
 * Wires the command to Postgres from the `DB_*` variables and the brief templates in
 * `ENGINE_BRIEFS_DIR`. Prints the outcome and exits with its code. It runs no program and writes
 * no file: the retro starts nothing before the handover.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { readPaused } from "../../libs/server/engine-queue/mirror.ts"
import { expireLessons, lessonKinds } from "../../libs/server/engine-lessons/lessons.ts"
import { main as retroCli } from "../../libs/server/engine-lessons/retro.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { runsDir } from "./engine-run.ts"

/** The `engine:retro` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N=$DB_HOST:$DB_PORT`, `-R`] as const

/** Runs the shadow retro and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const outcome = await retroCli(args, {
      env: processEnv,
      expire: () => expireLessons(sql, new Date()),
      paused: () => readPaused(sql),
      kinds: () => lessonKinds(sql, null),
      readText: (path) => runtimeFileSystem.readText(path),
      state: runsDir(processEnv),
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`the retro could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
