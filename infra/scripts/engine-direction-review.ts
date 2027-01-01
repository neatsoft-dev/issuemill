/**
 * `deno task engine:direction-review`: the weekly direction review's trigger
 * (docs/engine-direction-review.md). Wires the command to Postgres from the `DB_*` variables and
 * the run lifecycle `engine:run` uses. It may run `systemctl` (the old engine's state),
 * `systemd-run` (a run's unit), `git` (the memory checkout) and `gh` (repository names).
 * A dry run runs `claude` in the foreground as the account a real read run there uses
 * (`askSignedIn`), with a cleared environment so the database password never reaches an agent.
 * When a review cannot start, the weekly job sends the owner one ntfy notice
 * (docs/engine-pushes.md), so it also runs `gitleaks` on the text and reaches the hosts
 * `engine-net-hosts.ts` names. Prints one line per direction file and exits with the outcome's code.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  deployMarkerPath,
  deployRefusalAt,
  GH_TIMEOUT_MS,
  ghCli,
  oldEngineState,
} from "../../libs/server/engine-queue/+lib.ts"
import {
  DIRECTION_DEADLINE_SEC,
  directionCli,
  directionReads,
} from "../../libs/server/engine-review/+lib.ts"
import { start } from "../../libs/server/engine-runs/+lib.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../libs/server/db/host-sql.ts"
import { hostEngineDeps } from "./engine-run.ts"
import { askSignedIn } from "./engine-review.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"

/** The task's permissions; `engine-direction-review.test.ts` holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`,
  `-R`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=systemctl,systemd-run,git,gh,claude,claude-as,gitleaks`,
] as const

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/** Runs the weekly job or its dry run and answers its exit code. */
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
    const github = ghCli((argv, { signal }) => runCommand(argv, { signal }))
    const now = () => new Date()
    const outcome = await directionCli(args, {
      oldEngineState: () =>
        oldEngineState((argv) =>
          runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })
        ),
      deployRefusal: (onRunning) =>
        deployRefusalAt(
          runtimeFileSystem,
          deployMarkerPath(home),
          Date.now(),
          console.error,
          onRunning,
        ),
      ...directionReads(sql, now, github),
      git: async (argv) => {
        const result = await runCommand([`git`, ...argv], {
          signal: AbortSignal.timeout(GH_TIMEOUT_MS),
        })
        return { code: result.code, text: result.stdout }
      },
      readText: (path) => runtimeFileSystem.readText(path),
      exists: (path) => runtimeFileSystem.exists(path),
      ensureLabels: (repo, labels) => github.ensureLabels(repo, labels),
      start: (input) => start(engine, input),
      push: (push) => engine.push(push, null),
      ask: (argv, brief, cwd) =>
        askSignedIn(sql, engine.signIn, argv, brief, cwd, DIRECTION_DEADLINE_SEC * 1000),
      now,
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`the direction review could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
