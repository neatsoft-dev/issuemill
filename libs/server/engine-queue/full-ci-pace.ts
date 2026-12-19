import { install } from "@server/engine-settings/install.ts"
import type { CiPipelines } from "./ci-flake.ts"
import { repoOf } from "./refs.ts"

/**
 * Share one queue snapshot across the merge sweep. The returned function answers with a reason
 * when held, or reserves one workflow and returns undefined when the PR may proceed.
 */
export function fullCiPace(ci: CiPipelines) {
  const limit = install().ciPendingRepoLimit
  const counts = new Map<string, number>()
  let read = false
  return async (pr: string) => {
    if (!read) {
      read = true
      const pending = await ci.pendingRepos?.().catch(() => null)
      for (const repo of pending ?? []) {
        const key = repo.toLowerCase()
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    const key = repoOf(pr).toLowerCase()
    const count = counts.get(key) ?? 0
    if (count > limit) {
      return `held: ${count} pending workflows exceed the repository limit of ${limit}`
    }
    counts.set(key, count + 1)
  }
}
