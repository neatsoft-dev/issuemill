/**
 * What a red main means to the shadow tick (docs/engine-queue.md), ported from the old engine's
 * `src/red-main.ts`: the merges it would hold, and the fix issue and alert it would send once per
 * red streak. Pure: the tick reads the mirror and writes the rows, and nothing here files or sends.
 *
 * @module
 */
import { type } from "arktype"
import { type Decision, DecisionKind } from "./queue.ts"
import { projectOf } from "./refs.ts"

/** One red main: as the mirror holds it, or as the tick recorded it in `tick_red_mains`. */
export interface RedMain {
  /** `owner/repo`. */
  repo: string
  /** The pipeline that opened the streak. */
  pipeline: number
  /** The streak's fix issue, `owner/repo#n`, or `null` while it has none. */
  issue: string | null
}

/** A queued or waiting item of the old engine with merges pending. */
export interface PendingMerge {
  issue: string
  /** `engine_queue.merges`, as the old engine stored it: untrusted. */
  merges: unknown
}

/** What {@link streakStep} answers. */
export interface StreakStep {
  decisions: Decision[]
  /** The rows to insert or update in `tick_red_mains`. */
  write: RedMain[]
  /** The repositories whose row to delete: their main went green. */
  remove: string[]
}

const Merge = type({ pr: `string` })

/** The PRs of `merges`: anything that is no list, and any entry without a string `pr`, gives none. */
export function pendingPrs(merges: unknown): string[] {
  if (!Array.isArray(merges)) return []
  return merges.flatMap((entry) => {
    const merge = Merge(entry)
    return merge instanceof type.errors ? [] : [merge.pr]
  })
}

/** What every red-main reason says about `main`, its fix issue last when it has one. */
const redReason = ({ repo, pipeline, issue }: RedMain) =>
  `main of ${repo} is red (pipeline ${pipeline})${issue ? `; fix issue ${issue}` : ``}`

/** The title of the old engine's urgent push for a new red streak of `repo` (`owner/repo`). */
export const redMainTitle = (repo: string) => `Red main: ${repo}`

const REPO = String.raw`[\w.-]+/[\w.-]+`
const IS_RED = String.raw`is red \(pipeline \d+\)(?:; fix issue \S+)?$`
const ALERTED = new RegExp(String.raw`^would alert: main of (${REPO}) ${IS_RED}`)
const RELEASED = new RegExp(String.raw`^would release merges: main of (${REPO}) is green$`)
const HELD = new RegExp(String.raw`^held merge of ((${REPO})#\d+): main of \2 ${IS_RED}`)

/** The `owner/repo` a `WouldAlert` reason names, or `null` for any other text. */
export const alertedRepo = (reason: string) => ALERTED.exec(reason)?.[1] ?? null

/** The `owner/repo` a `WouldRelease` reason names, or `null` for any other text. */
export const releasedRepo = (reason: string) => RELEASED.exec(reason)?.[1] ?? null

/**
 * The `owner/repo#n` a `WouldHoldMerge` reason holds, or `null` when the reason does not read so:
 * the PR comes from `engine_queue.merges`, which is untrusted, and only the part before its `#` was
 * ever checked.
 */
export const heldPr = (reason: string) => HELD.exec(reason)?.[1] ?? null

/**
 * The hold on the item `issue` whose pending merges are `prs`, or `null`: the old `heldBy`. The
 * first PR in a red repository holds it, unless that repository's fix issue is this item, so the
 * fix can land. A red repository with no fix issue yet exempts nobody.
 */
export function heldMerge(
  issue: string,
  prs: readonly string[],
  red: ReadonlyMap<string, RedMain>,
): Decision | null {
  for (const pr of prs) {
    const main = red.get(pr.split(`#`)[0])
    if (!main || main.issue === issue) continue
    return {
      kind: DecisionKind.WouldHoldMerge,
      reason: `held merge of ${pr}: ${redReason(main)}`,
      project: projectOf(issue),
      issue,
      rank: null,
      waitsOn: [],
    }
  }
  return null
}

/** The hold rows of `pending` while `mirrored` mains are red: at most one per item. */
export function heldMerges(
  pending: readonly PendingMerge[],
  mirrored: readonly RedMain[],
): Decision[] {
  const red = new Map(mirrored.map((main) => [main.repo, main]))
  return pending.flatMap(({ issue, merges }) => heldMerge(issue, pendingPrs(merges), red) ?? [])
}

/**
 * Whether `main` opens a streak the tick has not decided, given its `recorded` row. A different
 * pipeline does, and so does a recorded fix issue the mirror no longer shows: the old engine
 * restarts a streak on the same pipeline when its fix issue was closed over two hours ago. A
 * recorded row with no fix issue is the same streak, whatever fix issue the mirror shows now.
 */
function isNewStreak(main: RedMain, recorded: RedMain | undefined): boolean {
  if (!recorded || recorded.pipeline !== main.pipeline) return true
  return recorded.issue !== null && recorded.issue !== main.issue
}

/** The repository's name without its owner: `spy4x/seed` → `seed`. */
const shortName = (repo: string) => repo.slice(repo.indexOf(`/`) + 1)

/** Whether `repo` (`owner/repo`) belongs to one of the `live` projects. */
export const isLiveRepo = (repo: string, live: ReadonlySet<string>) => live.has(shortName(repo))

/** The rows of `mains` whose repository is in shadow mode. */
export const shadowMains = (mains: readonly RedMain[], live: ReadonlySet<string>) =>
  mains.filter((main) => !isLiveRepo(main.repo, live))

/** The rows of `mains` whose repository belongs to a live project. */
export const liveMains = (mains: readonly RedMain[], live: ReadonlySet<string>) =>
  mains.filter((main) => isLiveRepo(main.repo, live))

/**
 * {@link streakStep} for the shadow repositories only. A live repository's red main is the
 * engine's own (`live-red-main.ts`): its mirrored row is ignored, and its recorded row is neither
 * rewritten nor taken for a streak that went green.
 */
export const shadowStep = (
  mirrored: readonly RedMain[],
  recorded: readonly RedMain[],
  live: ReadonlySet<string>,
): StreakStep => streakStep(shadowMains(mirrored, live), shadowMains(recorded, live))

/** The fix-issue and alert decisions of the new streak of `main`. */
function newStreak(main: RedMain): Decision[] {
  const row = { project: shortName(main.repo), issue: main.issue, rank: null, waitsOn: [] }
  const why = redReason(main)
  return [
    { kind: DecisionKind.WouldFileFix, reason: `would file a fix issue: ${why}`, ...row },
    { kind: DecisionKind.WouldAlert, reason: `would alert: ${why}`, ...row },
  ]
}

/** The decision that ends the streak of `repo`: its main went green. */
const released = (repo: string): Decision => ({
  kind: DecisionKind.WouldRelease,
  reason: `would release merges: main of ${repo} is green`,
  project: shortName(repo),
  issue: null,
  rank: null,
  waitsOn: [],
})

/**
 * Compares the `mirrored` red mains with the streaks already `recorded`. A new streak records its
 * decisions whatever the mirror's `issue` and `alerted` say, because the mirror usually first shows
 * a streak after the old tick already filed and alerted in that same tick. A recorded repository
 * the mirror no longer shows went green: its row goes, and one decision records when the streak
 * ended, which the parity report reads as the end of the hold.
 */
export function streakStep(
  mirrored: readonly RedMain[],
  recorded: readonly RedMain[],
): StreakStep {
  const known = new Map(recorded.map((main) => [main.repo, main]))
  const red = new Set(mirrored.map((main) => main.repo))
  const remove = recorded.filter((main) => !red.has(main.repo)).map((main) => main.repo)
  const step: StreakStep = { decisions: remove.map(released), write: [], remove }
  for (const main of mirrored) {
    const row = known.get(main.repo)
    if (isNewStreak(main, row)) {
      step.decisions.push(...newStreak(main))
      step.write.push(main)
    } else if (row?.issue !== main.issue) {
      step.write.push(main)
    }
  }
  return step
}
