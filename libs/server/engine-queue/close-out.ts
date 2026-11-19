/**
 * The close-out after merge on green merges a PR (docs/engine-queue.md, "Merge on green"), ported
 * from the old engine's `closeOut` and `removeWorktree` (`src/merge-ready.ts`). Each issue of the
 * PR loses its `in-progress` label and gets one comment naming the merge; the worktree that has the
 * PR's branch checked out, and the local branch, are removed when nothing in them is newer than the
 * merged head. Anything in doubt is kept: a kept worktree costs disk, a removed one can cost work.
 * It does not fast-forward the main checkout or run `after-merge`. Never throws; every outcome is a
 * line.
 *
 * @module
 */
import { join } from "@std/path"
import type { Exec, GitHub, MergeView } from "./github.ts"
import { ISSUE_REF, repoOf } from "./refs.ts"
import { git, outputTail, parseWorktrees } from "./rescue.ts"

/** The label a lead run's claim puts on its issue. */
export const IN_PROGRESS = `in-progress`

/** What the close-out needs to clean the checkouts: git, and the home the checkouts are in. */
export interface CheckoutPorts {
  exec: Exec
  home: string
}

/**
 * The issues of `pr`: those it closes on GitHub in its own repository, then `builtFor`, the issue
 * its queue item names, when it lives there too; each once. A closing issue in another repository
 * belongs to that repository's own work, so it is left out. Pure.
 */
export function prIssues(
  pr: string,
  closing: MergeView[`closingIssuesReferences`],
  builtFor: string | null,
): string[] {
  const repo = repoOf(pr)
  const refs = (closing ?? []).map((closed) =>
    `${closed.repository.owner.login}/${closed.repository.name}#${closed.number}`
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
 * comment already starts with it, so a second pass posts nothing. A failed read is one line and
 * writes nothing; a failed write is one line and the other write still goes.
 */
async function closeIssue(
  github: Pick<GitHub, `viewIssue` | `removeLabel` | `commentIssue`>,
  pr: string,
  issue: string,
): Promise<string[]> {
  const read = await github.viewIssue(issue).catch((error) => messageOf(error))
  if (typeof read === `string`) return [`${issue} not closed out: ${read}`]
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
  if (!read.comments.some((comment) => firstLines(comment.body) === body)) {
    lines.push(
      await github.commentIssue(issue, body).then(
        () => `commented the merge on ${issue}`,
        (error) => `${issue} got no merge comment: ${messageOf(error)}`,
      ),
    )
  }
  return lines
}

/** A branch name git would read as an option, or that names no single branch. */
const ODD_BRANCH = /^-|\s|\.\./

/**
 * Removes the worktree that has `branch` checked out in the main checkout of `pr`'s repository
 * (`<home>/sync/code/<name>`), then the local branch, then prunes. The worktree goes only when it is
 * not the main checkout, `git status --porcelain` is empty and its HEAD is the merged `head`; the
 * branch only when no worktree is kept and its tip is `head`. Every kept thing says why.
 */
async function cleanCheckout(
  ports: CheckoutPorts,
  pr: string,
  branch: string,
  head: string,
): Promise<string[]> {
  const name = repoOf(pr).split(`/`)[1]
  if (/^\.+$/.test(name)) return [`no checkout cleaned: ${name} names no repository`]
  if (ODD_BRANCH.test(branch)) return [`kept the branch ${branch.slice(0, 80)}: its name is odd`]
  const main = join(ports.home, `sync`, `code`, name)
  const list = await git(ports.exec, main, [`worktree`, `list`, `--porcelain`])
  if (!list.success) {
    return [`no checkout cleaned: no main checkout at ${main}: ${outputTail(list)}`]
  }
  const trees = parseWorktrees(list.stdout)
  const tree = trees.find((found) => found.branch === branch)
  const lines: string[] = []
  if (tree) {
    if (tree === trees[0]) {
      return [`kept the branch ${branch}: the main checkout has it checked out`]
    }
    const why = await keepWhy(ports, tree.path!, tree.head, head)
    if (why) return [`kept the worktree ${tree.path} and the branch ${branch}: ${why}`]
    const removed = await git(ports.exec, main, [`worktree`, `remove`, tree.path!])
    if (!removed.success) {
      return [
        `kept the branch ${branch}: the worktree ${tree.path} was not removed: ` +
        outputTail(removed),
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
  const pruned = await git(ports.exec, main, [`worktree`, `prune`])
  if (!pruned.success) lines.push(`git worktree prune failed in ${main}: ${outputTail(pruned)}`)
  return lines
}

/** Why the worktree at `path`, whose HEAD is `at`, must stay, or `null` when it may go. */
async function keepWhy(ports: CheckoutPorts, path: string, at: string | undefined, head: string) {
  if (at !== head) return `its HEAD is not the merged head`
  const status = await git(ports.exec, path, [`status`, `--porcelain`])
  if (!status.success) return `its status could not be read: ${outputTail(status)}`
  return status.stdout.trim() ? `it has uncommitted or untracked files` : null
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
