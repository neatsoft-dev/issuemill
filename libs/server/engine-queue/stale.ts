/**
 * Stale claims: `in-progress` issues nobody works on any more, which the queue may take again, as
 * the old engine's `staleClaims` and `resumable` decide (`src/agent-queue.ts`).
 *
 * @module
 */
import { pooledMap } from "@std/async"
import { install } from "@server/engine-settings/install.ts"
import { type ClaimActivity, type GitHub, type Issue, READ_POOL } from "./github.ts"
import { hasLabel } from "./plan.ts"

/** A claim with no new commit and no new claim this long is stale: anyone may resume its issue. */
export const STALE_CLAIM_MS = 24 * 3600_000

/** What one claim's reads answered is reused this long, unless its issue is updated. */
export const CLAIM_READ_MS = 3600_000

/** The owner's claim comment keeps a claim live this long ({@link isClaimComment}). */
export const CLAIM_COMMENT_MS = 48 * 3600_000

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

/** What GitHub answered about one claim, while the issue's `updatedAt` stayed the same. */
interface ClaimReads {
  updatedAt: string
  readAt: number
  label?: number
  activity?: ClaimActivity
}

/**
 * The reads of each `gh` client, by issue. The client's `claimActivity` function is the key: the
 * dispatcher wraps its one client in a new `stoppingGitHub` Proxy every pass, and that Proxy
 * hands out the same function until the pass is stopped.
 */
const claimReads = new WeakMap<GitHub[`claimActivity`], Map<string, ClaimReads>>()

/** Whether the claim on `issue` (`ref`) is stale at `now`. A failed read throws. */
async function isStale(github: GitHub, ref: string, issue: Issue, now: Date): Promise<boolean> {
  const memory = claimReads.get(github.claimActivity) ?? new Map<string, ClaimReads>()
  claimReads.set(github.claimActivity, memory)
  const { updatedAt } = issue
  let reads = memory.get(ref)
  if (reads?.updatedAt !== updatedAt || now.getTime() - reads.readAt >= CLAIM_READ_MS) {
    reads = { updatedAt, readAt: now.getTime() }
  }
  const since = now.getTime() - STALE_CLAIM_MS
  // Adding a label updates the issue, so an issue this old has a label this old.
  if (!(Date.parse(updatedAt) < since)) {
    reads.label ??= await github.inProgressSince(ref)
  }
  const labelLive = reads.label !== undefined && !(reads.label < since)
  if (!labelLive) reads.activity ??= await github.claimActivity(ref)
  memory.set(ref, reads)
  return !labelLive && !liveActivity(ref, reads.activity!, now)
}

/**
 * The `in-progress` issues of `repo` (`owner/repo#n`) whose claim is stale at `now`: neither the
 * label nor a commit on an open pull request the owner opened that references the issue, in any
 * repository, is newer than {@link STALE_CLAIM_MS}, and no claim comment ({@link isClaimComment})
 * is newer than {@link CLAIM_COMMENT_MS} ({@link liveActivity}). Only such issues are read, what
 * GitHub answers is reused for {@link CLAIM_READ_MS}, and a claim that cannot be read is not stale:
 * `onUnread` gets one line naming those.
 */
export async function staleClaims(
  github: GitHub,
  repo: string,
  issues: readonly Issue[],
  now: Date,
  onUnread?: (line: string) => void,
): Promise<string[]> {
  const claimed = issues.filter((issue) => hasLabel(issue, `in-progress`))
  const verdicts = await Array.fromAsync(pooledMap(READ_POOL, claimed, async (issue) => {
    const ref = `${repo}#${issue.number}`
    const stale = await isStale(github, ref, issue, now).catch(() => null)
    return { ref, number: issue.number, stale }
  }))
  const unread = verdicts.filter(({ stale }) => stale === null).map(({ number }) => `#${number}`)
  if (unread.length > 0) {
    onUnread?.(`${repo}: could not read the claims on ${unread.join(`, `)}; they stay claimed`)
  }
  return verdicts.filter(({ stale }) => stale).map(({ ref }) => ref)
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
