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
import {
  type Exec,
  ghCli,
  idleWorktrees,
  liveRepos,
  readCurrentNames,
  readSeedLags,
  sweptRepos,
} from "../../libs/server/engine-queue/+lib.ts"
import {
  digestSummary,
  lastDigestAt,
  memoryDir,
  readDigest,
  readDocsTroubles,
  readGroupSections,
  readMemory,
  readMergeWaits,
  readMissedRetros,
  readObstacles,
  readRedMains,
  readStretches,
  reportCli,
  type ReportCliDeps,
  storeDigest,
} from "../../libs/server/engine-report/+lib.ts"
import { getRun, INSTALL_DIR, start } from "../../libs/server/engine-runs/+lib.ts"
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
    scanStatus: async () => {
      const home = env.get(`HOME`)
      if (!home) throw new Error(`HOME is not set`)
      return await runtimeFileSystem.readText(`${home}/.local/state/issuemill/scans/status.json`)
    },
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
      const paths = updatePaths(env)
      try {
        const manual = await runtimeFileSystem.readText(paths.updateHold)
        if (manual !== null) return { manual: manual.trim() }
      } catch {
        return { manual: null }
      }
      const state = await readUpdateState(runtimeFileSystem, paths.state)
      const stopped = stoppedDeploys(state, Date.now())
      return stopped && { since: new Date(stopped.since), why: stopped.why }
    },
    redMains: (now) => readRedMains(sql, now),
    missedRetros: (since, now) => readMissedRetros(sql, since, now),
    docsTroubles: (since, now) => readDocsTroubles(sql, since, now),
    standstills: (since, now) => readStretches(sql, since, now),
    seedLags: async () => readSeedLags(ghCli(exec), await liveRepos(sql)),
    names: () => readCurrentNames(sql, exec),
    lastStored: (now) => lastDigestAt(sql, now),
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
