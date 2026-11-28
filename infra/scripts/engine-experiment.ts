/**
 * `deno task engine:experiment <row>`: lands one row in the background lead's experiment log in
 * spy4x/ai-memory by pull request, from a temporary worktree (docs/engine-lessons.md). Wires the
 * command to `git`, `gh` and the files of this host: the memory checkout is `ENGINE_MEMORY_DIR` or
 * `~/sync/code/ai-memory`, the temporary folder goes in `TMPDIR` or `/tmp`. Prints one line and
 * exits with the command's code. It runs no program but `git` and `gh`.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  type ExperimentFiles,
  main as experimentCli,
} from "../../libs/server/engine-lessons/experiment.ts"
import { memoryDir } from "../../libs/server/engine-report/memory.ts"

/** The `engine:experiment` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-R`, `-W`, `--allow-run=git,gh`] as const

/** The temporary folder's parent: `TMPDIR`, or `/tmp`; throws when it is not absolute. */
export function tmpParent(env: { get(name: string): string | undefined }): string {
  const dir = env.get(`TMPDIR`) || `/tmp`
  if (!dir.startsWith(`/`)) throw new Error(`TMPDIR must be absolute`)
  return dir.replace(/\/+$/, ``) || `/`
}

const fs = runtimeFileSystem

/** {@link ExperimentFiles} over the runtime's file system. */
const files: ExperimentFiles = {
  makeTempDir: (parent) => fs.makeTempDir!(parent),
  removeTree: (path) => fs.removeTree!(path),
  exists: (path) => fs.exists(path),
  mkdirp: (path) => fs.mkdirp(path),
  writeText: (path, content) => fs.writeText(path, content),
  appendText: (path, content) => fs.appendText(path, content),
}

/** Lands the row and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  try {
    const outcome = await experimentCli(args, {
      exec: (argv, { signal }) => runCommand(argv, { signal }),
      files,
      memory: memoryDir(processEnv),
      tmp: tmpParent(processEnv),
      runId: processEnv.get(`ENGINE_RUN_ID`) ?? null,
      now: () => new Date(),
      id: uuidV7,
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`not logged: ${(error as Error).message}`)
    return 1
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
