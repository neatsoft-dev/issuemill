/**
 * `deno task engine:issue`: creates, comments on or closes an issue with its body on standard input, after the
 * secret scan (docs/engine-lessons.md). Wires the command to this host: standard input, `gitleaks`
 * on a private file in a temporary folder of `/tmp`, removed after, and `gh`. Prints one JSON line
 * and exits with the command's code. It runs no program but `gh` and `gitleaks`, and each gets
 * only the scrubbed environment of `scrubbedRun`: no `DB_*` variable or other install secret, and
 * `GH_TOKEN` for `gh` alone.
 *
 * @module
 */
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
  processStdin,
} from "@spy4x/platform/server/process"
import type { CommandSpawner } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { scrubbedRun } from "../../libs/server/engine-queue/+lib.ts"
import { gitleaksScan, type SecretScan } from "../../libs/server/engine-pushes/+lib.ts"
import { type IssueCliDeps, main as issueCli } from "../../libs/server/engine-lessons/issue.ts"
import { readBounded } from "../../libs/server/engine-runs/files.ts"

/**
 * The task reads install settings, reaches no network and writes only the scan under /tmp.
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-W=/tmp`,
  `--allow-run=gh,gitleaks`,
] as const

const fs = runtimeFileSystem

/** What {@link main} takes from the host: a test hands fakes, with no terminal. */
export interface IssueHost extends Pick<IssueCliDeps, `readStdin`> {
  env: EnvReader
  spawn?: CommandSpawner
}

const host: IssueHost = {
  env: processEnv,
  readStdin: (max) => readBounded((buffer) => processStdin.read(buffer), max),
}

/**
 * The secret scan of a one-shot command: each scan writes its text to a private file in a new
 * folder of `/tmp`, runs `gitleaks` on it with the scrubbed environment and removes the folder.
 */
export function tempScan(env: EnvReader, spawn?: CommandSpawner): SecretScan {
  const run = scrubbedRun(env, spawn)
  return async (text) => {
    const dir = await fs.makeTempDir!(`/tmp`)
    try {
      return await gitleaksScan({
        dir,
        writePrivate: (path, content) => fs.writeText(path, content, { mode: 0o600 }),
        remove: (path) => fs.removeTree!(path),
        exec: (argv, signal) => run(argv, { signal }),
      })(text)
    } finally {
      await fs.removeTree!(dir).catch(() => {})
    }
  }
}

/** Runs one issue command and answers the exit code. */
export async function main(
  args: string[],
  { env, spawn, readStdin }: IssueHost = host,
): Promise<number> {
  try {
    const run = scrubbedRun(env, spawn)
    const outcome = await issueCli(args, {
      readStdin,
      scan: tempScan(env, spawn),
      exec: (argv, signal) => run(argv, { signal }),
    })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
