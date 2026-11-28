/**
 * The step that ends "merging" (docs/engine-queue.md, "Merges that landed"): a parked run stores
 * the pull requests merge on green merges (`queue_items.merges`), and the walk skips its item as
 * merging while they are stored. Each pass reads their states from GitHub. Once none is open, or
 * one was closed unmerged, the entry is cleared and the item is queued for a lead with the reason
 * or, with nothing left to do, ends `done`. When every step left after the merge is a release
 * whose repository has a valid recipe ({@link RECIPE_PATH}), no lead is needed: one
 * `queue_releases` row per release is recorded and the item stays queued for the tick to cut it.
 * Only a live project's rows change; a read that fails changes nothing, so the next pass tries
 * again.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { handoffWith } from "./answered.ts"
import type { GitHub, PrState } from "./github.ts"
import type { Inputs } from "./mirror.ts"
import { type QueueItem, QueueStatus, type RunMerge } from "./queue.ts"
import { parseRecipe, type Recipe, RECIPE_PATH } from "./recipe.ts"
import { ISSUE_REF, projectOf, repoOf, TEXT_MAX } from "./refs.ts"
import type { Rows } from "./build.ts"

/** The reason of an item whose PRs merged with steps left after the merge. */
export const AFTER_MERGE = `its PRs merged; steps after the merge are left`

/** The reason of an item whose PRs merged and whose every step after them is a recorded release. */
export const RELEASE_RECORDED = `its PRs merged; the tick cuts its release`

/** The reason of an item whose PRs merged while its issue stays open. */
export const ISSUE_STILL_OPEN = `its PRs merged, but the issue is still open`

const CLOSED_UNMERGED = /^its PR \S+(, \S+)* was closed unmerged$/

/** The reason of an item one of whose PRs, `refs`, was closed unmerged. */
const closedUnmerged = (refs: readonly string[]) => `its PR ${refs.join(`, `)} was closed unmerged`

/**
 * The reason this step left on `item`, while the item is still queued on it, or `null`. The row
 * keeps it until a run settles the item, so a pass that cannot start it now starts it later with
 * the same reason.
 */
export function landedReason(item: QueueItem): string | null {
  const reason = item.reason
  if (item.status !== QueueStatus.Queued || reason === null) return null
  return reason === AFTER_MERGE || reason === ISSUE_STILL_OPEN || CLOSED_UNMERGED.test(reason)
    ? reason
    : null
}

/**
 * The queued items whose next run finishes a merge's `after` or `release` steps ({@link
 * AFTER_MERGE}). Like the old engine's `merge_after`, no project limit holds such a run back, and
 * neither its closed issue nor its plan drops it.
 */
export const afterMerge = (rows: Rows): string[] =>
  [...rows.items.values()].filter((item) => landedReason(item) === AFTER_MERGE)
    .map((item) => item.issue)

/**
 * The issues of `live` projects with a release in `queue_releases` whose stage is not `done`,
 * `failed` or `resolved`: the tick cuts it, so the walk skips them as releasing and the plan keeps
 * them, like the old engine's `RELEASING`.
 */
export async function unfinishedReleases(
  tx: postgres.TransactionSql,
  live: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await tx<{ issue: string }[]>`
    SELECT DISTINCT issue FROM queue_releases WHERE stage NOT IN ('done', 'failed', 'resolved')
     ORDER BY issue`
  return rows.map((row) => row.issue).filter((issue) => live.has(projectOf(issue)))
}

/** A release to record: the merged PR `source` asked for it. */
interface NewRelease {
  source: string
  level: NonNullable<RunMerge[`release`]>
  recipe: Recipe
  after: string | null
}

/** What one item's row becomes, and the releases to record with it. */
interface Landing {
  status: QueueStatus
  reason: string
  handoff: string | null
  releases: NewRelease[]
}

const list = (refs: readonly string[]) => refs.join(`, `) || `none`

/**
 * The handoff section of `entries` whose PRs merged, with what each leaves to do. A release says
 * why the tick does not cut it (`recipe` is the reason) or that its recipe tells how.
 */
function afterSection(
  entries: readonly RunMerge[],
  recipeOf: (entry: RunMerge) => Recipe | string | undefined,
): string {
  const release = (entry: RunMerge) => {
    const recipe = recipeOf(entry)
    const cut = `cut a ${entry.release} release of ${repoOf(entry.pr)}`
    return typeof recipe === `string`
      ? `${cut} by hand (the tick cannot: ${recipe})`
      : `${cut} by its recipe ${RECIPE_PATH}`
  }
  const lines = entries.map((entry) => {
    const steps = [entry.after, entry.release && release(entry)].filter(Boolean)
    return `- ${entry.pr}: ${steps.join(`; `) || `merged, nothing after it`}`
  })
  return [`## After the merge`, `The tick saw these PRs merged. Do what each one leaves:`, ...lines]
    .join(`\n\n`)
}

/** The stored merges of `item`, checked: a list of entries, each naming a PR. */
function entriesOf(item: QueueItem): RunMerge[] {
  const merges: unknown = item.merges
  const valid = Array.isArray(merges) && merges.length > 0 &&
    merges.every((entry) => typeof entry?.pr === `string` && ISSUE_REF.test(entry.pr))
  if (!valid) throw new Error(`its stored merges are no list of PRs`)
  return merges as RunMerge[]
}

/**
 * What `item`'s stored merges become, from each PR's state and, when all merged, the recipe of
 * each repository a release is asked of, or with no step after them, the issue's: `null` while any
 * PR is still open and none was closed unmerged. Throws when a read fails, before anything is
 * decided.
 */
async function landing(item: QueueItem, github: GitHub): Promise<Landing | null> {
  const entries = entriesOf(item)
  const states: PrState[] = []
  for (const entry of entries) states.push(await github.prState(entry.pr))
  const refs = (state: PrState) => entries.filter((_, i) => states[i] === state).map((e) => e.pr)
  const merged = refs(`merged`)
  const closed = refs(`closed`)
  if (closed.length > 0) {
    const section = [
      `## A PR closed unmerged`,
      `The tick saw the PRs this item asked to merge:`,
      [
        `- Closed unmerged: ${list(closed)}`,
        `- Merged: ${list(merged)}`,
        `- Still open: ${list(refs(`open`))}`,
      ].join(`\n`),
    ].join(`\n\n`)
    return {
      status: QueueStatus.Queued,
      reason: closedUnmerged(closed),
      handoff: section,
      releases: [],
    }
  }
  if (merged.length < entries.length) return null
  if (entries.some((entry) => entry.after || entry.release)) {
    // Each repository a release is asked of: its recipe, or why there is none usable.
    const recipes = new Map<string, Recipe | string>()
    for (const entry of entries) {
      const repo = repoOf(entry.pr)
      if (!entry.release || recipes.has(repo)) continue
      recipes.set(repo, parseRecipe(await github.mainFile(repo, RECIPE_PATH), repo))
    }
    const recipeOf = (entry: RunMerge) => entry.release && recipes.get(repoOf(entry.pr))
    // A step no valid recipe does (an `after` with no release, or a release without one) → a
    // lead does them all, the releases with a valid recipe too, as in the old engine.
    const inCode = (entry: RunMerge) => typeof recipeOf(entry) === `object`
    if (entries.some((entry) => (entry.after || entry.release) && !inCode(entry))) {
      return lead(entries, recipeOf)
    }
    const releases = entries.flatMap((entry) => {
      const recipe = recipeOf(entry)
      return entry.release && typeof recipe === `object`
        ? [{ source: entry.pr, level: entry.release, recipe, after: entry.after ?? null }]
        : []
    })
    return { status: QueueStatus.Queued, reason: RELEASE_RECORDED, handoff: null, releases }
  }
  if (await github.issueState(item.issue) !== `open`) {
    return {
      status: QueueStatus.Done,
      reason: `its PRs merged: ${merged.join(`, `)}`,
      handoff: null,
      releases: [],
    }
  }
  const section = [
    `## PRs merged, issue open`,
    `The tick saw these PRs merged, but ${item.issue} is still open: ${merged.join(`, `)}.`,
  ].join(`\n\n`)
  return { status: QueueStatus.Queued, reason: ISSUE_STILL_OPEN, handoff: section, releases: [] }
}

/** The landing that sends `entries`' steps after the merge to a lead ({@link AFTER_MERGE}). */
const lead = (
  entries: readonly RunMerge[],
  recipeOf: (entry: RunMerge) => Recipe | string | undefined,
): Landing => ({
  status: QueueStatus.Queued,
  reason: AFTER_MERGE,
  handoff: afterSection(entries, recipeOf),
  releases: [],
})

/**
 * Ends "merging" for each queued row of a live project (`live`) with stored merges that no running
 * run holds ({@link landing}), in `tx`, and mirrors the row into `rows` so the same pass decides on
 * it. A queued result clears the merges, takes rank 0 and adds its section to the handoff; `done`
 * clears the merges only. The update holds only while the row is queued with merges, so a second
 * call changes nothing. With the update, each release to record gets its `queue_releases` row, at
 * most one per merged PR (`source`). Answers one line per item that left merging or whose read
 * failed, and one per release recorded.
 */
export async function landMerges(
  tx: postgres.TransactionSql,
  rows: Rows,
  github: GitHub,
  inputs: Pick<Inputs, `running`>,
  live: ReadonlySet<string>,
  now: Date,
): Promise<string[]> {
  const lines: string[] = []
  for (const item of rows.items.values()) {
    if (
      !live.has(item.project) || item.status !== QueueStatus.Queued || item.merges === null ||
      inputs.running.some((run) => run.issue === item.issue)
    ) continue
    let landed: Landing | null
    try {
      landed = await landing(item, github)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      lines.push(`landed: ${item.issue} stays merging: ${why.slice(0, 300)}`)
      continue
    }
    if (!landed) continue
    const reason = landed.reason.slice(0, TEXT_MAX)
    const handoff = landed.handoff === null
      ? item.handoff
      : handoffWith(item.handoff, landed.handoff.slice(0, TEXT_MAX))
    const rank = landed.status === QueueStatus.Queued ? 0 : item.rank
    const { count } = await tx`
      UPDATE queue_items SET merges = NULL, status = ${landed.status}, reason = ${reason},
        handoff = ${handoff}, rank = ${rank}, updated_at = ${now}
      WHERE issue = ${item.issue} AND status = ${QueueStatus.Queued} AND merges IS NOT NULL`
    if (count !== 1) continue
    Object.assign(item, { merges: null, status: landed.status, reason, handoff, rank })
    lines.push(`landed: ${item.issue}: ${reason}`)
    for (const release of landed.releases) {
      const repo = repoOf(release.source)
      await tx`
        INSERT INTO queue_releases
          (id, source, repo, issue, level, recipe, stage, after, created_at, updated_at)
        VALUES (${uuidV7()}, ${release.source}, ${repo}, ${item.issue}, ${release.level},
          ${tx.json(release.recipe)}, 'queued', ${release.after}, ${now}, ${now})
        ON CONFLICT (source) DO NOTHING`
      lines.push(`landed: queued a ${release.level} release of ${repo} for ${item.issue}`)
    }
  }
  return lines
}
