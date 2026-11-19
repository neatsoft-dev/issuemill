/**
 * Why the engine started a follow-up run: a lead run after a park, to finish a merge, fix a
 * conflict or a red check, or continue a handoff (`runs.cause`, docs/engine-report.md). The old
 * engine's `FOLLOW_UP_CAUSES`, in the order its `followUpCause` checks them.
 */
export const FOLLOW_UP_CAUSES = [`merge`, `conflict`, `red-ci`, `merge-stopped`, `handoff`] as const

/** One of {@link FOLLOW_UP_CAUSES}. */
export type FollowUpCause = typeof FOLLOW_UP_CAUSES[number]
