/**
 * The entry `infra/bin/docker` runs inside a run: prints the arguments to exec the real docker
 * with, shell-quoted (`libs/server/engine-runs/docker-label.ts`). The shim passes the real docker
 * in `AGENT_RUN_DOCKER` and the run's folder in `AGENT_RUN_DIR`; without either it exits 1 and
 * the shim keeps the original arguments.
 *
 * @module
 */
import {
  exitProcess,
  processArgs,
  processEnv,
  runCommand,
  runtimeFileSystem,
  workingDirectory,
} from "@spy4x/platform/server"
import { rewrite, shellQuote } from "../../libs/server/engine-runs/docker-label.ts"

/** Prints the rewritten arguments; answers the exit code. */
export async function main(): Promise<number> {
  const docker = processEnv.get(`AGENT_RUN_DOCKER`)
  const runDir = processEnv.get(`AGENT_RUN_DIR`)
  if (!docker || !runDir) return 1
  const words = await rewrite(processArgs(), {
    docker,
    run: (command) => runCommand(command),
    fs: runtimeFileSystem,
    env: (name) => processEnv.get(name),
    cwd: workingDirectory(),
    runDir,
  })
  console.log(shellQuote(words))
  return 0
}

if (import.meta.main) exitProcess(await main())
