/**
 * `deno task engine:report [--since <duration>] [--store]`: the new engine's daily report from the
 * mirror tables (docs/engine-report.md). Without `--store` it only reads; with it, it stores the
 * digest as a `digests` row. It pushes nothing. Wires the command to this host: Postgres
 * from the `DB_*` variables, `gh` for the obstacles and merge waits and `git` for the memory
 * checkout. With `--store` it starts the summary's read run through the run lifecycle, which
 * launches the run's unit with `systemd-run`. Prints the report and exits with the command's code. It
 * runs no program but `gh`, `gitleaks`, `git`, `systemctl` and `systemd-run`.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import type postgres from "postgres"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
} from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { idleWorktrees, sweptRepos } from "../../libs/server/engine-queue/close-out.ts"
import { readCurrentNames } from "../../libs/server/engine-queue/aliases.ts"
import { type Exec, ghCli } from "../../libs/server/engine-queue/github.ts"
import { liveRepos } from "../../libs/server/engine-queue/live-red-main.ts"
import { readSeedLags } from "../../libs/server/engine-queue/seed-sync.ts"
import { main as reportCli, type ReportCliDeps } from "../../libs/server/engine-report/cli.ts"
import { readGroupSections } from "../../libs/server/engine-report/groups.ts"
import { memoryDir, readMemory } from "../../libs/server/engine-report/memory.ts"
import { readMergeWaits } from "../../libs/server/engine-report/merge-waits.ts"
import { readMissedRetros } from "../../libs/server/engine-report/missed-retros.ts"
import { readObstacles } from "../../libs/server/engine-report/obstacles.ts"
import { readDigest } from "../../libs/server/engine-report/read.ts"
import { readRedMains } from "../../libs/server/engine-report/red-mains.ts"
import { readStretches } from "../../libs/server/engine-report/standstills.ts"
import { storeDigest } from "../../libs/server/engine-report/store.ts"
import { digestSummary } from "../../libs/server/engine-report/summary.ts"
import { start } from "../../libs/server/engine-runs/lifecycle.ts"
import { getRun } from "../../libs/server/engine-runs/store.ts"
import { INSTALL_DIR } from "../../libs/server/engine-runs/harness.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { hostEngineDeps } from "./engine-run.ts"
import { readUpdateState, stoppedDeploys, updatePaths } from "./engine-update.ts"

/**
 * The `engine:report` task's permissions; `tests` in this folder hold the task to them. The network
 * is whole because the ntfy server is named in a setting (`ENGINE_NTFY_URL`, or the account tokens
 * file), not here.
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N`,
  `-R`,
  `-W`,
  `--allow-run=gh,gitleaks,git,systemctl,systemd-run`,
] as const

/** The daily report command's ports on this host. */
export function hostReportDeps(
  sql: postgres.Sql,
  exec: Exec,
  env: EnvReader = processEnv,
): ReportCliDeps {
  return {
    now: () => new Date(),
    read: (since, now) => readDigest(sql, since, now),
    obstacles: () => readObstacles(exec),
    mergeWaits: (since, now) => readMergeWaits(exec, since, now),
    memory: () => readMemory(exec, memoryDir()),
    worktrees: async () => {
      const home = env.get(`HOME`)
      if (!home) return [`the worktrees could not be read: HOME is not set`]
      return idleWorktrees({ exec, home, now: () => new Date(), repos: () => sweptRepos(sql) })
    },
    groups: (since, now, done) => readGroupSections(sql, since, now, done),
    deploys: async () => {
      const state = await readUpdateState(runtimeFileSystem, updatePaths(env).state)
      const stopped = stoppedDeploys(state, Date.now())
      return stopped && { since: new Date(stopped.since), why: stopped.why }
    },
    redMains: (now) => readRedMains(sql, now),
    missedRetros: (since, now) => readMissedRetros(sql, since, now),
    standstills: (since, now) => readStretches(sql, since, now),
    seedLags: async () => readSeedLags(ghCli(exec), await liveRepos(sql)),
    names: () => readCurrentNames(sql, exec),
    store: (digest) => storeDigest(sql, digest),
    summarise: (facts) => {
      const engine = hostEngineDeps(sql, env)
      return digestSummary({
        start: (input) => start(engine, input),
        run: (id) => getRun(sql, id),
        now: () => new Date(),
        sleep: (ms) => delay(ms),
        cwd: INSTALL_DIR,
        log: (line) => console.error(line),
      }, facts)
    },
  }
}

/** Prints the report for `args` and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const exec: Exec = (argv, { signal }) => runCommand(argv, { signal })
    const outcome = await reportCli(args, hostReportDeps(sql, exec))
    console.log(outcome.text)
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
