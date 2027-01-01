/**
 * `engine:experiment <row>`: adds one row to the background lead's experiment log in
 * the owner's memory repository (docs/engine-lessons.md). The row is committed in a temporary worktree cut from
 * `origin/main` on its own new branch and lands by a pull request that `pr-is-mine.sh` proves ours
 * and that is then merged at once, so the main checkout's uncommitted changes and local commits
 * neither stop the row nor travel with it, and the main checkout's files and current branch are
 * never touched.
 *
 * Every program runs from an argument list through the injected {@link Exec}, never a shell. The
 * row's text reaches only the log file: no argument of `git`, `gh` or `pr-is-mine.sh` holds it, so
 * it cannot become a flag. Before any program runs, the row passes the injected secret scan once; a
 * row it refuses is never written or pushed.
 *
 * @module
 */
import { basename } from "@std/path"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import type { Exec } from "@server/engine-queue/+lib.ts"
import { ownerRepo } from "@server/engine-settings/+lib.ts"

/** The memory repository the row lands in: the owner's repository named as the checkout `memory`. */
export const memoryRepo = (memory: string): string => ownerRepo(basename(memory))

/** The log file, relative to the repository's root. */
export const LOG_FILE = `experiments/background-lead.md`

/** The log's first line, when the file does not exist yet. */
export const LOG_HEADER = `# Background lead experiments\n\n`

/** How many times the row is built and landed before the command gives up. */
export const ATTEMPTS = 3

/** How long one `git` or `gh` call may take before it is killed. */
export const STEP_TIMEOUT_MS = 60_000

/** The commit's subject and the pull request's title. */
export const TITLE = `chore(experiments): add a background lead row`

/** How the command is called. */
export const USAGE = `usage: engine:experiment <row text>`

/** The files the command writes: only inside the temporary folder it makes. */
export interface ExperimentFiles {
  makeTempDir(parent: string): Promise<string>
  removeTree(path: string): Promise<void>
  exists(path: string): Promise<boolean>
  mkdirp(path: string): Promise<void>
  writeText(path: string, content: string): Promise<void>
  appendText(path: string, content: string): Promise<void>
}

/** What the command needs. */
export interface ExperimentDeps {
  exec: Exec
  /** The secret scan the row must pass before anything runs; false or a throw refuses it. */
  scan: SecretScan
  files: ExperimentFiles
  /** The main memory checkout, which only lends its object store and remote. */
  memory: string
  /** The folder the temporary worktree's parent is made in. */
  tmp: string
  /**
   * The absolute path of dotfiles' `tools/pr-is-mine.sh`, which must pass before the merge: the
   * harness's `gh` shim merges only a pull request whose head it recorded.
   */
  prIsMine: string
  /** The run that logs the row, or null outside a run. */
  runId: string | null
  now(): Date
  /** A fresh id for the pull request's branch. */
  id(): string
}

/** The command's exit code and the text it prints. */
export interface ExperimentOutcome {
  code: number
  text: string
}

/** `2026-11-19 00:16` in the host's local time, as the log's earlier rows have it. */
export function localStamp(date: Date): string {
  const two = (n: number) => String(n).padStart(2, `0`)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ` +
    `${two(date.getHours())}:${two(date.getMinutes())}`
}

/** The log row: one line, its whitespace folded, so the text cannot add a line of its own. */
export function experimentRow(text: string, runId: string | null, now: Date): string {
  return `- ${localStamp(now)}, run ${runId ?? `none`}: ${text.replace(/\s+/g, ` `).trim()}\n`
}

/** Runs one step; its trimmed stdout, or a throw naming the step and the program's reason. */
async function step(deps: ExperimentDeps, argv: string[]): Promise<string> {
  const out = await deps.exec(argv, { signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })
  if (!out.success) {
    const name = argv[0] === `git`
      ? `git ${argv[3]}`
      : argv[0] === `gh`
      ? `gh ${argv[1]} ${argv[2]}`
      : basename(argv[0])
    throw new Error(`${name} failed: ${out.stderr.trim().replace(/\s+/g, ` `).slice(0, 300)}`)
  }
  return out.stdout.trim()
}

/** A guard refusal or a merge that may already have landed. */
class StopRetrying extends Error {}

/**
 * One attempt: fetch `origin/main`, cut a worktree from it on a new `experiment/<id>` branch in a
 * new temporary folder, append the row, commit only the log, push the branch, open its pull
 * request, prove it ours with `pr-is-mine.sh` and merge it. A pull request that is refused or does
 * not merge is closed with its branch, and its state is then read: `MERGED` answers like a merge,
 * `CLOSED` throws the step's error, anything else throws {@link StopRetrying}. The worktree and
 * the folder are then removed, stale worktree entries pruned and the local branch deleted; a
 * clean-up step that fails is ignored. Answers the merged pull request's URL; a failed step throws.
 */
async function land(deps: ExperimentDeps, row: string): Promise<string> {
  const git = (dir: string, ...args: string[]) => step(deps, [`git`, `-C`, dir, ...args])
  await git(deps.memory, `fetch`, `-q`, `origin`, `main`)
  const folder = await deps.files.makeTempDir(deps.tmp)
  const tree = `${folder}/memory`
  const branch = `experiment/${deps.id()}`
  const quietly = (argv: string[]) =>
    deps.exec(argv, { signal: AbortSignal.timeout(STEP_TIMEOUT_MS) }).catch(() => null)
  let added = false
  try {
    await git(deps.memory, `worktree`, `add`, `-q`, `-b`, branch, tree, `origin/main`)
    added = true
    const file = `${tree}/${LOG_FILE}`
    if (!await deps.files.exists(file)) {
      await deps.files.mkdirp(file.slice(0, file.lastIndexOf(`/`)))
      await deps.files.writeText(file, LOG_HEADER)
    }
    await deps.files.appendText(file, row)
    await git(tree, `add`, `--`, LOG_FILE)
    await git(tree, `commit`, `-q`, `-m`, TITLE)
    await git(tree, `push`, `-q`, `origin`, `HEAD:refs/heads/${branch}`)
    const repo = memoryRepo(deps.memory)
    const gh = (...args: string[]) => step(deps, [`gh`, ...args, `--repo`, repo])
    const url = await gh(
      `pr`,
      `create`,
      `--base`,
      `main`,
      `--head`,
      branch,
      `--title`,
      TITLE,
      `--body`,
      `<!-- agent -->\nOne row for \`${LOG_FILE}\`, from \`engine:experiment\`.`,
    )
    try {
      await step(deps, [deps.prIsMine, repo, url.slice(url.lastIndexOf(`/`) + 1), tree])
      await gh(`pr`, `merge`, url, `--squash`, `--delete-branch`)
    } catch (error) {
      await gh(`pr`, `close`, url, `--delete-branch`).catch(() => null)
      // Read after the close: a pull request closed by now can no longer merge.
      const state = await gh(`pr`, `view`, url, `--json`, `state`, `--jq`, `.state`)
        .catch(() => ``)
      if (state !== `MERGED`) {
        const reason = (error as Error).message
        if (state === `CLOSED`) {
          if (reason.startsWith(`gh pr merge failed: gh: Issuemill `)) {
            throw new StopRetrying(reason)
          }
          throw error
        }
        throw new StopRetrying(`${reason}; ${url} may have merged, so it was not tried again`)
      }
    }
    return url
  } finally {
    if (added) await quietly([`git`, `-C`, deps.memory, `worktree`, `remove`, `--force`, tree])
    await deps.files.removeTree(folder).catch(() => null)
    // After the folder: prune drops an entry whose folder or `.git` link is gone, and `branch -D`
    // refuses while the entry is there.
    await quietly([`git`, `-C`, deps.memory, `worktree`, `prune`])
    // Also after a failed `worktree add -b`, which can leave the new branch behind.
    await quietly([`git`, `-C`, deps.memory, `branch`, `-D`, branch])
  }
}

/**
 * Lands the row of `args`, joined by spaces, in at most {@link ATTEMPTS} attempts. Exit 0 prints
 * `logged: <pull request URL>`; a row that did not land exits 1 with `not logged: <reason>`, the
 * last attempt's; an empty row exits 2 and runs nothing. A row the secret scan refuses exits 1
 * before any attempt, without naming the row, and is not tried again. Nor is a row whose pull
 * request may have merged or whose merge the engine guard refused.
 */
export async function main(
  args: readonly string[],
  deps: ExperimentDeps,
): Promise<ExperimentOutcome> {
  const text = args.join(` `)
  if (!text.trim()) return { code: 2, text: `empty experiment row\n${USAGE}` }
  const row = experimentRow(text, deps.runId, deps.now())
  const clean = await Promise.resolve().then(() => deps.scan(row)).catch(() => false)
  if (!clean) {
    return { code: 1, text: `not logged: the row failed the secret scan` }
  }
  let reason = ``
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      return { code: 0, text: `logged: ${await land(deps, row)}` }
    } catch (error) {
      reason = (error as Error).message
      if (error instanceof StopRetrying) break
    }
  }
  return { code: 1, text: `not logged: ${reason}` }
}
