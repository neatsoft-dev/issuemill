/**
 * `deno task engine:update`: one pass of the engine update (docs/homelab-engine-jobs.md, "The
 * engine update"). It brings `origin/main` of this repository to the live instance from a clone of
 * its own, which it makes on its first run and gives the main checkout's age key each pass
 * ({@link prepareCheckout}): when main is ahead of the commit the state file records as deployed,
 * its checks are green and the clone is clean, it fast-forwards the clone, decrypts the env files
 * and runs `deno task deploy`, which reloads the units itself. The hourly suite and the
 * push must pass on the same pinned main commit. The suite runs only the steps that the changes
 * since the last green commit need, and every step in any doubt ({@link releaseTarget}).
 * A clean checkout left off main, whose head main contains, goes back to main first, but only when
 * that commit is not deployed and has not failed twice. Every decision is
 * {@link decide}'s, from facts the pass gathers; the rest only runs commands, each with a
 * deadline. A pass that deploys nothing, or fails, records why in the state file; when one reason
 * holds for an hour while main is ahead, or a failing pass, which cannot tell, fails for an hour,
 * the pass pushes, then again once a day while it holds ({@link afterSkip}), and the daily report
 * opens with it unless a manual hold takes priority ({@link stoppedDeploys}).
 * A deploy failure push that cannot go out is stored as
 * unsent and sent again by each pass that skips the commit for having failed twice. Prints one JSON
 * line and exits with {@link REPORTED_FAILURE} when a command failed; a script that cannot load
 * exits 1, and its unit's OnFailure= handler pushes for it.
 *
 * @module
 */
import { dirname, fromFileUrl } from "@std/path"
import { type } from "arktype"
import { BodyReadTimeoutError } from "@spy4x/net/bounded-body"
import { atomicWriteJson, readJsonFile } from "@spy4x/platform/server/atomic-json"
import { decryptValue, isAge64Value, parseEnvFile } from "@spy4x/server/env-age64"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
  processId,
} from "@spy4x/platform/server/process"
import {
  runCommand,
  type RunCommandOptions,
  type RunCommandResult,
} from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  classifyLog,
  type ConditionHost,
  deployHoldPath,
  ghCli,
  type GitHub,
  hostCiPipelines,
  keepPushPipelines,
  MAIN_GREEN,
  type MainCommit,
  PipelineRepo,
  quote,
  recoveredTests,
  RED,
  RUNNING,
  tokenOf,
  UNFINISHED,
  woodpecker,
} from "../../libs/server/engine-queue/+lib.ts"
import { issueHeader, originLabel } from "../../libs/server/engine-queue/issue-origin.ts"
import {
  AGE_KEY,
  CHECKOUT_DIR,
  engineUnit,
  isRepoOrigin,
  REPO,
  SHARE_DIR,
  STATE_DIR,
} from "../../libs/domain/engine/machine-names.ts"
import { issuemillRepo } from "../../libs/server/engine-settings/install.ts"
import { CI_STEPS, neededSteps } from "./affected.ts"
import { TIERS } from "./e2e-local-plan.ts"
import { accountsFile } from "./engine-run.ts"
import type { Git } from "./git-at.ts"
import { POSTGRES_UPGRADE_NEEDED } from "./postgres-data.ts"

/**
 * Fixed permissions for `engine:update`. The task also grants network access to the configured
 * Woodpecker host. The pass reads the accounts file for its Woodpecker token. It reads and
 * writes only its clone, optional external env repo (`env-repo`) and state and reads the hold at
 * their `HOME` defaults ({@link updatePaths}), and reads the main checkout's age key, whose path
 * `engine-read-paths.ts` appends from `ENGINE_CODE_ROOT`. `timeout` bounds the deploy
 * ({@link deploy}).
 */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-R=$HOME/${SHARE_DIR},$HOME/${STATE_DIR}$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_CODE_ROOT ./infra/scripts/engine-read-paths.ts key),./infra/envs/.env.accounts$(deno run --no-prompt --env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod) -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`,
  `-W=$HOME/${SHARE_DIR},$HOME/${STATE_DIR}`,
  `--allow-run=git,gh,deno,timeout`,
] as const

/** The one repository this job deploys. A constant: never read from GitHub text. */
export { REPO }

/** A full commit id, the only shape of one that reaches a command line. */
const COMMIT = /^[0-9a-f]{40}$/

/** Failed deploys of one commit after which it is skipped until main moves. */
export const MAX_FAILURES = 2

/** How long each command may take before it is killed. */
const DEADLINE_MS = {
  clone: 10 * 60_000,
  fetch: 2 * 60_000,
  git: 30_000,
  decrypt: 2 * 60_000,
  // An image build on a loaded host; the unit's TimeoutStartSec leaves room above it.
  deploy: 30 * 60_000,
  // A Postgres major version upgrade (dump, restore, verify); TimeoutStartSec leaves room above
  // deploy + upgrade + deploy.
  upgrade: 60 * 60_000,
  push: 2 * 60_000,
} as const

/**
 * Why a pass deployed nothing, or `Error` for a pass that failed before it could decide. A stable
 * key: the `why` text names the commit and changes when main moves, the reason does not.
 */
export enum SkipReason {
  Deployed = 1,
  FailedTwice,
  Origin,
  Branch,
  Dirty,
  NoFastForward,
  Checks,
  Error,
}

/** How long one skip reason may hold while main is ahead before the pass pushes first. */
export const HOLD_MS = 60 * 60_000

/** How long after each push of a hold that still holds the pass pushes again. */
export const REPEAT_MS = 24 * 60 * 60_000

/**
 * How long Woodpecker may take to answer the start of the browser run. It reads and compiles every
 * workflow before it answers, which took over 5 s on 2026-12-28: the run started, but the pass gave
 * up, never recorded it and so never released.
 */
export const LAUNCH_MS = 120_000

/**
 * What the state file records. `held` is the skip reason that holds now, since when deploys have
 * been held for any reason that is not quiet, and when its last push went out; `held` and
 * `pushedAt` are optional, so a file written before them still reads as is. `unsent` is the urgent
 * failure push of a deploy that has not gone out, and is absent otherwise. `failures` counts the
 * failed deploys of `tried`; `inRow` counts those of any commit since the last one that worked.
 */
const UpdateState = type({
  deployed: type(COMMIT).or(`null`),
  tried: type(COMMIT).or(`null`),
  failures: `number.integer >= 0`,
  "inRow?": `number.integer >= 0`,
  "held?": type({
    reason: type.valueOf(SkipReason),
    why: `string`,
    since: `number.integer >= 0`,
    pushed: `boolean`,
    "pushedAt?": `number.integer >= 0`,
  }).or(`null`),
  "unsent?": { title: `string`, body: `string` },
})
export type UpdateState = typeof UpdateState.infer

/** The state of a host with no state file: nothing deployed yet. */
export const NOTHING_DEPLOYED: UpdateState = {
  deployed: null,
  tried: null,
  failures: 0,
  held: null,
}

/** What GitHub says about the checks of the commit to deploy. */
export type ChecksRead =
  /** The commit's combined state; `null` when it has no checks. */
  | { state: string | null }
  /** The commit is not among the newest commits of the repository's main on GitHub. */
  | { missing: true }
  | { error: string }

const PUSH_CONTEXT = `ci/woodpecker/push/ci`

/** A green rollup alone can be a nightly check with no push build at all. */
function mainChecks(target: string, commits: MainCommit[], beforeRun = false): ChecksRead {
  const commit = commits.find(({ oid }) => oid === target)
  if (!commit) return { missing: true }
  const push = commit.contexts.filter(({ context }) => context === PUSH_CONTEXT)
  // A previous manual failure must be retestable. A push in flight can finish alongside browsers.
  // Only releaseChecks can verify a cancelled push after the run.
  if (
    beforeRun && push.length === 1 && (UNFINISHED.includes(push[0].state) ||
      (push[0].state === MAIN_GREEN &&
        commit.contexts.some(({ context }) => context === `ci/woodpecker/manual/ci`)))
  ) return { state: MAIN_GREEN }
  if (commit.state === MAIN_GREEN && (push.length !== 1 || push[0].state !== MAIN_GREEN)) {
    return { error: `no green main push` }
  }
  return { state: commit.state }
}

const Contexts = type({
  totalCount: `number.integer`,
  nodes: type({ context: `string`, state: `string`, description: `string | null` })
    .or({ name: `string`, status: `string`, conclusion: `string | null` }).array(),
})
const ExactChecks = type({
  data: {
    repository: { object: { oid: type(COMMIT), statusCheckRollup: { contexts: Contexts } } },
  },
  "errors?": `never`,
})

/** What Woodpecker reports for a push cancelled while it ran, and for one cancelled before it. */
const CANCELLED_PUSH = [`Pipeline was canceled`, `Pipeline was skipped`]

/** History omits old commits and the description distinguishing cancellation from other errors. */
async function releaseChecks(
  deps: UpdateDeps,
  target: string,
  images: boolean,
): Promise<ChecksRead> {
  const repo = issuemillRepo()
  const commits = await deps.github.mainCommits(repo)
  const checks = mainChecks(target, commits)
  const commit = commits.find(({ oid }) => oid === target)
  if (commit) {
    const pushes = commit.contexts.filter(({ context }) => context === PUSH_CONTEXT)
    if (!images || pushes.length !== 1 || pushes[0].state !== `ERROR`) return checks
  }

  const [owner, name] = repo.split(`/`)
  const query = `query { repository(owner:"${owner}",name:"${name}") {
    object(expression:"${target}") { ... on Commit { oid statusCheckRollup {
      contexts(first:100) { totalCount nodes {
        ... on StatusContext { context state description }
        ... on CheckRun { name status conclusion }
      } }
    } } }
  } }`
  const read = await output(deps, [`gh`, `api`, `graphql`, `-f`, `query=${query}`])
    .then((text) => ExactChecks(JSON.parse(text)))
    .catch(() => null)
  if (!read || read instanceof type.errors) return { error: `invalid commit checks` }
  const { oid, statusCheckRollup: { contexts } } = read.data.repository.object
  if (oid !== target || contexts.nodes.length !== contexts.totalCount) {
    return { error: `incomplete commit checks` }
  }
  let pushes = 0
  const passed = contexts.nodes.every((node) => {
    if (`name` in node) {
      return node.name !== PUSH_CONTEXT && node.status === `COMPLETED` &&
        node.conclusion === MAIN_GREEN
    }
    if (node.context !== PUSH_CONTEXT) return node.state === MAIN_GREEN
    pushes++
    return node.state === MAIN_GREEN ||
      (images && node.state === `ERROR` && CANCELLED_PUSH.includes(node.description ?? ``))
  })
  return { state: passed && pushes === 1 ? MAIN_GREEN : `FAILURE` }
}

/** Everything {@link decide} needs, gathered by one pass. */
export interface Facts {
  /** The commit to deploy from origin/main, checked to be a full commit id. */
  target: string
  /** What `git remote get-url origin` prints. */
  originUrl: string
  /** The checkout's branch, `null` when its head is detached. */
  branch: string | null
  /** Whether `git status` lists any change, untracked files included. */
  dirty: boolean
  /**
   * Whether the checkout's head is an ancestor of `origin/main`'s commit; asked only off main,
   * `true` on it.
   */
  inMain: boolean
  /** Whether the checkout's head is an ancestor of `target`. */
  fastForward: boolean
  checks: ChecksRead
  state: UpdateState
}

/** What {@link decide} tells the pass to do. */
export enum UpdateAct {
  Skip = 1,
  Deploy,
  /** Put the checkout back on main, then gather and decide again. */
  Switch,
}

export type UpdateAction =
  | { act: UpdateAct.Skip; reason: SkipReason; why: string }
  | { act: UpdateAct.Deploy; commit: string }
  | { act: UpdateAct.Switch }

const skip = (reason: SkipReason, why: string): UpdateAction => ({
  act: UpdateAct.Skip,
  reason,
  why,
})

/** Why the checks of `short` hold the deploy, or `null` when they are all finished and green. */
function checksHold(short: string, checks: ChecksRead): string | null {
  if (`error` in checks) return `the checks of ${short} could not be read: ${checks.error}`
  if (`missing` in checks) {
    return `${short} is not among the newest commits of ${issuemillRepo()} on GitHub`
  }
  const { state } = checks
  if (state === MAIN_GREEN) return null
  if (state === null) return `${short} has no checks`
  if (UNFINISHED.includes(state)) return `the checks of ${short} still run`
  if (RED.includes(state)) return `the checks of ${short} are red`
  return `the checks of ${short} report ${state}`
}

/** Whether to deploy the target commit, and why not. The first rule that applies decides. Pure. */
export function decide(facts: Facts): UpdateAction {
  const { target, state } = facts
  const short = target.slice(0, 7)
  if (state.deployed === target) return skip(SkipReason.Deployed, `${short} is deployed already`)
  if (state.tried === target && state.failures >= MAX_FAILURES) {
    return skip(
      SkipReason.FailedTwice,
      `${short} failed to deploy ${state.failures} times; waiting for a newer commit`,
    )
  }
  if (!isRepoOrigin(facts.originUrl, issuemillRepo())) {
    return skip(SkipReason.Origin, `the checkout's origin is not ${issuemillRepo()}`)
  }
  if (facts.branch !== `main`) {
    // An agent's `git checkout origin/main` leaves a clean detached head that main contains:
    // switching back loses nothing. Local changes, or commits main lacks, wait for a person.
    if (!facts.dirty && facts.inMain) return { act: UpdateAct.Switch }
    return skip(
      SkipReason.Branch,
      `the checkout is on ${facts.branch ?? `a detached head`}, not main`,
    )
  }
  if (facts.dirty) {
    return skip(SkipReason.Dirty, `the checkout has uncommitted or untracked changes`)
  }
  if (!facts.fastForward) {
    return skip(SkipReason.NoFastForward, `the checkout cannot fast-forward to ${short}`)
  }
  const why = checksHold(short, facts.checks)
  return why ? skip(SkipReason.Checks, why) : { act: UpdateAct.Deploy, commit: target }
}

/**
 * Reasons that never alert as a hold: main is not ahead, or its commit failed twice and has its own
 * failure push.
 */
const QUIET: readonly SkipReason[] = [SkipReason.Deployed, SkipReason.FailedTwice]

/**
 * The state after a pass skipped for `reason`, and whether to push. With no hold, a hold starts
 * at `now`. Any later reason that is not quiet keeps the hold's start and its last push and takes
 * the new reason and text, so a moving main, or two reasons that take turns, stay one hold. The
 * hold pushes once it has held {@link HOLD_MS}, then again {@link REPEAT_MS} after each push. A
 * hold pushed before `pushedAt` existed counts its push at `since` plus {@link HOLD_MS}. Only a
 * quiet reason, or a deploy ({@link afterDeploy}), clears the hold. Answers `state` itself when
 * nothing changed. Pure.
 */
export function afterSkip(
  state: UpdateState,
  reason: SkipReason,
  why: string,
  now: number,
): { state: UpdateState; push: boolean } {
  const held = state.held ?? null
  if (QUIET.includes(reason)) {
    return { state: held ? { ...state, held: null } : state, push: false }
  }
  if (!held) {
    return { state: { ...state, held: { reason, why, since: now, pushed: false } }, push: false }
  }
  const push = held.pushed
    ? now - (held.pushedAt ?? held.since + HOLD_MS) >= REPEAT_MS
    : now - held.since >= HOLD_MS
  if (!push && held.reason === reason && held.why === why) return { state, push }
  return { state: { ...state, held: { ...held, reason, why } }, push }
}

/**
 * Since when and why deploys are stopped: the hold of `state` once it has lasted
 * {@link HOLD_MS}, as its first push does; `null` without one. Pure.
 */
export function stoppedDeploys(
  state: UpdateState,
  now: number,
): { since: number; why: string } | null {
  const held = state.held ?? null
  if (!held || now - held.since < HOLD_MS) return null
  return { since: held.since, why: held.why }
}

/**
 * The state after a deploy of `commit`, and whether to push. A run of failed deploys, whatever the
 * commits, pushes once, at its {@link MAX_FAILURES}th failure: `main` has mostly moved on by the
 * next hourly pass, so counting one commit's failures would miss it. While that push has not gone
 * out, each later failure pushes in its place. A success clears the failures and the hold; a
 * failure keeps the hold. When `stopNow` is true (a failed Postgres upgrade), it always pushes, and
 * both counts reach {@link MAX_FAILURES}, so the next pass skips `commit` instead of retrying the
 * upgrade. Pure.
 */
export function afterDeploy(
  state: UpdateState,
  commit: string,
  ok: boolean,
  stopNow = false,
): { state: UpdateState; push: boolean } {
  if (ok) {
    return { state: { deployed: commit, tried: commit, failures: 0, held: null }, push: false }
  }
  const failures = stopNow ? MAX_FAILURES : state.tried === commit ? state.failures + 1 : 1
  const before = state.inRow ?? state.failures
  const inRow = stopNow ? Math.max(before + 1, MAX_FAILURES) : before + 1
  return {
    state: { ...state, tried: commit, failures, inRow, unsent: undefined },
    push: stopNow || inRow === MAX_FAILURES || state.unsent !== undefined,
  }
}

/** The house result of one pass. */
export type PassResult = { success: true; output: string } | { success: false; error: string }

/** Where the encrypted production env file lives when supplied outside the app checkout. */
export interface EnvRepoConfig {
  url: string
  file: string
  dir: string
}

/** What one pass needs from the machine. */
export interface UpdateDeps {
  /** The update's own clone of {@link REPO}, which no session works in ({@link updatePaths}). */
  checkout: string
  /**
   * The running installation, whose `engine:push` sends every push of a pass: the clone may be
   * missing or undecrypted exactly when a push is due ({@link updatePaths}).
   */
  installation: string
  /** The main checkout's age key, copied into the clone; `null` when there is none to copy. */
  key: string | null
  /** Optional external repo holding the encrypted prod env file; `null` keeps in-repo decrypt. */
  envRepo: EnvRepoConfig | null
  /** The file in which a deploy says why the engine stays held (deploy-hold.sh). */
  hold: string
  /** Only the operator creates or removes this file to pause automatic deploys. */
  updateHold: string
  /** Where the clone and the age keys are. */
  fs: Pick<FileSystemPort, `exists` | `readText` | `writeText` | `rename` | `remove` | `mkdirp`>
  /** Runs `argv` in `cwd`, by default the clone, and kills it after `ms`. */
  run(argv: string[], ms: number, cwd?: string): Promise<RunCommandResult>
  issues: Pick<GitHub, `openIssueByTitle` | `commentIssue` | `createIssue` | `viewIssue`>
  releaseTarget: typeof releaseTarget
  ci: ConditionHost
  github: Pick<GitHub, `mainCommits`>
  readState(): Promise<UpdateState>
  writeState(state: UpdateState): Promise<void>
  log(line: string): void
  /** The time now, in epoch milliseconds. */
  now(): number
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
  const target = commitId(
    await output(deps, [`git`, `rev-parse`, `--verify`, `--quiet`, `origin/main^{commit}`]),
  )
  const originUrl = await output(deps, [`git`, `remote`, `get-url`, `origin`])
  const branchRead = await deps.run(
    [`git`, `symbolic-ref`, `--quiet`, `--short`, `HEAD`],
    DEADLINE_MS.git,
  )
  const dirty = (await output(deps, [`git`, `status`, `--porcelain`])) !== ``
  const checks = await deps.github.mainCommits(issuemillRepo())
    .then((commits) => mainChecks(target, commits, true))
    .catch((error) => ({ error: message(error) }))
  const ancestor = await deps.run(
    [`git`, `merge-base`, `--is-ancestor`, `HEAD`, target],
    DEADLINE_MS.git,
  )
  if (!ancestor.success && ancestor.code !== 1) {
    throw new Error(`git merge-base failed: ${said(ancestor)}`)
  }
  const branch = branchRead.success ? branchRead.stdout.trim() : null
  let inMain = true
  if (branch !== `main`) {
    const read = await deps.run(
      [`git`, `merge-base`, `--is-ancestor`, `HEAD`, target],
      DEADLINE_MS.git,
    )
    if (!read.success && read.code !== 1) throw new Error(`git merge-base failed: ${said(read)}`)
    inMain = read.success
  }
  return {
    target,
    originUrl,
    branch,
    dirty,
    inMain,
    fastForward: ancestor.success,
    checks,
    state,
  }
}

/** Where {@link prepareCheckout} clones the active Issuemill repository from, over SSH. */
const cloneUrl = () => `git@github.com:${issuemillRepo()}.git`

/** Logs one step of a pass. */
const logStep = (deps: UpdateDeps, step: string, success: boolean) =>
  deps.log(JSON.stringify({ msg: `engine-update step`, step, success }))

/**
 * Logs all a failed step printed: one JSON line naming the step, then its stdout and stderr as
 * plain lines, since journald splits a long line and {@link said} keeps only the end.
 */
function logOutput(deps: UpdateDeps, step: string, result: RunCommandResult) {
  deps.log(JSON.stringify({ msg: `engine-update step output`, step }))
  deps.log(`stdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
}

const AGE_IDENTITY = /^AGE-SECRET-KEY-1[A-Z0-9]+$/
const PROD_ENV_FILE = `infra/envs/.env.prod`

/** Clones the external env repo on first use, otherwise verifies origin and fast-forwards it. */
async function syncEnvRepo(deps: UpdateDeps, envRepo: EnvRepoConfig): Promise<void> {
  if (!(await deps.fs.exists(`${envRepo.dir}/.git`))) {
    const parent = dirname(envRepo.dir)
    await deps.fs.mkdirp(parent)
    const argv = [`git`, `clone`, `--quiet`, `--`, envRepo.url, envRepo.dir]
    const result = await deps.run(argv, DEADLINE_MS.clone, parent)
    logStep(deps, `git clone env-repo`, result.success)
    if (!result.success) logOutput(deps, `git clone env-repo`, result)
    if (!result.success) throw new Error(`git clone env-repo failed: ${said(result)}`)
    return
  }
  const origin = await deps.run(
    [`git`, `remote`, `get-url`, `origin`],
    DEADLINE_MS.git,
    envRepo.dir,
  )
  if (!origin.success || origin.stdout.trim() !== envRepo.url) {
    logStep(deps, `git remote env-repo`, false)
    throw new Error(`env repo origin does not match ENGINE_ENV_REPO`)
  }
  const fetched = await deps.run(
    [`git`, `fetch`, `--quiet`, `origin`],
    DEADLINE_MS.fetch,
    envRepo.dir,
  )
  logStep(deps, `git fetch env-repo`, fetched.success)
  if (!fetched.success) logOutput(deps, `git fetch env-repo`, fetched)
  if (!fetched.success) throw new Error(`git fetch env-repo failed: ${said(fetched)}`)
  const merged = await deps.run(
    [`git`, `merge`, `--ff-only`, `--quiet`, `@{u}`],
    DEADLINE_MS.git,
    envRepo.dir,
  )
  logStep(deps, `git merge env-repo`, merged.success)
  if (!merged.success) logOutput(deps, `git merge env-repo`, merged)
  if (!merged.success) throw new Error(`git merge env-repo failed: ${said(merged)}`)
}

/**
 * Decrypts `envRepo.file` with the clone's age key into `infra/envs/.env.prod` (mode 0600)
 * without copying any `.age` file into the checkout. Never includes key or value text in errors.
 */
async function decryptExternalEnv(deps: UpdateDeps, envRepo: EnvRepoConfig): Promise<void> {
  const keyText = await deps.fs.readText(`${deps.checkout}/${AGE_KEY}`)
  const identity = keyText?.split(`\n`).map((line) => line.trim()).find((line) =>
    line !== `` && !line.startsWith(`#`) && AGE_IDENTITY.test(line)
  )
  if (!identity) throw new Error(`age key missing or invalid`)
  const raw = await deps.fs.readText(`${envRepo.dir}/${envRepo.file}`)
  if (raw === null) throw new Error(`external env file not found: ${envRepo.file}`)
  const lines: string[] = []
  for (const entry of parseEnvFile(raw, envRepo.file)) {
    if (!entry.assignment || entry.assignment.value === ``) {
      lines.push(entry.raw)
      continue
    }
    if (!isAge64Value(entry.assignment.value)) {
      throw new Error(
        `external env file ${envRepo.file} contains unencrypted value for ${entry.assignment.key}`,
      )
    }
    const plain = await decryptValue(entry.assignment.value, identity)
    if (/[\r\n]/.test(plain)) {
      throw new Error(`decrypted value for ${entry.assignment.key} contains a line break`)
    }
    lines.push(`${entry.assignment.prefix}${plain}`)
  }
  const dest = `${deps.checkout}/${PROD_ENV_FILE}`
  const temp = `${dest}.new`
  await deps.fs.mkdirp(dirname(dest))
  await deps.fs.remove(temp)
  await deps.fs.writeText(temp, lines.join(`\n`), { mode: 0o600 })
  await deps.fs.rename(temp, dest)
  logStep(deps, `decrypt external env`, true)
}

/**
 * Makes the update's own clone when it has none, then copies the main checkout's age key into it
 * when the two differ, so decryption works there and a rotated key follows, and decrypts the
 * prod env file (from `envRepo` when configured, otherwise via `env:decrypt`). A missing main
 * checkout or key leaves the clone's key as it is. The key is written to a new file, mode 0600,
 * and renamed over the old one, so it never lies open; its content is never logged. Throws,
 * naming the command, when the clone or the decrypt fails.
 */
async function prepareCheckout(deps: UpdateDeps): Promise<void> {
  const { checkout, fs } = deps
  if (!(await fs.exists(`${checkout}/.git`))) {
    // The clone runs beside its folder, which does not exist yet.
    const parent = dirname(checkout)
    await fs.mkdirp(parent)
    const argv = [`git`, `clone`, `--quiet`, cloneUrl(), checkout]
    const result = await deps.run(argv, DEADLINE_MS.clone, parent)
    logStep(deps, `git clone`, result.success)
    if (!result.success) logOutput(deps, `git clone`, result)
    if (!result.success) throw new Error(`git clone failed: ${said(result)}`)
  }
  const key = deps.key && await fs.readText(deps.key)
  const target = `${checkout}/${AGE_KEY}`
  if (!key || key === await fs.readText(target)) return
  const temp = `${target}.new`
  await fs.mkdirp(dirname(target), { mode: 0o700 })
  // A file left by a pass that was killed would keep its bits: start from none.
  await fs.remove(temp)
  await fs.writeText(temp, key, { mode: 0o600 })
  await fs.rename(temp, target)
  logStep(deps, `copy the age key`, true)
  // Proves a new key decrypts the prod env file before the pass gathers or deploys; the
  // deploy decrypts again after its fast-forward.
  if (deps.envRepo) {
    await syncEnvRepo(deps, deps.envRepo)
    await decryptExternalEnv(deps, deps.envRepo)
    return
  }
  const argv = [`deno`, `task`, `env:decrypt`]
  const result = await deps.run(argv, DEADLINE_MS.decrypt)
  logStep(deps, argv.join(` `), result.success)
  if (!result.success) logOutput(deps, argv.join(` `), result)
  if (!result.success) throw new Error(`deno task env:decrypt failed: ${said(result)}`)
}

/** What a failed {@link deploy} returned. */
interface DeployFailure {
  error: string
  upgradeFailed: boolean
}

// deploy-units.sh runs under ssh -tt. Its stderr can arrive on stdout with CRLF.
// Keep only unit diagnostics. Never copy build output into the journal or push.
const UNIT_WARNINGS: [RegExp, string][] = [
  [
    /^could not link the new issuemill-[\w@-]+\.(service|timer)\. Link it as docs\/[\w-]+\.md says\.$/,
    `could not link a new unit`,
  ],
  [
    /^systemctl --user daemon-reload failed, so systemd may still run the old unit files\. Run it by hand\.$/,
    `systemctl --user daemon-reload failed`,
  ],
  [
    /^the push about (issuemill-[\w-]+\.timer(?: issuemill-[\w-]+\.timer)*) did not go out\. Enable it with: systemctl --user enable --now \1$/,
    `the new timer notice failed`,
  ],
  [
    /^could not start the failed (issuemill-engine-(?:dispatcher|chat)\.service)\. Read why: journalctl --user -u \1 -n 50 --no-pager$/,
    `could not start the failed unit`,
  ],
  [
    /^systemctl --user try-restart( issuemill-engine-(dispatcher|chat)\.service){1,2} failed\.$/,
    `systemctl --user try-restart failed`,
  ],
  [
    /^(issuemill-engine-(?:dispatcher|chat)\.service) is [a-z-]+ after its restart\. Read why: journalctl --user -u \1 -n 50 --no-pager$/,
    `unit is not active after its restart`,
  ],
  [
    /^infra\/scripts\/deploy-units\.sh did not run, so the engine units were not reloaded\.$/,
    `deploy-units.sh did not run`,
  ],
]

/** Only deploy.ts's verified skip prints the receipt immediately before completion. */
function deployed(deps: UpdateDeps, result: RunCommandResult, commit: string) {
  const color = new RegExp(`\x1b\\[[\\d;]*m`, `g`)
  const stdout = result.stdout.replaceAll(color, ``).trimEnd().split(/\r?\n/)
  const receipt = stdout.at(-2) ?? ``
  // A normal build prints step labels. Only the changelog and lock can precede a skip.
  const live = stdout.at(-1) === `Deploy completed.` &&
      stdout.slice(0, -2).every((line) =>
        /^Wrote \d+ changes from [a-f0-9]{12} to apps\/mpa\/changelog\.json$/.test(line) ||
        /^Another deploy of this app is running, waiting for it to finish \(up to \d+ minutes\)\.$/
          .test(line)
      )
    ? /^Commit ([a-f0-9]{40}) is already live with this environment\.$/.exec(receipt)?.[1]
    : undefined
  if (live) deps.log(receipt)
  let warned = false
  for (const line of [...stdout, ...result.stderr.split(/\r?\n/)]) {
    if (
      /^Linked the new (issuemill-[\w-]+\.timer)\. Start it with: systemctl --user enable --now \1$/
        .test(line)
    ) {
      deps.log(`Linked a new timer. Check the timer notice for how to enable it.`)
    }
    if (/^Linked the new issuemill-[\w@-]+\.service\.$/.test(line)) {
      deps.log(`Linked a new service.`)
    }
    if (!line.startsWith(`Warning: `)) continue
    const warning = UNIT_WARNINGS.find(([pattern]) => pattern.test(line.slice(9)))
    if (warning) {
      deps.log(`Warning: ${warning[1]}`)
      warned = true
    }
  }
  return { live: live ?? commit, warned }
}

/**
 * Fast-forwards to `commit`, decrypts and deploys; answers why it failed or what is live.
 * When the first deploy exits with {@link POSTGRES_UPGRADE_NEEDED}, runs `db:upgrade` once from
 * the installation and deploys once more. Any other exit code (including rollback or newer-version
 * refusals) never starts an upgrade, and a second deploy refusal never loops into another one.
 */
async function deploy(
  deps: UpdateDeps,
  commit: string,
  since?: string,
): Promise<DeployFailure | ReturnType<typeof deployed>> {
  // GNU `timeout` leads a process group of its own and signals all of it at the deadline, so the
  // deploy's rsync and ssh die too: the abort alone kills only `deno task`, and Deno's group
  // kill needs the whole --allow-run. The abort comes 30 s after its KILL, only for a `timeout`
  // that hangs: `timeout` passes the abort's TERM on to its group, but the KILL that follows
  // kills only `timeout` and would leave its group running.
  const baseDeployArgv = [
    `timeout`,
    `--kill-after=10s`,
    `${DEADLINE_MS.deploy / 1000}s`,
    `deno`,
    `task`,
    `deploy`,
  ]
  const deployArgv = since ? [...baseDeployArgv, `--since`, since] : baseDeployArgv
  const deployMs = DEADLINE_MS.deploy + 40_000
  const mergeArgv = [`git`, `merge`, `--ff-only`, `--quiet`, commit]
  const merge = await deps.run(mergeArgv, DEADLINE_MS.git)
  const mergeStep = mergeArgv.slice(0, 3).join(` `)
  logStep(deps, mergeStep, merge.success)
  if (!merge.success) {
    logOutput(deps, mergeStep, merge)
    return { error: `${mergeStep}: ${said(merge)}`, upgradeFailed: false }
  }
  if (deps.envRepo) {
    try {
      await syncEnvRepo(deps, deps.envRepo)
      await decryptExternalEnv(deps, deps.envRepo)
    } catch (error) {
      return { error: `decrypt external env: ${message(error)}`, upgradeFailed: false }
    }
  } else {
    const decryptArgv = [`deno`, `task`, `env:decrypt`]
    const decrypt = await deps.run(decryptArgv, DEADLINE_MS.decrypt)
    const decryptStep = decryptArgv.slice(0, 3).join(` `)
    logStep(deps, decryptStep, decrypt.success)
    if (!decrypt.success) {
      logOutput(deps, decryptStep, decrypt)
      return { error: `${decryptStep}: ${said(decrypt)}`, upgradeFailed: false }
    }
  }
  const first = await deps.run(deployArgv, deployMs)
  const deployStep = withoutTimeout(deployArgv).slice(0, 3).join(` `)
  logStep(deps, deployStep, first.success)
  if (first.success) return deployed(deps, first, commit)
  logOutput(deps, deployStep, first)
  if (first.code !== POSTGRES_UPGRADE_NEEDED) {
    return { error: `${deployStep}: ${said(first)}`, upgradeFailed: false }
  }
  const upgradeArgv = [
    `timeout`,
    `--kill-after=60s`,
    `${DEADLINE_MS.upgrade / 1000}s`,
    `deno`,
    `task`,
    `--config=${deps.installation}/deno.jsonc`,
    `db:upgrade`,
  ]
  const upgrade = await deps.run(upgradeArgv, DEADLINE_MS.upgrade + 90_000, deps.installation)
  const upgradeStep = `deno task db:upgrade`
  logStep(deps, upgradeStep, upgrade.success)
  if (!upgrade.success) {
    logOutput(deps, upgradeStep, upgrade)
    return { error: `${upgradeStep}: ${said(upgrade)}`, upgradeFailed: true }
  }
  // Always deploy in full after a Postgres upgrade so every image matches the new database.
  const second = await deps.run(baseDeployArgv, deployMs)
  logStep(deps, deployStep, second.success)
  if (second.success) return deployed(deps, second, commit)
  logOutput(deps, deployStep, second)
  return { error: `${deployStep}: ${said(second)}`, upgradeFailed: false }
}

/** Puts the checkout back on main and logs the step; throws, naming the command, when it fails. */
async function switchToMain(deps: UpdateDeps): Promise<void> {
  const argv = [`git`, `checkout`, `--quiet`, `main`]
  const result = await deps.run(argv, DEADLINE_MS.git)
  logStep(deps, argv.join(` `), result.success)
  if (!result.success) logOutput(deps, argv.join(` `), result)
  if (!result.success) throw new Error(`git checkout failed: ${said(result)}`)
}

const UNIT_WARNING = `issuemill: deploy unit warning`

/** Where a push sends the reader to learn why. */
const READ_WHY = `Read why: journalctl --user -u ${engineUnit(`update`)}`

/**
 * Sends one push through the installation's `engine:push`, from the installation, and logs it;
 * answers whether it went out. Fail-open. The clone is no place for it: a push is due exactly when
 * the clone cannot be made or its env file cannot be decrypted, as `engine-unit-failed.sh` knows.
 */
async function push(
  deps: UpdateDeps,
  kind: `--notice` | `--urgent`,
  title: string,
  body: string,
) {
  const config = `--config=${deps.installation}/deno.jsonc`
  const result = await deps.run(
    [`deno`, `task`, config, `engine:push`, kind, `--title`, title, body],
    DEADLINE_MS.push,
    deps.installation,
  )
  deps.log(JSON.stringify({
    msg: `engine-update push`,
    title,
    success: result.success,
    ...(result.success || title === UNIT_WARNING
      ? {}
      : { error: answered(result) ?? said(result) }),
  }))
  return result.success
}

/** The `error` of the JSON line `engine:push` printed last, such as why the cap held it. */
function answered(result: RunCommandResult): string | undefined {
  const last = result.stdout.trim().split(`\n`).at(-1) ?? ``
  try {
    const { error } = JSON.parse(last)
    return typeof error === `string` ? error.slice(0, 400) : undefined
  } catch {
    return undefined
  }
}

/**
 * Sends the urgent failure push `unsent` of a deploy, in {@link recordSkip}'s order: `state` is
 * stored without the mark before the push goes out, and with it when the push did not go out, so a
 * disk that cannot be written sends none instead of one every pass.
 */
async function pushFailure(
  deps: UpdateDeps,
  state: UpdateState,
  unsent: NonNullable<UpdateState[`unsent`]>,
): Promise<void> {
  await deps.writeState({ ...state, unsent: undefined })
  if (!(await push(deps, `--urgent`, unsent.title, unsent.body))) {
    await deps.writeState({ ...state, unsent })
  }
}

/**
 * Records that the pass deployed nothing for `reason` ({@link afterSkip}) and sends the push of a
 * hold that is due. The state is stored as pushed before the push goes out, so a disk that cannot
 * be written sends no push instead of one every pass; a push that fails stores the state back
 * without the mark, so it is retried next pass. A skip for a commit that failed twice sends its
 * unsent failure push ({@link pushFailure}). Otherwise writes the state only when it changed.
 */
async function recordSkip(
  deps: UpdateDeps,
  state: UpdateState,
  reason: SkipReason,
  why: string,
  overdue = false,
): Promise<void> {
  const { state: after, push: due } = afterSkip(
    state,
    overdue ? SkipReason.Error : reason,
    why,
    deps.now(),
  )
  // Only this skip: the commit is still the one the failure push names.
  if (reason === SkipReason.FailedTwice && after.unsent) {
    return await pushFailure(deps, after, after.unsent)
  }
  if (!due || !after.held) {
    if (after !== state) await deps.writeState(after)
    return
  }
  await deps.writeState({ ...after, held: { ...after.held, pushed: true, pushedAt: deps.now() } })
  const since = new Date(after.held.since).toISOString()
  const body = `The engine update has deployed nothing of ${issuemillRepo()} since ${since}: ` +
    `${why}. ` +
    READ_WHY
  if (!(await push(deps, `--urgent`, `issuemill: update stuck`, body))) {
    await deps.writeState(after)
  }
}

/** The message of a thrown value. */
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** What a failed deploy's push adds when the engine is held, else `null`. Never throws. */
async function heldNote(deps: UpdateDeps): Promise<string | null> {
  try {
    const held = await deps.fs.readText(deps.hold)
    if (held === null) return null
    const reason = held.trim() || `no reason was written`
    return `The engine starts nothing until a deploy succeeds: ${reason}.`
  } catch (error) {
    deps.log(JSON.stringify({ msg: `engine-update hold not read`, error: message(error) }))
    return `The engine may be held: the hold file could not be read.`
  }
}

const Manual = type({
  number: `number.integer > 0`,
  event: `'manual'`,
  ref: `'refs/heads/main'`,
  commit: type(COMMIT),
})
const Suite = Manual.and({
  status: type(/^[a-z_-]{1,32}$/),
  "workflows?": type({
    name: `string`,
    state: `string`,
    "children?": type({ name: `string`, state: `string`, "id?": `number.integer > 0` }).array().or(
      `null`,
    ),
  }).array().or(`null`),
})
/**
 * The run being waited on; `scopes` are the steps it was limited to, absent for the whole suite,
 * and `tiers` the browser specs' tiers, absent for every spec.
 */
const Pending = Manual.and({
  "base?": type(COMMIT),
  "scopes?": `string[]`,
  "tiers?": `string[]`,
})
/** What a run is limited to. */
interface Scope {
  base: string
  scopes: string[]
  tiers?: string[]
}
const Gate = type({
  hour: `number.integer`,
  last: type(COMMIT).or(`null`),
  green: type(COMMIT).or(`null`),
  "greenImages?": type(COMMIT).or(`null`),
  pending: Pending.or(`null`),
  waiting: type(COMMIT).or(`null`),
  "waitingImages?": type(COMMIT).or(`null`),
})
const IMAGES = [`image-api`, `image-spa-prod`, `image-admin-prod`, `image-mpa-prod`]
const REQUIRED = {
  ci: [`check`, `secrets`, `integration`, `runtimes`],
  "ci-browser": [`browser`, `lighthouse`],
  "e2e-nightly": [`e2e-full`],
}
const TITLE = `Repair Issuemill's hourly main suite`
/** A recovered test blocks nothing, so it has its own issue, apart from the red suite's. */
const FLAKY_TITLE = `Repair flaky tests in Issuemill's hourly suite`
/** The step of each workflow that runs Playwright. */
const PLAYWRIGHT_STEPS: Record<string, string> = {
  "ci-browser": `browser`,
  "e2e-nightly": `e2e-full`,
}
/** The most test names one report lists. */
const MAX_NAMES = 40

/** Test names from a CI log as a list: bounded, and unable to mention anyone or open markup. */
const nameList = (names: readonly string[]) =>
  [...new Set(names)].slice(0, MAX_NAMES).map((name) =>
    `- ${quote(name, 180).replaceAll(`@`, `＠`).replaceAll(`<`, `&lt;`).replaceAll(`![`, `&#33;[`)}`
  ).join(`\n`)

/**
 * Record the tests a retry turned green, once per pipeline, whether the suite passed or not.
 * Returns one reason per Playwright step whose retry log is missing, unreadable, empty, or
 * incomplete so a green hourly suite cannot deploy without verified retry evidence.
 */
async function reportRecovered(
  deps: UpdateDeps,
  id: number,
  run: typeof Suite.infer,
): Promise<string[]> {
  const ci = hostCiPipelines(deps.ci)
  const found = new Set<string>()
  const problems: string[] = []
  let complete = true
  for (const flow of run.workflows ?? []) {
    for (const step of flow.children ?? []) {
      if (PLAYWRIGHT_STEPS[flow.name] !== step.name) continue
      if (!step.id) {
        deps.log(
          `no log for ${flow.name} ${step.name} of pipeline ${run.number}: recovered tests unread`,
        )
        problems.push(`${flow.name} ${step.name}: retry log missing step id`)
        continue
      }
      const log = await ci.stepLog({ id: String(id), number: String(run.number) }, step.id)
      if (!log?.length) {
        deps.log(
          `no log for ${flow.name} ${step.name} of pipeline ${run.number}: recovered tests unread`,
        )
        problems.push(`${flow.name} ${step.name}: retry log unreadable`)
        continue
      }
      const read = recoveredTests(log)
      for (const test of read.tests) found.add(test)
      if (!read.complete) {
        complete = false
        problems.push(`${flow.name} ${step.name}: retry result incomplete`)
      }
    }
  }
  if (!found.size && complete) return problems
  const marker = `<!-- recovered-tests ${run.number} -->`
  const left = found.size - MAX_NAMES
  const notes = [
    left > 0 ? `${left} more names left out.` : ``,
    complete ? `` : `Some names could not be read. Check pipeline ${run.number}.`,
  ].filter(Boolean)
  const body = `<!-- agent -->
${marker}
## In short

Hourly pipeline ${run.number} on ${run.commit} had tests that failed, then passed on a retry.

## Why it matters

A retry hides an unreliable test behind a green result.

## What I suggest

Find why each test below failed the first time and repair it.

## Done when

- [ ] Each listed test passes on its first try in the hourly suite.

<details><summary>Evidence</summary>

${[nameList([...found]), ...notes].filter(Boolean).join(`\n\n`)}

</details>`
  await postReport(deps.issues, FLAKY_TITLE, `p1-tooling`, `flaky`, marker, body)
  return problems
}

/** A poll after a lost save can repeat a report. Only the owner's posts count. */
async function postReport(
  issues: UpdateDeps[`issues`],
  title: string,
  priority: string,
  source: `flaky` | `checks`,
  marker: string,
  body: string,
) {
  const repo = issuemillRepo()
  const owner = repo.split(`/`)[0]
  const ref = await issues.openIssueByTitle(repo, title, owner)
  if (!ref) {
    const created = body.replace(/^<!-- agent -->/, issueHeader(source))
    await issues.createIssue(repo, title, created, [`bug`, priority, originLabel(source)])
    return
  }
  const issue = await issues.viewIssue(ref)
  const ours = issue.comments.filter(({ author }) => author?.login === owner)
  if ([issue, ...ours].some((post) => post.body.includes(marker))) return
  await issues.commentIssue(ref, body)
}

/** Publish only bounded test names and the exact comparison, never logs or commit messages. */
async function reportSuite(
  deps: UpdateDeps,
  id: number,
  run: typeof Suite.infer,
  green: string | null,
  reasons: readonly string[] = [],
) {
  const failed: string[] = [...reasons]
  const ci = hostCiPipelines(deps.ci)
  for (const flow of run.workflows ?? []) {
    for (const step of flow.children ?? []) {
      if (![`failure`, `error`].includes(step.state)) continue
      const log = step.id &&
        await ci.stepLog({ id: String(id), number: String(run.number) }, step.id)
      const tests = log ? classifyLog(log).tests : []
      failed.push(...(tests.length ? tests : [step.name]))
    }
  }
  const from = green ?? (await deps.readState()).deployed
  const changes = from ? `compare/${from}...${run.commit}` : `commits/${run.commit}`
  const names = nameList(failed)
  const marker = `<!-- hourly-suite ${run.number} -->`
  const body = `<!-- agent -->
${marker}
## In short

Hourly pipeline ${run.number} failed on ${run.commit}. Merges continue.

## Why it matters

This commit cannot go live.

## What I suggest

Check the [commits since the last green run](https://github.com/${issuemillRepo()}/${changes}) and repair the failure.

## Done when

- [ ] The next hourly suite passes on main with the fix.

<details><summary>Evidence</summary>

${names || `No test names available. Check pipeline ${run.number}.`}

</details>`
  await postReport(deps.issues, TITLE, `p1-critical`, `checks`, marker, body)
}

/** Identify the suite request whether it stalled before or after the headers arrived. */
async function suiteRequest(step: string, ...args: Parameters<typeof woodpecker>) {
  try {
    return await woodpecker(...args)
  } catch (error) {
    if (
      error instanceof BodyReadTimeoutError ||
      (error instanceof Error && error.name === `TimeoutError`)
    ) {
      throw new Error(`Woodpecker ${step} timed out`, { cause: error })
    }
    throw error
  }
}

/** Git in the update's clone, for {@link neededSteps}. */
const gitIn = (deps: UpdateDeps): Git => async (args) => {
  const result = await deps.run([`git`, ...args], DEADLINE_MS.git)
  if (!result.success) throw new Error(`git ${args[0]} failed: ${said(result)}`)
  return result.stdout
}

/**
 * The CI steps and tiers that the changes from `base` to `commit` need, or `null` when only the
 * whole suite is safe: git cannot tell, or the table of steps or tiers changed since the deployed
 * commit, whose copy this pass runs and CI's `check` would not agree with.
 */
async function neededFor(
  deps: UpdateDeps,
  base: string | undefined,
  commit: string,
): Promise<{ steps: Set<string>; tiers: Set<string> } | null> {
  const { deployed } = await deps.readState()
  if (!deployed) return null
  const tables = [`infra/scripts/affected.ts`, `infra/scripts/e2e-local-plan.ts`]
  const argv = [`git`, `diff`, `--quiet`, deployed, commit, `--`, ...tables]
  if (!(await deps.run(argv, DEADLINE_MS.git)).success) return null
  const { reason, ...needed } = await neededSteps(base, gitIn(deps), commit)
  return reason ? null : needed
}

/** What an hourly run of `commit` may be limited to, or `undefined` for the whole suite. */
async function scopeFor(
  deps: UpdateDeps,
  gate: typeof Gate.infer,
  commit: string,
): Promise<Scope | undefined> {
  const base = gate.green
  if (!base) return
  const needed = await neededFor(deps, base, commit)
  if (!needed) return
  const { steps } = needed
  // Skipping an image step is safe only when the base's images are proven.
  if (gate.greenImages !== base) { for (const image of IMAGES) steps.add(image) }
  const all = Object.keys(CI_STEPS)
  const scopes = all.filter((step) => steps.has(step))
  // Only `e2e-full` runs tiers.
  const fewer = steps.has(`e2e-full`) && needed.tiers.size < Object.keys(TIERS).length
  if (fewer) return { base, scopes, tiers: [...needed.tiers] }
  return scopes.length < all.length ? { base, scopes } : undefined
}

/** Whether the run has every step and tier its commit needs: main can move before a start. */
async function covers(deps: UpdateDeps, run: typeof Pending.infer & { scopes: string[] }) {
  const argv = [`git`, `cat-file`, `-e`, `${run.commit}^{commit}`]
  if (!(await deps.run(argv, DEADLINE_MS.git)).success) {
    await deps.run([`git`, `fetch`, `--quiet`, `origin`, `main`], DEADLINE_MS.fetch)
  }
  const needed = await neededFor(deps, run.base, run.commit)
  return needed !== null && [...needed.steps].every((step) => run.scopes.includes(step)) &&
    [...needed.tiers].every((tier) => run.tiers?.includes(tier) ?? true)
}

/** Resume a queued run after a timeout. Only a complete, matching pipeline can advance green. */
async function finishSuite(
  deps: UpdateDeps,
  gate: typeof Gate.infer,
  id: number,
  token: string,
  deadline: number,
) {
  const run = gate.pending!
  const label = `browser and integration pipeline ${run.number} for ${run.commit.slice(0, 7)}`
  deps.log(`waiting for ${label}`)
  while (deps.now() < deadline) {
    let raw: unknown
    try {
      raw = await suiteRequest(`poll`, deps.ci, token, `repos/${id}/pipelines/${run.number}`)
    } catch (error) {
      deps.log(`Woodpecker poll failed, retrying: ${message(error)}`)
      if (deps.now() >= deadline) break
      await new Promise((resolve) => setTimeout(resolve, 30_000))
      continue
    }
    const read = Suite(raw)
    if (read instanceof type.errors || read.number !== run.number || read.commit !== run.commit) {
      throw new Error(`${label} missing or stale`)
    }
    if (deps.now() >= deadline) break
    if (RUNNING.includes(read.status)) {
      await new Promise((resolve) => setTimeout(resolve, 30_000))
      continue
    }
    const { scopes } = run
    // A limited run must pass each step it named, images included; any other run all of REQUIRED.
    const required = scopes
      ? {
        ...REQUIRED,
        ci: [...REQUIRED.ci, ...IMAGES],
        "ci-browser": [`ready`, ...REQUIRED[`ci-browser`]],
      }
      : REQUIRED
    const suitePassed = read.status === `success` &&
      Object.entries(required).every(([flow, every]) => {
        const steps = scopes ? every.filter((step) => scopes.includes(step)) : every
        if (!steps.length) return true
        const matches = read.workflows?.filter(({ name }) => name === flow)
        return matches?.length === (flow === `e2e-nightly` ? 2 : 1) &&
          matches.every((found) =>
            found.state === `success` &&
            steps.every((name) =>
              found.children?.find((step) => step.name === name)?.state === `success`
            )
          )
      })
    const problems = await reportRecovered(deps, id, read)
    const passed = suitePassed && problems.length === 0
    gate.waiting = passed ? run.commit : null
    const children = read.workflows?.find(({ name }) => name === `ci`)?.children
    // An image step a limited run left out was proven at its base ({@link scopeFor}).
    gate.waitingImages = passed && (scopes !== undefined || IMAGES.every((name) => {
        const matches = children?.filter((step) => step.name === name)
        return matches?.length === 1 && matches[0].state === `success`
      }))
      ? run.commit
      : null
    if (!passed) {
      await reportSuite(deps, id, read, gate.green, suitePassed ? problems : [])
      deps.log(`${label} failed or incomplete`)
    }
    // Retesting the same SHA replaces its previous evidence, even while the push is pending.
    if (gate.green === run.commit) {
      gate.green = null
      gate.greenImages = null
    }
    gate.last = run.commit
    gate.pending = null
    return
  }
  throw new Error(`${label} timed out`)
}

/**
 * The timer and hotfix command hold the same lock. Remember both the last run and
 * last success so a red tip neither runs repeatedly nor erases a release candidate. A timer's run
 * is limited to the steps and tiers the changes need ({@link scopeFor}); a hotfix's never is. A
 * limited run whose commit needs more is cancelled for one whole run.
 */
export async function releaseTarget(
  deps: UpdateDeps,
  commit: string,
  hotfix: boolean,
): Promise<{ target: string; images: boolean } | null> {
  const { ci, fs } = deps
  const file = `${dirname(deps.updateHold)}/hourly-suite.json`
  const raw = await fs.readText(file)
  const gate = Gate(
    raw === null
      ? { hour: -1, last: null, green: null, pending: null, waiting: null }
      : JSON.parse(raw),
  )
  if (gate instanceof type.errors) throw new Error(`invalid hourly suite state`)
  const save = async () => {
    await fs.mkdirp(dirname(file))
    await fs.writeText(`${file}.tmp`, JSON.stringify(gate))
    await fs.rename(`${file}.tmp`, file)
  }
  // A newer merge can cancel a push while its manual suite is still running.
  // A passing suite alone must not displace the last verified candidate.
  const confirm = async () => {
    if (!gate.waiting) return
    const checks = await releaseChecks(deps, gate.waiting, gate.waitingImages === gate.waiting)
    if (checksHold(gate.waiting.slice(0, 7), checks)) return
    gate.green = gate.waiting
    gate.greenImages = gate.waitingImages ?? null
    gate.waiting = null
    gate.waitingImages = null
    await save()
  }
  await confirm()
  const start = deps.now()
  const hour = Math.floor(start / 3_600_000)
  const fresh = hotfix && gate.pending?.commit !== commit
  const due = () => fresh || (gate.last !== commit && hour > gate.hour)
  if (gate.pending || due()) {
    try {
      const token = await tokenOf(ci)
      if (!token) throw new Error(`browser checks need Woodpecker`)
      const repo = PipelineRepo(
        await suiteRequest(`lookup`, ci, token, `repos/lookup/${issuemillRepo()}`),
      )
      if (repo instanceof type.errors) throw new Error(`browser repository lookup failed`)
      const launch = async (scope?: Scope) => {
        const body = JSON.stringify({
          branch: `main`,
          ...(scope && {
            variables: {
              AFFECTED_BASE: scope.base,
              AFFECTED_SCOPES: scope.scopes.join(`,`),
              ...(scope.tiers && { AFFECTED_TIERS: scope.tiers.join(`,`) }),
            },
          }),
        })
        const run = Manual(
          await suiteRequest(
            `launch`,
            ci,
            token,
            `repos/${repo.id}/pipelines`,
            `POST`,
            body,
            LAUNCH_MS,
          ),
        )
        if (run instanceof type.errors || (hotfix && run.commit !== commit)) {
          throw new Error(`browser run missing or main moved before launch`)
        }
        const { number, event, ref } = run
        gate.pending = { number, event, ref, commit: run.commit, ...scope }
        await save()
      }
      const ensureCovered = async () => {
        const old = gate.pending!
        // A hotfix trusts only the whole suite, never the timer's limited run of its commit.
        const whole = hotfix && old.commit === commit
        if (old.scopes && (whole || !(await covers(deps, { ...old, scopes: old.scopes })))) {
          deps.log(
            `pipeline ${old.number} is limited to too few steps or tiers: starting the whole suite`,
          )
          await launch()
          // Best effort: left alone, its `check` fails and nothing waits on it.
          const path = `repos/${repo.id}/pipelines/${old.number}/cancel`
          const cancelled = await woodpecker(ci, token, path, `POST`).catch(() => null)
          if (!cancelled) deps.log(`could not confirm that pipeline ${old.number} was cancelled`)
        }
      }
      const finish = async () => {
        await finishSuite(deps, gate, repo.id, token, start + (hotfix ? 180 : 45) * 60_000)
        await save()
        await confirm()
      }
      if (gate.pending) {
        await ensureCovered()
        await finish()
      }
      if (due()) {
        gate.hour = hour
        await save()
        await launch(hotfix ? undefined : await scopeFor(deps, gate, commit))
        await ensureCovered()
        const state = !hotfix && gate.green && gate.green !== commit &&
            gate.green !== gate.pending?.commit
          ? await deps.readState()
          : null
        const ready = state !== null && state.deployed !== gate.green &&
          !(state.tried === gate.green && state.failures >= MAX_FAILURES)
        if (ready) {
          deps.log(`deploying ${gate.green!.slice(0, 7)} while suite ${gate.pending!.number} runs`)
        } else {
          await finish()
        }
      }
    } catch (error) {
      // Keep the pending run for the next tick. Never use an older pass of a SHA under retest.
      if (hotfix || !gate.green || gate.green === commit || gate.green === gate.pending?.commit) {
        throw error
      }
      deps.log(`suite unavailable, releasing the last verified commit: ${message(error)}`)
    }
  }
  if (hotfix && (gate.green !== commit || gate.last !== commit)) {
    throw new Error(`hotfix suite failed`)
  }
  return gate.green ? { target: gate.green, images: gate.greenImages === gate.green } : null
}

/** Measure the fetched tip, even when the hourly gate selected an older green commit. */
async function skipped(
  deps: UpdateDeps,
  { state, target }: Facts,
  reason?: SkipReason,
  why = `hourly checks only`,
): Promise<PassResult> {
  let report = reason === undefined ? why : `deployed nothing: ${why}`
  if (state.deployed && state.deployed !== target) {
    const history = await output(deps, [
      `git`,
      `log`,
      `--first-parent`,
      `--reverse`,
      `--format=%ct`,
      `${state.deployed}..${target}`,
    ]).catch(() => ``)
    const oldest = history.split(`\n`, 1)[0]
    if (/^\d+$/.test(oldest)) {
      const wait = Math.max(0, Math.floor(deps.now() / 1000) - Number(oldest))
      report += `. Oldest pending commit on main has waited ${Math.floor(wait / 3600)}h ${
        Math.floor(wait / 60) % 60
      }m ${wait % 60}s`
      if (wait > 6 * 3600) {
        await recordSkip(deps, state, reason ?? SkipReason.Error, report, true)
        return { success: false, error: report }
      }
    } else {
      report += `. Main wait unavailable`
    }
  }
  if (reason !== undefined) await recordSkip(deps, state, reason, why)
  return { success: true, output: report }
}

/** One pass: gather, decide, act, record. Never throws. */
export async function updatePass(deps: UpdateDeps, hotfix = false): Promise<PassResult> {
  const repo = issuemillRepo()
  try {
    if (await keepPushPipelines(deps.ci, repo)) {
      await push(
        deps,
        `--notice`,
        `issuemill: Woodpecker updated`,
        `Removed push from Cancel previous pipelines for ${repo} so merges can deploy.`,
      )
    }
  } catch (error) {
    deps.log(
      `Could not check or repair Woodpecker push cancellation for ${repo}: ${message(error)}`,
    )
  }
  try {
    if (await deps.fs.readText(deps.updateHold) !== null) {
      return { success: true, output: `deployed nothing: manual update hold` }
    }
  } catch {
    return { success: false, error: `could not read the manual update hold` }
  }
  let state: UpdateState | null = null
  try {
    state = await deps.readState()
    await prepareCheckout(deps)
    let facts = await gather(deps, state)
    let action = decide(facts)
    let images = false
    if (action.act === UpdateAct.Switch) {
      await switchToMain(deps)
      facts = await gather(deps, state)
      action = decide(facts)
      if (action.act === UpdateAct.Switch) {
        throw new Error(`git checkout left the checkout off main`)
      }
    }
    if (
      action.act === UpdateAct.Deploy || (action.act === UpdateAct.Skip &&
        [SkipReason.Deployed, SkipReason.Checks].includes(action.reason))
    ) {
      const release = await deps.releaseTarget(deps, facts.target, hotfix)
      if (!release) return await skipped(deps, facts)
      const { target } = release
      images = release.images
      if (target !== facts.target) {
        await output(deps, [`git`, `merge-base`, `--is-ancestor`, target, facts.target])
        await output(deps, [`git`, `merge-base`, `--is-ancestor`, `HEAD`, target])
      }
      // The suite may have verified a cancellation since gather. Always recheck before deploy.
      action = decide({ ...facts, target, checks: { state: MAIN_GREEN } })
    }
    if (action.act === UpdateAct.Skip) {
      return await skipped(deps, facts, action.reason, action.why)
    }
    if (action.act !== UpdateAct.Deploy) throw new Error(`checkout moved`)
    const short = action.commit.slice(0, 7)
    // A deploy receipt can put the live revision ahead of the update clone.
    if (state.deployed) {
      await output(deps, [`git`, `merge-base`, `--is-ancestor`, state.deployed, action.commit])
    }
    if (await deps.fs.readText(deps.updateHold) !== null) {
      return { success: true, output: `deployed nothing: manual update hold` }
    }
    const why = checksHold(short, await releaseChecks(deps, action.commit, images))
    if (why) {
      return await skipped(deps, facts, SkipReason.Checks, why)
    }
    const result = await deploy(deps, action.commit, state.deployed ?? undefined)
    if (`live` in result) {
      const next = afterDeploy(state, action.commit, true)
      await deps.writeState({ ...next.state, deployed: result.live })
      if (result.warned) {
        await push(deps, `--notice`, UNIT_WARNING, READ_WHY)
          .catch(() => deps.log(`Could not send the deploy unit warning.`))
      }
      return { success: true, output: `deployed ${result.live.slice(0, 7)}` }
    }
    const next = afterDeploy(state, action.commit, false, result.upgradeFailed)
    // Before the state is stored: an unsent push keeps the note for its retry.
    const held = await heldNote(deps)
    const readWhy = held ? `${held} ${READ_WHY}` : READ_WHY
    if (!next.push) await deps.writeState(next.state)
    else {
      const unsent = result.upgradeFailed
        ? {
          title: `issuemill: Postgres upgrade failed`,
          body: `The engine update's Postgres upgrade failed for ${short} of ${repo} ` +
            `and skips it until main moves. ${readWhy}`,
        }
        : {
          title: `issuemill: deploy failed`,
          body: next.state.failures === MAX_FAILURES
            ? `The engine update could not deploy ${short} of ${repo} ` +
              `${MAX_FAILURES} times and skips it until main moves. ${readWhy}`
            : `The engine update's last ${next.state.inRow} deploys of ${repo} failed, ` +
              `the newest of ${short}. It tries again at the next hourly release. ${readWhy}`,
        }
      // Before any write: when one throws, the catch below records this state, not the old one.
      state = { ...next.state, unsent }
      await pushFailure(deps, state, unsent)
    }
    return {
      success: false,
      error:
        `deploy of ${short} failed (${next.state.failures} of ${MAX_FAILURES}): ${result.error}` +
        (held ? `. ${held}` : ``),
    }
  } catch (error) {
    const failure = message(error)
    // A failure to record it must not hide the failure itself.
    if (state) {
      await recordSkip(deps, state, SkipReason.Error, failure).catch((cause) =>
        deps.log(JSON.stringify({ msg: `engine-update record failed`, error: message(cause) }))
      )
    }
    return { success: false, error: failure }
  }
}

/** The running installation: the folder of the `deno.jsonc` two levels above this script. */
const INSTALLATION = dirname(fromFileUrl(new URL(`../../deno.jsonc`, import.meta.url)))

/** The files and folders one pass works with ({@link updatePaths}). */
export interface UpdatePaths {
  checkout: string
  installation: string
  key: string | null
  envRepo: EnvRepoConfig | null
  state: string
  hold: string
  updateHold: string
}

/**
 * Where the update's own clone, optional external env repo (`env-repo`, from `ENGINE_ENV_REPO` and
 * `ENGINE_ENV_FILE_IN_REPO`), the state file and both holds (all under `HOME`) are, unless the
 * environment names the checkout or state file. The clone is never the main checkout (`ringmaster`
 * in `ENGINE_CODE_ROOT`), which sessions work in: a stray file or branch there stopped every deploy
 * (#866). The main checkout is only where the age key comes from, `null` without
 * `ENGINE_CODE_ROOT`. Pushes run from the installation, this script's own checkout, never from the
 * clone ({@link UpdateDeps.installation}). The deploy writes the marker and the hold at their
 * `HOME` defaults, where the dispatcher reads them. The task may read and write only `HOME`'s
 * {@link SHARE_DIR} and {@link STATE_DIR} ({@link PERMISSIONS}), so a hand run that points one of
 * the two variables elsewhere fails on permission; a state file it may not read counts as nothing
 * deployed, so it may redeploy main before it fails to record that.
 */
export function updatePaths(env: EnvReader): UpdatePaths {
  const home = env.get(`HOME`)
  const root = env.get(`ENGINE_CODE_ROOT`)
  const checkout = env.get(`ENGINE_UPDATE_CHECKOUT`) ||
    (home && `${home}/${SHARE_DIR}/checkout`)
  const state = env.get(`ENGINE_UPDATE_STATE`) ||
    (home && `${home}/${STATE_DIR}/engine-update.json`)
  if (!home || !checkout || !state) throw new Error(`Missing environment variable: HOME`)
  const envRepoUrl = env.get(`ENGINE_ENV_REPO`)?.trim() ?? ``
  const envRepoFile = env.get(`ENGINE_ENV_FILE_IN_REPO`)?.trim() ?? ``
  let envRepo: EnvRepoConfig | null = null
  if (envRepoUrl === `` && envRepoFile !== ``) {
    throw new Error(`ENGINE_ENV_FILE_IN_REPO requires ENGINE_ENV_REPO`)
  }
  if (envRepoUrl !== ``) {
    if (envRepoUrl.startsWith(`-`)) {
      throw new Error(`ENGINE_ENV_REPO must not start with "-"`)
    }
    if (envRepoFile === ``) {
      throw new Error(`ENGINE_ENV_FILE_IN_REPO is required when ENGINE_ENV_REPO is set`)
    }
    if (
      envRepoFile.startsWith(`/`) || envRepoFile.startsWith(`\\`) ||
      envRepoFile.endsWith(`/`) || envRepoFile.includes(`\\`) ||
      envRepoFile.includes(`\0`) ||
      envRepoFile.split(`/`).some((part) => part === `` || part === `.` || part === `..`)
    ) {
      throw new Error(`ENGINE_ENV_FILE_IN_REPO must be a relative file path inside the repo`)
    }
    envRepo = { url: envRepoUrl, file: envRepoFile, dir: `${home}/${SHARE_DIR}/env-repo` }
  }
  return {
    checkout,
    installation: INSTALLATION,
    key: root ? `${root}/${CHECKOUT_DIR}/${AGE_KEY}` : null,
    envRepo,
    state,
    hold: deployHoldPath(home),
    updateHold: `${home}/${STATE_DIR}/update-held`,
  }
}

/** The variables each program or `deno task` gets besides `PATH` and `HOME`. */
const CHILD_ENV: Record<string, string[]> = {
  git: [`SSH_AUTH_SOCK`],
  gh: [`GH_TOKEN`, `DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`],
  deploy: [`SSH_AUTH_SOCK`],
  "db:upgrade": [`XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`],
  // `--env-file` never overrides a variable already set, so the installation's own `DB_HOST`
  // (the Compose network's) would lose to these two from `engine-db-env.sh`.
  "engine:push": [`DB_HOST`, `DB_PORT`],
}

/** The command `argv` runs: past a leading `timeout`, its options and its duration. */
const withoutTimeout = (argv: readonly string[]): readonly string[] =>
  argv[0] === `timeout`
    ? argv.slice(argv.findIndex((word, i) => i > 0 && !word.startsWith(`-`)) + 1)
    : argv

/**
 * The environment a child of the pass gets, which starts empty: the process holds the whole
 * installation `.env`, and a leak in any child (a log line, a crash dump) would carry every secret.
 * Only the variables the child needs pass, and one unset in `env` is left out.
 */
export function childEnv(argv: readonly string[], env: EnvReader): Record<string, string> {
  const command = withoutTimeout(argv)
  const task = command[0] === `deno` && command[1] === `task`
    ? command.slice(2).find((word) => !word.startsWith(`-`))
    : undefined
  const names = [`PATH`, `HOME`, ...CHILD_ENV[task ?? command[0]] ?? []]
  return Object.fromEntries(names.flatMap((name) => {
    const value = env.get(name)
    return value === undefined ? [] : [[name, value]]
  }))
}

/**
 * What a pass needs from this host: `exec` runs each command with {@link childEnv} only, `fs`
 * reads and writes files.
 */
export function updateDeps(
  paths: UpdatePaths,
  exec: typeof runCommand = runCommand,
  fs: FileSystemPort = runtimeFileSystem,
  env: EnvReader = processEnv,
): UpdateDeps {
  const start = (argv: readonly string[], options: RunCommandOptions) =>
    exec(argv, { ...options, clearEnv: true, env: childEnv(argv, env) })
  const github = ghCli((argv, { signal }) => start(argv, { cwd: paths.checkout, signal }))
  return {
    checkout: paths.checkout,
    installation: paths.installation,
    key: paths.key,
    envRepo: paths.envRepo,
    hold: paths.hold,
    updateHold: paths.updateHold,
    fs,
    run: (argv, ms, cwd = paths.checkout) => start(argv, { cwd, signal: AbortSignal.timeout(ms) }),
    releaseTarget,
    ci: {
      accountsFile: accountsFile(env),
      readText: (path) => fs.readText(path),
      fetch: (input, init) => fetch(input, init),
    },
    github,
    issues: github,
    readState: () => readUpdateState(fs, paths.state),
    writeState: async (state) => {
      await atomicWriteJson(fs, paths.state, state, { pid: processId() ?? 0, sequence: 0 })
    },
    log: (line) => console.log(line),
    now: Date.now,
  }
}

/** The state file's fields besides `held` and `unsent`, so a malformed one loses only those. */
const Unheld = UpdateState.omit(`held`, `unsent`)

/**
 * The state file at `path`; a missing or unreadable one means nothing deployed yet. A file whose
 * only bad fields are `held` and `unsent` reads with `held: null` and no unsent push, so it never
 * redeploys the running commit.
 */
export async function readUpdateState(fs: FileSystemPort, path: string): Promise<UpdateState> {
  const read = await readJsonFile(fs, path).catch(() => null)
  if (read?.kind !== `ok`) return NOTHING_DEPLOYED
  const full = UpdateState(read.value)
  if (!(full instanceof type.errors)) return full
  const unheld = Unheld(read.value)
  // arktype keeps the omitted keys, so both are overwritten.
  return unheld instanceof type.errors
    ? NOTHING_DEPLOYED
    : { ...unheld, held: null, unsent: undefined }
}

/**
 * The exit code of a pass that ran and failed: it printed its JSON line and handles its own push.
 * Every load failure of deno (a syntax or import error, a bad flag) exits 1, so the update unit
 * counts this one a success (SuccessExitStatus=) and starts its OnFailure= handler only on those.
 */
export const REPORTED_FAILURE = 3

/** The exit code of a pass with this result. */
export function exitCode(result: PassResult): number {
  return result.success ? 0 : REPORTED_FAILURE
}

/** Runs one pass on this host and answers the exit code. */
export async function main(env: EnvReader = processEnv): Promise<number> {
  let result: PassResult
  try {
    const args = processArgs()
    if (args.length && (args.length !== 1 || args[0] !== `--release-now`)) {
      throw new Error(`expected --release-now or no arguments`)
    }
    result = await updatePass(
      updateDeps(updatePaths(env), undefined, undefined, env),
      args.length === 1,
    )
  } catch (error) {
    result = { success: false, error: error instanceof Error ? error.message : String(error) }
  }
  console.log(JSON.stringify(result))
  return exitCode(result)
}

if (import.meta.main) exitProcess(await main())
