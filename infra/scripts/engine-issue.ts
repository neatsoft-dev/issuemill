/**
 * `deno task engine:issue`: creates, comments on or closes an issue with its body on standard input, after the
 * secret scan (docs/engine-lessons.md). Wires the command to this host: standard input, `gitleaks`
 * on a private file in a temporary folder of `/tmp`, removed after, and `gh`. Prints one JSON line
 * and exits with the command's code. It runs no program but `gh` and `gitleaks`.
 *
 * @module
 */
import { exitProcess, processArgs, processStdin } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { sweptRepos } from "../../libs/server/engine-queue/close-out.ts"
import { gitleaksScan } from "../../libs/server/engine-pushes/scan.ts"
import { main as issueCli } from "../../libs/server/engine-lessons/issue.ts"
import { readBounded } from "../../libs/server/engine-runs/files.ts"

/**
 * The task reads install settings, reaches Postgres and writes only the scan under /tmp.
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-W=/tmp`,
  `--allow-run=gh,gitleaks`,
] as const

const fs = runtimeFileSystem

/** Runs one issue command and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  let scanDir: string | undefined
  try {
    scanDir = await fs.makeTempDir!(`/tmp`)
    const dir = scanDir
    const outcome = await issueCli(args, {
      async repos() {
        const sql = createHostSql()
        if (!sql) throw new Error(`Missing DB_HOST`)
        try {
          return await sweptRepos(sql)
        } finally {
          await sql.end({ timeout: 5 })
        }
      },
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
