/**
 * The cause of a queued item's lead run (`runs.cause`, docs/engine-report.md), the old engine's
 * `followUpCause` (spy4x/ringmaster-prototype `src/follow-ups.ts`) on the new engine's inputs. A live
 * project's stopped merge is always a watch that stopped, so the old rule's `conflict` and `red-ci`
 * readings of a stop's reason never apply here: merge on green records those itself.
 *
 * @module
 */
import type { FollowUpCause } from "@domain/engine"
import type { MergeRun } from "./wakes.ts"

/**
 * Why the tick starts a lead run on an item: `merge` when it finishes a merge whose checks went
 * green with steps after it, `merge-stopped` when its merge stopped, `handoff` when it carries a
 * parked run's handoff, and null for a fresh item, in that order.
 */
export function followUpCause(
  mergeRun: MergeRun | undefined,
  handoff: string | undefined,
): FollowUpCause | null {
  if (mergeRun) return mergeRun.after ? `merge` : `merge-stopped`
  return handoff ? `handoff` : null
}
