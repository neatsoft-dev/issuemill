/** Read the Sunday job's project settings in one snapshot, without exposing database credentials. */
import { RunMode } from "../../libs/domain/engine/+lib.ts"
import { processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { createHostSql } from "../../libs/server/db/host-sql.ts"
import {
  deployMarkerPath,
  deployRefusalAt,
  guard,
  liveProjects,
  oldEngineState,
  readOwnProjects,
} from "../../libs/server/engine-queue/+lib.ts"
import { projectHold } from "../../libs/server/engine-queue/holds.ts"
import { nextAccounts, readStartInputs } from "../../libs/server/engine-queue/own-settings.ts"
import { checkoutOf, install, ownerRepo } from "../../libs/server/engine-settings/install.ts"

/**
 * Automation enables a project. Zero or absent lead limits are unlimited on live projects.
 * `accounts` is the Claude account each project's review signs in as; a project without one is left
 * out.
 */
export function candidates(
  projects: readonly { name: string; repo: string }[],
  live: Set<string>,
  inputs: Parameters<typeof projectHold>[0] & { paused: string | null },
  accounts: ReadonlyMap<string, string>,
) {
  if (inputs.paused !== null) return []
  return projects.filter(({ name, repo }) =>
    repo.startsWith(`${install().owner}/`) && live.has(name) && accounts.has(name) &&
    projectHold(inputs, name) === null
  )
    .map(({ name, repo }) => {
      const account = accounts.get(name)
      try {
        if (repo === ownerRepo(name) && repo === `${install().owner}/${name}`) {
          return { repo, account, folder: checkoutOf(repo).slice(install().codeRoot.length + 1) }
        }
      } catch {
        // A conflicting mapping fails this project alone.
      }
      return { repo, account, folder: null }
    })
}

if (import.meta.main) {
  const home = processEnv.get(`HOME`)
  if (
    !home || await guard({
      oldEngineState: () =>
        oldEngineState((argv) => runCommand(argv, { signal: AbortSignal.timeout(10_000) })),
      deployRefusal: () =>
        deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
    })
  ) throw new Error(`Scan start refused`)
  const sql = createHostSql(processEnv)
  if (!sql) throw new Error(`Missing scan database`)
  try {
    const { owner, codeRoot } = install()
    const projects = await sql.begin(`isolation level repeatable read read only`, async (tx) => {
      const live = await liveProjects(tx)
      const rows = await readOwnProjects(tx)
      const names = rows.map((p) => p.name)
      const { inputs, pools, groups } = await readStartInputs(tx, new Date(), names, live)
      return candidates(rows, live, inputs, nextAccounts(groups, pools, RunMode.Read))
    })
    const seedFolder = install().checkouts.get(`seed`)?.folder ?? `seed`
    console.log(JSON.stringify({ owner, codeRoot, projects, seedFolder }))
  } finally {
    await sql.end({ timeout: 5 })
  }
}
