/**
 * One pass of the new engine's tick in shadow mode (docs/engine-queue.md): what the old engine's
 * tick (`src/agent-run.ts`) would start now, recorded as decision rows, with nothing started. It
 * reads the old engine's settings and runs from the mirror, builds its own queue from GitHub and
 * writes only its own tables, in one transaction. It takes no runner: `gh`, through
 * {@link GitHub}, is the only process it reaches.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { queueBlockers, replan, type Rows, syncExclusive } from "./build.ts"
import type { GitHub } from "./github.ts"
import { type Inputs, readInputs } from "./mirror.ts"
import {
  buildPlans,
  type FocusState,
  isCandidate,
  planHashes,
  replanReason,
  type RepoIssues,
  TOOLING_REPOS,
} from "./plan.ts"
import {
  blockedReason,
  type Decision,
  DecisionKind,
  isUnblock,
  type QueueItem,
  QueueStatus,
  UNBLOCK,
} from "./queue.ts"
import { textBlockers } from "./refs.ts"
import { type Load, stopReason } from "./stops.ts"
import {
  insertDecisions,
  liveProjects,
  lockTick,
  readItems,
  readPlan,
  saveItem,
  savePlan,
} from "./store.ts"

/** The most "Needs first" issues the tick checks on GitHub for one item, one `gh` call each. */
export const NEEDS_MAX = 50

/** Why a project off shadow mode still starts nothing. */
export const LIVE_LATER = `live starts arrive with the handover (spy4x/ringmaster#60)`

/** What the tick needs. */
export interface TickDeps {
  sql: postgres.Sql
  github: GitHub
  now: () => Date
  /** The machine's load now, or `null` when it cannot be read. */
  load: () => Promise<Load | null>
}

/** One pass's result: its id, its decisions in order, and the queue changes it made. */
export interface TickResult {
  tickId: string
  decisions: Decision[]
  lines: string[]
}

/** Why `item` has no lead slot now, and whether that holds every item (`total`), or `null`. */
export function noLeadRoom(
  item: QueueItem,
  items: Iterable<QueueItem>,
  inputs: Pick<Inputs, `ceiling` | `limits` | `running`>,
  started: readonly QueueItem[],
): { why: string; total: boolean } | null {
  const leads = [...inputs.running.filter((run) => run.lead), ...started]
  if (inputs.ceiling !== null && leads.length >= inputs.ceiling) {
    return { why: `${leads.length} of ${inputs.ceiling} lead runs are active overall`, total: true }
  }
  const mine = leads.filter((lead) => lead.project === item.project).length
  if (item.exclusive && mine > 0) {
    return { why: `waits for ${mine} running lead${mine === 1 ? `` : `s`} to finish`, total: false }
  }
  const isStarted = (h: QueueItem) =>
    started.some((s) => s.issue === h.issue) || inputs.running.some((r) => r.issue === h.issue)
  // spy4x/ringmaster#45: an exclusive item holds its project while queued or running. One that
  // never started holds back no other exclusive item, so two cannot wait on each other forever.
  const holders = [...items].filter((h) =>
    h.exclusive && h.project === item.project && h.issue !== item.issue &&
    (h.status === QueueStatus.Queued || h.status === QueueStatus.Waiting && isStarted(h)) &&
    (isStarted(h) || !item.exclusive)
  ).sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  if (holders.length > 0) {
    return {
      why: `${item.project} runs alone: ${holders.map((h) => h.issue).join(`, `)}`,
      total: false,
    }
  }
  const limit = inputs.limits.get(item.project) ?? 0
  if (mine >= limit && !isUnblock(item.source)) {
    return { why: `${item.project} has ${mine} of ${limit} lead runs`, total: false }
  }
  return null
}

/** What `item` waits on now, or a reason to drop or skip it, read live from GitHub. */
async function check(
  github: GitHub,
  item: QueueItem,
): Promise<{ kind: DecisionKind; reason: string; waitsOn?: string[] } | null> {
  const view = await github.viewIssue(item.issue).catch(() => null)
  if (!view) return { kind: DecisionKind.Dropped, reason: `gh could not read it` }
  if (view.state !== `OPEN`) return { kind: DecisionKind.Dropped, reason: `closed` }
  const inMilestone = item.source.startsWith(`milestone:`) || isUnblock(item.source)
  if (!isCandidate(view, inMilestone)) {
    return { kind: DecisionKind.Dropped, reason: `no longer a candidate` }
  }
  const blockers = await github.openBlockedBy(item.issue).catch(() => null)
  if (!blockers) return { kind: DecisionKind.Skipped, reason: `gh could not read what blocks it` }
  const needs = textBlockers(view.body, view.comments, item.issue)
  if (needs.length > NEEDS_MAX) {
    return {
      kind: DecisionKind.Skipped,
      reason: `it names ${needs.length} issues it needs first, over ${NEEDS_MAX}`,
    }
  }
  const open: string[] = []
  if (needs.length > 0) {
    // The parent epic closes only after its children, so naming it never blocks.
    const parent = await github.parent(item.issue)
    for (const need of needs) {
      if (need !== parent && await github.isOpenIssue(need)) open.push(need)
    }
  }
  const waitsOn = [...new Set([...blockers, ...open])].sort()
  if (waitsOn.length > 0) {
    return { kind: DecisionKind.Waiting, reason: blockedReason(waitsOn), waitsOn }
  }
  return null
}

/** Why the old engine would start `item`. */
function startReason(item: QueueItem): string {
  return isUnblock(item.source)
    ? `${item.source.slice(UNBLOCK.length)} waits on it; it runs outside its project's lead limit`
    : `next in the queue: ${item.source}`
}

/**
 * Runs one pass. In order: the stops (paused, budget, the overall ceiling, usage, load, no project
 * with a lead limit), each one `stopped` row that ends the pass; then the queue, built again from GitHub;
 * then each queued item by rank: `skipped` (no lead slot, or `gh` could not read its blockers),
 * `dropped` (unreadable, closed or no longer a candidate), `waiting` (with its blockers),
 * `stopped` (its project is off shadow mode), else `would_start`, which takes a slot in its project
 * and under the ceiling as a started run would. A full ceiling ends the pass with a `stopped` row;
 * so does a pass that would start nothing. Answers `null` when another tick holds the lock.
 * Throws, writing nothing, when the mirror or a GitHub list cannot be read.
 */
export async function tick(deps: TickDeps): Promise<TickResult | null> {
  const now = deps.now()
  const tickId = uuidV7()
  const decisions: Decision[] = []
  const lines: string[] = []
  const decide = (kind: DecisionKind, reason: string, item?: QueueItem, waitsOn: string[] = []) =>
    decisions.push({
      kind,
      reason,
      project: item?.project ?? null,
      issue: item?.issue ?? null,
      rank: item?.rank ?? null,
      waitsOn,
    })
  return await deps.sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx) => {
    if (!await lockTick(tx)) return null
    const inputs = await readInputs(tx, now)
    const rows: Rows = {
      items: new Map((await readItems(tx)).map((item) => [item.issue, item])),
      changed: new Set(),
    }
    const stop = stopReason(inputs, await deps.load())
    if (stop) {
      decide(DecisionKind.Stopped, stop)
    } else {
      lines.push(...await buildQueue(tx, rows, deps.github, inputs, now))
      await pass(rows, deps.github, inputs, await liveProjects(tx), decide)
    }
    for (const issue of rows.changed) await saveItem(tx, rows.items.get(issue)!, now)
    await insertDecisions(tx, tickId, decisions, now)
    return { tickId, decisions, lines }
  }) as TickResult | null
}

/**
 * Reads the focus and tooling repositories and builds the queue: plans it again only when
 * {@link replanReason} gives a reason, else keeps its order; then queues what waiting work waits
 * on and copies the `exclusive` label, every tick.
 */
async function buildQueue(
  tx: postgres.TransactionSql,
  rows: Rows,
  github: GitHub,
  inputs: Inputs,
  now: Date,
): Promise<string[]> {
  const focus: FocusState[] = []
  for (const repo of inputs.focus) {
    focus.push({
      repo,
      issues: await github.listIssues(repo),
      milestones: await github.listMilestones(repo),
    })
  }
  const tooling: RepoIssues[] = []
  for (const repo of TOOLING_REPOS.filter((repo) => repo !== inputs.focus[0])) {
    // A tooling repository that is also a later focus project is read once.
    tooling.push(
      focus.find((state) => state.repo === repo) ?? { repo, issues: await github.listIssues(repo) },
    )
  }
  const lines: string[] = []
  const items = [...rows.items.values()]
  const queued = items.filter((item) => item.status === QueueStatus.Queued).length
  const hashes = await planHashes(focus, tooling)
  const why = replanReason(queued, await readPlan(tx), hashes, now)
  if (why) {
    const waiting = new Set(
      items.filter((item) => item.status === QueueStatus.Waiting).map((item) => item.issue),
    )
    const plan = buildPlans(focus, tooling, waiting, inputs.orders)
    replan(rows, plan)
    await savePlan(tx, hashes, now)
    lines.push(`planned ${plan.length} item(s): ${why}`)
  }
  lines.push(...await queueBlockers(rows, github, inputs.focus))
  syncExclusive(rows, [...focus, ...tooling])
  return lines
}

/** Decides each queued item by rank: see {@link tick}. */
async function pass(
  rows: Rows,
  github: GitHub,
  inputs: Inputs,
  live: ReadonlySet<string>,
  decide: (kind: DecisionKind, reason: string, item?: QueueItem, waitsOn?: string[]) => void,
): Promise<void> {
  const started: QueueItem[] = []
  let skipped = 0
  const queued = [...rows.items.values()].filter((item) => item.status === QueueStatus.Queued)
    .sort((a, b) => a.rank - b.rank || a.issue.localeCompare(b.issue))
  for (const item of queued) {
    const room = noLeadRoom(item, rows.items.values(), inputs, started)
    if (room?.total) return decide(DecisionKind.Stopped, room.why)
    if (room) {
      decide(DecisionKind.Skipped, room.why, item)
      skipped++
      continue
    }
    const found = await check(github, item)
    if (found?.kind === DecisionKind.Dropped || found?.kind === DecisionKind.Waiting) {
      item.status = found.kind === DecisionKind.Dropped ? QueueStatus.Dropped : QueueStatus.Waiting
      item.reason = found.reason
      item.waitsOn = found.waitsOn ?? []
      rows.changed.add(item.issue)
      decide(found.kind, found.reason, item, item.waitsOn)
      continue
    }
    if (found) {
      decide(found.kind, found.reason, item)
      skipped++
      continue
    }
    if (inputs.running.some((run) => run.issue === item.issue)) {
      decide(DecisionKind.Skipped, `another run works on ${item.issue}`, item)
      skipped++
      continue
    }
    if (live.has(item.project)) {
      decide(DecisionKind.Stopped, LIVE_LATER, item)
      skipped++
      continue
    }
    decide(DecisionKind.WouldStart, startReason(item), item)
    started.push(item)
  }
  if (started.length > 0) return
  decide(
    DecisionKind.Stopped,
    skipped ? `${skipped} queued item(s) skipped, none started` : `no queued item`,
  )
}
