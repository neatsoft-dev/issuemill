/**
 * `deno task engine:update`: one pass of the engine update (docs/homelab-engine-jobs.md, "The
 * engine update"). It brings `origin/main` of this repository to the live instance: when main is
 * ahead of the commit the state file records as deployed, its checks are green and the main
 * checkout is clean, it fast-forwards the checkout, decrypts the env files and runs `deno task
 * deploy`, which reloads the units itself. Every decision is {@link decide}'s, from facts the pass
 * gathers; the rest only runs commands, each with a deadline. Prints one JSON line and exits with 1
 * when a command failed.
 *
 * @module
 */
import { type } from "arktype"
import { atomicWriteJson, readJsonFile } from "@spy4x/platform/server/atomic-json"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { type EnvReader, exitProcess, processEnv, processId } from "@spy4x/platform/server/process"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { ghCli, type GitHub } from "../../libs/server/engine-queue/github.ts"
import { MAIN_GREEN, RED, UNFINISHED } from "../../libs/server/engine-queue/merge-green.ts"

/**
 * The `engine:update` task's permissions; the test next to this file holds the task to them. The
 * pass itself reaches nothing over the network: `git`, `gh` and `deno task deploy` do.
 */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-R`, `-W`, `--allow-run=git,gh,deno`] as const

/** The one repository this job deploys. A constant: never read from GitHub text. */
export const REPO = `spy4x/ringmaster-next`

/** What `git remote get-url origin` may print for {@link REPO}, over SSH or HTTPS. */
const ORIGIN_URL =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)spy4x\/ringmaster-next(?:\.git)?$/

/** A full commit id, the only shape of one that reaches a command line. */
const COMMIT = /^[0-9a-f]{40}$/

/** Failed deploys of one commit after which it is skipped until main moves. */
export const MAX_FAILURES = 2

/** How long each command may take before it is killed. */
const DEADLINE_MS = {
  fetch: 2 * 60_000,
  git: 30_000,
  decrypt: 2 * 60_000,
  // An image build on a loaded host; the unit's TimeoutStartSec leaves room above it.
  deploy: 30 * 60_000,
  push: 2 * 60_000,
} as const

/** What the state file records. */
const UpdateState = type({
  deployed: type(COMMIT).or(`null`),
  tried: type(COMMIT).or(`null`),
  failures: `number.integer >= 0`,
})
export type UpdateState = typeof UpdateState.infer

/** The state of a host with no state file: nothing deployed yet. */
export const NOTHING_DEPLOYED: UpdateState = { deployed: null, tried: null, failures: 0 }

/** What GitHub says about the checks of `origin/main`'s commit. */
export type ChecksRead =
  /** The commit's combined state; `null` when it has no checks. */
  | { state: string | null }
  /** The commit is not among the newest commits of the repository's main on GitHub. */
  | { missing: true }
  | { error: string }

/** Everything {@link decide} needs, gathered by one pass. */
export interface Facts {
  /** `origin/main`'s commit after the fetch, checked to be a full commit id. */
  origin: string
  /** What `git remote get-url origin` prints. */
  originUrl: string
  /** The checkout's branch, `null` when its head is detached. */
  branch: string | null
  /** Whether `git status` lists any change, untracked files included. */
  dirty: boolean
  /** Whether the checkout's head is an ancestor of `origin/main`. */
  fastForward: boolean
  checks: ChecksRead
  state: UpdateState
}

/** What {@link decide} tells the pass to do. */
export enum UpdateAct {
  Skip = 1,
  Deploy,
}

export type UpdateAction =
  | { act: UpdateAct.Skip; why: string }
  | { act: UpdateAct.Deploy; commit: string }

const skip = (why: string): UpdateAction => ({ act: UpdateAct.Skip, why })

/** Why the checks of `short` hold the deploy, or `null` when they are all finished and green. */
function checksHold(short: string, checks: ChecksRead): string | null {
  if (`error` in checks) return `the checks of ${short} could not be read: ${checks.error}`
  if (`missing` in checks) return `${short} is not among the newest commits of ${REPO} on GitHub`
  const { state } = checks
  if (state === MAIN_GREEN) return null
  if (state === null) return `${short} has no checks`
  if (UNFINISHED.includes(state)) return `the checks of ${short} still run`
  if (RED.includes(state)) return `the checks of ${short} are red`
  return `the checks of ${short} report ${state}`
}

/** Whether to deploy `origin/main`, and why not. The first rule that applies decides. Pure. */
export function decide(facts: Facts): UpdateAction {
  const { origin, state } = facts
  const short = origin.slice(0, 7)
  if (state.deployed === origin) return skip(`${short} is deployed already`)
  if (state.tried === origin && state.failures >= MAX_FAILURES) {
    return skip(`${short} failed to deploy ${state.failures} times; waiting for a newer commit`)
  }
  if (!ORIGIN_URL.test(facts.originUrl)) return skip(`the checkout's origin is not ${REPO}`)
  if (facts.branch !== `main`) {
    return skip(`the checkout is on ${facts.branch ?? `a detached head`}, not main`)
  }
  if (facts.dirty) return skip(`the checkout has uncommitted or untracked changes`)
  if (!facts.fastForward) return skip(`the checkout cannot fast-forward to ${short}`)
  const why = checksHold(short, facts.checks)
  return why ? skip(why) : { act: UpdateAct.Deploy, commit: origin }
}

/**
 * The state after a deploy of `commit`, and whether to push: once, when its failures reach
 * {@link MAX_FAILURES}. A success clears the failures. Pure.
 */
export function afterDeploy(
  state: UpdateState,
  commit: string,
  ok: boolean,
): { state: UpdateState; push: boolean } {
  if (ok) return { state: { deployed: commit, tried: commit, failures: 0 }, push: false }
  const failures = state.tried === commit ? state.failures + 1 : 1
  return {
    state: { deployed: state.deployed, tried: commit, failures },
    push: failures === MAX_FAILURES,
  }
}

/** The house result of one pass. */
export type PassResult = { success: true; output: string } | { success: false; error: string }

/** What one pass needs from the machine. */
export interface UpdateDeps {
  /** Runs `argv` in the main checkout and kills it after `ms`. */
  run(argv: string[], ms: number): Promise<RunCommandResult>
  github: Pick<GitHub, `mainCommits`>
  readState(): Promise<UpdateState>
  writeState(state: UpdateState): Promise<void>
  log(line: string): void
}

/** The end of what a failed command said, on one line. */
function said(result: RunCommandResult): string {
  const text = result.error ?? (result.stderr.trim() || result.stdout.trim())
  return (text || `exit ${result.code}`).replace(/\s+/g, ` `).slice(-400)
}

/** Runs `argv` and answers its trimmed output; throws, naming the command, when it fails. */
async function output(
  deps: UpdateDeps,
  argv: string[],
  ms: number = DEADLINE_MS.git,
): Promise<string> {
  const result = await deps.run(argv, ms)
  if (!result.success) throw new Error(`${argv.slice(0, 2).join(` `)} failed: ${said(result)}`)
  return result.stdout.trim()
}

/** `text` when it is a full commit id; throws otherwise, so no other text reaches a command. */
function commitId(text: string): string {
  if (!COMMIT.test(text)) throw new Error(`git answered "${text.slice(0, 60)}" for a commit`)
  return text
}

/** Gathers the facts of one pass. Throws when a `git` command fails; a `gh` failure is a fact. */
export async function gather(deps: UpdateDeps, state: UpdateState): Promise<Facts> {
  await output(deps, [`git`, `fetch`, `--quiet`, `origin`, `main`], DEADLINE_MS.fetch)
  const origin = commitId(
    await output(deps, [`git`, `rev-parse`, `--verify`, `--quiet`, `origin/main^{commit}`]),
  )
  const originUrl = await output(deps, [`git`, `remote`, `get-url`, `origin`])
  const branchRead = await deps.run(
    [`git`, `symbolic-ref`, `--quiet`, `--short`, `HEAD`],
    DEADLINE_MS.git,
  )
  const dirty = (await output(deps, [`git`, `status`, `--porcelain`])) !== ``
  const ancestor = await deps.run(
    [`git`, `merge-base`, `--is-ancestor`, `HEAD`, origin],
    DEADLINE_MS.git,
  )
  if (!ancestor.success && ancestor.code !== 1) {
    throw new Error(`git merge-base failed: ${said(ancestor)}`)
  }
  const checks: ChecksRead = await deps.github.mainCommits(REPO).then(
    (commits) => {
      const found = commits.find(({ oid }) => oid === origin)
      return found ? { state: found.state } : { missing: true as const }
    },
    (error) => ({ error: error instanceof Error ? error.message : String(error) }),
  )
  return {
    origin,
    originUrl,
    branch: branchRead.success ? branchRead.stdout.trim() : null,
    dirty,
    fastForward: ancestor.success,
    checks,
    state,
  }
}

/** Fast-forwards to `commit`, decrypts and deploys; answers why it failed, or `null`. */
async function deploy(deps: UpdateDeps, commit: string): Promise<string | null> {
  const steps: [argv: string[], ms: number][] = [
    [[`git`, `merge`, `--ff-only`, `--quiet`, commit], DEADLINE_MS.git],
    [[`deno`, `task`, `env:decrypt`], DEADLINE_MS.decrypt],
    [[`deno`, `task`, `deploy`], DEADLINE_MS.deploy],
  ]
  for (const [argv, ms] of steps) {
    const result = await deps.run(argv, ms)
    const step = argv.slice(0, 3).join(` `)
    deps.log(JSON.stringify({ msg: `engine-update step`, step, success: result.success }))
    if (!result.success) return `${step}: ${said(result)}`
  }
  return null
}

/** Sends the one push for a commit that failed twice, through `engine:push`. Fail-open. */
async function pushFailure(deps: UpdateDeps, commit: string): Promise<void> {
  const body = `The engine update could not deploy ${commit.slice(0, 7)} of ${REPO} ` +
    `${MAX_FAILURES} times and skips it until main moves. ` +
    `Read why: journalctl --user -u ringmaster-next-engine-update.service`
  const result = await deps.run(
    [`deno`, `task`, `engine:push`, `--urgent`, `--title`, `ringmaster-next: deploy failed`, body],
    DEADLINE_MS.push,
  )
  deps.log(JSON.stringify({
    msg: `engine-update push`,
    success: result.success,
    ...(result.success ? {} : { error: said(result) }),
  }))
}

/** One pass: gather, decide, act, record. Never throws. */
export async function updatePass(deps: UpdateDeps): Promise<PassResult> {
  try {
    const state = await deps.readState()
    const action = decide(await gather(deps, state))
    if (action.act === UpdateAct.Skip) {
      return { success: true, output: `deployed nothing: ${action.why}` }
    }
    const short = action.commit.slice(0, 7)
    const failed = await deploy(deps, action.commit)
    const next = afterDeploy(state, action.commit, failed === null)
    await deps.writeState(next.state)
    if (next.push) await pushFailure(deps, action.commit)
    if (failed === null) return { success: true, output: `deployed ${short}` }
    return {
      success: false,
      error: `deploy of ${short} failed (${next.state.failures} of ${MAX_FAILURES}): ${failed}`,
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Where the main checkout and the state file are, from the environment or under `HOME`. */
export function updatePaths(env: EnvReader): { checkout: string; state: string } {
  const home = env.get(`HOME`)
  const checkout = env.get(`ENGINE_UPDATE_CHECKOUT`) ||
    (home && `${home}/sync/code/ringmaster-next`)
  const state = env.get(`ENGINE_UPDATE_STATE`) ||
    (home && `${home}/.local/state/ringmaster-next/engine-update.json`)
  if (!checkout || !state) throw new Error(`Missing environment variable: HOME`)
  return { checkout, state }
}

/** The state file at `path`; a missing or unreadable one means nothing deployed yet. */
export async function readUpdateState(fs: FileSystemPort, path: string): Promise<UpdateState> {
  const read = await readJsonFile(fs, path, { schema: UpdateState }).catch(() => null)
  return read?.kind === `ok` ? read.value : NOTHING_DEPLOYED
}

/** Runs one pass on this host and answers the exit code. */
export async function main(env: EnvReader = processEnv): Promise<number> {
  let result: PassResult
  try {
    const paths = updatePaths(env)
    const run = (argv: string[], ms: number) =>
      runCommand(argv, { cwd: paths.checkout, signal: AbortSignal.timeout(ms) })
    result = await updatePass({
      run,
      github: ghCli((argv, { signal }) => runCommand(argv, { cwd: paths.checkout, signal })),
      readState: () => readUpdateState(runtimeFileSystem, paths.state),
      writeState: async (state) => {
        await atomicWriteJson(runtimeFileSystem, paths.state, state, {
          pid: processId() ?? 0,
          sequence: 0,
        })
      },
      log: (line) => console.log(line),
    })
  } catch (error) {
    result = { success: false, error: error instanceof Error ? error.message : String(error) }
  }
  console.log(JSON.stringify(result))
  return result.success ? 0 : 1
}

if (import.meta.main) exitProcess(await main())
