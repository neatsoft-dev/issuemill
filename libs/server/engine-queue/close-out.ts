/**
 * The close-out after merge on green merges a PR (docs/queue-merge.md, "Merge on green"), ported
 * from the old engine's `closeOut` and `removeWorktree` (`src/merge-ready.ts`). Each owner issue of the
 * PR loses its `in-progress` label and gets one comment naming the merge; the worktree that has the
 * PR's branch checked out, and the local branch, are removed when nothing in them is newer than the
 * merged head. Anything in doubt is kept: a kept worktree costs disk, a removed one can cost work.
 * It does not fast-forward the main checkout or run `after-merge`. Never throws; every outcome is a
 * line.
 *
 * The daily sweep ({@link sweepWorktrees}, docs/queue-pulls.md, "Worktree sweep") does the same
 * for every PR that ended some other way: merged by a lead, closed, or left by a run that parked.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { basename, dirname, join } from "@std/path"
import { atomicWriteJson, readJsonFile } from "@spy4x/platform/server/atomic-json"
import { processId } from "@spy4x/platform/server/process"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { STATE_DIR } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { type Exec, GH_TIMEOUT_MS, type GitHub, type MergeView } from "./github.ts"
import { readOwnProjects } from "./own-settings.ts"
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import { ISSUE_REF, repoOf, underRepo } from "./refs.ts"
import {
  type ActiveRun,
  git,
  namesTree,
  outputTail,
  parseWorktrees,
  readToolInput,
  runsText,
  type Worktree,
} from "./rescue.ts"

/** The label a lead run's claim puts on its issue. */
export const IN_PROGRESS = `in-progress`

/** What the close-out needs to clean the checkouts: git, and the home the checkouts are in. */
export interface CheckoutPorts {
  /** Read immediately before removing a worktree. Without this read, keep it. */
  active?(): Promise<ActiveRun[] | null>
  exec: Exec
  home: string
}

/**
 * The issues of `pr`: those it closes on GitHub in its own repository, then `builtFor`, the issue
 * its queue item names, when it lives there too; each once. A closing issue in another repository
 * belongs to that repository's own work, so it is left out. A closing issue GitHub lists under
 * `listedAs`, the PR repository's new name after a rename, counts as one under its name. Pure.
 */
export function prIssues(
  pr: string,
  closing: MergeView[`closingIssuesReferences`],
  builtFor: string | null,
  listedAs?: string,
): string[] {
  const repo = repoOf(pr)
  const refs = (closing ?? []).map((closed) =>
    underRepo(
      `${closed.repository.owner.login}/${closed.repository.name}#${closed.number}`,
      repo,
      listedAs,
    )
  )
  if (builtFor) refs.push(builtFor)
  return [...new Set(refs)].filter((ref) => ref !== pr && repoOf(ref) === repo)
}

/** The comment the close-out posts on each issue of the merged `pr`. */
export function mergedComment(pr: string): string {
  const [, repo, n] = ISSUE_REF.exec(pr)!
  return `<!-- agent -->\nMerged https://github.com/${repo}/pull/${n} after the checks passed; ` +
    `the engine did the close-out.`
}

/** The first two lines of `body`, line endings made plain, for the comment's de-duplication. */
const firstLines = (body: string) => body.split(/\r\n|\r|\n/).slice(0, 2).join(`\n`)

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Removes `in-progress` from `issue` when it carries it, and posts {@link mergedComment} unless a
 * comment by the owner already starts with it. A failed read or an outside issue gets no writes.
 * A failed write is one line and the other write still goes.
 */
async function closeIssue(
  github: Pick<GitHub, `viewIssue` | `removeLabel` | `commentIssue`>,
  pr: string,
  issue: string,
): Promise<string[]> {
  const read = await github.viewIssue(issue).catch((error) => messageOf(error))
  if (typeof read === `string`) return [`${issue} not closed out: ${read}`]
  const owner = install().owner
  if (read.author.login !== owner) return [`${issue} not closed out: outside author`]
  const lines: string[] = []
  if (read.labels.some(({ name }) => name === IN_PROGRESS)) {
    lines.push(
      await github.removeLabel(issue, IN_PROGRESS).then(
        () => `removed ${IN_PROGRESS} from ${issue}`,
        (error) => `${issue} keeps ${IN_PROGRESS}: ${messageOf(error)}`,
      ),
    )
  }
  const body = mergedComment(pr)
  const posted = read.comments.some((comment) =>
    comment.author?.login === owner && firstLines(comment.body) === body
  )
  if (!posted) {
    lines.push(
      await github.commentIssue(issue, body).then(
        () => `commented the merge on ${issue}`,
        (error) => `${issue} got no merge comment: ${messageOf(error)}`,
      ),
    )
  }
  return lines
}

/** The GitHub operation that failed during post-merge cleanup. */
export type CleanupOperation =
  | `mergeView`
  | `viewIssue`
  | `removeLabel`
  | `commentIssue`
  | `repoName`
  | `stepIssues`
  | `closeIssue`

/** One failure recorded during post-merge issue cleanup. */
export interface CleanupFailure {
  issue?: string
  operation: CleanupOperation
  error: string
}

/**
 * Closes out `issues` of merged `pr` in order, stopping before the next call once `stopBefore?.()`
 * returns true. Returns the report lines, the issues that still need work, and the first failure.
 * Outside-author issues are left untouched and never added to `remaining`. Never throws.
 */
export async function closeOutIssues(
  github: Pick<GitHub, `viewIssue` | `removeLabel` | `commentIssue`>,
  pr: string,
  issues: readonly string[],
  stopBefore?: () => boolean,
): Promise<{ lines: string[]; remaining: string[]; failure: CleanupFailure | null }> {
  const lines: string[] = []
  const remaining: string[] = []
  let failure: CleanupFailure | null = null
  const owner = install().owner
  const body = mergedComment(pr)
  for (let i = 0; i < issues.length; i++) {
    const issue = issues[i]
    if (stopBefore?.()) {
      remaining.push(...issues.slice(i))
      failure ??= { issue, operation: `viewIssue`, error: `GitHub GraphQL rate limited` }
      break
    }
    const read = await github.viewIssue(issue).catch((error) => messageOf(error))
    if (typeof read === `string`) {
      lines.push(`${issue} not closed out: ${read}`)
      failure ??= { issue, operation: `viewIssue`, error: read }
      remaining.push(issue)
      if (stopBefore?.()) {
        remaining.push(...issues.slice(i + 1))
        break
      }
      continue
    }
    if (read.author.login !== owner) {
      lines.push(`${issue} not closed out: outside author`)
      continue
    }
    let incomplete = false
    let stopped = false
    if (read.labels.some(({ name }) => name === IN_PROGRESS)) {
      const err = await github.removeLabel(issue, IN_PROGRESS).then(
        () => null,
        (error) => messageOf(error),
      )
      if (err === null) lines.push(`removed ${IN_PROGRESS} from ${issue}`)
      else {
        lines.push(`${issue} keeps ${IN_PROGRESS}: ${err}`)
        failure ??= { issue, operation: `removeLabel`, error: err }
        incomplete = true
        if (stopBefore?.()) stopped = true
      }
    }
    if (!stopped) {
      const posted = read.comments.some((comment) =>
        comment.author?.login === owner && firstLines(comment.body) === body
      )
      if (!posted) {
        const err = await github.commentIssue(issue, body).then(
          () => null,
          (error) => messageOf(error),
        )
        if (err === null) lines.push(`commented the merge on ${issue}`)
        else {
          lines.push(`${issue} got no merge comment: ${err}`)
          failure ??= { issue, operation: `commentIssue`, error: err }
          incomplete = true
          if (stopBefore?.()) stopped = true
        }
      }
    }
    if (incomplete) remaining.push(issue)
    if (stopped) {
      remaining.push(...issues.slice(i + 1))
      break
    }
  }
  return { lines, remaining, failure }
}

/** A branch name git would read as an option, or that names no single branch. */
const ODD_BRANCH = /^-|\s|\.\./

/**
 * Removes the worktree that has `branch` checked out in the main checkout of `pr`'s repository
 * (`<code root>/<name>`), then the local branch, then prunes, also after a failed removal. The
 * worktree goes only when it is not the main checkout, its HEAD is the merged `head` and no file
 * keeps it ({@link dirtyWhy}); the branch only when no worktree is kept and its tip is `head`.
 * Every kept thing says why.
 */
export async function cleanCheckout(
  ports: CheckoutPorts,
  pr: string,
  branch: string,
  head: string,
): Promise<string[]> {
  const name = repoOf(pr).split(`/`)[1]
  if (/^\.+$/.test(name)) return [`no checkout cleaned: ${name} names no repository`]
  if (ODD_BRANCH.test(branch)) return [`kept the branch ${branch.slice(0, 80)}: its name is odd`]
  const main = checkoutOf(repoOf(pr))
  const list = await git(ports.exec, main, [`worktree`, `list`, `--porcelain`])
  if (!list.success) {
    return [`no checkout cleaned: no main checkout at ${main}: ${outputTail(list)}`]
  }
  const trees = parseWorktrees(list.stdout)
  const tree = trees.find((found) => found.branch === branch)
  const lines: string[] = []
  const prune = async () => {
    const pruned = await git(ports.exec, main, [`worktree`, `prune`])
    return pruned.success ? [] : [`git worktree prune failed in ${main}: ${outputTail(pruned)}`]
  }
  if (tree) {
    if (tree === trees[0]) {
      return [`kept the branch ${branch}: the main checkout has it checked out`]
    }
    const why = await keepWhy(ports, main, tree.path!, tree.head, head)
    if (why) return [`kept the worktree ${tree.path} and the branch ${branch}: ${why}`]
    const removed = await git(ports.exec, main, [`worktree`, `remove`, tree.path!])
    if (!removed.success) {
      return [
        `kept the branch ${branch}: the worktree ${tree.path} was not removed: ` +
        outputTail(removed),
        // A removal can fail with the folder or its `.git` link gone, which leaves a stale entry.
        ...await prune(),
      ]
    }
    lines.push(`removed the worktree ${tree.path}`)
  }
  const tip = await git(ports.exec, main, [
    `rev-parse`,
    `--verify`,
    `--quiet`,
    `refs/heads/${branch}`,
  ])
  if (tip.success && tip.stdout.trim() !== head) {
    lines.push(`kept the branch ${branch}: its tip is not the merged head`)
  } else if (tip.success) {
    const deleted = await git(ports.exec, main, [`branch`, `-D`, branch])
    lines.push(
      deleted.success
        ? `deleted the branch ${branch}`
        : `kept the branch ${branch}: ${outputTail(deleted)}`,
    )
  }
  return [...lines, ...await prune()]
}

/** Why the worktree at `path`, whose HEAD is `at`, must stay, or `null` when it may go. */
async function keepWhy(
  ports: CheckoutPorts,
  main: string,
  path: string,
  at: string | undefined,
  head: string,
) {
  if (at !== head) return `its HEAD is not the merged head`
  const dirty = await dirtyWhy(ports, main, path)
  if (dirty) return dirty
  const active = await ports.active?.().catch(() => null)
  if (!active) return `the running runs could not be read`
  return takenWhy(takenText(active), path)
}

/** What the close-out of one merged PR is about. */
export interface MergedPull {
  /** The merged PR, `owner/repo#n`. */
  pr: string
  /** The head it merged at. */
  head: string
  /** Its branch. */
  branch: string
  /** Its issues ({@link prIssues}). */
  issues: readonly string[]
}

/**
 * Closes out `merged` just after its merge: each issue first ({@link closeIssue}), then the
 * checkout ({@link cleanCheckout}) when `checkouts` is given; a host without it cleans none. One
 * failure never stops the rest. Never throws.
 */
export async function closeOut(
  github: Pick<GitHub, `viewIssue` | `removeLabel` | `commentIssue`>,
  checkouts: CheckoutPorts | null,
  merged: MergedPull,
): Promise<string[]> {
  const lines: string[] = []
  for (const issue of merged.issues) lines.push(...await closeIssue(github, merged.pr, issue))
  if (!checkouts) return lines
  const cleaned = await cleanCheckout(checkouts, merged.pr, merged.branch, merged.head).catch(
    (error) => [`no checkout cleaned: ${messageOf(error)}`],
  )
  return [...lines, ...cleaned]
}

/** How often the dispatcher sweeps the worktrees ({@link sweepWorktrees}). */
export const SWEEP_EVERY_MS = 24 * 60 * 60_000

/** How many days a worktree with no PR may go without a commit before the daily report lists it. */
export const IDLE_DAYS = 14

const DAY_MS = 24 * 60 * 60_000

/**
 * The git-ignored folders that may be deleted with their worktree, since a build, an install, a
 * test or a lint run makes them again; {@link REBUILDABLE_PATH} has the ones a name alone does not
 * tell. An ignored path in none of them (a recording, an `.env`, a key) may exist nowhere else.
 */
export const REBUILDABLE = [
  `node_modules`,
  `_fresh`,
  `dist`,
  `.venv`,
  `__pycache__`,
  `.deno`,
  `.cache`,
  `.pytest_cache`,
  `.ruff_cache`,
  `test-results`,
  `playwright-report`,
  `.jscpd-report`,
  `.lighthouseci`,
] as const

/**
 * Python's `<name>.egg-info/`, and the browser tests' `e2e/report/` and `e2e/results/`. A `report`
 * or `results` folder anywhere else may be real work.
 */
const REBUILDABLE_PATH = /\.egg-info\/|(^|\/)e2e\/(report|results)\//

/** How many kept ignored paths a line names. */
const NAMED_PATHS = 3

/** The most ignored paths of a worktree that are compared with their copies. */
const MAX_COMPARED = 50

/**
 * The ignored paths in `git status --porcelain -z --ignored=matching` output that no
 * {@link REBUILDABLE} or {@link REBUILDABLE_PATH} folder holds. A file or link with such a name is
 * not a folder, so it is reported. Pure.
 */
export function unrebuildable(statusZ: string): string[] {
  return statusZ.split(`\0`).filter((entry) => entry.startsWith(`!! `)).map((entry) =>
    entry.slice(3)
  ).filter((path) =>
    !REBUILDABLE_PATH.test(path) &&
    // git ends a folder with `/`, so the last part is never a folder's name.
    !path.split(`/`).slice(0, -1).some((part) => (REBUILDABLE as readonly string[]).includes(part))
  )
}

/**
 * Whether the folder `dir`, its links followed, lies outside the worktree at `tree`; `false` when
 * git cannot say. Both folders of the call are named, so no repository's own settings decide.
 */
async function outside(exec: Exec, main: string, tree: string, dir: string): Promise<boolean> {
  const inside = await git(exec, dir, [
    `--git-dir=${main}/.git`,
    `--work-tree=${tree}`,
    `rev-parse`,
    `--is-inside-work-tree`,
  ])
  return inside.success && inside.stdout.trim() === `false`
}

/**
 * Whether the ignored `path` of the worktree at `tree` exists elsewhere: the checkout at `main` has
 * the same file or folder there, {@link outside} the worktree, or `path` is a file and the
 * worktree's commit tracks the encrypted copy it was decrypted from, `<path>.age`, as a file. The
 * two are not compared, so an edit to the decrypted file that nobody encrypted again is lost with
 * the worktree: a known, accepted limit.
 */
async function existsElsewhere(exec: Exec, main: string, tree: string, path: string) {
  // Without the trailing slash: with it, git would follow a link in `main` to this very folder.
  const bare = path.replace(/\/$/, ``)
  const folder = bare !== path
  // In `/`, outside any repository, whose filters and line-ending rules would hide a difference.
  const same = await git(exec, `/`, [
    `diff`,
    `--no-index`,
    `--no-ext-diff`,
    `--quiet`,
    `${main}/${bare}`,
    `${tree}/${bare}`,
  ])
  // The same text is not yet a copy. `diff` pairs a file with a folder's file of its name, so main
  // must have the same kind; and it follows parent links, so main's must not lead into the worktree.
  if (
    same.success &&
    await outside(exec, main, tree, `${main}/${folder ? bare : dirname(bare)}`) &&
    // `hash-object` fails on a folder.
    (folder ||
      (await git(exec, `/`, [`hash-object`, `--no-filters`, `--`, `${main}/${bare}`])).success)
  ) return true
  if (folder) return false
  // Literal: a path that starts with `:` would otherwise name another file.
  const age = await git(exec, tree, [`--literal-pathspecs`, `ls-tree`, `HEAD`, `--`, `${path}.age`])
  // Mode 100…: a file, not a folder or a link.
  return age.success && age.stdout.startsWith(`100`)
}

/** The line that keeps a worktree for its ignored `files`, naming the first few. */
function ignoredWhy(files: string[]): string {
  const more = files.length > NAMED_PATHS ? ` and ${files.length - NAMED_PATHS} more` : ``
  return `it has ignored files no build makes again: ` +
    `${files.slice(0, NAMED_PATHS).join(`, `)}${more}`
}

/**
 * Why the files in the worktree at `path` of the checkout at `main` keep it, or `null` when none
 * does: a change, an untracked file, or an ignored one that no build makes again
 * ({@link unrebuildable}) and that does not exist elsewhere ({@link existsElsewhere}). Ignored files
 * count because `git worktree remove` deletes them without asking. More than {@link MAX_COMPARED}
 * of them keep it uncompared, which bounds the git calls.
 */
async function dirtyWhy(ports: CheckoutPorts, main: string, path: string): Promise<string | null> {
  const status = await git(ports.exec, path, [`status`, `--porcelain`, `-z`, `--ignored=matching`])
  if (!status.success) return `its status could not be read: ${outputTail(status)}`
  if (status.stdout.split(`\0`).some((entry) => entry && !entry.startsWith(`!! `))) {
    return `it has uncommitted or untracked files`
  }
  const ignored = unrebuildable(status.stdout)
  if (!ignored.length) return null
  if (ignored.length > MAX_COMPARED) return `${ignoredWhy(ignored)}, too many to compare`
  const kept: string[] = []
  for (const file of ignored) {
    if (!await existsElsewhere(ports.exec, main, path, file)) kept.push(file)
  }
  return kept.length ? ignoredWhy(kept) : null
}

/** The fields the sweep reads of the PRs of a branch. */
const BRANCH_PR_FIELDS = `number,state,headRefName,headRefOid,isCrossRepository`

/** The PRs of a branch as `gh pr list --json <BRANCH_PR_FIELDS>` gives them. */
const BranchPulls = type({
  number: `number`,
  state: `string`,
  headRefName: `string`,
  headRefOid: `string`,
  isCrossRepository: `boolean`,
}).array()

/** What the sweep decided for one linked worktree. */
export enum TreeVerdict {
  /** Its PR ended and nothing in it is missing from GitHub: it may go. */
  Remove = 1,
  /** It stays. */
  Keep,
}

/** One linked worktree and what the sweep decided for it, with the reason in words. */
export interface TreeSurvey {
  path: string
  /** The branch checked out there; `null` on a detached HEAD. */
  branch: string | null
  /** Its HEAD, which the branch must still point at for the branch to be deleted. */
  head: string | null
  verdict: TreeVerdict
  why: string
}

/** What the sweep needs from the host: git and `gh`, the home, the clock and the repositories. */
export interface SurveyPorts extends CheckoutPorts {
  now(): Date
  /** Each repository to sweep, `owner/name`; its main checkout is `<code root>/<name>`. */
  repos(): Promise<string[]>
}

/**
 * The text that names the folders the running runs use: each one's working folder and its own tool
 * calls ({@link runsText}); `null` when a run's log could not be read, since that run may be
 * using any worktree.
 */
function takenText(active: readonly ActiveRun[]): string | null {
  if (active.some(({ toolInput }) => toolInput === null)) return null
  return runsText(active)
}

function takenWhy(taken: string | null, path: string) {
  if (taken === null) return `the log of a running run could not be read`
  return namesTree(taken, path) ? `a running run uses it` : null
}

/** The PRs of `branch` in `repo` that come from `repo` itself, not from a fork, by the same name. */
async function branchPulls(exec: Exec, repo: string, branch: string) {
  const argv = [
    `gh`,
    `pr`,
    `list`,
    `--repo`,
    repo,
    `--head`,
    branch,
    `--state`,
    `all`,
    `--limit`,
    `20`,
    `--json`,
    BRANCH_PR_FIELDS,
  ]
  const out = await exec(argv, { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
  if (!out.success) throw new Error(outputTail(out))
  const pulls = BranchPulls.assert(JSON.parse(out.stdout))
  return pulls.filter((pull) => !pull.isCrossRepository && pull.headRefName === branch)
}

/** Whole days since the last commit of the worktree at `path`; `null` when it could not be read. */
async function commitAgeDays(ports: SurveyPorts, path: string): Promise<number | null> {
  const tip = await git(ports.exec, path, [`log`, `-1`, `--format=%ct`])
  const at = Number(tip.stdout.trim())
  if (!tip.success || !at) return null
  return Math.floor((ports.now().getTime() - at * 1000) / DAY_MS)
}

/** Why a worktree with no PR and no commit for `days` days is kept, or listed by the report. */
const idleWhy = (days: number) => `it has no PR and no commit for ${days} days`

/**
 * Decides one linked worktree of `repo`. It may go only when it lies under `root` (where engine
 * runs make worktrees), no running run names it, its branch's PR is merged or closed and none is
 * open, no file keeps it ({@link dirtyWhy}), and its HEAD is that PR's last head or has no
 * commit missing from `origin`. Anything else, or any read that fails, keeps it.
 */
async function surveyTree(
  ports: SurveyPorts,
  repo: string,
  main: string,
  root: string,
  tree: Worktree,
  taken: string | null,
): Promise<TreeSurvey> {
  const path = tree.path ?? ``
  const branch = tree.branch ?? null
  const head = tree.head ?? null
  const keep = (why: string) => ({ path, branch, head, verdict: TreeVerdict.Keep, why })
  if (!path.startsWith(root) || path.includes(`/../`)) {
    return keep(`it is not under ${root}`)
  }
  const inUse = takenWhy(taken, path)
  if (inUse) return keep(inUse)
  if (branch && ODD_BRANCH.test(branch)) return keep(`its branch name is odd`)
  const pulls = branch
    ? await branchPulls(ports.exec, repo, branch).catch((error) => messageOf(error))
    : []
  if (typeof pulls === `string`) return keep(`its PRs could not be read: ${pulls}`)
  const open = pulls.find((pull) => pull.state === `OPEN`)
  if (open) return keep(`its PR #${open.number} is open`)
  if (!pulls.length) {
    const days = await commitAgeDays(ports, path)
    if (days === null) return keep(`it has no PR, and its last commit could not be read`)
    return keep(days >= IDLE_DAYS ? idleWhy(days) : `it has no PR`)
  }
  const ended = pulls.find((pull) => pull.headRefOid === head) ?? pulls[0]
  const dirty = await dirtyWhy(ports, main, path)
  if (dirty) return keep(dirty)
  if (head !== ended.headRefOid) {
    const count = await git(ports.exec, path, [
      `rev-list`,
      `--count`,
      `HEAD`,
      `--not`,
      `--remotes=origin`,
    ])
    if (!count.success) {
      return keep(`its unpushed commits could not be counted: ${outputTail(count)}`)
    }
    if (count.stdout.trim() !== `0`) {
      return keep(`it has commits that are neither on origin nor PR #${ended.number}'s head`)
    }
  }
  return {
    path,
    branch,
    head,
    verdict: TreeVerdict.Remove,
    why: `its PR #${ended.number} is ${ended.state.toLowerCase()}`,
  }
}

/** Why a sweep stopped at its signal. */
const STOPPING = `the dispatcher is stopping`

/**
 * The main checkout of `repo`, the folder its engine worktrees lie under and its linked worktrees;
 * or why they could not be read.
 */
async function linkedTrees(
  ports: SurveyPorts,
  repo: string,
): Promise<{ main: string; root: string; linked: Worktree[] } | { error: string }> {
  const name = repo.split(`/`)[1] ?? ``
  if (!name || /^\.+$/.test(name)) return { error: `${repo} names no repository` }
  const main = checkoutOf(repo)
  const list = await git(ports.exec, main, [`worktree`, `list`, `--porcelain`])
  if (!list.success) return { error: `no main checkout at ${main}: ${outputTail(list)}` }
  const root = join(install().codeRoot, `worktrees`, basename(main)) + `/`
  return { main, root, linked: parseWorktrees(list.stdout).slice(1) }
}

/**
 * The main checkout of `repo` and its linked worktrees, decided; or why they could not be read,
 * which is {@link STOPPING} once `signal` aborts between two worktrees.
 */
async function surveyRepo(
  ports: SurveyPorts,
  repo: string,
  active: readonly ActiveRun[],
  signal?: AbortSignal,
): Promise<{ main: string; trees: TreeSurvey[] } | { error: string }> {
  const found = await linkedTrees(ports, repo)
  if (`error` in found) return found
  const { main, root, linked } = found
  const taken = takenText(active)
  const trees: TreeSurvey[] = []
  for (const tree of linked) {
    if (signal?.aborted) return { error: STOPPING }
    trees.push(await surveyTree(ports, repo, main, root, tree, taken))
  }
  return { main, trees }
}

/** Removes the worktree `tree` decided to go, then its branch when it still points at its HEAD. */
async function removeTree(ports: CheckoutPorts, main: string, tree: TreeSurvey): Promise<string[]> {
  // No `--force`: git itself refuses a worktree with changes, or one that is locked.
  const removed = await git(ports.exec, main, [`worktree`, `remove`, tree.path])
  if (!removed.success) {
    return [`kept the worktree ${tree.path}: git did not remove it: ${outputTail(removed)}`]
  }
  const lines = [`removed the worktree ${tree.path}: ${tree.why}`]
  if (!tree.branch || !tree.head) return lines
  // The old value makes the delete atomic: a branch moved since the survey stays.
  const deleted = await git(ports.exec, main, [
    `update-ref`,
    `-d`,
    `refs/heads/${tree.branch}`,
    tree.head,
  ])
  lines.push(
    deleted.success
      ? `deleted the branch ${tree.branch}`
      : `kept the branch ${tree.branch}: ${outputTail(deleted)}`,
  )
  return lines
}

/** What {@link sweepWorktrees} needs: {@link SurveyPorts}, and the runs still going. */
export interface SweepDeps extends SurveyPorts {
  /** The running runs, with their logs; `null` when they could not be read. */
  active(): Promise<ActiveRun[] | null>
  /** The dispatcher's stop; without it the sweep runs to its end. */
  signal?: AbortSignal
}

/**
 * The daily sweep: in each repository's main checkout, removes every linked worktree whose PR is
 * merged or closed and that holds nothing worth keeping ({@link surveyTree}), with its local branch,
 * then runs `git worktree prune`. Each kept worktree is one line saying why. When the running runs
 * cannot be read, nothing is removed. A second sweep finds nothing left to do. Once `signal`
 * aborts, it stops before the next worktree it would survey or remove and before the next
 * repository, with one line; a removal already running finishes, branch and all. Never throws.
 */
export async function sweepWorktrees(deps: SweepDeps, completed?: () => void): Promise<string[]> {
  try {
    const active = await deps.active().catch(() => null)
    if (!active) return [`no worktree swept: the running runs could not be read`]
    const lines: string[] = []
    const stopped = () => {
      if (!deps.signal?.aborted) return false
      lines.push(`the worktree sweep stopped: ${STOPPING}`)
      return true
    }
    for (const repo of await deps.repos()) {
      if (stopped()) return lines
      const survey = await surveyRepo(deps, repo, active, deps.signal).catch((error) => ({
        error: messageOf(error),
      }))
      if (`error` in survey) {
        lines.push(`no worktree of ${repo} swept: ${survey.error}`)
        continue
      }
      for (const tree of survey.trees) {
        if (stopped()) return lines
        if (tree.verdict === TreeVerdict.Remove) {
          lines.push(...await removeTree(deps, survey.main, tree))
        } else lines.push(`kept the worktree ${tree.path}: ${tree.why}`)
      }
      const pruned = await git(deps.exec, survey.main, [`worktree`, `prune`])
      if (!pruned.success) {
        lines.push(`git worktree prune failed in ${survey.main}: ${outputTail(pruned)}`)
      }
    }
    if (!deps.signal?.aborted) completed?.()
    return lines
  } catch (error) {
    return [`the worktree sweep stopped: ${messageOf(error)}`]
  }
}

/**
 * For the daily report: each worktree under the worktrees folder with no commit for
 * {@link IDLE_DAYS} days and no PR, as `the worktree <path>: <why>`, and each repository whose
 * worktrees could not be read. Only a worktree that old is looked up on GitHub, and none has its
 * status read: the report has to finish within its unit's time limit. Reads only. Never throws.
 */
export async function idleWorktrees(ports: SurveyPorts): Promise<string[]> {
  try {
    const lines: string[] = []
    for (const repo of await ports.repos()) {
      try {
        const found = await linkedTrees(ports, repo)
        if (`error` in found) throw new Error(found.error)
        for (const { path = ``, branch } of found.linked) {
          if (!path.startsWith(found.root) || path.includes(`/../`)) continue
          if (branch && ODD_BRANCH.test(branch)) continue
          const days = await commitAgeDays(ports, path)
          if (days === null || days < IDLE_DAYS) continue
          const pulls = branch ? await branchPulls(ports.exec, repo, branch).catch(() => null) : []
          if (pulls?.length === 0) lines.push(`the worktree ${path}: ${idleWhy(days)}`)
        }
      } catch (error) {
        lines.push(`the worktrees of ${repo} could not be read: ${messageOf(error)}`)
      }
    }
    return lines
  } catch (error) {
    return [`the worktrees could not be read: ${messageOf(error)}`]
  }
}

/** The repositories the sweep covers: every registered project's, then the tooling ones. */
export async function sweptRepos(sql: postgres.Sql): Promise<string[]> {
  const projects = await readOwnProjects(sql)
  return [...new Set([...projects.map(({ repo }) => repo), ...install().toolingRepos])]
}

/**
 * The running runs on this host, each with its log read through `readEvents` (`null` when it
 * cannot be read), for the sweep; throws when the runs cannot be read.
 */
export async function runningRuns(
  sql: postgres.Sql,
  readEvents: (id: string) => Promise<string | null>,
): Promise<ActiveRun[]> {
  const rows = await sql<{ id: string; cwd: string; provider: number }[]>`
    SELECT id, cwd, provider FROM runs WHERE status = ${RunStatus.Running}`
  return Promise.all(rows.map(async ({ id, cwd, provider }) => ({
    id,
    cwd,
    toolInput: await readToolInput(readEvents, id, provider),
  })))
}

/**
 * Before each pass, await any due sweep. Keep the last completion alongside the dispatcher's
 * scratch checkouts, so a restart skips the same work without needing wider file permissions.
 * A failed write loses the timestamp only on restart.
 */
export function dailyWorktreeSweep(deps: SweepDeps): () => Promise<string[]> {
  const path = join(deps.home, STATE_DIR, `pins`, `worktree-sweep.json`)
  let last: number | undefined
  return async () => {
    const lines: string[] = []
    if (last === undefined) {
      const read = await readJsonFile(runtimeFileSystem, path, {
        schema: type(`number.integer >= 0`),
      }).catch((error) => {
        lines.push(`could not read the last worktree sweep: ${messageOf(error)}`)
      })
      if (read?.kind === `ok`) last = read.value
    }
    const now = deps.now().getTime()
    if (last !== undefined && last <= now && now - last < SWEEP_EVERY_MS) return lines
    let completed = false
    const results = await sweepWorktrees(deps, () => completed = true)
    lines.push(...results)
    if (completed) {
      last = deps.now().getTime()
      await atomicWriteJson(runtimeFileSystem, path, last, { pid: processId() ?? 0, sequence: 0 })
        .catch((error) => lines.push(`could not save the last worktree sweep: ${messageOf(error)}`))
    }
    return lines
  }
}
