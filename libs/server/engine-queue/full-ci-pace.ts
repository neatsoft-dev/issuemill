import { install } from "@server/engine-settings/install.ts"
import type { CiPipelines } from "./ci-flake.ts"
import { repoOf } from "./refs.ts"

/**
 * Share one queue snapshot across the merge sweep. The returned function answers with a reason
 * when held, or reserves the PR's workflows and returns undefined when it may proceed.
 *
 * A PR starts one workflow per required `ci/woodpecker/` check, at least one. Other required
 * checks (GitHub Actions ones such as `check` and `e2e (1/3)`) never use the shared
 * Woodpecker. A repository with nothing queued or admitted always proceeds. Concurrent callers
 * share the first read of the queue.
 */
export function fullCiPace(ci: CiPipelines) {
  const limit = install().ciPendingRepoLimit
  const counts = new Map<string, number>()
  // One read for every caller, including lanes that ask while the first read is in flight.
  let read: Promise<void> | undefined
  const readPending = async () => {
    const pending = await ci.pendingRepos?.().catch(() => null)
    for (const repo of pending ?? []) {
      const key = repo.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return async (pr: string, required: readonly string[]) => {
    await (read ??= readPending())
    const key = repoOf(pr).toLowerCase()
    const count = counts.get(key) ?? 0
    const n = Math.max(1, required.filter((name) => name.startsWith(`ci/woodpecker/`)).length)
    if (count > 0 && count + n > limit) {
      return `held: ${count} pending workflows and its ${n} would exceed the repository limit of ${limit}`
    }
    counts.set(key, count + n)
  }
}
