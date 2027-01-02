/**
 * The close-out of a narrowed issue (docs/queue-merge.md, "Merge on green"), ported from the old
 * engine's `narrowedScopeFinished` (`src/merge-ready.ts`). An issue narrowed to its first step,
 * whose later steps are issues of their own that start with `Step of <ref>`, stays open after its
 * PR merges, because that PR closes no issue on GitHub. Right after merge on green merges a PR,
 * this closes the issue the PR was built for when the PR finished its narrowed scope, with a
 * comment naming the PR. A PR's body is model-written, so a doubt keeps the issue open: closing
 * wrongly hides unfinished work. Never throws.
 *
 * @module
 */
import { install } from "@server/engine-settings/install.ts"
import type { CleanupFailure, CleanupOperation } from "./close-out.ts"
import type { GitHub, StepHit } from "./github.ts"
import { ISSUE_REF, refsIn, repoOf, stepOf, TEXT_MAX } from "./refs.ts"

/**
 * A line naming the issue says work is left when it has one of these anywhere: `Ref`, `Refs`,
 * `Part of`, `Partly`, `Partially` or a negated close such as `does not close` or `won't close`.
 * A false match only keeps the issue open, which is the safe error.
 */
const WORK_LEFT =
  /\brefs?\b|\bpart of\b|\bpartly\b|\bpartially\b|\bnot clos(?:e|es|ing)\b|\b(?:doesn|don|won)['’]t close\b/i

/** The lines of a PR's body, cut to {@link TEXT_MAX}. */
const linesOf = (body: string) => body.slice(0, TEXT_MAX).split(/\r\n|\r|\n/)

/**
 * Whether the merged PR whose body is `body` finished the narrowed issue `issue`: an issue by the
 * owner among `hits` has a later-step line naming it (the search only filters, {@link stepOf}
 * decides), and no line of `body` naming it says work is left ({@link WORK_LEFT}). A ref under
 * `listedAs`, the current name of `issue`'s repository, names it too; case is ignored, as on
 * GitHub. `issue` is never its own later step. Pure.
 */
export function scopeFinished(
  issue: string,
  body: string,
  hits: readonly StepHit[],
  listedAs: string,
): boolean {
  const repo = repoOf(issue)
  const own = [issue, `${listedAs}${issue.slice(repo.length)}`].map((ref) => ref.toLowerCase())
  const names = (refs: string[]) => refs.some((ref) => own.includes(ref.toLowerCase()))
  const narrowed = hits.some((hit) =>
    hit.author?.login === install().owner && `${repo}#${hit.number}` !== issue &&
    names(stepOf(hit.body ?? ``, `${repo}#${hit.number}`))
  )
  if (!narrowed) return false
  const naming = linesOf(body).filter((line) => names(refsIn(line, issue)))
  return naming.length > 0 && !naming.some((line) => WORK_LEFT.test(line))
}

/** The comment the close-out posts on `issue` as it closes it, naming the merged `pr`. */
export function closingComment(pr: string): string {
  const [, repo, n] = ISSUE_REF.exec(pr)!
  return `<!-- agent -->\nMerged https://github.com/${repo}/pull/${n} after the checks passed. ` +
    `It finished this issue's narrowed scope, and its later steps carry the rest.`
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Like {@link closeNarrowed}, also reporting whether the narrowed check is finished (`done`) and
 * the exact failing operation when an error kept the issue open. Normalizes line endings and trims
 * trailing newlines when checking for an existing closing comment. Never throws.
 */
export async function closeNarrowedDetailed(
  github: Pick<GitHub, `viewIssue` | `repoName` | `stepIssues` | `commentIssue` | `closeIssue`>,
  pr: string,
  issue: string | null,
  body: string | null | undefined,
): Promise<{ lines: string[]; done: boolean; failure: CleanupFailure | null }> {
  if (!issue || !body || issue === pr || repoOf(issue) !== repoOf(pr)) {
    return { lines: [], done: true, failure: null }
  }
  let operation: CleanupOperation = `viewIssue`
  try {
    const view = await github.viewIssue(issue)
    const owner = install().owner
    if (view.state !== `OPEN` || !view.url.includes(`/issues/`) || view.author.login !== owner) {
      return { lines: [], done: true, failure: null }
    }
    operation = `repoName`
    const listedAs = await github.repoName(repoOf(issue))
    operation = `stepIssues`
    const hits = await github.stepIssues(issue)
    if (!scopeFinished(issue, body, hits, listedAs)) {
      return { lines: [], done: true, failure: null }
    }
    const comment = closingComment(pr)
    const posted = view.comments.some(({ author, body }) =>
      author?.login === owner && body.replace(/\r\n|\r/g, `\n`).trimEnd() === comment
    )
    if (!posted) {
      operation = `commentIssue`
      await github.commentIssue(issue, comment)
    }
    operation = `closeIssue`
    await github.closeIssue(issue)
    return {
      lines: [`closed ${issue}: ${pr} finished its narrowed scope`],
      done: true,
      failure: null,
    }
  } catch (error) {
    const message = messageOf(error)
    return {
      lines: [`${issue} stays open: ${message}`],
      done: false,
      failure: { issue, operation, error: message },
    }
  }
}

/**
 * Closes `issue`, the issue of the queue item `pr` was built for, when `pr`, merged just now with
 * `body`, finished it ({@link scopeFinished}), with {@link closingComment}. Nothing else the body
 * names is ever closed, so a passing mention such as `Unblocks #5` closes nothing. A PR in another
 * repository, such as a library's, never finishes an issue: it only prepares the work. An issue
 * already closed or by someone else is left alone. Answers a line on success or failure.
 */
export async function closeNarrowed(
  github: Pick<GitHub, `viewIssue` | `repoName` | `stepIssues` | `commentIssue` | `closeIssue`>,
  pr: string,
  issue: string | null,
  body: string | null | undefined,
): Promise<string[]> {
  if (!issue || !body || issue === pr || repoOf(issue) !== repoOf(pr)) return []
  try {
    const view = await github.viewIssue(issue)
    const owner = install().owner
    if (view.state !== `OPEN` || !view.url.includes(`/issues/`) || view.author.login !== owner) {
      return []
    }
    const listedAs = await github.repoName(repoOf(issue))
    if (!scopeFinished(issue, body, await github.stepIssues(issue), listedAs)) return []
    const comment = closingComment(pr)
    const posted = view.comments.some(({ author, body }) =>
      author?.login === owner && body.replaceAll(`\r\n`, `\n`) === comment
    )
    if (!posted) await github.commentIssue(issue, comment)
    await github.closeIssue(issue)
    return [`closed ${issue}: ${pr} finished its narrowed scope`]
  } catch (error) {
    return [`${issue} stays open: ${messageOf(error)}`]
  }
}
