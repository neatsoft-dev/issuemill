/**
 * The step that ends "merging" (docs/engine-queue.md, "Merges that landed"): a parked run stores
 * the pull requests merge on green merges (`queue_items.merges`), and the walk skips its item as
 * merging while they are stored. Each pass reads their states from GitHub. Once none is open, or
 * one was closed unmerged, the entry is cleared and the item is queued for a lead with the reason
 * or, with nothing left to do, ends `done`. When every step left after the merge is a release
 * whose repository has a valid recipe ({@link RECIPE_PATH}), no lead is needed: one
 * `queue_releases` row per release is recorded and the item stays queued for the tick to cut it;
 * once every one of them is `done`, {@link landReleases} settles the item. Only a live project's
 * rows change; a read that fails changes nothing, so the next pass tries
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
import { ISSUE_REF, projectOf, pullUrl, repoOf, TEXT_MAX } from "./refs.ts"
import type { Rows } from "./build.ts"
import { keptLine, unlessChanged } from "./store.ts"

/** The reason of an item whose PRs merged with steps left after the merge. */
export const AFTER_MERGE = `its PRs merged; steps after the merge are left`

/** The reason of an item whose PRs merged and whose every step after them is a recorded release. */
export const RELEASE_RECORDED = `its PRs merged; the tick cuts its release`

/** The reason of an item whose PRs merged while its issue stays open. */
export const ISSUE_STILL_OPEN = `its PRs merged, but the issue is still open`

/** The reason of an item one of whose releases in code stopped (`release-stop.ts`). */
export const RELEASE_STOPPED = `its release stopped; a lead finishes it`

const CLOSED_UNMERGED = /^its PR \S+(, \S+)* was closed unmerged$/

/** The reason of an item one of whose PRs, `refs`, was closed unmerged. */
const closedUnmerged = (refs: readonly string[]) => `its PR ${refs.join(`, `)} was closed unmerged`

/** The reasons whose run finishes steps after a merge. */
const AFTER_REASONS = [AFTER_MERGE, RELEASE_STOPPED]

/** The number of distinct stored PRs to check in one GraphQL request. */
const STATES_PER_QUERY = 50

/**
 * The reason this step left on `item`, while the item is still queued on it, or `null`. The row
 * keeps it until a run settles the item, so a pass that cannot start it now starts it later with
 * the same reason.
 */
export function landedReason(item: QueueItem): string | null {
  const reason = item.reason
  if (item.status !== QueueStatus.Queued || reason === null) return null
  return AFTER_REASONS.includes(reason) || reason === ISSUE_STILL_OPEN ||
      CLOSED_UNMERGED.test(reason)
    ? reason
    : null
}

/**
 * Whether `item`'s next run finishes a merge's `after` or `release` steps ({@link AFTER_MERGE}, or
 * a release that stopped, {@link RELEASE_STOPPED}). Like the old engine's `merge_after`, no project
 * limit holds such a run back, and neither its closed issue nor its plan drops it.
 */
export const finishesAfterMerge = (item: QueueItem): boolean =>
  AFTER_REASONS.includes(landedReason(item) ?? ``)

/** The issues of the queued items that {@link finishesAfterMerge}. */
export const afterMerge = (rows: Rows): string[] =>
  [...rows.items.values()].filter(finishesAfterMerge).map((item) => item.issue)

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

/** The heading {@link afterSection} writes and {@link mergedRepos} reads. */
const AFTER_HEADING = `## After the merge`

/**
 * The distinct repositories of the PRs listed in the handoff's last {@link AFTER_HEADING} section
 * (sections are appended, so older ones come first), from the start of each PR's line only.
 */
export function mergedRepos(handoff: string | null): string[] {
  const lines = handoff?.split(`\n`) ?? []
  const start = lines.lastIndexOf(AFTER_HEADING)
  if (start < 0) return []
  const section = lines.slice(start + 1)
  const end = section.findIndex((line) => line.startsWith(`## `))
  const repos = section.slice(0, end < 0 ? undefined : end)
    .flatMap((line) => /^- ([\w.-]+\/[\w.-]+)#\d+:/.exec(line)?.[1] ?? [])
  return [...new Set(repos)]
}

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
  return [AFTER_HEADING, `The tick saw these PRs merged. Do what each one leaves:`, ...lines]
    .join(`\n\n`)
}

/** The stored merges of `item`, checked: a list of entries, each naming a PR. */
function entriesOf(item: QueueItem): RunMerge[] | null {
  const merges: unknown = item.merges
  const valid = Array.isArray(merges) && merges.length > 0 &&
    merges.every((entry) => typeof entry?.pr === `string` && ISSUE_REF.test(entry.pr))
  return valid ? merges as RunMerge[] : null
}

/**
 * What `item`'s stored merges become, from each PR's state and, when all merged, the recipe of
 * each repository a release is asked of, or with no step after them, the issue's: `null` while any
 * PR is still open and none was closed unmerged. Throws when a read fails, before anything is
 * decided.
 */
async function landing(
  item: QueueItem,
  github: GitHub,
  entries: RunMerge[],
  reads: ReadonlyMap<string, PrState | Error>,
): Promise<Landing | null> {
  const states = entries.map(({ pr }) => {
    const state = reads.get(pr)
    if (!state) throw new Error(`no answer for ${pr}`)
    if (state instanceof Error) throw state
    return state
  })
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
 * most one per merged PR (`source`). A row that changed after `tx` first read keeps that change and
 * its merges, and records no release ({@link unlessChanged}). Answers one line per item that left
 * merging, whose read failed or whose row changed, and one per release recorded.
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
  const eligible = new Map<QueueItem, RunMerge[] | null>()
  const running = new Set(inputs.running.map((run) => run.issue))
  for (const item of rows.items.values()) {
    if (
      !live.has(item.project) || item.status !== QueueStatus.Queued || item.merges === null ||
      running.has(item.issue)
    ) continue
    eligible.set(item, entriesOf(item))
  }
  const refs = [
    ...new Set([...eligible.values()].flatMap((entries) => entries?.map((e) => e.pr) ?? [])),
  ]
  const reads = new Map<string, PrState | Error>()
  for (let i = 0; i < refs.length; i += STATES_PER_QUERY) {
    const page = refs.slice(i, i + STATES_PER_QUERY)
    try {
      for (const [ref, state] of await github.prStates(page)) reads.set(ref, state)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      for (const ref of page) reads.set(ref, failure)
    }
  }
  for (const [item, entries] of eligible) {
    let landed: Landing | null
    try {
      if (!entries) throw new Error(`its stored merges are no list of PRs`)
      landed = await landing(item, github, entries, reads)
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
    const updated = await unlessChanged(tx, async (inner) =>
      await inner`
        UPDATE queue_items SET merges = NULL, status = ${landed.status}, reason = ${reason},
          handoff = ${handoff}, rank = ${rank}, updated_at = ${now}
        WHERE id = ${item.id} AND status = ${QueueStatus.Queued} AND merges IS NOT NULL`)
    if (!updated) lines.push(keptLine(item.issue))
    if (updated?.count !== 1) continue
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

/** One of an item's releases, as {@link landReleases} reads it. */
export interface CutRelease {
  repo: string
  version: string | null
  pr: string | null
  tag: string | null
  stage: string
  /** The merge entry's step after the release, or `null`. */
  after: string | null
  /** Why it stopped, for a release that did. */
  error: string | null
}

/** The stages that end a release. */
const ENDED = [`done`, `failed`, `resolved`]

/**
 * The line of the `## Release done` section for the `done` release `r`. One with no bump PR was
 * settled because its version, the latest published, already shipped the change
 * (`release-bump.ts`).
 */
const cutLine = (r: CutRelease) =>
  (r.pr === null
    ? `- ${r.repo} ${r.version} already shipped this change, so the tick released nothing; `
    : `- The tick released ${r.repo} ${r.version} in code (${pullUrl(r.pr)}, tag ${r.tag}); `) +
  (r.after ? `now: ${r.after}` : `nothing after it`)

/**
 * What an item whose releases have all ended, at least one not `done`, becomes: queued for a lead
 * ({@link RELEASE_STOPPED}) with a `## Release in code stopped` section, which names each stopped
 * release's state and the way out, and each `done` one as `## Release done` does.
 */
export function stoppedLanding(releases: readonly CutRelease[]): Omit<Landing, `releases`> {
  const lines = releases.map((r) => {
    if (r.stage === `done`) return cutLine(r)
    const facts = [
      `version ${r.version ?? `not chosen`}`,
      `branch ${r.version ? `release/v${r.version}` : `none`}`,
      `bump PR ${r.pr ? pullUrl(r.pr) : `none`}`,
      `tag ${r.tag ?? `not made`}`,
      `after it: ${r.after ?? `nothing`}`,
    ].join(`, `)
    return `- ${r.repo} (${r.stage}): ${r.error ?? `no error saved`}. State: ${facts}.`
  })
  const section = [
    `## Release in code stopped`,
    `The tick stopped releasing in code. Finish each stopped release by hand from the step its ` +
    `error names, so its version shows on JSR, then do what is after it; or close its bump PR ` +
    `unmerged to abandon it.` +
    (releases.some((r) => r.stage === `failed` && r.pr !== null)
      ? ` Until then the tick opens no other release of that repository.`
      : ``),
    ...lines,
  ].join(`\n\n`)
  return { status: QueueStatus.Queued, reason: RELEASE_STOPPED, handoff: section }
}

/** What an item whose releases are all `done` becomes; `issueOpen` is asked only without `after`. */
export async function releasedLanding(
  item: Pick<QueueItem, `issue`>,
  releases: readonly CutRelease[],
  issueOpen: () => Promise<boolean>,
): Promise<Omit<Landing, `releases`>> {
  const named = (r: CutRelease) => `${r.repo} ${r.version}`
  if (releases.some((r) => r.after)) {
    return {
      status: QueueStatus.Queued,
      reason: AFTER_MERGE,
      handoff: [`## Release done`, ...releases.map(cutLine)].join(`\n\n`),
    }
  }
  const all = releases.map(named).join(`, `)
  if (!await issueOpen()) {
    const reason = releases.length === 1
      ? `its release ${all} is out`
      : `its releases ${all} are out`
    return { status: QueueStatus.Done, reason, handoff: null }
  }
  // A release settled with no bump released nothing in code, so each release gets its own line.
  const section = [
    `## Release done, issue open`,
    ...releases.every((r) => r.pr !== null)
      ? [`The tick released ${all} in code, but ${item.issue} is still open.`]
      : [`${item.issue} is still open after its releases:`, ...releases.map(cutLine)],
  ].join(`\n\n`)
  return { status: QueueStatus.Queued, reason: ISSUE_STILL_OPEN, handoff: section }
}

/**
 * Settles each queued row of a live project (`live`) that waits on its recorded releases
 * ({@link RELEASE_RECORDED}) once every one of its `queue_releases` rows is `done`, in `tx`, as the
 * old engine's `announce` did ({@link releasedLanding}): a release with `after` steps queues it for
 * a lead with them ({@link AFTER_MERGE}, rank 0, a `## Release done` section); with none, a closed
 * issue ends it `done` and an open one queues it for a lead ({@link ISSUE_STILL_OPEN}). Once every
 * release has ended and one is `failed` or `resolved`, it goes to a lead ({@link stoppedLanding}).
 * Any release still unfinished leaves the item as it is. The update holds only while the row is
 * still queued on its releases, and the row is mirrored into `rows` so the same pass decides on
 * it. A failed read of the issue's state, or a row that changed after `tx` first read
 * ({@link unlessChanged}), is a line and leaves the item for the next pass.
 */
export async function landReleases(
  tx: postgres.TransactionSql,
  rows: Rows,
  github: Pick<GitHub, `issueState`>,
  live: ReadonlySet<string>,
  now: Date,
): Promise<string[]> {
  const lines: string[] = []
  for (const item of rows.items.values()) {
    if (
      !live.has(item.project) || item.status !== QueueStatus.Queued ||
      item.reason !== RELEASE_RECORDED
    ) continue
    const releases = await tx<CutRelease[]>`
      SELECT repo, version, pr, tag, stage, after, error FROM queue_releases
       WHERE issue = ${item.issue} ORDER BY created_at, id`
    if (releases.length === 0 || releases.some((r) => !ENDED.includes(r.stage))) continue
    let landed: Omit<Landing, `releases`>
    try {
      landed = releases.every((r) => r.stage === `done`)
        ? await releasedLanding(
          item,
          releases,
          async () => await github.issueState(item.issue) === `open`,
        )
        : stoppedLanding(releases)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      lines.push(`landed: ${item.issue} stays releasing: ${why.slice(0, 300)}`)
      continue
    }
    const reason = landed.reason.slice(0, TEXT_MAX)
    const handoff = landed.handoff === null
      ? item.handoff
      : handoffWith(item.handoff, landed.handoff.slice(0, TEXT_MAX))
    const rank = landed.status === QueueStatus.Queued ? 0 : item.rank
    const updated = await unlessChanged(tx, async (inner) =>
      await inner`
        UPDATE queue_items SET status = ${landed.status}, reason = ${reason}, handoff = ${handoff},
          rank = ${rank}, updated_at = ${now}
        WHERE id = ${item.id} AND status = ${QueueStatus.Queued}
          AND reason = ${RELEASE_RECORDED}`)
    if (!updated) lines.push(keptLine(item.issue))
    if (updated?.count !== 1) continue
    Object.assign(item, { status: landed.status, reason, handoff, rank })
    lines.push(`landed: ${item.issue}: ${reason}`)
  }
  return lines
}
