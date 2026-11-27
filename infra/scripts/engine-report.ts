/**
 * `deno task engine:report [--since <duration>] [--ntfy]`: the new engine's daily report from the
 * mirror tables (docs/engine-report.md). Without `--ntfy` it only reads; with it, it stores the
 * digest as a `digests` row and records a push it sends. Wires the command to this host: Postgres
 * from the `DB_*` variables, `gh` for the obstacles, `git` for the memory checkout, and the push
 * module as `engine:push` has it. Prints the report and exits with the command's code. It runs no program
 * but `gh`, `gitleaks` and `git`.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { idleWorktrees, sweptRepos } from "../../libs/server/engine-queue/close-out.ts"
import type { Exec } from "../../libs/server/engine-queue/github.ts"
import { main as reportCli } from "../../libs/server/engine-report/cli.ts"
import { memoryDir, readMemory } from "../../libs/server/engine-report/memory.ts"
import { readObstacles } from "../../libs/server/engine-report/obstacles.ts"
import { readDigest } from "../../libs/server/engine-report/read.ts"
import { storeDigest } from "../../libs/server/engine-report/store.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"
import { hostPusher } from "./engine-run.ts"

/**
 * The `engine:report` task's permissions; `tests` in this folder hold the task to them. The network
 * is whole because the ntfy server is named in the account tokens file, not here.
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N`,
  `-R`,
  `-W`,
  `--allow-run=gh,gitleaks,git`,
] as const

/** Prints the report for `args` and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const exec: Exec = (argv, { signal }) => runCommand(argv, { signal })
    const outcome = await reportCli(args, {
      now: () => new Date(),
      read: (since, now) => readDigest(sql, since, now),
      obstacles: () => readObstacles(exec),
      memory: () => readMemory(exec, memoryDir(processEnv)),
      worktrees: async () => {
        const home = processEnv.get(`HOME`)
        if (!home) return [`the worktrees could not be read: HOME is not set`]
        return idleWorktrees({ exec, home, now: () => new Date(), repos: () => sweptRepos(sql) })
      },
      env: processEnv,
      push: hostPusher(sql, processEnv),
      store: (digest) => storeDigest(sql, digest),
    })
    console.log(outcome.text)
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
