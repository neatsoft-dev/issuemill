/**
 * `deno task engine:experiment <row>`: lands one row in the background lead's experiment log in
 * the owner's memory repository by pull request, from a temporary worktree (docs/engine-lessons.md). Wires the
 * command to `git`, `gh`, `pr-is-mine.sh` and the files of this host: the memory checkout is
 * `ENGINE_MEMORY_DIR`, the temporary folder goes in `TMPDIR` or `/tmp`, and `pr-is-mine.sh` is
 * `PR_IS_MINE_SH` or dotfiles' copy under `HOME`. Prints one line and exits with the command's
 * code. It runs no program but `git`, `gh` and that script.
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

/** Where the owner's dotfiles keep `pr-is-mine.sh`, under `HOME`; `PR_IS_MINE_SH` overrides it. */
export const PR_IS_MINE_IN_HOME = `sync/code/dotfiles/tools/pr-is-mine.sh`

/**
 * The `engine:experiment` task's permissions; `tests` in this folder hold the task to them. The
 * task's shell picks the same `pr-is-mine.sh` that {@link prIsMineScript} picks, so Deno may run
 * that one file and no other.
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-R`,
  `-W`,
  `--allow-run=git,gh,$(test -n "$PR_IS_MINE_SH" && echo $PR_IS_MINE_SH || ` +
  `echo $HOME/${PR_IS_MINE_IN_HOME})`,
] as const

/** `pr-is-mine.sh`: `PR_IS_MINE_SH`, or dotfiles' copy under `HOME`; throws without either. */
export function prIsMineScript(env: { get(name: string): string | undefined }): string {
  const set = env.get(`PR_IS_MINE_SH`)
  if (set) return set
  const home = env.get(`HOME`)
  if (!home) throw new Error(`set PR_IS_MINE_SH or HOME to find pr-is-mine.sh`)
  return `${home}/${PR_IS_MINE_IN_HOME}`
}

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
      memory: memoryDir(),
      tmp: tmpParent(processEnv),
      prIsMine: prIsMineScript(processEnv),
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
