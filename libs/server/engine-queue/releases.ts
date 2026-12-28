/**
 * What the old engine's releases mean to the shadow tick (docs/queue-releases.md), ported from
 * `settleReleases` and `gather` in its `src/release.ts`: the queued releases it would hold, and each
 * stage a release reached. Pure: the tick reads the mirror and writes the rows, and nothing here
 * publishes, tags, pushes or reads a recipe.
 *
 * @module
 */
import { type Decision, DecisionKind, UNBLOCK } from "./queue.ts"
import { projectOf, repoOf } from "./refs.ts"

/** How long the oldest release of a chain waits for its unmerged siblings: the old `MAX_HOLD_MS`. */
export const MAX_HOLD_MS = 30 * 60 * 1000

/** One row of `engine_releases`, without its recipe. */
export interface MirroredRelease {
  id: number
  /** `owner/repo`. */
  repo: string
  /** `owner/repo#n`. */
  issue: string
  version: string | null
  /** As the old engine stored it: a stage this file does not know is ignored. */
  stage: string
  /** The release that publishes this one's change, once this one joined it. */
  joinedTo: number | null
  createdAt: Date
}

/** A row of the old queue with an `unblock:` source. */
export interface ChainItem {
  issue: string
  source: string
  /** It is `queued` or `claimed` and no release names it: it is yet to merge. */
  unmerged: boolean
}

/** One stage of one release, as `tick_release_steps` holds it. */
export interface ReleaseStep {
  releaseId: number
  stage: string
}

/** What {@link releaseSteps} answers. */
export interface ReleaseSteps {
  decisions: Decision[]
  /** The rows to add to `tick_release_steps`. */
  write: ReleaseStep[]
}

/** The stages a release walks, in order. */
const PATH = [`queued`, `bump-pr`, `checks`, `tag-build`, `publish`, `done`]
/** The stages that make a release the one in flight in its repository. */
const IN_FLIGHT = [`bump-pr`, `checks`, `tag-build`, `publish`]
/** The stages outside {@link PATH}: each is recorded as itself, and ends the walk. */
const OFF_PATH = [`joined`, `failed`, `resolved`]

/** A release as a reason names it: its version, else its issue. */
const named = ({ version, issue }: MirroredRelease) => version ?? `for ${issue}`

/** The root `release` waits for while a sibling of its repository is unmerged, or `null`. */
function chainRoot(
  release: MirroredRelease,
  chain: readonly ChainItem[],
  now: Date,
): string | null {
  const root = chain.find((item) => item.issue === release.issue)?.source
  if (!root?.startsWith(UNBLOCK) || release.version) return null
  if (now.getTime() - release.createdAt.getTime() >= MAX_HOLD_MS) return null
  const waiting = chain.some((item) =>
    item.unmerged && item.source === root && repoOf(item.issue) === release.repo
  )
  return waiting ? root.slice(UNBLOCK.length) : null
}

/**
 * One `would_hold_release` row per held `queued` release, oldest first. A repository with a failed
 * or an in-flight release holds all of its queued ones, whichever is older. In a free repository
 * the oldest queued release takes the turn, so younger ones wait behind it even while its chain
 * holds it.
 */
export function heldReleases(
  releases: readonly MirroredRelease[],
  chain: readonly ChainItem[],
  now: Date,
): Decision[] {
  const oldest = [...releases].sort((a, b) => a.id - b.id)
  const busy = new Map<string, string>()
  for (const release of oldest) {
    if (release.stage !== `failed` || busy.has(release.repo)) continue
    busy.set(release.repo, `release ${named(release)} failed and is not resolved`)
  }
  for (const release of oldest) {
    if (!IN_FLIGHT.includes(release.stage) || busy.has(release.repo)) continue
    busy.set(release.repo, `release ${named(release)} is in flight (${release.stage})`)
  }
  const held: Decision[] = []
  for (const release of oldest) {
    if (release.stage !== `queued`) continue
    const root = chainRoot(release, chain, now)
    const why = busy.get(release.repo) ??
      (root && `the other blockers of ${root} are unmerged`)
    if (!busy.has(release.repo)) {
      busy.set(release.repo, `the older queued release ${named(release)} goes first`)
    }
    if (!why) continue
    held.push({
      kind: DecisionKind.WouldHoldRelease,
      reason: `held release of ${release.repo}: ${why}`,
      project: projectOf(release.issue),
      issue: release.issue,
      rank: null,
      waitsOn: [],
    })
  }
  return held
}

/**
 * The stages of `release` to record, given those `recorded`. The mirror can lag behind the old
 * engine, so a release seen further along {@link PATH} than its furthest recorded stage records the
 * skipped stages too. A release that joined another, or left the path, never walked those stages,
 * so it records only the stage it shows now.
 */
function newStages(release: MirroredRelease, recorded: ReadonlySet<string>): string[] {
  const { stage } = release
  if (recorded.has(stage)) return []
  if (OFF_PATH.includes(stage)) return [stage]
  const at = PATH.indexOf(stage)
  if (at === -1) return []
  if (release.joinedTo !== null || OFF_PATH.some((off) => recorded.has(off))) return [stage]
  const furthest = PATH.findLastIndex((step) => recorded.has(step))
  return at > furthest ? PATH.slice(furthest + 1, at + 1) : [stage]
}

/**
 * Compares the mirrored releases with the steps already `recorded`: one `would_release_step` row and
 * one new step per stage not recorded yet, oldest release first.
 */
export function releaseSteps(
  releases: readonly MirroredRelease[],
  recorded: readonly ReleaseStep[],
): ReleaseSteps {
  const known = new Map<number, Set<string>>()
  for (const { releaseId, stage } of recorded) {
    known.set(releaseId, (known.get(releaseId) ?? new Set()).add(stage))
  }
  const step: ReleaseSteps = { decisions: [], write: [] }
  for (const release of [...releases].sort((a, b) => a.id - b.id)) {
    for (const stage of newStages(release, known.get(release.id) ?? new Set())) {
      step.write.push({ releaseId: release.id, stage })
      step.decisions.push({
        kind: DecisionKind.WouldReleaseStep,
        reason: `release of ${release.repo} reached ${stage}`,
        project: projectOf(release.issue),
        issue: release.issue,
        rank: null,
        waitsOn: [],
      })
    }
  }
  return step
}
