/**
 * The GitHub port of a dry pass (`dryTick`, docs/engine-queue.md, "Dry run"): reads go through,
 * every other method is refused before it reaches `gh`. Also the GitHub port of a pass that stops
 * at a signal ({@link stoppingGitHub}), which refuses the reads instead.
 *
 * @module
 */
import type { GitHub } from "./github.ts"
import { DiagnosticError } from "./failure.ts"

/**
 * Every method of {@link GitHub} that only reads. A method missing here is refused, so a write
 * added to {@link GitHub} later is refused too.
 */
export const GITHUB_READS = [
  `listIssues`,
  `listMilestones`,
  `viewIssue`,
  `openBlockedBy`,
  `blockerLists`,
  `parent`,
  `subIssues`,
  `isOpenIssue`,
  `isOpen`,
  `openPullRequests`,
  `inProgressSince`,
  `claimActivity`,
  `waitingIssues`,
  `waitingPulls`,
  `waitingPull`,
  `ownOpenPulls`,
  `repoName`,
  `defaultBranch`,
  `defaultTip`,
  `repoIdentity`,
  `gateView`,
  `gateViews`,
  `closes`,
  `issueState`,
  `prState`,
  `prStates`,
  `blockerStates`,
  `namedPulls`,
  `mergedReferences`,
  `labelHistory`,
  `mergeView`,
  `mergeSnapshots`,
  `bumpView`,
  `pullFiles`,
  `mainCommits`,
  `mainFile`,
  `stepIssues`,
  `openIssueByTitle`,
  `closedIssueTexts`,
  `issueText`,
  `openIssueTexts`,
  `mergedPullTexts`,
  `pendingChecks`,
  `issueClosure`,
  `closingPulls`,
  `issueWithMarker`,
  `pullsOnBranch`,
  `openPullsTitled`,
  `tagContains`,
  `commitsBehind`,
  `allOpenIssueTexts`,
] as const satisfies readonly (keyof GitHub)[]

/** Every method of {@link GitHub} that changes something on GitHub. */
export const GITHUB_WRITES = [
  `dropWip`,
  `mergePull`,
  `commentPull`,
  `closePull`,
  `rerunFailed`,
  `closeIssue`,
  `reopenIssue`,
  `createIssue`,
  `removeLabel`,
  `linkBlockedBy`,
  `commentIssue`,
  `createPull`,
  `redeliverPull`,
  `triggerPipeline`,
  `postStatus`,
  `renameIssue`,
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

/**
 * `github` for a pass that stops at `signal` (the dispatcher's SIGTERM): once it has aborted, each
 * method on {@link GITHUB_READS} answers a rejection at once instead of running `gh`, so a pass
 * stops reading within one call. Every other method passes through untouched: a write is never
 * cut half-way, and one already running finishes.
 */
export function stoppingGitHub(github: GitHub, signal: AbortSignal): GitHub {
  const reads = new Set<string | symbol>(GITHUB_READS)
  return new Proxy(github, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (!signal.aborted || !reads.has(key)) return value
      return () =>
        Promise.reject(new DiagnosticError(`the dispatcher is stopping: ${String(key)} not read`))
    },
  })
}
