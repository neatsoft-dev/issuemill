/**
 * `deno task engine:retro`: the new engine's daily retro (docs/engine-lessons.md). Wires the
 * command to Postgres from the `DB_*` variables, the brief templates in `ENGINE_BRIEFS_DIR` and
 * the run lifecycle `engine:run` uses, which launches the run's unit with `systemd-run` and writes
 * its brief under `~/.local/state/issuemill/runs`. It may run `systemctl`, which reads the old
 * engine's state, and `systemd-run`, nothing else. Prints the outcome and exits with its code.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  deployMarkerPath,
  deployRefusalAt,
  oldEngineState,
} from "../../libs/server/engine-queue/+lib.ts"
import { expireLessons, lessonKinds } from "../../libs/server/engine-lessons/lessons.ts"
import { main as retroCli, retroReads } from "../../libs/server/engine-lessons/retro.ts"
import { ensureRetroRole } from "../../libs/server/engine-lessons/retro-role.ts"
import { INSTALL_DIR, start } from "../../libs/server/engine-runs/+lib.ts"
import { expireRunFolders } from "../../libs/server/engine-runs/retention.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../apps/api/services/db-direct.ts"
import { hostEngineDeps, listRunFolders, runsDir } from "./engine-run.ts"
import { updatePaths } from "./engine-update.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"

/** The `engine:retro` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=systemctl,systemd-run`,
] as const

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/** Runs the retro and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const home = processEnv.get(`HOME`)
  if (!home) {
    console.log(`Missing environment variable: HOME`)
    return 1
  }
  const sql = createHostSql(processEnv, HOST_LOCK_POOL_MAX)
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const engine = hostEngineDeps(sql, processEnv)
    const now = () => new Date()
    const reads = retroReads(sql, now)
    const outcome = await retroCli(args, {
      env: processEnv,
      // Before the new retro starts, so the last retro is the previous one.
      expire: async () => {
        const count = await expireLessons(sql, now(), await reads.lastRetro())
        if (engine.runsDir === `${home}/${RUNS_DIR}`) {
          await expireRunFolders({
            ...engine,
            files: { list: listRunFolders, removeDir: engine.files.removeDir },
          })
        }
        return count
      },
      oldEngineState: () =>
        oldEngineState((argv) =>
          runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })
        ),
      deployRefusal: () =>
        deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
      ...reads,
      kinds: () => lessonKinds(sql, null),
      readText: (path) => runtimeFileSystem.readText(path),
      start: (input) => start(engine, input),
      ensureRole: () => ensureRetroRole(sql),
      now,
      state: runsDir(processEnv),
      updateState: updatePaths(processEnv).state,
      cwd: INSTALL_DIR,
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
