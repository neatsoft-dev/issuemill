/**
 * One lead per pull request and issue (spy4x/ringmaster-next#197): the tick starts no lead on a
 * queued item that a running run already works on under another reference. The old tick's
 * `sameWork` in `src/agent-run.ts` does the same, but fails open; this one skips on a failed read.
 *
 * @module
 */
import type { GitHub } from "./github.ts"
import type { RunningRun } from "./mirror.ts"
import { anotherRunWorks } from "./queue.ts"

/** Why an item is skipped when GitHub could not say what `ref` closes; the next pass reads again. */
export const unreadClosing = (ref: string) => `gh could not read what ${ref} closes`

/**
 * A check for one tick pass: why a queued `issue` may not start because a run in `running` works on
 * it, or `null`. A run works on it when its reference is the same in any letter case (GitHub ignores
 * case), when one of the two is a pull request that closes the other, or when both are pull requests
 * that close one issue. GitHub is read only when another run has an issue, and each reference at
 * most once per pass. A failed read may hide an overlap, so it skips the item, named in the reason,
 * unless another run is found to overlap anyway.
 */
export function otherRunOverlap(
  github: GitHub,
  running: readonly RunningRun[],
): (issue: string) => Promise<string | null> {
  const theirs = [...new Set(running.flatMap((run) => run.issue ?? []))]
  const reads = new Map<string, Promise<string[] | null>>()
  const closes = (ref: string) => {
    const key = ref.toLowerCase()
    if (!reads.has(key)) {
      const read = github.closes(ref).then((refs) => refs.map((closed) => closed.toLowerCase()))
      reads.set(key, read.catch(() => null))
    }
    return reads.get(key)!
  }
  return async (issue) => {
    const mine = issue.toLowerCase()
    const same = theirs.find((ref) => ref.toLowerCase() === mine)
    if (same) return anotherRunWorks(same)
    if (theirs.length === 0) return null
    const own = await closes(issue)
    let unread = own ? null : issue
    for (const ref of theirs) {
      const closed = await closes(ref)
      if (!closed) {
        unread ??= ref
        continue
      }
      const overlaps = closed.includes(mine) ||
        (own !== null && (own.includes(ref.toLowerCase()) || closed.some((c) => own.includes(c))))
      if (overlaps) return anotherRunWorks(ref)
    }
    return unread && unreadClosing(unread)
  }
}
