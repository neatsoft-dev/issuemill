/**
 * The step that ends "merging" (docs/queue-releases.md, "Merges that landed"): a parked run stores
 * the pull requests merge on green merges (`queue_items.merges`), and the walk skips its item as
 * merging while they are stored. Each pass reads their states from GitHub. Once none is open, one
 * was closed unmerged, or none of the open ones can still merge on green, the entry is cleared and
 * the item is queued for a lead with the reason or, with nothing left to do, ends `done`. An open
 * PR cannot when the tick never merges in its project, or its author is not the owner or its head
 * has no passed gate, after {@link GRACE_MS} and with no run holding it. When every step left after
 * the merge is a release whose repository has a valid recipe ({@link RECIPE_PATH}), no lead is
 * needed: one `queue_releases` row per release is recorded and the item stays queued for the tick to
 * cut it, listing them with its own steps in `queue_items.releases`; once every one of them is
 * `done`, {@link landReleases} settles the item. Only a live
 * project's rows change; a read that fails changes nothing, so the next pass tries
 * again. A pass lands in memory and writes in its save step ({@link saveLandings}).
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { install, isOwnRef } from "@server/engine-settings/install.ts"
import type { Canon } from "./aliases.ts"
import { handoffWith } from "./answered.ts"
import { gatePassedHead, GATES_PER_QUERY, isMergeTrain, requiresMergeCommit } from "./gate-sweep.ts"
import type { GateView, GitHub, PrHead, PrState } from "./github.ts"
import type { Inputs } from "./mirror.ts"
import { type QueueItem, QueueStatus, type RunMerge } from "./queue.ts"
import { parseRecipe, type Recipe, RECIPE_PATH } from "./recipe.ts"
import { type Level, levelOf, LEVELS, rank, shippedIn, VERSION } from "./release-level.ts"
import { ISSUE_REF, projectOf, pullUrl, repoOf, TEXT_MAX } from "./refs.ts"
import type { Rows } from "./build.ts"

/** The reason of an item whose PRs merged with steps left after the merge. */
export const AFTER_MERGE = `its PRs merged; steps after the merge are left`

/** The reason of an item whose PRs merged and whose every step after them is a recorded release. */
export const RELEASE_RECORDED = `its PRs merged; the tick cuts its release`

/** The reason of an item whose PRs merged while its issue stays open. */
export const ISSUE_STILL_OPEN = `its PRs merged, but the issue is still open`

/** The reason of an item one of whose releases in code stopped (`release-stop.ts`). */
export const RELEASE_STOPPED = `its release stopped; a lead finishes it`

/** What the reason of a closed PR ends with while its merges left steps. */
const STEPS_LEFT = `; steps of its merges are left`

const CLOSED_UNMERGED = new RegExp(`^its PR \\S+(, \\S+)* was closed unmerged(${STEPS_LEFT})?$`)

/**
 * The reason of an item one of whose PRs, `refs`, was closed unmerged; `steps`: an entry of its
 * merges leaves a step after it.
 */
const closedUnmerged = (refs: readonly string[], steps: boolean) =>
  `its PR ${refs.join(`, `)} was closed unmerged${steps ? STEPS_LEFT : ``}`

const CANNOT_MERGE = /^its PR \S+(, \S+)* cannot merge on green$/

/** The reason of an item none of whose open PRs, `refs`, can still merge on green. */
const cannotMerge = (refs: readonly string[]) => `its PR ${refs.join(`, `)} cannot merge on green`

/**
 * How long an ungated head is left alone after its commit: merging main pushes before it posts the
 * gate marker again, and a session may be reviewing.
 */
const GRACE_MS = 2 * 60 * 60_000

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
      CLOSED_UNMERGED.test(reason) || CANNOT_MERGE.test(reason)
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

/**
 * Whether `item` was queued because its PRs cannot merge on green, or because one was closed
 * unmerged while its merges leave steps. A merged PR may have closed its issue with steps left, so
 * neither that nor its plan drops it, and its blockers do not hold it. Project limits still do.
 */
export const finishesStuckMerge = (item: QueueItem): boolean => {
  const reason = landedReason(item) ?? ``
  return CANNOT_MERGE.test(reason) ||
    (CLOSED_UNMERGED.test(reason) && reason.endsWith(STEPS_LEFT))
}

/** The issues of the queued items that {@link finishesAfterMerge}. */
export const afterMerge = (rows: Rows): string[] =>
  [...rows.items.values()].filter(finishesAfterMerge).map((item) => item.issue)

/**
 * The issues of `live` projects with a release in `queue_releases` whose stage is not `done`,
 * `failed` or `resolved`, and those of the queued items waiting on such a release recorded for
 * another issue (`queue_items.releases`): the tick cuts it, so the walk skips them as releasing and
 * the plan keeps them, like the old engine's `RELEASING`.
 */
export async function unfinishedReleases(
  sql: postgres.Sql | postgres.TransactionSql,
  live: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await sql<{ issue: string }[]>`
    SELECT issue FROM queue_releases WHERE stage NOT IN ('done', 'failed', 'resolved')
     UNION
    SELECT i.issue FROM queue_items i
     CROSS JOIN LATERAL jsonb_to_recordset(i.releases) AS own(source TEXT)
      JOIN queue_releases r ON r.source = own.source
     WHERE i.status = ${QueueStatus.Queued} AND i.reason = ${RELEASE_RECORDED}
       AND r.stage NOT IN ('done', 'failed', 'resolved')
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

/** Which step a landing ends, so which columns it writes and which guard holds it. */
export enum LandingKind {
  Merge = 1,
  Release,
  Watch,
}

/** The fields of an item a landing changes. */
type Landed = Pick<QueueItem, `merges` | `status` | `reason` | `handoff` | `rank`>

/** One landing the pass made in memory and {@link saveLandings} writes. */
export interface LandingWrite {
  kind: LandingKind
  /** The pass's own item. */
  item: QueueItem
  values: Omit<Landed, `merges`>
  /** The item as it was before the landing, put back when its write is refused. */
  before: Landed
  /** The `updatedAt` the pass read, `null` for a row it made. */
  version: Date | null
  releases: NewRelease[]
  /** The pass's lines, added once the row is written. */
  lines: string[]
}

/**
 * Puts a landing of `kind` on `item` in memory, so the rest of the pass decides on it, and answers
 * its write. A merge landing clears the item's merges.
 */
export function landOnItem(
  kind: LandingKind,
  item: QueueItem,
  values: LandingWrite[`values`],
  lines: string[] = [],
  releases: NewRelease[] = [],
): LandingWrite {
  const { merges, status, reason, handoff, rank, updatedAt } = item
  const before = { merges, status, reason, handoff, rank }
  Object.assign(item, values, kind === LandingKind.Merge ? { merges: null } : {})
  return { kind, item, values, before, version: updatedAt, releases, lines }
}

/**
 * Writes one landing's row, only while it is the version the pass read (or `now`, which the pass's
 * earlier writes of it stamp) and still holds what the landing ends.
 */
async function writeLanding(tx: postgres.TransactionSql, write: LandingWrite, now: Date) {
  const { id } = write.item
  const { status, reason, handoff, rank } = write.values
  const version = write.version ?? now
  switch (write.kind) {
    case LandingKind.Merge: {
      // The releases this item waits on, each with its own step, whoever recorded the row.
      const own = write.releases.length === 0
        ? null
        : tx.json(write.releases.map(({ source, level, after }) => ({ source, level, after })))
      return await tx`
        UPDATE queue_items SET merges = NULL, releases = ${own}, status = ${status},
          reason = ${reason}, handoff = ${handoff}, rank = ${rank}, updated_at = ${now}
        WHERE id = ${id} AND updated_at IN (${version}, ${now})
          AND status = ${QueueStatus.Queued} AND merges IS NOT NULL`
    }
    case LandingKind.Release:
      return await tx`
        UPDATE queue_items SET status = ${status}, reason = ${reason}, handoff = ${handoff},
          releases = NULL, rank = ${rank}, updated_at = ${now}
        WHERE id = ${id} AND updated_at IN (${version}, ${now})
          AND status = ${QueueStatus.Queued} AND reason = ${RELEASE_RECORDED}`
    case LandingKind.Watch:
      return await tx`
        UPDATE queue_items SET watches = NULL, reason = ${reason}, handoff = ${handoff},
          rank = ${rank}, updated_at = ${now}
        WHERE id = ${id} AND updated_at IN (${version}, ${now})
          AND status = ${QueueStatus.Queued} AND watches IS NOT NULL`
  }
}

/**
 * The pass's save of its landings, in order, as of `now`. Each written row's lines are answered,
 * and a merge landing then records its releases, at most one per merged PR (`source`): a second
 * item's step stays on its own row only, and `queue_releases.after` keeps the first's as history. A row
 * another writer changed or deleted since the pass read it keeps that change, as does one whose
 * issue is in `kept`, which the save step already left: no release is recorded, its item in memory
 * is put back as it was before, and its later landings are refused too. Answers the refused items.
 */
export async function saveLandings(
  tx: postgres.TransactionSql,
  writes: readonly LandingWrite[],
  now: Date,
  kept: ReadonlySet<string>,
): Promise<{ lines: string[]; refused: QueueItem[] }> {
  const lines: string[] = []
  const refused = new Set<QueueItem>()
  for (const write of writes) {
    const { item } = write
    if (refused.has(item)) continue
    const updated = kept.has(item.issue) ? null : await writeLanding(tx, write, now)
    if (updated?.count !== 1) {
      refused.add(item)
      Object.assign(item, write.before)
      continue
    }
    for (const release of write.releases) {
      await tx`
        INSERT INTO queue_releases
          (id, source, repo, issue, level, recipe, stage, after, created_at, updated_at)
        VALUES (${uuidV7()}, ${release.source}, ${repoOf(release.source)}, ${item.issue},
          ${release.level}, ${tx.json(release.recipe)}, 'queued', ${release.after}, ${now}, ${now})
        ON CONFLICT (source) DO UPDATE SET level = EXCLUDED.level, updated_at = EXCLUDED.updated_at
        WHERE queue_releases.stage = 'queued' AND queue_releases.head IS NULL
          AND queue_releases.level = ANY(${LEVELS.slice(0, rank(release.level))}::text[])`
    }
    lines.push(...write.lines)
  }
  return { lines, refused: [...refused] }
}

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

/** What a pass gives {@link landMerges} to judge whether an open PR can still merge. */
export interface MergePass {
  now: Date
  canon: Canon
  /** A repository identity read failed, so no PR's project is judged unregistered. */
  unread: boolean
}

interface Judged extends MergePass {
  live: ReadonlySet<string>
  stops: ReadonlyMap<string, string>
  /** The issues running runs hold, under `canon`. */
  held: ReadonlySet<string>
}

/** An open PR that cannot merge, unless the tick merges there and its gate passed. */
interface Unmergeable {
  pr: string
  head: string
  /** Whether its repository is the owner's, so its gate view is read. */
  own: boolean
  live: boolean
  /** Why its project is stopped, if it is. */
  stop: string | undefined
}

const NEVER = `the tick never merges there`
const BY_HAND = `merge it yourself once its checks pass, do not park with \`merge\` for it`
const NOT_OURS = `do not merge it, end \`blocked\` and name it for the owner`
const MARKER = `\`<!-- agent -->\` then \`<!-- gate-passed <full head commit> -->\``

/**
 * `item`'s open PRs when none can merge on green unless its gate passed; `null` when one can still
 * merge without that, one is closed or unread, or the item's own project is stopped.
 */
function unmergeable(
  item: QueueItem,
  entries: readonly RunMerge[],
  reads: ReadonlyMap<string, PrHead | Error>,
  pass: Judged,
): Unmergeable[] | null {
  if (pass.stops.has(item.project)) return null
  const open: Unmergeable[] = []
  for (const { pr } of entries) {
    const read = reads.get(pr)
    if (!read || read instanceof Error || read.state === `closed`) return null
    if (read.state === `merged`) continue
    const ref = pass.canon(pr)
    const own = isOwnRef(ref)
    const live = pass.live.has(projectOf(ref))
    const stop = pass.stops.get(projectOf(ref))
    if (own && stop === undefined) {
      if (!live) {
        if (pass.unread) return null
      } else if (
        pass.now.getTime() - Date.parse(read.committedAt) <= GRACE_MS || pass.held.has(ref)
      ) return null
    }
    open.push({ pr, head: read.head, own, live, stop })
  }
  return open
}

/**
 * Why `open` does not merge on green and what to do, or `null` when it still can. The author
 * decides first. Throws when its gate view is unread.
 */
function stuckWhy(
  { pr, head, own, live, stop }: Unmergeable,
  gates: ReadonlyMap<string, GateView | Error>,
): string | null {
  if (!own) return `${NEVER}, its repository is not the owner's: ${NOT_OURS}`
  const view = gates.get(pr)
  if (!view) throw new Error(`no answer for ${pr}`)
  if (view instanceof Error) throw view
  // A push between the two reads: where the tick merges, the new head is within its grace period.
  if (live && stop === undefined && view.headRefOid !== head) return null
  const { owner } = install()
  if (view.author?.login !== owner) {
    return `its author is not ${owner}, so merge on green never merges it: ${NOT_OURS}`
  }
  if (stop !== undefined) {
    return `${NEVER}, its project is stopped (${stop.replace(/\s+/g, ` `)}): ` +
      `leave it unmerged while the stop holds, end \`blocked\` and name it`
  }
  if (isMergeTrain(view.title, view.headRefName)) {
    return `automatic merge train PR: do not squash or park it; leave it to merge on green`
  }
  if (requiresMergeCommit(view.title, view.headRefName)) {
    return `retired combined PR: do not squash or park it again. Respect owner holds, check which ` +
      `sources landed and carry the remaining steps to their individual PRs`
  }
  const passed = gatePassedHead(view.comments ?? []) === view.headRefOid
  const short = view.headRefOid.slice(0, 7)
  if (!live) {
    const review = passed
      ? `its gate passed on ${short} (review a newer head first): `
      : `review its head ${short} and comment ${MARKER}, then `
    return `${NEVER}: ${review}${BY_HAND}`
  }
  if (passed) return null
  return `no passed gate on its head ${short}: review the new head, comment ` +
    `${MARKER} once it passes, park with \`merge\` again`
}

/** A line for each of `entries` that leaves a step after its merge, naming its PR. */
const stepLines = (entries: readonly RunMerge[]): string[] =>
  entries.flatMap(({ pr, after, release }) => {
    const step = [after, release && `cut a ${release} release of ${repoOf(pr)}`].filter(Boolean)
    return step.length ? [`- ${pr}: ${step.join(`; `)}`] : []
  })

/**
 * The handoff section of merges cleared because no open PR can merge. The entries' steps come
 * before the PRs, so a cut at {@link TEXT_MAX} loses no step first.
 */
function stuckSection(
  entries: readonly RunMerge[],
  merged: readonly string[],
  stuck: readonly string[],
): string {
  const steps = stepLines(entries)
  const intro = `Steps of the merge entries, not done yet. Do each after its PR merges, or keep ` +
    `it in that PR's entry when you park with \`merge\` again:`
  return [
    `## PRs that cannot merge on green`,
    `Merged: ${list(merged)}`,
    ...steps.length ? [intro, steps.join(`\n`)] : [],
    stuck.join(`\n`),
  ].join(`\n\n`)
}

/** The gate view of each of `refs`, or why it could not be read. */
async function readGates(github: GitHub, refs: readonly string[]) {
  const gates = new Map<string, GateView | Error>()
  const failure = (error: unknown) => error instanceof Error ? error : new Error(String(error))
  for (let i = 0; i < refs.length; i += GATES_PER_QUERY) {
    const page = refs.slice(i, i + GATES_PER_QUERY)
    try {
      for (const [ref, view] of await github.gateViews(page)) {
        // `null`: more comments than one batch answers.
        gates.set(ref, view ?? await github.gateView(ref).catch(failure))
      }
    } catch (error) {
      for (const ref of page) gates.set(ref, failure(error))
    }
  }
  return gates
}

/**
 * What `item`'s stored merges become, from each PR's state and, when all merged, the recipe of
 * each repository a release is asked of, or with no step after them, the issue's: `null` while a
 * PR is still open that can merge ({@link unmergeable}, {@link stuckWhy}) and none was closed
 * unmerged. Throws when a read fails, before anything is decided.
 */
async function landing(
  item: QueueItem,
  github: GitHub,
  entries: RunMerge[],
  reads: ReadonlyMap<string, PrHead | Error>,
  gates: ReadonlyMap<string, GateView | Error>,
  pass: Judged,
): Promise<Landing | null> {
  const states = entries.map(({ pr }) => {
    const read = reads.get(pr)
    if (!read) throw new Error(`no answer for ${pr}`)
    if (read instanceof Error) throw read
    return read.state
  })
  const refs = (state: PrHead[`state`]) =>
    entries.filter((_, i) => states[i] === state).map((e) => e.pr)
  const merged = refs(`merged`)
  const closed = refs(`closed`)
  if (closed.length > 0) {
    // Before the PRs, so a cut at TEXT_MAX loses no step first.
    const steps = stepLines(entries)
    const intro = `Steps of the merge entries, not done yet. Do each once its PR has merged, a ` +
      `closed PR's only if its changes landed through another PR; keep an open PR's step in its ` +
      `entry when you park with \`merge\` again:`
    const section = [
      `## A PR closed unmerged`,
      ...steps.length ? [intro, steps.join(`\n`)] : [],
      `The tick saw the PRs this item asked to merge:`,
      [
        `- Closed unmerged: ${list(closed)}`,
        `- Merged: ${list(merged)}`,
        `- Still open: ${list(refs(`open`))}`,
      ].join(`\n`),
    ].join(`\n\n`)
    return {
      status: QueueStatus.Queued,
      reason: closedUnmerged(closed, steps.length > 0),
      handoff: section,
      releases: [],
    }
  }
  if (merged.length < entries.length) {
    const open = unmergeable(item, entries, reads, pass)
    if (!open) return null
    const stuck: string[] = []
    for (const entry of open) {
      const why = stuckWhy(entry, gates)
      if (why === null) return null
      stuck.push(`- ${entry.pr}: ${why}`)
    }
    return {
      status: QueueStatus.Queued,
      reason: cannotMerge(open.map(({ pr }) => pr)),
      handoff: stuckSection(entries, merged, stuck),
      releases: [],
    }
  }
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
 * run holds ({@link landing}), in `rows` alone, so the same pass decides on it; it writes nothing.
 * A queued result clears the merges, takes rank 0 and adds its section to the handoff; `done`
 * clears the merges only. Gate views are read for the open PRs in the owner's repositories of each
 * item that may be stuck ({@link unmergeable}). Answers one line per item whose read failed, the
 * writes for {@link saveLandings}, and the issue of each item whose landing records releases
 * (`releasing`), whether or not `queue_releases` holds them already: the item's own list is not
 * written yet, so {@link landReleases} settles it in a later pass.
 */
export async function landMerges(
  rows: Rows,
  github: GitHub,
  inputs: Pick<Inputs, `running` | `stops`>,
  live: ReadonlySet<string>,
  at: MergePass,
): Promise<{ lines: string[]; writes: LandingWrite[]; releasing: string[] }> {
  const lines: string[] = []
  const writes: LandingWrite[] = []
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
  const reads = new Map<string, PrHead | Error>()
  for (let i = 0; i < refs.length; i += STATES_PER_QUERY) {
    const page = refs.slice(i, i + STATES_PER_QUERY)
    try {
      for (const [ref, read] of await github.prHeads(page)) reads.set(ref, read)
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error))
      for (const ref of page) reads.set(ref, failure)
    }
  }
  const held = new Set(inputs.running.flatMap(({ issue }) => issue ? [at.canon(issue)] : []))
  const pass: Judged = { ...at, live, stops: inputs.stops, held }
  const gated = new Set<string>()
  for (const [item, entries] of eligible) {
    for (const open of (entries && unmergeable(item, entries, reads, pass)) ?? []) {
      if (open.own) gated.add(open.pr)
    }
  }
  const gates = await readGates(github, [...gated])
  for (const [item, entries] of eligible) {
    let landed: Landing | null
    try {
      if (!entries) throw new Error(`its stored merges are no list of PRs`)
      landed = await landing(item, github, entries, reads, gates, pass)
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
    const added = [
      `landed: ${item.issue}: ${reason}`,
      ...landed.releases.map((release) =>
        `landed: queued a ${release.level} release of ${repoOf(release.source)} for ${item.issue}`
      ),
    ]
    const values = { status: landed.status, reason, handoff, rank }
    writes.push(landOnItem(LandingKind.Merge, item, values, added, landed.releases))
  }
  const releasing = writes.filter((write) => write.releases.length > 0)
    .map((write) => write.item.issue)
  return { lines, writes, releasing }
}

/** One of an item's releases, as {@link landReleases} reads it. */
export interface CutRelease {
  source: string
  recipe: Pick<Recipe, `tag`>
  /** A tag that could not confirm the requested level for an already shipped change. */
  unconfirmedTag?: string
  /** This item's request, absent on older references. */
  level?: Level | null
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

const satisfied = (r: CutRelease) =>
  r.stage === `done` && (r.level == null ||
    (r.version !== null && VERSION.test(r.version) && rank(levelOf(r.version)) >= rank(r.level)))

/**
 * The line of the `## Release done` section for the `done` release `r`. One with no bump PR was
 * settled because its version already shipped the change
 * (`release-bump.ts`).
 */
const cutLine = (r: CutRelease) =>
  (r.pr === null
    ? `- ${r.repo} ${r.version} already shipped this change, so the tick released nothing; `
    : `- The tick released ${r.repo} ${r.version} in code (${pullUrl(r.pr)}, tag ${r.tag}); `) +
  (r.after ? `now: ${r.after}` : `nothing after it`)

/**
 * What an item whose releases have all ended, at least one unsatisfied, becomes: queued for a lead
 * ({@link RELEASE_STOPPED}) with a `## Release in code stopped` section, which names each stopped
 * release's state and the way out, and each satisfied one as `## Release done` does. `states` holds
 * the state of each `failed` release's bump PR, by `pr`: an open one can be closed to abandon the
 * release, a merged one can only be finished or overtaken, and either holds its repository.
 */
export function stoppedLanding(
  releases: readonly CutRelease[],
  states: ReadonlyMap<string, PrState>,
): Omit<Landing, `releases`> {
  const stateOf = (r: CutRelease) => r.stage === `failed` && r.pr ? states.get(r.pr) : undefined
  const lines = releases.map((r) => {
    if (satisfied(r)) return cutLine(r)
    if (r.stage === `done` && (r.unconfirmedTag || !r.version || !VERSION.test(r.version))) {
      const evidence = r.unconfirmedTag
        ? `${r.version} already shipped the change, but ${r.unconfirmedTag} did not confirm it`
        : `the published version is unknown`
      return `- ${r.repo}: ${evidence}. Verify whether ${r.source} shipped at the requested ` +
        `${r.level} level before releasing again; after it: ${r.after ?? `nothing`}.`
    }
    if (r.stage === `done`) {
      return `- ${r.repo} ${r.version} does not meet the requested ` +
        `${r.level} level. Cut a ${r.level} release by hand; after it: ${r.after ?? `nothing`}.`
    }
    const facts = [
      `version ${r.version ?? `not chosen`}`,
      `branch ${r.version ? `release/v${r.version}` : `none`}`,
      `bump PR ${r.pr ? pullUrl(r.pr) : `none`}`,
      `tag ${r.tag ?? `not made`}`,
      `after it: ${r.after ?? `nothing`}`,
    ].join(`, `)
    const state = stateOf(r)
    const wayOut = state === `open`
      ? ` Or close its bump PR unmerged to abandon it.`
      : state === `merged`
      ? ` A newer version of its packages published by hand also frees the repository.`
      : ``
    return `- ${r.repo} (${r.stage}): ${r.error ?? `no error saved`}. State: ${facts}.${wayOut}`
  })
  const section = [
    `## Release in code stopped`,
    releases.every((r) => r.stage === `done`)
      ? `Check the requested release level before continuing.`
      : `The tick stopped releasing in code. Finish each stopped release by hand from the step its ` +
        `error names, so its version shows on JSR, then do what is after it.` +
        (releases.some((r) => [`open`, `merged`].includes(stateOf(r) ?? ``))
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
 * ({@link RELEASE_RECORDED}) once every `queue_releases` row its `queue_items.releases` names is
 * `done`, each with the item's own step, not the row's, as the old
 * engine's `announce` did ({@link releasedLanding}): a release with `after` steps queues it for a
 * lead with them ({@link AFTER_MERGE}, rank 0, a `## Release done` section); with none, a closed
 * issue ends it `done` and an open one queues it for a lead ({@link ISSUE_STILL_OPEN}). Once every
 * release has ended and one failed, was resolved or fell short, it goes to a lead
 * ({@link stoppedLanding}).
 * Any release still unfinished leaves the item as it is, as do releases this pass records for it
 * (`pending`, its issue). It changes `rows` alone, so the same
 * pass decides on it, and answers the writes for {@link saveLandings} and a line per failed read of
 * an issue, PR or tag, which leaves the item for the next pass.
 */
export async function landReleases(
  sql: postgres.Sql | postgres.TransactionSql,
  rows: Rows,
  github: Pick<GitHub, `issueState` | `prState` | `bumpView` | `tagContains`>,
  live: ReadonlySet<string>,
  pending: ReadonlySet<string> = new Set(),
): Promise<{ lines: string[]; writes: LandingWrite[]; retrying: string[] }> {
  const lines: string[] = []
  const writes: LandingWrite[] = []
  const retrying: string[] = []
  for (const item of rows.items.values()) {
    if (
      !live.has(item.project) || item.status !== QueueStatus.Queued ||
      item.reason !== RELEASE_RECORDED || pending.has(item.issue)
    ) continue
    const releases = await sql<CutRelease[]>`
      SELECT r.source, r.recipe, r.repo, r.version, r.pr, r.tag, r.stage, own.level, own.after, r.error
        FROM queue_items i
       CROSS JOIN LATERAL jsonb_to_recordset(i.releases) AS own(source TEXT, level TEXT, after TEXT)
        JOIN queue_releases r ON r.source = own.source
       WHERE i.id = ${item.id} ORDER BY r.created_at, r.id`
    if (releases.length === 0 || releases.some((r) => !ENDED.includes(r.stage))) continue
    let landed: Omit<Landing, `releases`>
    try {
      // Without a bump PR the saved version is a snapshot of latest. A later patch can hide
      // the release that met this item's request. Report the qualifying version if proven.
      for (const r of releases) {
        if (
          r.stage !== `done` || r.pr !== null || satisfied(r) ||
          !r.version || !VERSION.test(r.version)
        ) continue
        const [major, minor] = r.version.split(`.`)
        const version = r.level === `major` ? `${major}.0.0` : `${major}.${minor}.0`
        const shipped = await shippedIn(github, r, version)
        if (typeof shipped === `string`) throw new Error(shipped)
        if (shipped) r.version = version
        else r.unconfirmedTag = r.recipe.tag.replaceAll(`{version}`, version)
      }
      if (releases.every(satisfied)) {
        landed = await releasedLanding(
          item,
          releases,
          async () => await github.issueState(item.issue) === `open`,
        )
      } else {
        const states = new Map<string, PrState>()
        for (const { stage, pr } of releases) {
          if (stage === `failed` && pr) states.set(pr, await github.prState(pr))
        }
        landed = stoppedLanding(releases, states)
      }
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      retrying.push(item.issue)
      lines.push(`landed: ${item.issue} stays releasing: ${why.slice(0, 300)}`)
      continue
    }
    const reason = landed.reason.slice(0, TEXT_MAX)
    const handoff = landed.handoff === null
      ? item.handoff
      : handoffWith(item.handoff, landed.handoff.slice(0, TEXT_MAX))
    const rank = landed.status === QueueStatus.Queued ? 0 : item.rank
    const values = { status: landed.status, reason, handoff, rank }
    writes.push(
      landOnItem(LandingKind.Release, item, values, [`landed: ${item.issue}: ${reason}`]),
    )
  }
  return { lines, writes, retrying }
}
