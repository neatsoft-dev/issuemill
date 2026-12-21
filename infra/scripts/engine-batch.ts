/** Prepare a local PR batch. The only output on success is its JSON manifest. */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { prepareBatch } from "../../libs/server/engine-queue/batch.ts"
import { scrubbedRun } from "../../libs/server/engine-queue/scratch-tree.ts"
import { clearEnvSpawner } from "./engine-run.ts"

if (import.meta.main) {
  const manifest = await prepareBatch(processArgs(), scrubbedRun(processEnv, clearEnvSpawner))
  console.log(JSON.stringify(manifest, null, 2))
  exitProcess(manifest.branch ? 0 : 1)
}
