/**
 * Stale claims: `in-progress` issues nobody works on any more, which the queue may take again, as
 * the old engine's `staleClaims` and `resumable` decide (`src/agent-queue.ts`).
 *
 * @module
 */
import type { GitHub, Issue, PullRequest } from "./github.ts"
import { hasLabel } from "./plan.ts"

/** A claim with no new commit and no new claim this long is stale: anyone may resume its issue. */
export const STALE_CLAIM_MS = 24 * 3600_000

/** Whether `pr` works on issue `n`: it closes it, or its title or body names `#n`. */
export function worksOn(pr: PullRequest, n: number): boolean {
  if ((pr.closingIssuesReferences ?? []).some((ref) => ref.number === n)) return true
  return new RegExp(`(^|[^\\w/&])#${n}(?!\\d)|/issues/${n}(?!\\d)`).test(`${pr.title}\n${pr.body}`)
}

/**
 * The `in-progress` issues of `repo` (`owner/repo#n`) whose claim is stale at `now`: neither the
 * label nor a commit on an open pull request that works on the issue is newer than
 * {@link STALE_CLAIM_MS}. Comments do not count: the old engine posts them itself. Pull requests
 * and timelines are read only when such an issue exists; a `gh` error makes none stale (all of
 * them when the pull requests cannot be read, that issue when its timeline cannot).
 */
export async function staleClaims(
  github: GitHub,
  repo: string,
  issues: readonly Issue[],
  now: Date,
): Promise<string[]> {
  const claimed = issues.filter((issue) => hasLabel(issue, `in-progress`))
  if (claimed.length === 0) return []
  const prs = await github.openPullRequests(repo).catch(() => null)
  if (!prs) return []
  const since = now.getTime() - STALE_CLAIM_MS
  const stale: string[] = []
  for (const issue of claimed) {
    const ref = `${repo}#${issue.number}`
    const label = await github.inProgressSince(ref).catch(() => null)
    if (label === null) continue
    const last = prs.filter((pr) => worksOn(pr, issue.number))
      .flatMap((pr) => (pr.commits ?? []).map((commit) => Date.parse(commit.committedDate)))
      .reduce((latest, at) => Math.max(latest, at), label)
    // An unreadable commit date is NaN, and NaN is never older: the claim stays live.
    if (last < since) stale.push(ref)
  }
  return stale
}

/**
 * The issues whose `in-progress` label the queue may pass over: those the old engine's queue
 * claimed (`claimed`), and the focus repositories' stale claims that no running run works on.
 */
export function resumable(
  claimed: readonly string[],
  stale: readonly string[],
  running: readonly { issue: string | null }[],
): Set<string> {
  const busy = new Set(running.map((run) => run.issue))
  return new Set([...claimed, ...stale.filter((ref) => !busy.has(ref))])
}
