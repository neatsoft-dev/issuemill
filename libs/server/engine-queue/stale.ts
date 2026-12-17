/**
 * Stale claims: `in-progress` issues nobody works on any more, which the queue may take again, as
 * the old engine's `staleClaims` and `resumable` decide (`src/agent-queue.ts`).
 *
 * @module
 */
import { install } from "@server/engine-settings/install.ts"
import type { ClaimActivity, GitHub, Issue, PullRequest } from "./github.ts"
import { hasLabel } from "./plan.ts"

/** A claim with no new commit and no new claim this long is stale: anyone may resume its issue. */
export const STALE_CLAIM_MS = 24 * 3600_000

/** The owner's claim comment keeps a claim live this long ({@link isClaimComment}). */
export const CLAIM_COMMENT_MS = 48 * 3600_000

/** Whether `pr` works on issue `n`: it closes it, or its title or body names `#n`. */
export function worksOn(pr: PullRequest, n: number): boolean {
  if ((pr.closingIssuesReferences ?? []).some((ref) => ref.number === n)) return true
  return new RegExp(`(^|[^\\w/&])#${n}(?!\\d)|/issues/${n}(?!\\d)`).test(`${pr.title}\n${pr.body}`)
}

/** Words of a claim: "Working on it in <PR>. My session id is <id>.", or a lead's run id. */
const CLAIM_WORDS = /\bworking on it\b|\b(?:session|run) id\b/i

/**
 * Whether `comment` on the issue `ref` (`owner/repo#n`) claims it: the trusted login wrote it,
 * whatever the case of the login, in a claim's words. Nobody else's comment counts.
 */
export function isClaimComment(ref: string, comment: ClaimActivity[`comments`][number]): boolean {
  return byOwner(ref, comment.author) && CLAIM_WORDS.test(comment.body)
}

/** Only the trusted login can claim work, including in an organisation repository. */
export function byOwner(_ref: string, login: string | null): boolean {
  return login?.toLowerCase() === install().owner.toLowerCase()
}

/**
 * Whether the timeline of the issue `ref` keeps its claim live at `now`: a commit on an open pull
 * request the trusted login opened that references it, in any repository, within
 * {@link STALE_CLAIM_MS}, or a claim comment within {@link CLAIM_COMMENT_MS}. Commits of a merged or
 * closed pull request, of anyone else's, or dated after `now` do not count.
 */
export function liveActivity(ref: string, activity: ClaimActivity, now: Date): boolean {
  // An unreadable date is NaN, and NaN is never older: the claim stays live.
  const newer = (at: string, ms: number) => !(Date.parse(at) < now.getTime() - ms)
  return activity.pulls.some((pr) =>
    pr.open && byOwner(ref, pr.author) && pr.committedAt !== null &&
    newer(pr.committedAt, STALE_CLAIM_MS) && !(Date.parse(pr.committedAt) > now.getTime())
  ) || activity.comments.some((c) => isClaimComment(ref, c) && newer(c.at, CLAIM_COMMENT_MS))
}

/**
 * The `in-progress` issues of `repo` (`owner/repo#n`) whose claim is stale at `now`: neither the
 * label, a commit on an open pull request of `repo` that works on the issue, nor a commit on an open
 * pull request the owner opened that references it from any repository is newer than
 * {@link STALE_CLAIM_MS} ({@link liveActivity}), and no
 * claim comment ({@link isClaimComment}) is newer than {@link CLAIM_COMMENT_MS}. Pull requests and
 * timelines are read only when such an issue exists; a `gh` error makes none stale (all of them
 * when the pull requests cannot be read, that issue when its timeline cannot).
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
    if (!(last < since)) continue
    // Read only for a claim the label and the repository's pull requests leave stale.
    const activity = await github.claimActivity(ref).catch(() => null)
    if (activity && !liveActivity(ref, activity, now)) stale.push(ref)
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
