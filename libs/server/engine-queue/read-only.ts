/**
 * The GitHub port of a dry pass (`dryTick`, docs/queue-dispatch.md, "Dry run"): reads go through,
 * every other method is refused before it reaches `gh`. Also the GitHub port of a pass that stops
 * at a signal ({@link stoppingGitHub}), which refuses the reads instead, and the port that notes a
 * failed call ({@link notingGitHub}).
 *
 * @module
 */
import type { GitHub } from "./github.ts"
import { DiagnosticError } from "./failure.ts"
import { mergeRefused } from "./merge-green.ts"

/**
 * Every method of {@link GitHub} that only reads. A method missing here is refused, so a write
 * added to {@link GitHub} later is refused too.
 */
export const GITHUB_READS = [
  `listIssues`,
  `latestReopens`,
  `listMilestones`,
  `viewIssue`,
  `openBlockedBy`,
  `blockerLists`,
  `parent`,
  `isOpenIssue`,
  `isOpen`,
  `labelledSince`,
  `claimActivity`,
  `waitingIssues`,
  `waitingPulls`,
  `waitingPull`,
  `ownOpenPulls`,
  `repoName`,
  `defaultBranch`,
  `defaultTip`,
  `defaultTips`,
  `repoIdentity`,
  `gateView`,
  `gateViews`,
  `closes`,
  `issueState`,
  `prState`,
  `prStates`,
  `prHeads`,
  `blockerStates`,
  `mergedReferences`,
  `labelHistory`,
  `ownerChanges`,
  `mergeView`,
  `pullBase`,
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
  `openTrainPulls`,
  `allowsMergeCommit`,
  `tagContains`,
  `workflowsGained`,
  `migrationsGained`,
  `overlaps`,
  `commitsBehind`,
  `branchTip`,
  `compareCommits`,
  `allOpenIssueTexts`,
  `ownIssueThreads`,
] as const satisfies readonly (keyof GitHub)[]

/** Every method of {@link GitHub} that changes something on GitHub. */
export const GITHUB_WRITES = [
  `dropWip`,
  `mergePull`,
  `commentPull`,
  `closePull`,
  `deleteBranch`,
  `rerunFailed`,
  `closeIssue`,
  `createIssue`,
  `ensureLabels`,
  `addLabel`,
  `removeLabel`,
  `linkBlockedBy`,
  `commentIssue`,
  `createPull`,
  `redeliverPull`,
  `redeliverMain`,
  `redeliverTag`,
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

/**
 * `github` that calls `noted` when a merge or a method on {@link GITHUB_READS} rejects, with whether
 * it was GitHub refusing a merge for the PR ({@link mergeRefused}). The caller still gets the same
 * rejection, and every other method passes through untouched.
 */
export function notingGitHub(github: GitHub, noted: (refused: boolean) => void): GitHub {
  const reads = new Set<string | symbol>(GITHUB_READS)
  return new Proxy(github, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver)
      if (!reads.has(key) && key !== `mergePull`) return value
      return async (...args: unknown[]) => {
        try {
          return await Reflect.apply(value as (...args: unknown[]) => unknown, target, args)
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          noted(key === `mergePull` && mergeRefused(text))
          throw error
        }
      }
    },
  })
}
