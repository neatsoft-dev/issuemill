/**
 * `deno task engine:tick`: one shadow tick of the new engine (docs/engine-queue.md). Wires the tick
 * to this host: Postgres from the `DB_*` variables, `gh`, the host's CPU pressure, the backlog and
 * pipelines of the installation's Woodpecker (`ENGINE_WOODPECKER_URL`, whose host, with that of
 * the ntfy server, `engine-net-hosts.ts` adds to the network permission), and JSR's package
 * versions. Prints one JSON line and exits with the
 * tick's code. It runs `gh`, `/usr/bin/cat`, which reads the pressure file without an extra read
 * permission, and `gitleaks`, which scans each owner's answer before it is posted
 * (`answer-comments.ts`) from a file in the runs folder, the one folder it may write.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { main as tickCli } from "../../libs/server/engine-queue/cli.ts"
import { ghCli } from "../../libs/server/engine-queue/github.ts"
import {
  type LoadSignals,
  machineSignals,
  PRESSURE_FILE,
} from "../../libs/server/engine-queue/load-hold.ts"
import { type CiPipelines, hostCiPipelines } from "../../libs/server/engine-queue/ci-flake.ts"
import {
  type ConditionHost,
  type ConditionReads,
  hostConditions,
  mainPipeline,
  tagPipeline,
} from "../../libs/server/engine-queue/wakes.ts"
import { install } from "../../libs/server/engine-settings/install.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../apps/api/services/db-direct.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"
import { accountsFile, hostScan } from "./engine-run.ts"

/** The `engine:tick` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT,jsr.io$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`,
  `-R=./infra/envs/.env.accounts$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=gh,/usr/bin/cat,gitleaks`,
] as const

/** How long the pressure read may take: it runs inside the tick's transaction. */
export const PRESSURE_TIMEOUT_MS = 2_000

/** The pressure file's text through `cat`, or `null` when the read fails, fails to start or hangs. */
export async function readPressure(run: typeof runCommand = runCommand): Promise<string | null> {
  try {
    const result = await run([`/usr/bin/cat`, PRESSURE_FILE], {
      signal: AbortSignal.timeout(PRESSURE_TIMEOUT_MS),
    })
    return result.success ? result.stdout : null
  } catch {
    return null
  }
}

/** This host's load signals, for the tick and the dispatcher. */
export const hostSignals = (): LoadSignals =>
  machineSignals({
    readPressure: () => readPressure(),
    readText: (path) => runtimeFileSystem.readText(path),
    fetch: (input, init) => fetch(input, init),
    accountsFile: accountsFile(processEnv),
    // `gh` exits non-zero when GitHub cannot find one repository, with the others still printed.
    gh: async (args, signal) => (await runCommand([`gh`, ...args], { signal })).stdout,
  })

/** This host's files, `fetch` and account tokens file, for the reads of JSR and Woodpecker. */
const conditionHost = (): ConditionHost => ({
  readText: (path) => runtimeFileSystem.readText(path),
  fetch: (input, init) => fetch(input, init),
  accountsFile: accountsFile(processEnv),
})

/** This host's reads of JSR and Woodpecker, for the tick and the dispatcher. */
export const hostConditionReads = (): ConditionReads => hostConditions(conditionHost())

/** This host's lookup of a release tag's Woodpecker pipeline, for the dispatcher. */
export const hostTagPipeline = () => {
  const host = conditionHost()
  return (repo: string, tag: string) => tagPipeline(host, repo, tag)
}

/** This host's read of the newest push pipeline on a repository's main, for the dispatcher. */
export const hostMainPipeline = () => {
  const host = conditionHost()
  return (repo: string) => mainPipeline(host, repo)
}

/** This host's Woodpecker, for merge on green's red pipelines in the dispatcher. */
export const hostCiReads = (): CiPipelines =>
  hostCiPipelines({
    readText: (path) => runtimeFileSystem.readText(path),
    fetch: (input, init) => fetch(input, init),
    accountsFile: accountsFile(processEnv),
  })

/** Runs one tick and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  try {
    install()
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  }
  const sql = createHostSql(processEnv, HOST_LOCK_POOL_MAX)
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const github = ghCli((argv, { signal }) => runCommand(argv, { signal }))
    const outcome = await tickCli(args, {
      sql,
      github,
      now: () => new Date(),
      signals: hostSignals(),
      conditions: hostConditionReads(),
      scan: hostScan(processEnv),
    })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
