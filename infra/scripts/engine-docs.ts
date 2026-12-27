/**
 * `deno task engine:docs`: one pass of the nightly docs job (docs/engine-docs.md). Wires the
 * command to Postgres from the `DB_*` variables, to GitHub through `gh`, to the checkouts through
 * `git` and to the run lifecycle `engine:run` uses. It may run `gh`, `git`, `timeout` (the bounded
 * pushes and `deno fmt`), `gitleaks` (the secret scan before a push), `systemctl` (the old
 * engine's state) and `systemd-run`, `claude` and `claude-as` (a run's unit). It writes the runs
 * folder, its scratch worktrees and the copies the runs work in. `git` gets a cleared environment,
 * and a run gets what every engine run gets. When a pass cannot do its work, it sends the owner
 * one ntfy notice (docs/engine-pushes.md). Prints the outcome and exits with its code.
 *
 * @module
 */
import { fromFileUrl } from "@std/path"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  deployMarkerPath,
  deployRefusalAt,
  ghCli,
  oldEngineState,
  runtimeScratchFiles,
  scrubbedRun,
} from "../../libs/server/engine-queue/+lib.ts"
import { engineStop, reviewReads } from "../../libs/server/engine-review/review.ts"
import { main as docsCli } from "../../libs/server/engine-docs/nightly.ts"
import { docsGit, hasOwnOrigin } from "../../libs/server/engine-docs/publish.ts"
import { pullReads } from "../../libs/server/engine-docs/pulls.ts"
import { docsProjects, docsStore, onePass } from "../../libs/server/engine-docs/store.ts"
import { start } from "../../libs/server/engine-runs/lifecycle.ts"
import { ownerRepo } from "../../libs/server/engine-settings/install.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../apps/api/services/db-direct.ts"
import { hostEngineDeps, hostScan } from "./engine-run.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"

/** The `engine:docs` task's permissions; `engine-docs.test.ts` holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`,
  `-R`,
  `-W=$HOME/${RUNS_DIR},$HOME/.local/state/issuemill/pins$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_CODE_ROOT ./infra/scripts/engine-read-paths.ts worktrees)`,
  `--allow-run=gh,git,timeout,systemctl,systemd-run,claude,claude-as,gitleaks`,
] as const

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/** The text of the brief `name` beside the job's code. */
async function brief(name: string): Promise<string> {
  const path = fromFileUrl(new URL(`../../libs/server/engine-docs/${name}`, import.meta.url))
  const text = await runtimeFileSystem.readText(path)
  if (text === null) throw new Error(`the brief ${name} is missing`)
  return text
}

/** Runs one pass and answers its exit code. */
export async function main(args: string[]): Promise<number> {
  const home = processEnv.get(`HOME`)
  if (!home) {
    console.log(`Missing environment variable: HOME`)
    return 1
  }
  const sql = createHostSql(processEnv, HOST_LOCK_POOL_MAX)
  if (!sql) {
    console.log(`Missing environment variable: DB_HOST`)
    return 1
  }
  try {
    const engine = hostEngineDeps(sql, processEnv)
    const now = () => new Date()
    const reads = reviewReads(sql, now)
    const run = scrubbedRun(processEnv)
    const scan = hostScan(processEnv)
    const outcome = await docsCli(args, {
      now,
      newId: uuidV7,
      stop: () =>
        engineStop({
          oldEngineState: () =>
            oldEngineState((argv) =>
              runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })
            ),
          deployRefusal: () =>
            deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
          ownPause: reads.ownPause,
        }),
      alone: (fn) => onePass(sql, fn),
      projects: async () => {
        const own: string[] = []
        for (const project of await docsProjects(sql)) {
          // One that cannot be read stays, so its own work fails and the owner hears of it.
          if (await hasOwnOrigin(run, ownerRepo(project)) !== false) own.push(project)
        }
        return own
      },
      groupHold: reads.groupHold,
      store: docsStore(sql),
      pulls: pullReads((argv, { signal }) => runCommand(argv, { signal })),
      git: docsGit({ run, files: runtimeScratchFiles, home }, scan),
      github: ghCli((argv, { signal }) => runCommand(argv, { signal })),
      scan,
      start: (input) => start(engine, input),
      push: (push) => engine.push(push, null),
      briefs: async () => ({
        docs: await brief(`docs-brief.md`),
        review: await brief(`review-brief.md`),
      }),
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`the docs pass could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
