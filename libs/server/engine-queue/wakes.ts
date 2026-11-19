/**
 * The conditions the old tick wakes a parked item on that need no GitHub read (docs/engine-queue.md,
 * "The queue"): a JSR version it waits for is published or its start date arrived (`requeueMet` in
 * `src/agent-queue.ts`), or the Woodpecker pipelines it watches settled (`watchPipelines` in
 * `src/merge-ready.ts`). The tick reads them from the mirror's `engine_queue` and `engine_releases`
 * and asks JSR and Woodpecker through {@link ConditionReads}. Both answers are untrusted: each is
 * cut at {@link ANSWER_MAX_BYTES} and has a deadline, and a read that fails counts as not published
 * or unreadable.
 *
 * @module
 */
import type postgres from "postgres"
import { readBoundedJson } from "@spy4x/net/bounded-body"
import { pooledMap } from "@std/async"
import { type } from "arktype"
import { stringList } from "@server/engine-overview/json.ts"
import { newItem, READ_POOL, type Rows } from "./build.ts"
import { ACCOUNTS_FILE, CI_TIMEOUT_MS, ciTokenOf, type SignalHost } from "./load-hold.ts"
import { finishesMerge, type MergeRuns, QueueStatus } from "./queue.ts"
import { JSR_REF, startDateArrived, startDateReason } from "./refs.ts"

/** How long one JSR read may take before it counts as not published. */
export const JSR_TIMEOUT_MS = 10_000
/** The longest JSR or Woodpecker answer read, in bytes; a longer one counts as a failed read. */
export const ANSWER_MAX_BYTES = 4 * 1024 * 1024
/** How long a watched pipeline may stay pending or unreadable before its watch stops: 3 hours. */
export const MAX_WATCH_MS = 3 * 60 * 60 * 1000

/** The only Woodpecker server the token is ever sent to. */
const WOODPECKER = `https://ci.antonshubin.com`
/** A watched pipeline's address: group 1 is the repository's id, group 2 the pipeline's number. */
const PIPELINE_URL = /^https:\/\/ci\.antonshubin\.com\/repos\/(\d+)\/pipeline\/(\d+)(?:\/|$)/
/** Woodpecker pipeline states that are not final yet. */
const RUNNING = [`pending`, `running`]
/** Woodpecker pipeline states only the owner can move on: approve the pipeline, or not. */
const OWNER_ACTION = [`blocked`, `declined`]

/** The part of a JSR package's `meta.json` that says which versions exist. */
const JsrMeta = type({ versions: { "[string]": { "yanked?": `boolean` } } })
/** The part of a Woodpecker pipeline read. The pattern keeps a long or odd status out of a reason. */
const Pipeline = type({ status: /^[a-z_-]{1,32}$/ })
/** The part of a release's recipe that names its JSR packages. */
const Recipe = type({ jsr: `string[]` })
/** One item's `engine_queue.watches`. */
const Watches = type({
  pipeline: `string`,
  "after?": `string | null`,
  "pendingSince?": `string | null`,
}).array()

/** One pipeline an item watches. */
export type PipelineWatch = typeof Watches.infer[number]

/** What the tick asks the outside world. Neither read throws. */
export interface ConditionReads {
  /** Whether the JSR version `ref` is published and not yanked. */
  jsrPublished(ref: string): Promise<boolean>
  /** The Woodpecker status of the pipeline at `url`, `null` when it cannot be read. */
  pipelineStatus(url: string): Promise<string | null>
}

/** Which condition woke an item. */
export enum WakeKind {
  /** The pipelines it watches settled. */
  Watch = 1,
  /** A JSR version it waits for is published. */
  Jsr = 2,
  /** The start date it waits for arrived. */
  StartDate = 3,
}

/** An old queue row whose condition is met. */
export interface Wake {
  issue: string
  title: string
  source: string
  rank: number
  kind: WakeKind
  /** A watch that passed: its merge run goes outside the project's lead limit. */
  after: boolean
  /** Why it woke, in words. */
  why: string
}

/** What {@link readWakes} found. */
export interface Wakes {
  /** The JSR versions that count as published now. */
  published: ReadonlySet<string>
  /** The woken items, by issue. */
  woken: ReadonlyMap<string, Wake>
  /** The old queued or waiting items with a watch that has not settled. */
  unsettled: ReadonlySet<string>
  lines: string[]
}

/**
 * Whether the JSR version `ref` is published and not yanked, from the package's `meta.json`. A
 * malformed ref, a fetch error, a timeout, an answer other than 200, one over
 * {@link ANSWER_MAX_BYTES} or one of another shape counts as not published.
 */
async function jsrPublished(host: Pick<SignalHost, `fetch`>, ref: string): Promise<boolean> {
  const match = JSR_REF.exec(ref)
  if (!match) return false
  try {
    const response = await host.fetch(`https://jsr.io/@${match[1]}/${match[2]}/meta.json`, {
      signal: AbortSignal.timeout(JSR_TIMEOUT_MS),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return false
    }
    const meta = JsrMeta(await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES }))
    if (meta instanceof type.errors || !Object.hasOwn(meta.versions, match[3])) return false
    return meta.versions[match[3]].yanked !== true
  } catch {
    return false
  }
}

/**
 * The status of the Woodpecker pipeline at `url`, or `null`: an address on another host, no token,
 * a network error, a timeout, a redirect, a non-2xx answer, one over {@link ANSWER_MAX_BYTES} or one
 * of another shape. The token goes nowhere but the `Authorization` header to {@link WOODPECKER}.
 */
async function pipelineStatus(host: ConditionHost, url: string): Promise<string | null> {
  const [, id, number] = PIPELINE_URL.exec(url) ?? []
  if (!id || !host.home) return null
  try {
    const token = ciTokenOf(await host.readText(`${host.home}/${ACCOUNTS_FILE}`))
    if (!token) return null
    const response = await host.fetch(`${WOODPECKER}/api/repos/${id}/pipelines/${number}`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: `error`,
      signal: AbortSignal.timeout(CI_TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return null
    }
    const pipeline = Pipeline(await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES }))
    return pipeline instanceof type.errors ? null : pipeline.status
  } catch {
    return null
  }
}

/** What {@link hostConditions} reads through: the load signals' host. */
export type ConditionHost = Pick<SignalHost, `readText` | `fetch` | `home`>

/** This machine's condition reads, through `host`. */
export const hostConditions = (host: ConditionHost): ConditionReads => ({
  jsrPublished: (ref) => jsrPublished(host, ref),
  pipelineStatus: (url) => pipelineStatus(host, url),
})

/**
 * How one item's watches settled, or `null` while they have not, as the old `settleWatches` reads
 * them; `statuses` holds each pipeline's status by address (`null`: unreadable). Every pipeline
 * passed, or the list is empty: `after`. One ended any other way, or is `pending`, `running` or
 * unreadable more than {@link MAX_WATCH_MS} after its `pendingSince`: stopped, which a pipeline
 * still running does not hold back. A watch without a readable `pendingSince` never times out.
 */
export function settleWatches(
  watches: readonly PipelineWatch[],
  statuses: ReadonlyMap<string, string | null>,
  now: Date,
): { after: boolean; why: string } | null {
  const reasons: string[] = []
  let running = false
  for (const { pipeline, pendingSince } of watches) {
    const status = statuses.get(pipeline) ?? null
    if (status === `success`) continue
    if (status !== null && OWNER_ACTION.includes(status)) {
      reasons.push(`${pipeline} is ${status} in Woodpecker, which only the owner can move on`)
    } else if (status !== null && !RUNNING.includes(status)) {
      reasons.push(`${pipeline} ended ${status}`)
    } else if (pendingSince && now.getTime() - Date.parse(pendingSince) > MAX_WATCH_MS) {
      reasons.push(`${pipeline} is still running or unreadable after 3 hours`)
    } else running = true
  }
  if (reasons.length > 0) return { after: false, why: reasons.join(`; `) }
  if (running) return null
  const passed = watches.map((watch) => watch.pipeline).join(`, `)
  return { after: true, why: passed ? `${passed} passed` : `it watches no pipeline any more` }
}

/**
 * Whether the package of the JSR version `ref` is in the recipe of a release of that version that
 * has not ended, as the old `releaseUnfinished`: a `joined` release counts through the version of
 * the release it joined. A recipe that cannot be read counts as naming it, as the old tick fails
 * on one and wakes nothing.
 */
async function releaseUnfinished(tx: postgres.TransactionSql, ref: string): Promise<boolean> {
  const [, scope, name, version] = JSR_REF.exec(ref)!
  const rows = await tx<{ recipe: unknown }[]>`
    SELECT recipe FROM engine_releases WHERE stage NOT IN ('done', 'failed', 'resolved')
       AND (version = ${version}
         OR joined_to IN (SELECT id FROM engine_releases WHERE version = ${version}))`
  return rows.some((row) => {
    const recipe = Recipe(row.recipe)
    return recipe instanceof type.errors || recipe.jsr.includes(`@${scope}/${name}`)
  })
}

/** Runs `read` over the distinct `keys`, {@link READ_POOL} at a time; a read that throws is `fallback`. */
async function readAll<T>(
  keys: ReadonlySet<string>,
  read: (key: string) => Promise<T>,
  fallback: T,
): Promise<Map<string, T>> {
  const pairs = pooledMap(READ_POOL, keys, async (key) => {
    const value = await read(key).catch(() => fallback)
    return [key, value] as const
  })
  return new Map(await Array.fromAsync(pairs))
}

/**
 * What the old queue's `queued` and `waiting` rows wake on now, each distinct JSR version and
 * pipeline read once. A settled watch wakes its row before anything else does, as the old tick
 * settles watches first; then the first entry of `waits_on` that holds names the wake: a published
 * version, or a start date arrived at `now`, which needs no read. A published version whose release
 * is unfinished wakes nothing by itself. A `watches` value of another shape wakes nothing and adds
 * a line.
 */
export async function readWakes(
  tx: postgres.TransactionSql,
  conditions: ConditionReads,
  now: Date,
): Promise<Wakes> {
  const rows = await tx<
    {
      issue: string
      title: string
      source: string
      rank: number
      status: string
      watches: unknown
      waitsOn: unknown
    }[]
  >`
    SELECT issue, title, source, rank, status, watches, waits_on AS "waitsOn" FROM engine_queue
     WHERE status IN ('queued', 'waiting')
       AND (watches IS NOT NULL OR (status = 'waiting' AND waits_on IS NOT NULL))
     ORDER BY issue`
  const lines: string[] = []
  const unsettled = new Set<string>()
  const watchesOf = new Map<string, PipelineWatch[]>()
  for (const row of rows) {
    if (row.watches === null) continue
    const watches = Watches(row.watches)
    if (watches instanceof type.errors) {
      unsettled.add(row.issue)
      lines.push(`pipeline watch of ${row.issue} failed: ${watches.summary.slice(0, 300)}`)
    } else watchesOf.set(row.issue, watches)
  }
  const waitsOf = (row: { status: string; waitsOn: unknown }) =>
    row.status === `waiting` ? stringList(row.waitsOn) : []
  const refsOf = (row: { status: string; waitsOn: unknown }) =>
    waitsOf(row).filter((ref) => JSR_REF.test(ref))
  const urls = new Set([...watchesOf.values()].flat().map((watch) => watch.pipeline))
  const statuses = await readAll(urls, (url) => conditions.pipelineStatus(url), null)
  const refs = new Set(rows.flatMap(refsOf))
  const found = await readAll(refs, (ref) => conditions.jsrPublished(ref), false)
  const published = new Set<string>()
  const deferred = new Set<string>()
  for (const ref of refs) {
    if (found.get(ref)) (await releaseUnfinished(tx, ref) ? deferred : published).add(ref)
  }
  const woken = new Map<string, Wake>()
  for (const row of rows) {
    const { issue, title, source, rank } = row
    const watches = watchesOf.get(issue)
    const settled = watches ? settleWatches(watches, statuses, now) : null
    if (watches && !settled) unsettled.add(issue)
    if (settled) {
      woken.set(issue, { issue, title, source, rank, kind: WakeKind.Watch, ...settled })
      lines.push(`pipeline watch of ${issue} goes to a lead run: ${settled.why}`)
      continue
    }
    const met = waitsOf(row).find((ref) => published.has(ref) || startDateArrived(ref, now))
    if (met) {
      const [kind, why] = published.has(met)
        ? [WakeKind.Jsr, `${met} is published`]
        : [WakeKind.StartDate, startDateReason(met)]
      woken.set(issue, { issue, title, source, rank, kind, after: false, why })
      continue
    }
    const held = refsOf(row).filter((each) => deferred.has(each))
    if (held.length > 0) {
      lines.push(`${issue} keeps waiting: the release of ${held.join(`, `)} is unfinished`)
    }
  }
  return { published, woken, unsettled, lines }
}

/**
 * Puts each woken item in the shadow queue: one missing, dropped or waiting becomes queued, its
 * reason and `waitsOn` cleared. A watch wake takes rank 0, also on an item already queued, as the
 * old tick moves it to the front; a JSR or start-date wake keeps the old row's rank. A claimed item
 * is left alone, because a lead run has it, and so is a blocked or done one, whose work has ended.
 * Returns one line per item queued again.
 */
export function applyWakes(rows: Rows, wakes: Wakes): string[] {
  const lines: string[] = []
  for (const wake of wakes.woken.values()) {
    const rank = wake.kind === WakeKind.Watch ? 0 : wake.rank
    const item = rows.items.get(wake.issue)
    if (
      item?.status === QueueStatus.Claimed || item?.status === QueueStatus.Blocked ||
      item?.status === QueueStatus.Done
    ) continue
    if (item?.status === QueueStatus.Queued) {
      if (wake.kind !== WakeKind.Watch || item.rank === 0) continue
      item.rank = 0
      rows.changed.add(wake.issue)
      continue
    }
    if (item) {
      if (item.status === QueueStatus.Dropped) {
        item.handoff = null
        rows.handoffGone.add(wake.issue)
      }
      item.status = QueueStatus.Queued
      item.reason = null
      item.waitsOn = []
      item.rank = rank
    } else {
      rows.items.set(wake.issue, newItem(wake.issue, wake.title, wake.source, rank))
    }
    rows.changed.add(wake.issue)
    lines.push(`queued ${wake.issue} again: ${wake.why}`)
  }
  return lines
}

/** A run that finishes a merge: `after` when its watch passed, so it skips the project's limit. */
export interface MergeRun {
  after: boolean
}

/** The merge run of `issue`: a watch that settled in this pass, else one the old engine queued. */
export function mergeRunOf(issue: string, wakes: Wakes, runs: MergeRuns): MergeRun | undefined {
  const wake = wakes.woken.get(issue)
  if (wake?.kind === WakeKind.Watch) return { after: wake.after }
  return finishesMerge(runs, issue) ? { after: runs.mergeAfter.includes(issue) } : undefined
}

/** The `would_start` reason of a woken item, or `null` when nothing woke it. */
export const wokenReason = (wake: Wake | undefined) => wake ? `woken: ${wake.why}` : null
