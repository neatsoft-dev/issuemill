/**
 * `deno task engine:tick`: one shadow tick of the new engine (docs/engine-queue.md). Wires the tick
 * to this host: Postgres from the `DB_*` variables, `gh`, and the load from `/proc/loadavg`. Prints
 * one JSON line and exits with the tick's code. It runs no other program: the task grants
 * `--allow-run=gh` only.
 *
 * @module
 */
import { createSqlFromEnv } from "@spy4x/server/db"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { main as tickCli } from "../../libs/server/engine-queue/cli.ts"
import { ghCli } from "../../libs/server/engine-queue/github.ts"
import { type Load, loadOf } from "../../libs/server/engine-queue/stops.ts"
import { postgresEnv } from "../../apps/api/services/db-direct.ts"

/** The `engine:tick` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT`,
  `-R=/proc/loadavg`,
  `--allow-run=gh`,
] as const

/** This machine's load, as the old engine reads it; `null` where `/proc/loadavg` is missing. */
export async function machineLoad(): Promise<Load | null> {
  const text = await runtimeFileSystem.readText(`/proc/loadavg`).catch(() => null)
  return loadOf(text, navigator.hardwareConcurrency)
}

/** Runs one tick and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createSqlFromEnv(postgresEnv(processEnv))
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
      load: machineLoad,
    })
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
