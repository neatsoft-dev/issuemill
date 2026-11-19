/**
 * Merge on green (docs/engine-queue.md, "Merge on green"): after a tick has committed, the
 * dispatcher merges the gate-passed PRs the sweep found, without a lead run. This code merges to
 * the owner's repositories unattended, so every doubt holds the PR until the next sweep. Each PR is
 * read fresh right before its merge, and {@link verdict} decides on that read alone. Outcomes are
 * log lines: nothing throws out of a pass, and one PR's failure never stops the next.
 *
 * @module
 */
import { OWNER } from "@server/engine-waiting/classify.ts"
import { type GatePassed, gatePassedHead } from "./gate-sweep.ts"
import type { GitHub, MainCommit, MergeView } from "./github.ts"
import type { Inputs } from "./mirror.ts"
import { closeNarrowed } from "./narrowed.ts"
import { type Decision, DecisionKind, type QueueItem } from "./queue.ts"
import { projectOf, repoOf } from "./refs.ts"
import { guard, oneLine, type StarterDeps } from "./starter.ts"

/** What starts every line merge on green logs. */
const SOURCE = `merge-green`

/** The title prefix of a pull request that is not ready; CI runs only its `wip` check. */
const WIP = `[WIP]`

/** The end of the name of the one check a `[WIP]` title runs. */
const WIP_CHECK = `/wip`

/** The conclusions of a check that passed. */
const GREEN = [`SUCCESS`, `NEUTRAL`, `SKIPPED`]

/** The combined state of a commit whose checks all passed. */
export const MAIN_GREEN = `SUCCESS`

/** The combined states of a commit whose checks have not finished. */
export const UNFINISHED: readonly string[] = [`PENDING`, `EXPECTED`]

/** The combined states of a commit whose checks failed. */
export const RED: readonly string[] = [`FAILURE`, `ERROR`]

/** The checks a repository needs green by name, because GitHub does not enforce them there. */
export const REQUIRED_CHECKS: ReadonlyMap<string, readonly string[]> = new Map([
  [`spy4x/ringmaster-next`, [`ci/woodpecker/pr/ci`, `ci/woodpecker/pr/ci-browser`]],
])

/** A gate-passed PR the dispatcher may merge. */
export interface MergeCandidate extends GatePassed {
  /** Whether its item is the fix issue of its repository's red main. */
  fixesRedMain: boolean
  /**
   * The issue of the queue item whose stored `merge` entries name this PR: the issue a run built it
   * for, or `null` when no item names it. Only this issue may be closed as narrowed (`narrowed.ts`).
   */
  builtFor: string | null
}

/**
 * The PRs of `found` this pass may merge: none while paused, and only those of a project off shadow
 * mode whose item no running run holds and no run is about to hold, which a `start` or `continue`
 * decision of this pass says. `items` are the queue's rows, read for {@link MergeCandidate.builtFor}.
 */
export function mergeCandidates(
  found: readonly GatePassed[],
  inputs: Pick<Inputs, `paused` | `running` | `redMains`>,
  live: ReadonlySet<string>,
  decisions: readonly Decision[],
  items: Iterable<Pick<QueueItem, `issue` | `merges`>> = [],
): MergeCandidate[] {
  if (inputs.paused) return []
  const starting = new Set(
    decisions.filter(({ kind }) => kind === DecisionKind.Start || kind === DecisionKind.Continue)
      .map(({ issue }) => issue),
  )
  const rows = [...items]
  const builtFor = (pr: string) =>
    rows.find(({ merges }) => merges?.some((merge) => merge.pr === pr))?.issue ?? null
  return found
    .filter(({ item }) =>
      live.has(projectOf(item)) && !starting.has(item) &&
      !inputs.running.some((run) => run.issue === item)
    )
    .map((pr) => ({
      ...pr,
      fixesRedMain: inputs.redMains.some((main) => main.issue === pr.item),
      builtFor: builtFor(pr.pr),
    }))
}

/** What {@link verdict} tells merge on green to do. */
export enum MergeAct {
  Hold = 1,
  DropWip,
  Merge,
}

/** The decision on one PR. */
export type Verdict =
  | { act: MergeAct.Hold; why: string }
  | { act: MergeAct.DropWip; title: string }
  | { act: MergeAct.Merge }

/** The default branch as read for this PR, or why it could not be read. */
export type MainRead = { commits: readonly MainCommit[] } | { error: string }

const hold = (why: string): Verdict => ({ act: MergeAct.Hold, why })

/** Why the checks on the PR's head hold it, or `null` when they allow the merge. */
function checksHold(repo: string, rollup: NonNullable<MergeView[`statusCheckRollup`]>) {
  if (rollup.length === 0) return `its head has no checks`
  const checks = rollup.map((check) => ({
    name: check.name ?? check.context ?? ``,
    green: GREEN.includes(check.conclusion ?? check.state ?? ``),
  }))
  if (checks.every(({ name }) => name.endsWith(WIP_CHECK))) return `only its wip check ran`
  const notGreen = checks.filter(({ green }) => !green).length
  if (notGreen > 0) return `${notGreen} check(s) are not green`
  const missing = (REQUIRED_CHECKS.get(repo) ?? []).filter((required) =>
    !checks.some(({ name, green }) => name === required && green)
  )
  return missing.length > 0 ? `${missing.join(` and `)} not green` : null
}

/**
 * Why the default branch holds the PR, or `null` when it allows the merge. The newest commit with a
 * finished rollup decides, so a newer one still running does not hold it. A red main lets only its
 * fix issue through, and a main that says nothing holds every PR.
 */
function mainHold(main: MainRead, fixesRedMain: boolean): string | null {
  if (`error` in main) return `main could not be read: ${main.error}`
  for (const { oid, state } of main.commits) {
    if (state === null || UNFINISHED.includes(state)) continue
    if (state === MAIN_GREEN) return null
    if (RED.includes(state)) return fixesRedMain ? null : `main is red at ${oid.slice(0, 7)}`
    return `main reports ${state} at ${oid.slice(0, 7)}`
  }
  return `no commit of main has finished checks`
}

/**
 * What to do with `pr`, from a fresh read of it and of its repository's default branch. The checks
 * run in the order of the table in docs/engine-queue.md, and the first that applies decides. Pure.
 */
export function verdict(pr: MergeCandidate, view: MergeView, main: MainRead): Verdict {
  if (view.author?.login !== OWNER) return hold(`its author is not ${OWNER}`)
  if (view.state !== `OPEN`) return hold(`it is ${view.state}`)
  if (view.headRefOid !== pr.head) return hold(`its head moved after the gate`)
  if (gatePassedHead(view.comments ?? []) !== view.headRefOid) {
    return hold(`its head has no passed gate`)
  }
  if (view.isDraft) return hold(`it is a draft`)
  if (view.mergeable !== `MERGEABLE`) return hold(`GitHub says it is ${view.mergeable}`)
  if (view.title.startsWith(WIP)) {
    const title = view.title.slice(WIP.length).trim()
    return title ? { act: MergeAct.DropWip, title } : hold(`its title is only ${WIP}`)
  }
  const why = checksHold(repoOf(pr.pr), view.statusCheckRollup ?? []) ??
    mainHold(main, pr.fixesRedMain)
  return why ? hold(why) : { act: MergeAct.Merge }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** What merge on green needs from the machine. */
export interface MergeDeps extends Pick<StarterDeps, `oldEngineState`> {
  github: GitHub
  log(line: string): void
}

/**
 * Reads `pr` fresh, decides and acts on it, and answers its log lines: the outcome, then after a
 * merge one per narrowed issue it closed or could not (`narrowed.ts`). A failure throws, for
 * {@link mergeGreen} to log.
 */
async function settlePull(pr: MergeCandidate, deps: MergeDeps): Promise<string[]> {
  const view = await deps.github.mergeView(pr.pr)
  const main: MainRead = await deps.github.mainCommits(repoOf(pr.pr)).then(
    (commits) => ({ commits }),
    (error) => ({ error: messageOf(error) }),
  )
  const decided = verdict(pr, view, main)
  if (decided.act === MergeAct.Hold) return [`${pr.pr} held: ${decided.why}`]
  if (decided.act === MergeAct.DropWip) {
    // The new title starts the full pipeline, so the merge waits for a later sweep to see it green.
    await deps.github.dropWip(pr.pr, decided.title)
    return [`${pr.pr} dropped ${WIP}, the full pipeline runs next`]
  }
  await deps.github.mergePull(pr.pr, pr.head)
  const merged = `${pr.pr} merged at ${pr.head.slice(0, 7)}`
  return [merged, ...await closeNarrowed(deps.github, pr.pr, pr.builtFor, view.body)]
}

/**
 * Acts on `candidates` one after another, after the tick has committed. A pass without one reads
 * nothing. The old engine's state is read once: while it may be running this pass merges nothing,
 * because two engines must never merge at once. Each PR logs one line, and a merged one also a
 * line per narrowed issue it closed or could not. Never throws.
 */
export async function mergeGreen(
  candidates: readonly MergeCandidate[],
  deps: MergeDeps,
): Promise<void> {
  if (candidates.length === 0) return
  const refused = await guard(deps)
  if (refused) {
    return deps.log(oneLine(`${SOURCE}: refused ${candidates.length} PR(s): ${refused}`))
  }
  for (const pr of candidates) {
    const failed = (error: unknown) => [`${pr.pr} failed: ${messageOf(error)}`]
    const lines = await settlePull(pr, deps).catch(failed)
    for (const line of lines) deps.log(oneLine(`${SOURCE}: ${line}`))
  }
}
