/**
 * The scratch worktree the engine's git work in code runs in: the pin bump (`pin-bump.ts`) and the
 * merge of main into a conflicting gate-passed PR (`merge-main.ts`). Every command runs through the
 * injected {@link ScratchRun}, each argument its own array element, never through a shell, and each
 * step has a deadline. The work happens in a detached worktree of the project's main checkout in a
 * fresh temporary folder, removed on every path (a killed process's by `scratch-leftovers.ts`),
 * and a push is bounded and never forced. It keeps the repository's hooks unless its caller asks for
 * `--no-verify`: the engine's pushes to a PR branch do, since CI runs the same checks on the pushed
 * head and the merge waits for them, except in a project that may merge with no CI
 * ({@link pushPrHead}).
 *
 * @module
 */
import { join } from "@std/path"
import { STATE_DIR } from "@domain/engine"
import { checkoutOf } from "@server/engine-settings/install.ts"
import type { EnvReader } from "@spy4x/platform/server/process"
import {
  type CommandSpawner,
  runCommand,
  type RunCommandResult,
} from "@spy4x/platform/server/run-command"
import { KEPT_ENV, RUN_LOCALE } from "@server/engine-runs/run.ts"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { beforeDeadline } from "./deadline.ts"

/** How long one `gh` read or `git` step other than the push may take. */
export const STEP_MS = 120_000
/** How long one `deno install` or `bun install` may take. */
export const INSTALL_MS = 600_000
/** How long a push that runs the repository's pre-push hook may take. */
export const PUSH_MS = 900_000
/** How long a push that skips the hook may take. */
export const NO_VERIFY_PUSH_MS = 300_000
/** How long one run of a repository's generator may take. */
export const REGENERATE_MS = 600_000
/** How long `timeout` waits after its SIGTERM before it kills the command's process group. */
export const KILL_AFTER_S = 5
/** The time past a step's deadline its call still waits for, before it answers without it. */
const GRACE_MS = 10_000
/**
 * The most `deno install` or `bun install` runs one change spends on getting {@link LOCK} or
 * {@link BUN_LOCK} to settle.
 */
export const LOCK_ROUNDS = 6
/** The longest output tail a stopped step names. */
export const TAIL_CHARS = 300
/** The file `deno install` rewrites. */
export const LOCK = `deno.lock`
/** The file `bun install` rewrites. */
export const BUN_LOCK = `bun.lock`
/** The root lockfiles the engine settles in code. */
export const LOCKS = [LOCK, BUN_LOCK] as const
/** The `git` modes of a regular file: any other entry, a symlink above all, may lead outside. */
export const REGULAR_MODES = [`100644`, `100755`]

/** Runs one command; `runCommand` from `@spy4x/platform/server/run-command` is one. */
export type ScratchRun = (
  argv: string[],
  options: { signal: AbortSignal; cwd?: string },
) => Promise<RunCommandResult>

/** The command `argv` runs, looking past a leading `timeout` wrapper and its options. */
function invokedCommand(argv: readonly string[]): string | undefined {
  if (argv[0] !== `timeout`) return argv[0]
  let i = 1
  while (i < argv.length && argv[i].startsWith(`-`)) {
    const flag = argv[i]
    i++
    if (flag === `--`) break
    if ([`-k`, `-s`, `--kill-after`, `--signal`].includes(flag)) i++
  }
  return argv[i + 1]
}

/**
 * The whole environment of the scratch command `argv`: a lead run's kept variables
 * (`KEPT_ENV`) and locale, plus `GH_TOKEN` for a `gh` command alone, since the dispatcher's `gh`
 * signs in with it after a reboot, and `BUN_INSTALL_CACHE_DIR` for `bun` so `bunfig.toml` cannot
 * redirect its cache outside. Nothing else of the dispatcher's environment, its database login
 * and tokens above all, reaches a repository's pre-push hook or a dependency's install script. `git`
 * pushes over SSH with the key under `HOME`, as a lead run does.
 */
export function scratchEnv(env: EnvReader, argv: readonly string[]): Record<string, string> {
  const kept: Record<string, string> = {}
  const names = argv[0] === `gh` ? [...KEPT_ENV, `GH_TOKEN`] : KEPT_ENV
  for (const name of names) {
    const value = env.get(name)
    if (value !== undefined) kept[name] = value
  }
  if (invokedCommand(argv) === `bun`) {
    kept.BUN_INSTALL_CACHE_DIR = kept.HOME
      ? join(kept.HOME, `.bun`, `install`, `cache`)
      : `/tmp/bun-install-cache`
  }
  return { ...kept, ...RUN_LOCALE }
}

/**
 * The host's {@link ScratchRun}: `runCommand` with {@link scratchEnv} of `env` as the child's whole
 * env, nothing inherited. Only a test hands a `spawn`.
 */
export function scrubbedRun(env: EnvReader, spawn?: CommandSpawner): ScratchRun {
  return (argv, { signal, cwd }) =>
    runCommand(argv, {
      signal,
      ...(cwd ? { cwd } : {}),
      env: scratchEnv(env, argv),
      clearEnv: true,
      ...(spawn ? { spawn } : {}),
    })
}

/** The files the work reads and writes, as `runtimeFileSystem` gives them. */
export interface ScratchFiles {
  readText(path: string): Promise<string | null>
  writeText(path: string, text: string): Promise<void>
  mkdirp(path: string): Promise<void>
  makeTempDir(parent: string): Promise<string>
  removeTree(path: string): Promise<void>
  /** A missing folder lists as empty. */
  readDir(path: string): Promise<{ name: string; isDirectory: boolean; isFile: boolean }[]>
  /** Takes `path`'s lock, or null when another holder has it; the kernel frees a dead holder's. */
  lock(path: string): Promise<{ release(): Promise<void> } | null>
}

/** Where every scratch folder lives under `home`. */
export const scratchRoot = (home: string) => join(home, STATE_DIR, `pins`)

/** {@link ScratchFiles} over the runtime's file system. */
export const runtimeScratchFiles: ScratchFiles = {
  readText: (path) => runtimeFileSystem.readText(path),
  writeText: (path, text) => runtimeFileSystem.writeText(path, text),
  mkdirp: (path) => runtimeFileSystem.mkdirp(path),
  makeTempDir: (parent) => runtimeFileSystem.makeTempDir!(parent),
  removeTree: (path) => runtimeFileSystem.removeTree!(path),
  readDir: (path) => runtimeFileSystem.readDir!(path),
  lock: (path) => runtimeFileSystem.lock!(path),
}

/** What the work needs from the host. */
export interface ScratchPorts {
  run: ScratchRun
  files: ScratchFiles
  /** The home folder; main checkouts are `<code root>/<name>` (`ENGINE_CODE_ROOT`). */
  home: string
  /** How long the push may take, instead of the caller's limit: only a test shortens it. */
  pushMs?: number
  /**
   * The engine's stop. A push still running then, or started later, gets at most {@link PUSH_MS}
   * more, counted from the later of the two, so the dispatcher's `TimeoutStopSec` covers it.
   */
  stop?: AbortSignal
  /** That time after a stop; {@link PUSH_MS} unless a test shortens it. */
  stopPushMs?: number
}

/** What work that pushes to a pull request's branch needs ({@link pushPrHead}). */
export interface PrPushPorts extends ScratchPorts {
  /** Whether `project`, a repository's name, may merge with no CI. */
  withoutCi(project: string): Promise<boolean>
}

/** A step that stopped the work: what the answer names. */
export class StepStop extends Error {}

/**
 * Whether GitHub's branch name `name` is safe in `refs/heads/<name>`: the rules of
 * `git check-ref-format` over an allowlist of characters, so no option, space or control character
 * ever reaches a command.
 */
export function safeBranch(name: string): boolean {
  return name.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9_./+=#-]*$/.test(name) &&
    !/\.\.|\/\/|\/\.|@\{|\.lock(\/|$)|[/.]$/.test(name)
}

/**
 * The end of a failed command's output, on one line, with no backtick. Each word that holds a
 * `hidden` branch name goes whole, before the cut: a part of a name is left neither when two names
 * overlap nor when the cut falls inside one.
 */
export function tailOf(result: RunCommandResult, hidden: string[] = []): string {
  const text = (result.stderr || result.stdout).replace(/\s+/g, ` `).replaceAll(`\``, `'`).trim()
    .replace(
      /[\w./+=#-]+/g,
      (word) => hidden.some((branch) => word.includes(branch)) ? `<branch>` : word,
    )
  return text.slice(-TAIL_CHARS) || `it exited with code ${result.code}`
}

/** The steps of one piece of work, each with its name and deadline. */
export interface Steps {
  /**
   * Runs `argv` and answers its result, failed or not; throws a {@link StepStop} only when it did
   * not finish by its deadline.
   */
  attempt(
    name: string,
    argv: string[],
    ms?: number,
    cwd?: string,
    cut?: AbortSignal,
  ): Promise<RunCommandResult>
  /** Runs `argv` and answers its stdout; throws a {@link StepStop} naming `name` when it fails. */
  step(
    name: string,
    argv: string[],
    ms?: number,
    cwd?: string,
    cut?: AbortSignal,
  ): Promise<string>
  /** Keeps each `branch` it is given out of every later stop's text: git's errors quote it. */
  hide(branch: string): void
}

/** The {@link Steps} over `run`. */
export function stepsOf(run: ScratchRun): Steps {
  const hidden: string[] = []
  const attempt: Steps[`attempt`] = async (name, argv, ms = STEP_MS, cwd, cut) => {
    const deadline = AbortSignal.timeout(ms)
    // `cut` ends the step before its deadline, and counts as reaching it.
    const signal = cut ? AbortSignal.any([deadline, cut]) : deadline
    let out: RunCommandResult | null
    try {
      out = await beforeDeadline(signal, () => run(argv, { signal, ...(cwd ? { cwd } : {}) }))
    } catch (error) {
      out = { success: false, code: -1, stdout: ``, stderr: String(error) }
    }
    // `timeout` exits 124 when its deadline killed the command, and 137 when SIGKILL was needed.
    const killed = argv[0] === `timeout` && [124, 137].includes(out?.code ?? 0)
    if (!out || killed) throw new StepStop(`${name} did not finish by its deadline`)
    return out
  }
  return {
    attempt,
    async step(name, argv, ms, cwd, cut) {
      const out = await attempt(name, argv, ms, cwd, cut)
      if (out.success) return out.stdout
      throw new StepStop(`${name} failed: ${tailOf(out, hidden)}`)
    },
    hide: (name) => void hidden.push(name),
  }
}

/** A fresh {@link STEP_MS} deadline. */
const timeout = () => AbortSignal.timeout(STEP_MS)

/** Where {@link inScratchTree} makes its worktree, and from what. */
export interface TreeSpec {
  /** `owner/repo`: its main checkout is `<code root>/<repo>`. */
  repo: string
  /** The refspecs fetched from `origin` first, each into a ref of {@link refs}. */
  fetch: string[]
  /** The engine's own refs the fetch writes, deleted afterwards. */
  refs: string[]
  /** The commit or ref the worktree is detached at. */
  at: string
  /** The fetch's step name. */
  fetchStep: string
}

/** The worktree {@link inScratchTree} hands its work: its folder and its `git` argv. */
export interface Tree {
  dir: string
  git(...args: string[]): string[]
}

/**
 * Runs `work` in a detached worktree of `spec.repo`'s main checkout at `spec.at`, after fetching
 * `spec.fetch`, in a fresh temporary folder under `<home>/.local/state/issuemill/pins`, the
 * one folder the dispatcher may write there for this. The worktree, the refs the fetch wrote and
 * the folder are removed on every path the process lives through; `clearScratchTrees` removes the
 * folder and worktree of a killed one, told apart by the folder's lock. Fetching into refs of its
 * own, never `FETCH_HEAD`, keeps it from racing another fetch in the shared checkout.
 */
export async function inScratchTree<T>(
  ports: ScratchPorts,
  steps: Steps,
  spec: TreeSpec,
  work: (tree: Tree) => Promise<T>,
): Promise<T> {
  const { run, files } = ports
  const main = checkoutOf(spec.repo)
  const parent = scratchRoot(ports.home)
  await files.mkdirp(parent)
  const temp = await files.makeTempDir(parent)
  const dir = join(temp, `tree`)
  const inMain = (...args: string[]) => [`git`, `-C`, main, ...args]
  let added = false
  let lock: Awaited<ReturnType<ScratchFiles[`lock`]>> = null
  try {
    // Held while the work runs, so `clearScratchTrees` leaves a live process's folder.
    lock = await files.lock(join(temp, `lock`))
    if (!lock) throw new StepStop(`another process holds the scratch folder's lock`)
    // `--refmap=`: git would also move `refs/remotes/origin/*`, whose lock two calls could race for.
    await steps.step(spec.fetchStep, inMain(`fetch`, `--refmap=`, `origin`, ...spec.fetch))
    await steps.step(`adding the worktree`, inMain(`worktree`, `add`, `--detach`, dir, spec.at))
    added = true
    return await work({ dir, git: (...args) => [`git`, `-C`, dir, ...args] })
  } finally {
    if (added) {
      await run(inMain(`worktree`, `remove`, `--force`, dir), { signal: timeout() })
        .catch(() => null)
    }
    for (const ref of spec.refs) {
      await run(inMain(`update-ref`, `-d`, ref), { signal: timeout() }).catch(() => null)
    }
    await files.removeTree(temp).catch(() => null)
    await lock?.release().catch(() => null)
    await run(inMain(`worktree`, `prune`), { signal: timeout() }).catch(() => null)
  }
}

/**
 * Runs `deno install` in `dir` until {@link LOCK} settles, at most {@link LOCK_ROUNDS} times, then
 * `deno install --frozen`, as the apps' images install; throws a {@link StepStop} when either
 * fails.
 */
export async function settleLock(ports: ScratchPorts, steps: Steps, dir: string): Promise<void> {
  let before = await ports.files.readText(join(dir, LOCK))
  let settled = false
  for (let round = 0; round < LOCK_ROUNDS && !settled; round++) {
    await boundedStep(steps, `refreshing the lock`, [`deno`, `install`], INSTALL_MS, dir)
    const after = await ports.files.readText(join(dir, LOCK))
    settled = after === before
    before = after
  }
  if (!settled) {
    throw new StepStop(`the lock did not settle after ${LOCK_ROUNDS} runs of deno install`)
  }
  await boundedStep(steps, `checking the lock`, [`deno`, `install`, `--frozen`], INSTALL_MS, dir)
}

/**
 * Runs `bun install --lockfile-only --ignore-scripts` in `dir` until {@link BUN_LOCK} settles, at
 * most {@link LOCK_ROUNDS} times, then checks it with `--frozen-lockfile`; throws a
 * {@link StepStop} when either fails.
 */
export async function settleBunLock(ports: ScratchPorts, steps: Steps, dir: string): Promise<void> {
  let before = await ports.files.readText(join(dir, BUN_LOCK))
  let settled = false
  for (let round = 0; round < LOCK_ROUNDS && !settled; round++) {
    await boundedStep(
      steps,
      `refreshing the bun lock`,
      [`bun`, `install`, `--lockfile-only`, `--ignore-scripts`],
      INSTALL_MS,
      dir,
    )
    const after = await ports.files.readText(join(dir, BUN_LOCK))
    if (after === null) throw new StepStop(`bun install removed ${BUN_LOCK}`)
    settled = after === before
    before = after
  }
  if (!settled) {
    throw new StepStop(`the lock did not settle after ${LOCK_ROUNDS} runs of bun install`)
  }
  await boundedStep(
    steps,
    `checking the bun lock`,
    [`bun`, `install`, `--lockfile-only`, `--ignore-scripts`, `--frozen-lockfile`],
    INSTALL_MS,
    dir,
  )
}

/** Installs Bun packages in `dir` without running lifecycle scripts, against the frozen lock. */
export async function installBunFrozen(steps: Steps, dir: string): Promise<void> {
  await boundedStep(
    steps,
    `installing bun packages`,
    [`bun`, `install`, `--ignore-scripts`, `--frozen-lockfile`],
    INSTALL_MS,
    dir,
  )
}

/**
 * A step named `name` whose command `timeout` ends after `ms`. `timeout` signals its whole process
 * group, so the command's children die with it; killing the command alone leaves a child holding
 * the output pipe the call waits on.
 */
export async function boundedStep(
  steps: Steps,
  name: string,
  argv: string[],
  ms: number,
  cwd?: string,
  cut?: AbortSignal,
): Promise<void> {
  const bounded = [`timeout`, `--kill-after=${KILL_AFTER_S}s`, `${ms / 1000}s`, ...argv]
  await steps.step(name, bounded, ms + GRACE_MS, cwd, cut)
}

/** `noVerify` skips the pre-push hook and shortens the deadline to {@link NO_VERIFY_PUSH_MS}. */
export interface PushOptions {
  noVerify?: boolean
}

/**
 * Pushes the worktree's `HEAD` to `branch` on `origin`, a step named `name`. Fully qualified and
 * never forced, so a name like `+main` cannot turn into a force push. A {@link boundedStep}, so
 * git's children, a pre-push hook among them, die with it.
 */
export async function pushHead(
  ports: ScratchPorts,
  steps: Steps,
  tree: Tree,
  branch: string,
  name: string,
  options?: PushOptions,
): Promise<void> {
  await pushRef(ports, steps, tree, `HEAD:refs/heads/${branch}`, name, undefined, options)
}

/**
 * {@link pushHead} to a pull request's `branch` in `owner/repo`. It skips the pre-push hook, since
 * CI checks the pushed head, but keeps it where the project may merge with no CI, and where that
 * cannot be read. Read at each push: the owner can change it while the process runs.
 */
export async function pushPrHead(
  ports: PrPushPorts,
  steps: Steps,
  tree: Tree,
  repo: string,
  branch: string,
  name: string,
): Promise<void> {
  const withoutCi = await ports.withoutCi(repo.slice(repo.indexOf(`/`) + 1)).catch(() => true)
  await pushHead(ports, steps, tree, branch, name, { noVerify: !withoutCi })
}

/**
 * Pushes the fully qualified `refspec` under the deadline its {@link PushOptions} give, cut short
 * after a stop ({@link ScratchPorts.stop}).
 */
export async function pushRef(
  ports: ScratchPorts,
  steps: Steps,
  tree: Tree,
  refspec: string,
  name: string,
  target?: { origin: string; lease: string },
  { noVerify = false }: PushOptions = {},
): Promise<void> {
  const remote = target ? [`--force-with-lease=${target.lease}`, target.origin] : [`origin`]
  const push = tree.git(`push`, ...(noVerify ? [`--no-verify`] : []), ...remote, refspec)
  const ms = noVerify ? NO_VERIFY_PUSH_MS : PUSH_MS
  const { stop } = ports
  const cut = stop && new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => void (timer = setTimeout(() => cut!.abort(), ports.stopPushMs ?? PUSH_MS))
  if (stop?.aborted) arm()
  else stop?.addEventListener(`abort`, arm, { once: true })
  try {
    await boundedStep(steps, name, push, ports.pushMs ?? ms, undefined, cut?.signal)
  } finally {
    stop?.removeEventListener(`abort`, arm)
    clearTimeout(timer)
  }
}
