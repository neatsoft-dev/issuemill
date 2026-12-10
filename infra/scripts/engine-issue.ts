/**
 * `deno task engine:issue`: files an issue or a comment with its body on standard input, after the
 * secret scan (docs/engine-lessons.md). Wires the command to this host: standard input, `gitleaks`
 * on a private file in a temporary folder of `/tmp`, removed after, and `gh`. Prints one JSON line
 * and exits with the command's code. It runs no program but `gh` and `gitleaks`.
 *
 * @module
 */
import { exitProcess, processArgs, processStdin } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { gitleaksScan } from "../../libs/server/engine-pushes/scan.ts"
import { main as issueCli } from "../../libs/server/engine-lessons/issue.ts"
import { readBounded } from "../../libs/server/engine-runs/files.ts"

/**
 * The `engine:issue` task's permissions; its test holds the task to them. It writes only the
 * scan's file in `/tmp` and runs only `gh` and `gitleaks`, which take their environment (the
 * GitHub token) from the task's own without `-E`.
 */
export const PERMISSIONS = [`--no-prompt`, `-W=/tmp`, `--allow-run=gh,gitleaks`] as const

const fs = runtimeFileSystem

/** Posts one issue or comment and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  let scanDir: string | undefined
  try {
    scanDir = await fs.makeTempDir!(`/tmp`)
    const dir = scanDir
    const outcome = await issueCli(args, {
      readStdin: (max) => readBounded((buffer) => processStdin.read(buffer), max),
      scan: gitleaksScan({
        dir,
        writePrivate: (path, text) => fs.writeText(path, text, { mode: 0o600 }),
        remove: (path) => fs.removeTree!(path),
        exec: (argv, signal) => runCommand(argv, { signal }),
      }),
      exec: (argv, signal) => runCommand(argv, { signal }),
    })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  } finally {
    if (scanDir) await fs.removeTree!(scanDir).catch(() => {})
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
