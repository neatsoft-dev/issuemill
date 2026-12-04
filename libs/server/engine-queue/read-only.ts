/**
 * The GitHub port of a dry pass (`dryTick`, docs/engine-queue.md, "Dry run"): reads go through,
 * every write is refused before it reaches `gh`.
 *
 * @module
 */
import type { GitHub } from "./github.ts"

/** Every method of {@link GitHub} that changes something on GitHub. */
export const GITHUB_WRITES = [
  `dropWip`,
  `mergePull`,
  `commentPull`,
  `rerunFailed`,
  `closeIssue`,
  `createIssue`,
  `removeLabel`,
  `linkBlockedBy`,
  `commentIssue`,
  `createPull`,
  `redeliverPull`,
] as const satisfies readonly (keyof GitHub)[]

/**
 * `github` with each of {@link GITHUB_WRITES} answering a rejection that names it, so a dry pass
 * that would write fails instead; every read is `github`'s own.
 */
export function readOnlyGitHub(github: GitHub): GitHub {
  const writes = new Set<string | symbol>(GITHUB_WRITES)
  return new Proxy(github, {
    get(target, key, receiver) {
      if (!writes.has(key)) return Reflect.get(target, key, receiver)
      return () => Promise.reject(new Error(`a dry run writes nothing to GitHub: ${String(key)}`))
    },
  })
}
