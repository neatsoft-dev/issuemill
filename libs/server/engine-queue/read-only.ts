/**
 * The GitHub port of a dry pass (`dryTick`, docs/engine-queue.md, "Dry run"): reads go through,
 * every other method is refused before it reaches `gh`.
 *
 * @module
 */
import type { GitHub } from "./github.ts"

/**
 * Every method of {@link GitHub} that only reads. A method missing here is refused, so a write
 * added to {@link GitHub} later is refused too.
 */
export const GITHUB_READS = [
  `listIssues`,
  `listMilestones`,
  `viewIssue`,
  `openBlockedBy`,
  `parent`,
  `isOpenIssue`,
  `isOpen`,
  `openPullRequests`,
  `inProgressSince`,
  `waitingIssues`,
  `waitingPulls`,
  `ownOpenPulls`,
  `repoName`,
  `repoIdentity`,
  `gateView`,
  `closes`,
  `issueState`,
  `prState`,
  `blockerStates`,
  `mergedReferences`,
  `labelHistory`,
  `mergeView`,
  `bumpView`,
  `mainCommits`,
  `mainFile`,
  `stepIssues`,
  `openIssueByTitle`,
  `pendingChecks`,
  `issueClosure`,
  `closingPulls`,
  `issueWithMarker`,
  `pullsOnBranch`,
] as const satisfies readonly (keyof GitHub)[]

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
 * `github` with each method off {@link GITHUB_READS} answering a rejection that names it, so a dry
 * pass that would write fails instead, whether the method is `github`'s own or inherited from a
 * class. Every read, every property that is no function (such as an absent `then`), and every
 * method that is exactly `Object.prototype`'s (`toString`, `valueOf`, `hasOwnProperty`) is
 * `github`'s own, so `String(github)` works.
 */
export function readOnlyGitHub(github: GitHub): GitHub {
  const reads = new Set<string | symbol>(GITHUB_READS)
  return new Proxy(github, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (reads.has(key) || typeof value !== `function`) return value
      if (value === Reflect.get(Object.prototype, key)) return value
      return () => Promise.reject(new Error(`a dry run writes nothing to GitHub: ${String(key)}`))
    },
  })
}
