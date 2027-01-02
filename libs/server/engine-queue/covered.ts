/**
 * The check before a live project's issue starts as new work (docs/queue-pass.md, step 7):
 * someone already works on it when an open pull request of the repository owner's, updated in the
 * last 7 days, closes it, or when the owner's claim comment on it is fresh, though the issue has no
 * `in-progress` label (spy4x/issuemill#1336). Starting a lead run on it would only duplicate that
 * work. A pull request untouched for longer holds nothing, nor does one an ended run of the engine
 * on this issue opened, such as one a failed run left open. Nor does the engine's own bump pull
 * request (`library-unlink.ts`), which nobody would finish otherwise.
 *
 * @module
 */
import type { ClaimActivity, GitHub } from "./github.ts"
import type { EndedRun } from "./holds.ts"
import type { HoldCheck } from "./owner-held.ts"
import { bumpBranch, ISSUE_REF, pullFresh, repoOf } from "./refs.ts"
import { byOwner, isClaimComment } from "./stale.ts"

/** A claim comment holds its issue this long after it was written. */
export const CLAIM_HOLD_MS = 2 * 3600_000

/** How many closing pull requests a reason names before it counts the rest. */
const NAMED = 5

/**
 * The reason to skip an issue with this claim `activity` at `now`, or `null`. An open pull request
 * by the repository's owner that closes it holds it while it was updated within 7 days before `now`
 * ({@link pullFresh}). Else the newest claim comment ({@link isClaimComment}) younger than
 * {@link CLAIM_HOLD_MS} holds it. A pull request created, or a claim written, during one of
 * `ended`, this issue's ended runs, from its start to its end (or `now`), holds nothing, since that
 * run of the engine's own made it. A claim with an unreadable date holds nothing; a pull request
 * with an unreadable creation date still holds, bounded by the 7 days. The bump pull request of
 * `issue`, the one from its {@link bumpBranch} in its own repository, holds nothing.
 */
export function coveredReason(
  activity: ClaimActivity,
  ended: readonly Pick<EndedRun, `startedAt` | `endedAt`>[],
  now: Date,
  issue?: string,
): string | null {
  const [, repo, number] = ISSUE_REF.exec(issue ?? ``) ?? []
  const isBump = (pr: ClaimActivity[`closing`][number]) =>
    !!repo && pr.head === bumpBranch(number) &&
    repoOf(pr.ref).toLowerCase() === repo.toLowerCase()
  // NaN is inside no run, so a date that cannot be read is never the engine's own.
  const ours = (at: number) =>
    ended.some((run) => run.startedAt.getTime() <= at && at <= (run.endedAt ?? now).getTime())
  const pulls = activity.closing
    .filter((pr) =>
      pr.open && byOwner(pr.author) && pullFresh(pr.updatedAt, now) &&
      !ours(Date.parse(pr.createdAt)) && !isBump(pr)
    )
    .map((pr) => pr.ref)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (pulls.length > 0) {
    const more = pulls.length > NAMED ? ` and ${pulls.length - NAMED} more` : ``
    return `an open PR closes it: ${pulls.slice(0, NAMED).join(`, `)}${more}`
  }
  const claims = activity.comments.filter((comment) => isClaimComment(comment))
    .map((comment) => Date.parse(comment.at))
    // NaN is never younger, so an unreadable date holds nothing.
    .filter((at) => now.getTime() - at < CLAIM_HOLD_MS && !ours(at))
  if (claims.length === 0) return null
  const newest = Math.max(...claims)
  const until = new Date(newest + CLAIM_HOLD_MS).toISOString()
  return `another session claimed it at ${new Date(newest).toISOString()}; held until ${until}`
}

/**
 * Reads the claim activity of `ref` and tells whether to skip it ({@link coveredReason}). A failed
 * read fails open: no reason, so the item starts as it did before this check, and a line for the
 * pass's output.
 */
export async function coveredHold(
  github: Pick<GitHub, `claimActivity`>,
  ref: string,
  ended: readonly EndedRun[],
  now: Date,
): Promise<HoldCheck> {
  try {
    return { reason: coveredReason(await github.claimActivity(ref), ended, now, ref), line: null }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { reason: null, line: `claim activity of ${ref} not read: ${why.slice(0, 300)}` }
  }
}
