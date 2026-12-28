/**
 * `deno task engine:update`: one pass of the engine update (docs/homelab-engine-jobs.md, "The
 * engine update"). It brings `origin/main` of this repository to the live instance from a clone of
 * its own, which it makes on its first run and gives the main checkout's age key each pass
 * ({@link prepareCheckout}): when main is ahead of the commit the state file records as deployed,
 * its checks are green and the clone is clean, it fast-forwards the clone, decrypts the env files
 * and runs `deno task deploy`, which reloads the units itself. While main's newest checks are not
 * green, it deploys the newest green commit between it and the deployed one instead, even past red
 * ones ({@link pickTarget}). A clean checkout left off main, whose head main contains, goes back to
 * main first, but only when that commit is not deployed and has not failed twice. Every decision is
 * {@link decide}'s, from facts the pass gathers; the rest only runs commands, each with a
 * deadline. A pass that deploys nothing, or fails, records why in the state file; when one reason
 * holds for an hour while main is ahead, or a failing pass, which cannot tell, fails for an hour,
 * the pass pushes, then again once a day while it holds ({@link afterSkip}), and the daily report
 * opens with it ({@link stoppedDeploys}). A deploy failure push that cannot go out is stored as
 * unsent and sent again by each pass that skips the commit for having failed twice. Prints one JSON
 * line and exits with {@link REPORTED_FAILURE} when a command failed; a script that cannot load
 * exits 1, and its unit's OnFailure= handler pushes for it.
 *
 * @module
 */
import { dirname, fromFileUrl } from "@std/path"
import { type } from "arktype"
import { atomicWriteJson, readJsonFile } from "@spy4x/platform/server/atomic-json"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { type EnvReader, exitProcess, processEnv, processId } from "@spy4x/platform/server/process"
import {
  runCommand,
  type RunCommandOptions,
  type RunCommandResult,
} from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  canceled,
  type ConditionHost,
  deployHoldPath,
  ghCli,
  type GitHub,
  keepPushPipelines,
  MAIN_GREEN,
  type MainCommit,
  RED,
  UNFINISHED,
} from "../../libs/server/engine-queue/+lib.ts"
import {
  AGE_KEY,
  CHECKOUT_DIR,
  engineUnit,
  isRepoOrigin,
  REPO,
  SHARE_DIR,
  STATE_DIR,
} from "../../libs/domain/engine/machine-names.ts"
import { accountsFile } from "./engine-run.ts"
import { POSTGRES_UPGRADE_NEEDED } from "./postgres-data.ts"

/**
 * Fixed permissions for `engine:update`. The task also grants network access to the configured
 * Woodpecker host. The pass reads the accounts file for its Woodpecker token. It reads and
 * writes only its clone and state and reads the hold at their `HOME` defaults ({@link updatePaths}),
 * and reads the main checkout's age key, whose path `engine-read-paths.ts` appends from
 * `ENGINE_CODE_ROOT`. `timeout` bounds the deploy ({@link deploy}).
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

/**
 * Which commit of main the pass judges, and its checks. `origin/main`'s commit, unless its checks
 * are not green: then the newest green commit after `deployed`, even past red ones, since main's
 * history on GitHub is linear (squash merges) and a green commit proves every older one's code.
 * With no green one, the oldest red one, so the pass holds and says why; else `origin/main`'s. A
 * commit listed older than `deployed` is never chosen. When `origin` or `deployed` is not among
 * `commits`, it is `origin`. Pure.
 */
export function pickTarget(
  origin: string,
  deployed: string | null,
  read: MainCommit[] | { error: string },
): { target: string; checks: ChecksRead } {
  if (!Array.isArray(read)) return { target: origin, checks: read }
  const head = read.findIndex(({ oid }) => oid === origin)
  if (head === -1) return { target: origin, checks: { missing: true } }
  const fallback = { target: origin, checks: { state: read[head].state } }
  const base = read.findIndex(({ oid }) => oid === deployed)
  if (read[head].state === MAIN_GREEN || base <= head) return fallback
  // Newest first, from origin/main's commit down to the one right after the deployed one.
  const newer = read.slice(head, base)
  const pick = newer.find(({ state }) => state === MAIN_GREEN) ??
    // A pipeline a newer push canceled says nothing about its commit, as for merge on green.
    newer.findLast((commit) =>
      commit.state !== null && RED.includes(commit.state) && !canceled(commit)
    )
  return pick ? { target: pick.oid, checks: { state: pick.state } } : fallback
}

/** Everything {@link decide} needs, gathered by one pass. */
export interface Facts {
  /** The commit to deploy ({@link pickTarget}), checked to be a full commit id. */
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
  if (`missing` in checks) return `${short} is not among the newest commits of ${REPO} on GitHub`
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
  if (!isRepoOrigin(facts.originUrl)) {
    return skip(SkipReason.Origin, `the checkout's origin is not ${REPO}`)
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
  /** The file in which a deploy says why the engine stays held (deploy-hold.sh). */
  hold: string
  /** Only the operator creates or removes this file to pause automatic deploys. */
  updateHold: string
  /** Where the clone and the age keys are. */
  fs: Pick<FileSystemPort, `exists` | `readText` | `writeText` | `rename` | `remove` | `mkdirp`>
  /** Runs `argv` in `cwd`, by default the clone, and kills it after `ms`. */
  run(argv: string[], ms: number, cwd?: string): Promise<RunCommandResult>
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
  const origin = commitId(
    await output(deps, [`git`, `rev-parse`, `--verify`, `--quiet`, `origin/main^{commit}`]),
  )
  const originUrl = await output(deps, [`git`, `remote`, `get-url`, `origin`])
  const branchRead = await deps.run(
    [`git`, `symbolic-ref`, `--quiet`, `--short`, `HEAD`],
    DEADLINE_MS.git,
  )
  const dirty = (await output(deps, [`git`, `status`, `--porcelain`])) !== ``
  const commits = await deps.github.mainCommits(REPO).catch((error) => ({ error: message(error) }))
  const picked = pickTarget(origin, state.deployed, commits)
  const target = commitId(picked.target)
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
      [`git`, `merge-base`, `--is-ancestor`, `HEAD`, origin],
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
    checks: picked.checks,
    state,
  }
}

/** Where {@link prepareCheckout} clones {@link REPO} from, over SSH as the unit fetches. */
const CLONE_URL = `git@github.com:${REPO}.git`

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

/**
 * Makes the update's own clone when it has none, then copies the main checkout's age key into it
 * when the two differ, so `env:decrypt` works there and a rotated key follows, and decrypts the
 * env files with it. A missing main checkout or key leaves the clone's key as it is. The key is
 * written to a new file, mode 0600, and renamed over the old one, so it never lies open; its
 * content is never logged. Throws, naming the command, when the clone or the decrypt fails.
 */
async function prepareCheckout(deps: UpdateDeps): Promise<void> {
  const { checkout, fs } = deps
  if (!(await fs.exists(`${checkout}/.git`))) {
    // The clone runs beside its folder, which does not exist yet.
    const parent = dirname(checkout)
    await fs.mkdirp(parent)
    const argv = [`git`, `clone`, `--quiet`, CLONE_URL, checkout]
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
  // Proves a new key decrypts the clone's env files before the pass gathers or deploys; the
  // deploy decrypts again after its fast-forward.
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
): Promise<DeployFailure | ReturnType<typeof deployed>> {
  // GNU `timeout` leads a process group of its own and signals all of it at the deadline, so the
  // deploy's rsync and ssh die too: the abort alone kills only `deno task`, and Deno's group
  // kill needs the whole --allow-run. The abort comes 30 s after its KILL, only for a `timeout`
  // that hangs: `timeout` passes the abort's TERM on to its group, but the KILL that follows
  // kills only `timeout` and would leave its group running.
  const deployArgv = [
    `timeout`,
    `--kill-after=10s`,
    `${DEADLINE_MS.deploy / 1000}s`,
    `deno`,
    `task`,
    `deploy`,
  ]
  const deployMs = DEADLINE_MS.deploy + 40_000
  const preSteps: [argv: string[], ms: number][] = [
    [[`git`, `merge`, `--ff-only`, `--quiet`, commit], DEADLINE_MS.git],
    [[`deno`, `task`, `env:decrypt`], DEADLINE_MS.decrypt],
  ]
  for (const [argv, ms] of preSteps) {
    const result = await deps.run(argv, ms)
    const step = withoutTimeout(argv).slice(0, 3).join(` `)
    logStep(deps, step, result.success)
    if (!result.success) {
      logOutput(deps, step, result)
      return { error: `${step}: ${said(result)}`, upgradeFailed: false }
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
  const second = await deps.run(deployArgv, deployMs)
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
): Promise<void> {
  const { state: after, push: due } = afterSkip(state, reason, why, deps.now())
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
  const body = `The engine update has deployed nothing of ${REPO} since ${since}: ${why}. ` +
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

/** One pass: gather, decide, act, record. Never throws. */
export async function updatePass(deps: UpdateDeps): Promise<PassResult> {
  try {
    if (await keepPushPipelines(deps.ci, REPO)) {
      await push(
        deps,
        `--notice`,
        `issuemill: Woodpecker updated`,
        `Removed push from Cancel previous pipelines for ${REPO} so merges can deploy.`,
      )
    }
  } catch (error) {
    deps.log(
      `Could not check or repair Woodpecker push cancellation for ${REPO}: ${message(error)}`,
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
    let action = decide(await gather(deps, state))
    if (action.act === UpdateAct.Switch) {
      await switchToMain(deps)
      action = decide(await gather(deps, state))
      if (action.act === UpdateAct.Switch) {
        throw new Error(`git checkout left the checkout off main`)
      }
    }
    if (action.act === UpdateAct.Skip) {
      await recordSkip(deps, state, action.reason, action.why)
      return { success: true, output: `deployed nothing: ${action.why}` }
    }
    const short = action.commit.slice(0, 7)
    const result = await deploy(deps, action.commit)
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
          body: `The engine update's Postgres upgrade failed for ${short} of ${REPO} ` +
            `and skips it until main moves. ${readWhy}`,
        }
        : {
          title: `issuemill: deploy failed`,
          body: next.state.failures === MAX_FAILURES
            ? `The engine update could not deploy ${short} of ${REPO} ` +
              `${MAX_FAILURES} times and skips it until main moves. ${readWhy}`
            : `The engine update's last ${next.state.inRow} deploys of ${REPO} failed, ` +
              `the newest of ${short}. It tries again every hour. ${readWhy}`,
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
  state: string
  hold: string
  updateHold: string
}

/**
 * Where the update's own clone, the state file and both holds (all under `HOME`)
 * are, unless the environment names the first two. The clone is never the main checkout
 * (`ringmaster` in `ENGINE_CODE_ROOT`), which sessions work in: a stray file or branch there
 * stopped every deploy (#866). The main checkout is only where the age key comes from, `null`
 * without `ENGINE_CODE_ROOT`. Pushes run from the installation, this script's own checkout, never
 * from the clone ({@link UpdateDeps.installation}). The deploy writes the marker and the hold at
 * their `HOME` defaults, where the dispatcher reads them. The task may read and write only `HOME`'s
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
  return {
    checkout,
    installation: INSTALLATION,
    key: root ? `${root}/${CHECKOUT_DIR}/${AGE_KEY}` : null,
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
  return {
    checkout: paths.checkout,
    installation: paths.installation,
    key: paths.key,
    hold: paths.hold,
    updateHold: paths.updateHold,
    fs,
    run: (argv, ms, cwd = paths.checkout) => start(argv, { cwd, signal: AbortSignal.timeout(ms) }),
    ci: {
      accountsFile: accountsFile(env),
      readText: (path) => fs.readText(path),
      fetch: (input, init) => fetch(input, init),
    },
    github: ghCli((argv, { signal }) => start(argv, { cwd: paths.checkout, signal })),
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
    result = await updatePass(updateDeps(updatePaths(env), undefined, undefined, env))
  } catch (error) {
    result = { success: false, error: error instanceof Error ? error.message : String(error) }
  }
  console.log(JSON.stringify(result))
  return exitCode(result)
}

if (import.meta.main) exitProcess(await main())
