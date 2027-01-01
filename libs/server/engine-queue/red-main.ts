/**
 * The shadow tick records one fix issue and one alert per red streak (docs/queue-main.md).
 * The tick reads the mirror and writes the rows. Nothing here files or sends.
 *
 * @module
 */
import { type Decision, DecisionKind } from "./queue.ts"

/** One red main: as the mirror holds it, or as the tick recorded it in `tick_red_mains`. */
export interface RedMain {
  /** `owner/repo`. */
  repo: string
  /** The pipeline that opened the streak. */
  pipeline: number
  /** The streak's fix issue, `owner/repo#n`, or `null` while it has none. */
  issue: string | null
  /** The dispatcher owns this recorded streak even after the project leaves Live. */
  live?: boolean
}

/** What {@link streakStep} answers. */
export interface StreakStep {
  decisions: Decision[]
  /** The rows to insert or update in `tick_red_mains`. */
  write: RedMain[]
  /** The repositories whose row to delete: their main went green. */
  remove: string[]
}

/** What every red-main reason says about `main`, its fix issue last when it has one. */
const redReason = ({ repo, pipeline, issue }: RedMain) =>
  `main of ${repo} is red (pipeline ${pipeline})${issue ? `; fix issue ${issue}` : ``}`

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
): StreakStep => {
  const owned = new Set(recorded.filter((row) => row.live).map((row) => row.repo))
  return streakStep(
    shadowMains(mirrored, live).filter((row) => !owned.has(row.repo)),
    shadowMains(recorded, live).filter((row) => !row.live),
  )
}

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
 * ended, and with it the hold.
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
