/**
 * The check before a live project's issue starts as new work (docs/engine-queue.md, step 7): a
 * merged pull request that references the issue may have done the work without a `Closes #n`
 * line, so the start's reason names it and the lead brief tells the run to verify and close the
 * issue before it implements anything (spy4x/ringmaster#606).
 *
 * @module
 */
import type { GitHub } from "./github.ts"

/** How the note on a start whose issue a merged pull request references begins. */
export const MERGED_REFERENCE = `a merged PR references it:`

/** The most pull requests the note names, so a busy issue keeps its reason short. */
export const REFERENCES_NAMED = 5

/** What {@link mergedReferenceNote} found: the reason's note and the pass's line, each or neither. */
export interface ReferenceCheck {
  /** `a merged PR references it: owner/repo#n, …`, or `null` when none does or the read failed. */
  note: string | null
  /** The pass's line for a failed read, or `null`. */
  line: string | null
}

/**
 * Reads the merged pull requests that reference `issue`. A failed read fails open: no note, so the
 * item starts as it did before this check, and a line for the pass's output.
 */
export async function mergedReferenceNote(
  github: Pick<GitHub, `mergedReferences`>,
  issue: string,
): Promise<ReferenceCheck> {
  try {
    const refs = await github.mergedReferences(issue)
    if (refs.length === 0) return { note: null, line: null }
    const named = refs.slice(0, REFERENCES_NAMED).join(`, `)
    const more = refs.length > REFERENCES_NAMED ? ` and ${refs.length - REFERENCES_NAMED} more` : ``
    return { note: `${MERGED_REFERENCE} ${named}${more}`, line: null }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { note: null, line: `merged references of ${issue} not read: ${why.slice(0, 300)}` }
  }
}

/**
 * The start's reason for `issue`: `why`, followed by the merged-reference note when the start is
 * `fresh` new work on a live project and a merged pull request references the issue. A start that
 * is not fresh reads nothing. `line` is the pass's line for a failed read, or `null`.
 */
export async function referencedReason(
  fresh: boolean,
  github: Pick<GitHub, `mergedReferences`>,
  issue: string,
  why: string,
): Promise<{ line: string | null; reason: string }> {
  if (!fresh) return { line: null, reason: why }
  const { note, line } = await mergedReferenceNote(github, issue)
  return { line, reason: note ? `${why}; ${note}` : why }
}
