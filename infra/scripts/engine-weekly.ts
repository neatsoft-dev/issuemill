/**
 * `deno task engine:weekly [--dry-run] [--no-push]`: builds and stores the previous week's
 * shipped summary and low-priority ideas list, and pushes one idempotent ntfy notice
 * (spy4x/issuemill#3442). Wires the command to this host: Postgres from `DB_*`, `gh` for open
 * enhancement issues, and `gitleaks` via `hostPusher`. It runs no program but `gh` and `gitleaks`.
 *
 * @module
 */
import type postgres from "postgres"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
} from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { createHostSql } from "../../libs/server/db/host-sql.ts"
import { type Exec, liveRepos, readOwnProjects } from "../../libs/server/engine-queue/+lib.ts"
import { readInstall, readTimeZone } from "../../libs/server/engine-settings/+lib.ts"
import {
  markWeeklyPushed,
  readCandidateIdeas,
  readIdeaHistory,
  readWeeklyShipped,
  storeWeeklyMessage,
  weeklyCli,
  type WeeklyCliDeps,
} from "../../libs/server/engine-weekly/+lib.ts"
import { hostPusher } from "./engine-run.ts"

/** The `engine:weekly` task's permissions. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N`,
  `-R`,
  `-W`,
  `--allow-run=gh,gitleaks`,
] as const

/** The weekly message command's ports on this host. */
export function hostWeeklyDeps(
  sql: postgres.Sql,
  exec: Exec,
  env: EnvReader = processEnv,
): WeeklyCliDeps {
  const install = readInstall(env)
  return {
    now: () => new Date(),
    ownerLogin: () => install.owner,
    env,
    timeZone: readTimeZone(env),
    readShipped: (since, until) => readWeeklyShipped(sql, since, until),
    readCandidates: async () => {
      const live = new Set(await liveRepos(sql))
      const targets = (await readOwnProjects(sql))
        .filter((project) => live.has(project.repo))
        .map((project) => ({ project: project.name, repo: project.repo }))
      return await readCandidateIdeas(exec, targets, install.owner)
    },
    readHistory: () => readIdeaHistory(sql),
    store: (input) => storeWeeklyMessage(sql, input),
    markPushed: (id, at) => markWeeklyPushed(sql, id, at),
    push: hostPusher(sql, env),
  }
}

/** Runs the weekly message command for `args` and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const sql = createHostSql(processEnv)
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const exec: Exec = (argv, { signal }) => runCommand(argv, { signal })
    const outcome = await weeklyCli(args, hostWeeklyDeps(sql, exec))
    console.log(outcome.text)
    return outcome.code
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
