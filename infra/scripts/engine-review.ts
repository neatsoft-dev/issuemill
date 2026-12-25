/**
 * `deno task engine:review`: the daily product review's trigger (docs/engine-review.md). Wires the
 * command to Postgres from the `DB_*` variables and the run lifecycle `engine:run` uses. It may run
 * `systemctl` (the old engine's state), `systemd-run` (a review run's unit), `deno` (a product's
 * `deno task signals`, in its checkout) and, for a dry run only, `claude` in the foreground. Both
 * `deno` and `claude` get a cleared environment, so the database password never reaches a
 * product's task or an agent; `claude` also gets the sign-in of the account a real read run
 * there uses. It reads one setting of a product's `infra/envs/.env.signals`, its site's host
 * ({@link siteHost}). When a review cannot start, the daily job sends the owner one ntfy notice
 * (docs/engine-pushes.md), so it also runs `gitleaks` on the text and reaches the hosts
 * `engine-net-hosts.ts` names. Prints the outcome and exits with its code.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { oldEngineState } from "../../libs/server/engine-queue/starter.ts"
import { deployMarkerPath, deployRefusalAt } from "../../libs/server/engine-queue/deploy-marker.ts"
import {
  main as reviewCli,
  REVIEW_DEADLINE_SEC,
  reviewReads,
  SIGNALS_ENV,
  SIGNALS_TIMEOUT_MS,
  SITE_HOST_KEY,
} from "../../libs/server/engine-review/review.ts"
import { parseEnvValues } from "./env-file.ts"
import { readProjectReviews } from "../../libs/server/engine-review/settings.ts"
import { ghShimEnv, start } from "../../libs/server/engine-runs/lifecycle.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../apps/api/services/db-direct.ts"
import { clearEnvSpawner, hostEngineDeps } from "./engine-run.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"
import { claudeCommand, noSignIn } from "../../libs/domain/engine/account.ts"
import { Provider, runPlacement } from "../../libs/domain/engine/provider.ts"
import { RunMode } from "../../libs/domain/engine/run-mode.ts"
import { readAccountProvider } from "../../libs/server/engine-settings/account.ts"
import { claudeAgent } from "../../libs/server/engine-runs/agent.ts"
import type { SignInReading } from "../../libs/server/engine-runs/account-token.ts"
import { readRunAccount, type RunAccount } from "../../libs/server/engine-settings/groups.ts"
import { runProject } from "../../libs/server/engine-runs/harness.ts"
import type postgres from "postgres"

/** The `engine:review` task's permissions; `engine-review.test.ts` holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-N=$DB_HOST:$DB_PORT$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL,ENGINE_ACCOUNTS_FILE -R ./infra/scripts/engine-net-hosts.ts)`,
  `-R`,
  `-W=$HOME/${RUNS_DIR}`,
  `--allow-run=systemctl,systemd-run,deno,claude,claude-as,gitleaks`,
] as const

/** How long the read of the old engine's state may take. */
const GUARD_TIMEOUT_MS = 10_000

/**
 * The only settings a review's commands get: `HOME` and `PATH`, plus the account's sign-in for a
 * dry run's `claude` ({@link dryRunEnv}). The product's signals task reads its own settings from
 * its checkout, and no secret of the engine's reaches it or the run.
 */
export const reviewEnv = (get: (name: string) => string | undefined): Record<string, string> => ({
  HOME: get(`HOME`) ?? ``,
  PATH: get(`PATH`) ?? `/usr/bin:/bin`,
})

/** What a dry run's `claude` needs to sign in as the account a real run in its checkout uses. */
export interface DryRunDeps {
  /** The run account of the project `cwd` is the checkout of (`readRunAccount`). */
  runAccount(cwd: string): Promise<RunAccount>
  /** The host's Claude sign-in of `account`. */
  signIn(account: string): Promise<SignInReading>
  /** The agent `account` runs (`readAccountProvider`). */
  provider(account: string): Promise<Provider>
  /** The engine's own setting `name`. */
  get(name: string): string | undefined
}

/**
 * The settings of a dry run's `claude` in `cwd`: {@link reviewEnv} with the gh shim first on
 * `PATH`, as a real read run has it ({@link ghShimEnv}), plus the sign-in of the account
 * a real run there would use, the same way the run lifecycle picks it. Refused, with a line naming
 * the account and the cause but never the sign-in's value, when that project has no usable account.
 */
export async function dryRunEnv(
  deps: DryRunDeps,
  cwd: string,
): Promise<{ command: string[]; env: Record<string, string> } | { refused: string }> {
  const run = await deps.runAccount(cwd)
  const refused = (account: string | null, cause: string) => ({
    refused: `the dry run cannot sign in${account === null ? `` : ` as ${account}`}: ${cause}`,
  })
  if (run.problem !== null) return refused(run.account, run.problem)
  const placement = runPlacement(
    RunMode.Read,
    run.account,
    await deps.provider(run.account),
    run.pool,
  )
  if (!placement) return refused(run.account, `no eligible Claude account in its group`)
  const { account } = placement
  const reading = await deps.signIn(account)
  if (reading.signIn === null) return refused(account, noSignIn(account, reading.cause))
  const credentials = claudeAgent.signInEnv(reading.signIn)
  return {
    command: claudeCommand(account, !!credentials.ANTHROPIC_API_KEY),
    env: { ...reviewEnv(deps.get), ...ghShimEnv(deps), ...credentials },
  }
}

/**
 * Runs a dry run's `claude -p` with `brief` in `cwd`, signed in by {@link dryRunEnv}; a refusal
 * answers exit 1 with its line, and `claude` does not run.
 */
export async function askSignedIn(
  sql: postgres.Sql,
  signIn: (provider: Provider, account: string) => Promise<SignInReading>,
  argv: string[],
  brief: string,
  cwd: string,
  timeoutMs: number,
): Promise<{ code: number; text: string }> {
  const ready = await dryRunEnv({
    runAccount: (dir) =>
      readRunAccount(sql, runProject(null, dir), { mode: RunMode.Read, now: new Date() }),
    signIn: (account) => signIn(Provider.Claude, account),
    provider: (account) => readAccountProvider(sql, account),
    get: (name) => processEnv.get(name),
  }, cwd)
  if (`refused` in ready) return { code: 1, text: ready.refused }
  return await answer([...ready.command, `-p`, brief, ...argv], cwd, timeoutMs, ready.env)
}

/**
 * Runs `argv` in `cwd` with only `env` set ({@link reviewEnv} by default), and answers its code
 * and output.
 */
async function answer(
  argv: string[],
  cwd: string,
  timeoutMs: number,
  env = reviewEnv((name) => processEnv.get(name)),
) {
  const result = await runCommand(argv, {
    cwd,
    env,
    spawn: clearEnvSpawner,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return {
    code: result.code,
    text: result.success ? result.stdout : `${result.stdout}\n${result.stderr}`,
  }
}

/**
 * {@link ReviewDeps.siteHost}: `SIGNALS_SITE_HOST` of the checkout's signals env file, or null when
 * the file or the key is missing. That file holds the product's tokens, so no other value leaves
 * here; a file that does not parse throws with its path and a fixed reason, never its text.
 */
export async function siteHost(
  cwd: string,
  readText: (path: string) => Promise<string | null>,
): Promise<string | null> {
  const path = `${cwd}/${SIGNALS_ENV}`
  const text = await readText(path)
  return text === null ? null : parseEnvValues(text, path)[SITE_HOST_KEY] ?? null
}

/** Runs the review or its dry run and answers its exit code. */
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
    const outcome = await reviewCli(args, {
      oldEngineState: () =>
        oldEngineState((argv) =>
          runCommand(argv, { signal: AbortSignal.timeout(GUARD_TIMEOUT_MS) })
        ),
      deployRefusal: () =>
        deployRefusalAt(runtimeFileSystem, deployMarkerPath(home), Date.now(), console.error),
      ...reviewReads(sql, now),
      reviews: () => readProjectReviews(sql),
      readText: (path) => runtimeFileSystem.readText(path),
      siteHost: (cwd) => siteHost(cwd, (path) => runtimeFileSystem.readText(path)),
      exists: (path) => runtimeFileSystem.exists(path),
      signals: (cwd, out) =>
        answer([`deno`, `task`, `signals`, `--days`, `1`, `--out`, out], cwd, SIGNALS_TIMEOUT_MS),
      start: (input) => start(engine, input),
      push: (push) => engine.push(push, null),
      ask: (argv, brief, cwd) =>
        askSignedIn(sql, engine.signIn, argv, brief, cwd, REVIEW_DEADLINE_SEC * 1000),
      now,
      home,
    })
    console.log(outcome.text)
    return outcome.code
  } catch (error) {
    console.log(`the review could not run: ${(error as Error).message}`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
