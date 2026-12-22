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
import type postgres from "postgres"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { sweptRepos } from "../../libs/server/engine-queue/close-out.ts"
import { scrubbedRun } from "../../libs/server/engine-queue/scratch-tree.ts"
import { readCurrentNames } from "../../libs/server/engine-queue/aliases.ts"
import { gitleaksScan } from "../../libs/server/engine-pushes/scan.ts"
import { type IssueCliDeps, main as issueCli } from "../../libs/server/engine-lessons/issue.ts"
import { readBounded } from "../../libs/server/engine-runs/files.ts"
import { clearEnvSpawner } from "./engine-run.ts"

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

/** What {@link main} takes from the host: a test hands fakes, with no database or terminal. */
export interface IssueHost extends Pick<IssueCliDeps, `repos` | `currentNames` | `readStdin`> {
  env: EnvReader
  spawn: CommandSpawner
}

/** Runs `read` on a host pool of its own, closed after. */
async function withSql<T>(read: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = createHostSql()
  if (!sql) throw new Error(`Missing DB_HOST`)
  try {
    return await read(sql)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

const host: IssueHost = {
  env: processEnv,
  spawn: clearEnvSpawner,
  repos: () => withSql(sweptRepos),
  async currentNames(repos) {
    const run = scrubbedRun(processEnv, clearEnvSpawner)
    const rename = await withSql((sql) => readCurrentNames(sql, run))
    return repos.map(rename)
  },
  readStdin: (max) => readBounded((buffer) => processStdin.read(buffer), max),
}

/** Runs one issue command and answers the exit code. */
export async function main(
  args: string[],
  { env, spawn, repos, currentNames, readStdin }: IssueHost = host,
): Promise<number> {
  let scanDir: string | undefined
  try {
    scanDir = await fs.makeTempDir!(`/tmp`)
    const dir = scanDir
    const run = scrubbedRun(env, spawn)
    const outcome = await issueCli(args, {
      repos,
      currentNames,
      readStdin,
      scan: gitleaksScan({
        dir,
        writePrivate: (path, text) => fs.writeText(path, text, { mode: 0o600 }),
        remove: (path) => fs.removeTree!(path),
        exec: (argv, signal) => run(argv, { signal }),
      }),
      exec: (argv, signal) => run(argv, { signal }),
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
