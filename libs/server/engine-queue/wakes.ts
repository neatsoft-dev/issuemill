/**
 * The conditions the old tick wakes a parked item on that need no GitHub read
 * (docs/queue-waits.md, "Condition wakes"): a JSR version it waits for, or a newer one, is published,
 * its start date
 * arrived or Woodpecker lists the green pipelines its pipelines hold asks for (`requeueMet` in
 * `src/agent-queue.ts`), or the Woodpecker pipelines it watches settled (`watchPipelines` in
 * `src/merge-ready.ts`). The tick reads them from the mirror's `engine_queue` and
 * `engine_releases` and the new engine's `queue_releases`, and asks JSR and Woodpecker through
 * {@link ConditionReads}. Both answers are untrusted: each is cut at
 * {@link ANSWER_MAX_BYTES} and has a deadline, and a read that fails counts as not published, not
 * met or unreadable.
 *
 * @module
 */
import type postgres from "postgres"
import { readBoundedJson } from "@spy4x/net/bounded-body"
import { pooledMap } from "@std/async"
import { type } from "arktype"
import { stringList } from "@server/engine-overview/json.ts"
import { isRepo } from "../../domain/engine/machine-names.ts"
import { escape, install, issuemillRepo } from "@server/engine-settings/install.ts"
import { handoffWith } from "./answered.ts"
import { newItem, READ_POOL, type Rows } from "./build.ts"
import type { GitHub } from "./github.ts"
import { LandingKind, type LandingWrite, landOnItem } from "./landed.ts"
import { CI_TIMEOUT_MS, ciTokenOf, type SignalHost } from "./load-hold.ts"
import { finishesMerge, type MergeRuns, QueueStatus } from "./queue.ts"
import {
  isPipelineHold,
  JSR_REF,
  jsrReason,
  PIPELINES_REF,
  pipelinesReason,
  projectOf,
  SAMPLE_REF,
  startDateArrived,
  startDateReason,
  TEXT_MAX,
} from "./refs.ts"
import type { MainPipeline } from "./main-watch.ts"
import type { PinBump } from "./pin-bump.ts"
import { liveProjects } from "./store.ts"

/** How long one JSR read may take before it counts as not published. */
export const JSR_TIMEOUT_MS = 10_000
/** The longest JSR or Woodpecker answer read, in bytes; a longer one counts as a failed read. */
export const ANSWER_MAX_BYTES = 4 * 1024 * 1024
/** How long a watched pipeline may stay pending or unreadable before its watch stops: 3 hours. */
export const MAX_WATCH_MS = 3 * 60 * 60 * 1000

/** A pattern that matches no text. */
const NOTHING = /(?!)/

/**
 * A pipeline's address on the installation's Woodpecker (`ENGINE_WOODPECKER_URL`), the only server
 * the token is ever sent to: group 1 is the repository's id, group 2 the pipeline's number. Without
 * a Woodpecker it matches nothing, so no address is watched, read or restarted.
 */
export function pipelineUrl(): RegExp {
  const origin = install().woodpeckerUrl
  if (!origin) return NOTHING
  return new RegExp(`^${escape(origin)}/repos/(\\d+)/pipeline/(\\d+)(?:/|$)`)
}

/**
 * The address of the pipeline `url` names on the installation's Woodpecker ({@link pipelineUrl}),
 * rebuilt from its repository id and number so nothing after them is kept; `null` for an address on
 * any other host, and for every address without a Woodpecker.
 */
export function pipelineAddress(url: string): string | null {
  const [, id, number] = pipelineUrl().exec(url) ?? []
  return id ? `${install().woodpeckerUrl}/repos/${id}/pipeline/${number}` : null
}
/**
 * Woodpecker pipeline states that are not final yet: a new pipeline reports `created` before
 * `pending` and `running`.
 */
export const RUNNING = [`created`, `pending`, `running`]
/** Woodpecker pipeline states only the owner can move on: approve the pipeline, or not. */
export const OWNER_ACTION = [`blocked`, `declined`]

/** The part of a JSR package's `meta.json` that says which versions exist. */
const JsrMeta = type({ versions: { "[string]": { "yanked?": `boolean` } } })
/** A Woodpecker status. The pattern keeps a long or odd status out of a reason. */
const Status = type(/^[a-z_-]{1,32}$/)
/** The part of a Woodpecker pipeline read. */
const Pipeline = type({ status: Status, "event?": `string`, "ref?": `string` })
/** Final states Woodpecker gives a push pipeline when a newer push replaces it. */
const REPLACED = [`killed`, `skipped`]
/** The most pages read for a green pipeline hold: 500 pipelines. */
export const PIPELINE_PAGES = 10
/** Twelve pages for 600 records plus two for overlap between reads. */
const SAMPLE_PAGES = 14
const SampleNumber = type(`0 < number.integer <= 9007199254740991`)
/** The part of Woodpecker's repository lookup read. */
export const PipelineRepo = type({ id: `number.integer`, "full_name?": `string` })
/** The part of a page of Woodpecker's pipeline list read. */
export const PipelinePage = type({
  "commit?": `string`,
  number: `number.integer`,
  "event?": `string`,
  "status?": `string`,
  "ref?": `string`,
}).array()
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
  /**
   * The ref that meets a wait on the JSR version `ref`: `ref` itself, else the lowest newer stable
   * version of its package that is published and not yanked; `null` when there is none.
   */
  jsrMet(ref: string): Promise<string | null>
  /** The Woodpecker status of the pipeline at `url`, `null` when it cannot be read. */
  pipelineStatus(url: string): Promise<string | null>
  /**
   * Whether Woodpecker lists the pipelines a green hold or sample asks for,
   * `null` when it cannot tell.
   */
  pipelinesMet(entry: string): Promise<boolean | null>
}

/** Which condition woke an item. */
export enum WakeKind {
  /** The pipelines it watches settled. */
  Watch = 1,
  /** A JSR version it waits for, or a newer one, is published. */
  Jsr = 2,
  /** The start date it waits for arrived. */
  StartDate = 3,
  /** Woodpecker lists the pipelines a green hold or sample asks for. */
  Pipelines = 4,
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
  /**
   * The `after` steps of a watch a run stored on the new queue's row (`settle.ts`), set only on
   * such a wake: {@link landWatches} moves the wake onto that row.
   */
  steps?: string[]
  /**
   * On a {@link WakeKind.Jsr} wake: the published JSR versions to bump to, those that met its
   * waits, each once.
   */
  bump?: string[]
  /** On a {@link WakeKind.Jsr} wake: the JSR versions it still waits for, unpublished or held. */
  left?: string[]
  /** What {@link bumpWakes} did, which becomes the requeued item's reason. */
  note?: string
}

/** What {@link readWakes} found. */
export interface Wakes {
  /** The awaited JSR versions that count as published now, each with the version that met it. */
  published: ReadonlyMap<string, string>
  /** The woken items, by issue. */
  woken: ReadonlyMap<string, Wake>
  /** The old queued or waiting items with a watch that has not settled. */
  unsettled: ReadonlySet<string>
  lines: string[]
}

/**
 * The versions the `meta.json` of `ref`'s package lists, with `ref`'s own scope, name and version.
 * `null` for a malformed ref, which asks nothing, a fetch error, a timeout, an answer other than
 * 200, one over {@link ANSWER_MAX_BYTES} or one of another shape.
 */
async function jsrVersions(host: Pick<SignalHost, `fetch`>, ref: string) {
  const match = JSR_REF.exec(ref)
  if (!match) return null
  const [, scope, name, version] = match
  try {
    const response = await host.fetch(`https://jsr.io/@${scope}/${name}/meta.json`, {
      signal: AbortSignal.timeout(JSR_TIMEOUT_MS),
    })
    if (response.status !== 200) {
      await response.body?.cancel()
      return null
    }
    const meta = JsrMeta(await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES }))
    return meta instanceof type.errors ? null : { scope, name, version, versions: meta.versions }
  } catch {
    return null
  }
}

/** Whether `versions` lists `version` and it is not yanked. */
const isOut = (versions: typeof JsrMeta.infer[`versions`], version: string) =>
  Object.hasOwn(versions, version) && versions[version].yanked !== true

/**
 * Whether the JSR version `ref` itself is published and not yanked; a read that fails
 * ({@link jsrVersions}) counts as not published. A release is only out at its own version, so no
 * newer one counts here.
 */
export async function jsrPublished(
  host: Pick<SignalHost, `fetch`>,
  ref: string,
): Promise<boolean> {
  const read = await jsrVersions(host, ref)
  return read !== null && isOut(read.versions, read.version)
}

/** Orders two versions by their three numbers, a pre-release tag aside. */
function byNumbers(a: string, b: string): number {
  const [x, y] = [a, b].map((version) => version.split(`-`)[0].split(`.`).map(Number))
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/**
 * The ref that meets a wait on the JSR version `ref`: `ref` itself when published and not yanked,
 * else the lowest stable version of the same package above it that is, so the pins move the least.
 * A stable version is above its own pre-releases. A key of JSR's answer counts only as a ref
 * {@link JSR_REF} matches. `null` when none does or the read fails ({@link jsrVersions}).
 */
async function jsrMet(host: Pick<SignalHost, `fetch`>, ref: string): Promise<string | null> {
  const read = await jsrVersions(host, ref)
  if (!read) return null
  const { scope, name, version, versions } = read
  if (isOut(versions, version)) return ref
  const preRelease = version.includes(`-`)
  let lowest: string | null = null
  for (const key of Object.keys(versions)) {
    if (key.includes(`-`) || !JSR_REF.test(`jsr:@${scope}/${name}@${key}`)) continue
    const order = byNumbers(key, version)
    if (order < 0 || (order === 0 && !preRelease) || !isOut(versions, key)) continue
    if (lowest === null || byNumbers(key, lowest) < 0) lowest = key
  }
  return lowest === null ? null : `jsr:@${scope}/${name}@${lowest}`
}

/**
 * The Woodpecker token in the accounts file, or `null` without the file or a token, and without a
 * Woodpecker (`ENGINE_WOODPECKER_URL`), so no read of Woodpecker starts.
 */
export async function tokenOf(host: ConditionHost): Promise<string | null> {
  if (!install().woodpeckerUrl || !host.accountsFile) return null
  return ciTokenOf(await host.readText(host.accountsFile))
}

/**
 * What Woodpecker's API answers at `path`, `null` on a non-2xx answer except a late cancel.
 * The token goes nowhere but the `Authorization` header to the installation's Woodpecker.
 * Throws without one
 * ({@link tokenOf} gives no token then), on a network error, a timeout after `ms`
 * ({@link CI_TIMEOUT_MS} by default),
 * a redirect, an answer over {@link ANSWER_MAX_BYTES} or one that is no JSON.
 */
export async function woodpecker(
  host: ConditionHost,
  token: string,
  path: string,
  method = `GET`,
  body?: string,
  ms = CI_TIMEOUT_MS,
): Promise<unknown> {
  const origin = install().woodpeckerUrl
  if (!origin) throw new Error(`no Woodpecker is set (ENGINE_WOODPECKER_URL)`)
  const response = await host.fetch(`${origin}/api/${path}`, {
    method,
    body,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": `application/json` } : {}),
    },
    redirect: `error`,
    signal: AbortSignal.timeout(ms),
  })
  if (!response.ok) {
    await response.body?.cancel()
    // A pipeline can finish between the detail read and the cancellation.
    if (method === `POST` && path.endsWith(`/cancel`) && response.status === 400) return true
    return null
  }
  if (response.status === 204) return true
  return await readBoundedJson(response, { maxBytes: ANSWER_MAX_BYTES })
}

async function pipelineRepo(host: ConditionHost, token: string, repo: string) {
  const path = repo.split(`/`).map(encodeURIComponent).join(`/`)
  return PipelineRepo(await woodpecker(host, token, `repos/lookup/${path}`))
}

const Cancellation = type({ cancel_previous_pipeline_events: `string[] | null` })

/**
 * Remove only push from the cancellation list, `true` when it changed. A failed read must never
 * overwrite the list. A `null` list counts as empty. Without a Woodpecker URL or token it asks
 * nothing and returns `false`; an unreadable accounts file throws.
 */
export async function keepPushPipelines(host: ConditionHost, repo: string): Promise<boolean> {
  const token = await tokenOf(host)
  if (!token) return false
  const found = await pipelineRepo(host, token, repo)
  if (found instanceof type.errors) throw new Error(`repository lookup failed`)
  const path = `repos/${found.id}`
  const record = Cancellation(await woodpecker(host, token, path))
  if (record instanceof type.errors) throw new Error(`repository read failed`)
  const events = record.cancel_previous_pipeline_events ?? []
  if (!events.includes(`push`)) return false
  const body = JSON.stringify({
    cancel_previous_pipeline_events: events.filter((e) => e !== `push`),
  })
  if (await woodpecker(host, token, path, `PATCH`, body) === null) {
    throw new Error(`repository update failed`)
  }
  return true
}

/**
 * The status of the Woodpecker pipeline at `url`, or `null`: an address on another host, no token,
 * a network error, a timeout, a redirect, a non-2xx answer, one over {@link ANSWER_MAX_BYTES} or
 * one of another shape. A `push` pipeline that ended {@link REPLACED} answers the status of the
 * newer one that replaced it, when {@link replacement} finds one.
 */
async function pipelineStatus(host: ConditionHost, url: string): Promise<string | null> {
  const [, id, number] = pipelineUrl().exec(url) ?? []
  if (!id) return null
  try {
    const token = await tokenOf(host)
    if (!token) return null
    const pipeline = Pipeline(await woodpecker(host, token, `repos/${id}/pipelines/${number}`))
    if (pipeline instanceof type.errors) return null
    const { status, event, ref } = pipeline
    if (!REPLACED.includes(status) || event !== `push` || !ref) return status
    return await replacement(host, token, id, Number(number), ref) ?? status
  } catch {
    return null
  }
}

/**
 * The status of the newest `push` pipeline of `ref` numbered above `number` on page 1 of
 * repository `id`'s pipeline list (50, newest first), the one that replaced pipeline `number`.
 * `null` when the page lists none, cannot be read (see {@link woodpecker}) or has another shape,
 * or that pipeline's status is missing or odd. One bounded read, whatever the page holds.
 */
async function replacement(
  host: ConditionHost,
  token: string,
  id: string,
  number: number,
  ref: string,
): Promise<string | null> {
  try {
    const list = PipelinePage(
      await woodpecker(host, token, `repos/${id}/pipelines?perPage=50&page=1`),
    )
    if (list instanceof type.errors) return null
    const newer = list.filter((pipeline) =>
      pipeline.number > number && pipeline.event === `push` && pipeline.ref === ref
    )
    if (newer.length === 0) return null
    const newest = newer.reduce((a, b) => (b.number > a.number ? b : a))
    const status = Status(newest.status)
    return status instanceof type.errors ? null : status
  } catch {
    return null
  }
}

/**
 * Whether Woodpecker lists the green pipelines a {@link PIPELINES_REF} entry asks for, as the old
 * `pipelinesMet`: its event, status `success`, numbered above the baseline. It looks the repository
 * up, then reads pages of 50 newest first and stops at the count (true), an empty page or a page
 * that reaches the baseline (false). After {@link PIPELINE_PAGES} pages with neither it answers
 * true: 500 newer pipelines mean the data exists, and a hold forever would be silent. A pipeline
 * that a new one pushes onto the next page counts once. `null` when the entry is malformed, there
 * is no token, or the lookup or a page cannot be read (see {@link woodpecker}) or has another
 * shape. A {@link SAMPLE_REF} counts any event and status, and never treats the page limit
 * as evidence that enough distinct records exist.
 */
async function pipelinesMet(host: ConditionHost, entry: string): Promise<boolean | null> {
  const sample = SAMPLE_REF.exec(entry)
  const match = sample ?? PIPELINES_REF.exec(entry)
  if (!match) return null
  const [, repo, event] = match
  const [count, after] = match.slice(-2).map(Number)
  try {
    const token = await tokenOf(host)
    if (!token) return null
    const found = await pipelineRepo(host, token, repo)
    if (found instanceof type.errors) return null
    if (sample && !SampleNumber.allows(found.id)) return null
    const seen = new Set<number>()
    const pages = sample ? SAMPLE_PAGES : PIPELINE_PAGES
    for (let page = 1; page <= pages; page++) {
      const list = PipelinePage(
        await woodpecker(host, token, `repos/${found.id}/pipelines?perPage=50&page=${page}`),
      )
      if (list instanceof type.errors) return null
      for (const pipeline of list) {
        if (sample && !SampleNumber.allows(pipeline.number)) return null
        if (pipeline.number <= after) continue
        if (sample || (pipeline.event === event && pipeline.status === `success`)) {
          seen.add(pipeline.number)
        }
      }
      if (seen.size >= count) return true
      if (list.length === 0 || list.some(({ number }) => number <= after)) return false
    }
    return !sample
  } catch {
    return null
  }
}

const TagBuild = type({
  number: `number.integer > 0`,
  "repo_id?": `number.integer`,
  event: `'tag'`,
  ref: `string`,
  commit: `string`,
  "status?": Status,
})

const ListedTag = type({ ref: `string` })

/**
 * Find the release's build among the newest 50 tags, or reuse its saved address. Verify the
 * repository and pipeline detail every pass. A listed build can wait through an unreadable
 * detail response, but only a matching detail can supply its status. `false` only when the list
 * was read and every row names another tag: Woodpecker has no pipeline for this one. `null` for
 * anything uncertain, a row of this tag that does not match included, since `false` has the tag's
 * push sent again (`release-publish.ts`) and a second build can publish twice.
 */
export async function tagPipeline(
  host: ConditionHost,
  repo: string,
  tag: string,
  commit: string,
  saved: string | null,
): Promise<{ url: string; status: string | null } | false | null> {
  try {
    const token = await tokenOf(host)
    if (!token) return null
    const found = await pipelineRepo(host, token, repo)
    if (found instanceof type.errors || found.id <= 0) return null
    const matches = (row: unknown): row is typeof TagBuild.infer =>
      TagBuild.allows(row) && (row.repo_id === undefined || row.repo_id === found.id) &&
      row.ref === `refs/tags/${tag}` && row.commit === commit
    const path = `repos/${found.id}/pipelines`
    let number: string
    if (saved === null) {
      const list = await woodpecker(host, token, `${path}?perPage=50&event=tag`)
      if (!Array.isArray(list)) return null
      const build = list.find(matches)
      if (!build) {
        const other = (row: unknown) => ListedTag.allows(row) && row.ref !== `refs/tags/${tag}`
        return list.every(other) ? false : null
      }
      number = String(build.number)
    } else {
      const [, id, n] = pipelineUrl().exec(saved) ?? []
      if (id !== String(found.id)) return null
      number = n
    }
    const url = `${install().woodpeckerUrl}/repos/${found.id}/pipeline/${number}`
    const detail = await woodpecker(host, token, `${path}/${number}`).catch(() => null)
    const status = matches(detail) && String(detail.number) === number
      ? detail.status ?? null
      : null
    return { url, status }
  } catch {
    return null
  }
}

/** What {@link hostConditions} reads through: the load signals' host. */
export type ConditionHost = Pick<SignalHost, `readText` | `fetch` | `accountsFile`>

/** This machine's condition reads, through `host`. */
export const hostConditions = (host: ConditionHost): ConditionReads => ({
  jsrPublished: (ref) => jsrPublished(host, ref),
  jsrMet: (ref) => jsrMet(host, ref),
  pipelineStatus: (url) => pipelineStatus(host, url),
  pipelinesMet: (entry) => pipelinesMet(host, entry),
})

/**
 * How one item's watches settled, or `null` while they have not, as the old `settleWatches` reads
 * them; `statuses` holds each pipeline's status by address (`null`: unreadable). Every pipeline
 * passed, or the list is empty: `after`. One ended any other way (`skipped`: it was skipped, as no
 * newer push replaced it), or is not final yet ({@link RUNNING}) or unreadable more than
 * {@link MAX_WATCH_MS} after its `pendingSince`: stopped, which a pipeline still running does not
 * hold back. A watch without a readable `pendingSince` never times out. The clock keeps running
 * while the engine is paused: a pipeline still running after 3 hours is stuck either way, and a
 * stopped watch only queues a lead run, which the pause holds.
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
    } else if (status === `skipped`) {
      reasons.push(`${pipeline} was skipped`)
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
 * the release it joined. Both the mirror's `engine_releases` and the new engine's own
 * `queue_releases` count, so a version the tick cut wakes nothing until its row is `done`. A recipe
 * that cannot be read counts as naming it, as the old tick fails on one and wakes nothing.
 */
async function releaseUnfinished(
  sql: postgres.Sql | postgres.TransactionSql,
  ref: string,
): Promise<boolean> {
  const [, scope, name, version] = JSR_REF.exec(ref)!
  const rows = await sql<{ recipe: unknown }[]>`
    SELECT recipe FROM engine_releases WHERE stage NOT IN ('done', 'failed', 'resolved')
       AND (version = ${version}
         OR joined_to IN (SELECT id FROM engine_releases WHERE version = ${version}))
    UNION ALL
    SELECT recipe FROM queue_releases WHERE stage NOT IN ('done', 'failed', 'resolved')
       AND (version = ${version}
         OR joined_to IN (SELECT id FROM queue_releases WHERE version = ${version}))`
  return rows.some((row) => {
    const recipe = Recipe(row.recipe)
    return recipe instanceof type.errors || recipe.jsr.includes(`@${scope}/${name}`)
  })
}

/**
 * Runs `read` over the distinct `keys`, {@link READ_POOL} at a time; a read that throws is
 * `fallback`.
 */
async function readAll<K, T>(
  keys: ReadonlySet<K>,
  read: (key: K) => Promise<T>,
  fallback: T,
): Promise<Map<K, T>> {
  const pairs = pooledMap(READ_POOL, keys, async (key) => {
    const value = await read(key).catch(() => fallback)
    return [key, value] as const
  })
  return new Map(await Array.fromAsync(pairs))
}

/** A queue row as {@link readWakes} reads it, from either queue. */
interface WakeRow {
  issue: string
  title: string
  source: string
  rank: number
  status: string
  watches: unknown
  waitsOn: unknown
  /** Whether the row still holds merges: its watch waits until the tick merged them. */
  merging: boolean
}

/**
 * What the old queue's `queued` and `waiting` rows wake on now, each distinct JSR version,
 * pipeline and pipelines hold read once. A live project's old rows add nothing: its `waits_on`
 * comes from the new queue's waiting rows instead (`carry-over.ts`), and its watches from the new
 * queue's queued rows. A settled watch wakes its row before anything else does, as the old tick
 * settles watches first; then the first entry of `waits_on` that holds names the wake: a
 * published version (or a newer one, {@link ConditionReads.jsrMet}), a pipelines hold Woodpecker
 * finds met (not met or unreadable keeps it waiting), or a start date arrived at `now`, which needs
 * no read, once every JSR version the row waits on counts as published. A version found whose own
 * release is unfinished wakes nothing by itself, and holds back a start date like an unpublished
 * one. A `watches` value of another shape
 * wakes nothing and adds a line. The watches a run stored on a queued row of the new queue are read
 * too, in place of the mirrored row's; their wake carries the watches' `after` steps. A row that
 * still holds merges keeps its watch unsettled and unread: the tick merges first. This differs from
 * the old `watchPipelines`, which settles such a watch while its merges are still pending. The new
 * queue's rows are taken as the pass's unsaved `queue` has them: its carried holds, renamed and
 * dropped aliases and landings. Only a row's watches, which `queue` does not carry, are read from
 * `queue_items`.
 */
export async function readWakes(
  sql: postgres.Sql | postgres.TransactionSql,
  conditions: ConditionReads,
  now: Date,
  queue: Rows,
): Promise<Wakes> {
  const old = await sql<WakeRow[]>`
    SELECT issue, title, source, rank, status, watches, waits_on AS "waitsOn",
      merges IS NOT NULL AS merging FROM engine_queue
     WHERE status IN ('queued', 'waiting')
       AND (watches IS NOT NULL OR (status = 'waiting' AND waits_on IS NOT NULL))
     ORDER BY issue`
  // A live project's waits and watches are the new queue's own: its old rows never change again.
  const live = await liveProjects(sql)
  const isLive = (issue: string) => live.has(projectOf(issue))
  const items = [...queue.items.values()]
  const ownWaiting: WakeRow[] = items
    .filter((item) =>
      item.status === QueueStatus.Waiting && item.waitsOn.length > 0 && isLive(item.issue)
    )
    .map(({ issue, title, source, rank, waitsOn }) => ({
      issue,
      title,
      source,
      rank,
      status: `waiting`,
      watches: null,
      waitsOn,
      merging: false,
    }))
  const ownWaits = new Map(ownWaiting.map((row) => [row.issue, stringList(row.waitsOn)]))
  const kept = old.filter((row) => !isLive(row.issue))
  const listed = new Set(kept.map((row) => row.issue))
  const rows = [...kept, ...ownWaiting.filter((row) => !listed.has(row.issue))]
    .sort((a, b) => a.issue.localeCompare(b.issue))
  // A run's watch the new queue stored stands in for the mirrored row's, which stops changing once
  // the old engine is off.
  const stored = await sql<{ id: string; watches: unknown }[]>`
    SELECT id, watches FROM queue_items WHERE watches IS NOT NULL`
  const watched = new Map(stored.map((row) => [row.id, row.watches]))
  const own = items
    .filter((item) => item.status === QueueStatus.Queued && watched.has(item.id))
    .map(({ id, issue, title, source, rank, merges }) => ({
      issue,
      title,
      source,
      rank,
      watches: watched.get(id),
      merging: merges !== null,
    }))
    .sort((a, b) => a.issue.localeCompare(b.issue))
  const ownIssues = new Set(own.map((row) => row.issue))
  for (const row of own) {
    const mirrored = rows.find((each) => each.issue === row.issue)
    if (mirrored) Object.assign(mirrored, { watches: row.watches, merging: row.merging })
    else rows.push({ ...row, status: `queued`, waitsOn: null })
  }
  const lines: string[] = []
  const unsettled = new Set<string>()
  const watchesOf = new Map<string, PipelineWatch[]>()
  for (const row of rows) {
    if (row.watches === null) continue
    if (row.merging) {
      unsettled.add(row.issue)
      continue
    }
    const watches = Watches(row.watches)
    if (watches instanceof type.errors) {
      unsettled.add(row.issue)
      lines.push(`pipeline watch of ${row.issue} failed: ${watches.summary.slice(0, 300)}`)
    } else watchesOf.set(row.issue, watches)
  }
  const waitsOf = (row: WakeRow) =>
    isLive(row.issue)
      ? ownWaits.get(row.issue) ?? []
      : row.status === `waiting`
      ? stringList(row.waitsOn)
      : []
  const refsOf = (row: WakeRow) => waitsOf(row).filter((ref) => JSR_REF.test(ref))
  const urls = new Set([...watchesOf.values()].flat().map((watch) => watch.pipeline))
  const statuses = await readAll(urls, (url) => conditions.pipelineStatus(url), null)
  const refs = new Set(rows.flatMap(refsOf))
  const found = await readAll(refs, (ref) => conditions.jsrMet(ref), null)
  const holds = new Set(
    rows.flatMap((row) => waitsOf(row).filter(isPipelineHold)),
  )
  const metHolds = await readAll(holds, (entry) => conditions.pipelinesMet(entry), null)
  const holdMet = (ref: string) => metHolds.get(ref) === true
  const published = new Map<string, string>()
  const deferred = new Map<string, string>()
  for (const ref of refs) {
    const by = found.get(ref)
    if (by) (await releaseUnfinished(sql, by) ? deferred : published).set(ref, by)
  }
  const woken = new Map<string, Wake>()
  for (const row of rows) {
    const { issue, title, source, rank } = row
    const watches = watchesOf.get(issue)
    const settled = watches ? settleWatches(watches, statuses, now) : null
    if (watches && !settled) unsettled.add(issue)
    if (settled) {
      const steps = ownIssues.has(issue)
        ? { steps: watches!.flatMap((watch) => watch.after ? [watch.after] : []) }
        : {}
      woken.set(issue, { issue, title, source, rank, kind: WakeKind.Watch, ...settled, ...steps })
      lines.push(`pipeline watch of ${issue} goes to a lead run: ${settled.why}`)
      continue
    }
    // A start date wakes no run that would wait on a version still out.
    const versionsIn = refsOf(row).every((ref) => published.has(ref))
    const met = waitsOf(row).find((ref) =>
      published.has(ref) || (versionsIn && startDateArrived(ref, now)) || holdMet(ref)
    )
    if (met) {
      const [kind, why] = published.has(met)
        ? [WakeKind.Jsr, jsrReason(met, published.get(met)!)]
        : holdMet(met)
        ? [WakeKind.Pipelines, pipelinesReason(met)]
        : [WakeKind.StartDate, startDateReason(met)]
      const jsr = kind === WakeKind.Jsr
        ? {
          bump: [...new Set(refsOf(row).flatMap((ref) => published.get(ref) ?? []))],
          left: refsOf(row).filter((ref) => !published.has(ref)),
        }
        : {}
      woken.set(issue, { issue, title, source, rank, kind, after: false, why, ...jsr })
      continue
    }
    const held = new Set(refsOf(row).flatMap((each) => deferred.get(each) ?? []))
    if (held.size > 0) {
      lines.push(`${issue} keeps waiting: the release of ${[...held].join(`, `)} is unfinished`)
    }
  }
  return { published, woken, unsettled, lines }
}

/**
 * Bumps the pins of each JSR wake before {@link applyWakes} queues it again (`pin-bump.ts`), and
 * keeps what happened as the wake's `note`, its item's reason, so the woken lead knows. A project
 * in shadow mode only records the bump it would make, and a tick without `bump` (`engine:tick`)
 * records that it made none. The note also names the JSR versions the item still waits for, since
 * the wake clears its `waitsOn` and no later tick returns to them. A stopped bump still wakes the
 * item. Returns one line per wake it bumped for.
 */
export async function bumpWakes(
  wakes: Wakes,
  live: ReadonlySet<string>,
  bump: PinBump | undefined,
): Promise<string[]> {
  const lines: string[] = []
  for (const wake of wakes.woken.values()) {
    if (wake.kind !== WakeKind.Jsr || !wake.bump?.length) continue
    const refs = wake.bump.join(`, `)
    const done = !live.has(projectOf(wake.issue))
      ? `Shadow mode: the tick would bump the pins of ${refs} on its open pull request's branch.`
      : bump
      ? await bump(wake.issue, wake.bump)
      : `This tick bumps no pin, so the lead must bump ${refs} itself.`
    const left = wake.left?.length
      ? ` Still awaited and not moved: ${wake.left.join(`, `)}, not published yet or its ` +
        `release unfinished; wait for them or bump them yourself.`
      : ``
    wake.note = `${wake.why}. ${done}${left}`.slice(0, TEXT_MAX)
    lines.push(`pin bump of ${wake.issue}: ${done}`)
  }
  return lines
}

/**
 * Puts each woken item in the shadow queue: one missing, dropped or waiting becomes queued, its
 * `waitsOn` cleared and its reason set to the wake's `note` ({@link bumpWakes}), else cleared. An
 * item already queued takes the note too. A watch wake takes rank 0, also on an item already
 * queued, as the old tick moves it to the front; any other wake keeps the old row's rank. A
 * claimed item is left alone, because a lead run has it, and so is a blocked or done one, whose
 * work has ended.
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
      // The queue's own requeue of a published version (`requeueWaiting`) ran first.
      if (wake.note && item.reason !== wake.note) {
        item.reason = wake.note
        rows.changed.add(wake.issue)
      }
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
      item.reason = wake.note ?? null
      item.waitsOn = []
      item.rank = rank
    } else {
      const made = newItem(wake.issue, wake.title, wake.source, rank)
      rows.items.set(wake.issue, { ...made, reason: wake.note ?? null })
    }
    rows.changed.add(wake.issue)
    lines.push(`queued ${wake.issue} again: ${wake.why}`)
  }
  return lines
}

/**
 * What a settled watch of the new queue leaves for the next run, as the old `settleWatches`: the
 * reason, which names the `after` steps once every pipeline passed, and the handoff section.
 */
export function watchLanding(wake: Pick<Wake, `after` | `why` | `steps`>): {
  reason: string
  section: string
} {
  if (!wake.after) {
    return { reason: wake.why, section: `## Pipeline watch stopped\n\n${wake.why}.` }
  }
  const reason = `${wake.why}; now: ${(wake.steps ?? []).join(` `)}`
  return { reason, section: `## Pipeline passed\n\nThe tick saw ${reason}` }
}

/**
 * Moves each settled watch of the new queue onto its item in `rows` ({@link watchLanding}): the
 * reason set, rank 0 and the section added to the handoff, so the next brief carries them. Answers
 * the writes for `saveLandings`, which also clear the watches.
 */
export function landWatches(rows: Rows, wakes: Wakes): LandingWrite[] {
  const writes: LandingWrite[] = []
  for (const wake of wakes.woken.values()) {
    const item = rows.items.get(wake.issue)
    if (!wake.steps || !item) continue
    const landing = watchLanding(wake)
    const reason = landing.reason.slice(0, TEXT_MAX)
    const handoff = handoffWith(item.handoff, landing.section.slice(0, TEXT_MAX))
    writes.push(
      landOnItem(LandingKind.Watch, item, { status: item.status, reason, handoff, rank: 0 }),
    )
  }
  return writes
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

// A cancellation stops the whole pipeline. Leave any unfamiliar step or second workflow alone.
const MainBuild = type({
  event: "'push'",
  "deploy_to?": "''",
  "deploy_task?": "''",
  ref: "'refs/heads/main'",
  number: "number.integer",
  commit: "string",
  status: "'pending' | 'running'",
  workflows: [{
    name: "'ci'",
    children: type({
      name:
        "'git' | 'postgres' | 'valkey' | 'check' | 'secrets' | 'image-api' | 'image-spa-prod' | 'image-admin-prod' | 'image-mpa-prod'",
    }).array().atLeastLength(1),
  }],
})

/**
 * The newest push for main's tip among Woodpecker's last 10, or null on a missing or failed read.
 * A rerun can have the highest number, so resolve mixed commits against GitHub. The tip `readMain`
 * gives can be older than the list, so a pipeline is cancelled only once a `fresh` read agrees.
 */
export async function mainPipeline(
  host: ConditionHost,
  repo: string,
  readMain: (repo: string, fresh?: boolean) => Promise<
    { tip: string; cancel: boolean } | undefined
  >,
  requests?: ReturnType<typeof checkRequests>,
  donePage?: string,
): Promise<MainPipeline | null> {
  try {
    const token = await tokenOf(host)
    if (!token) return null
    const found = await pipelineRepo(host, token, repo)
    if (found instanceof type.errors) return null
    if (
      requests && found.full_name &&
      (found.full_name === `${install().owner}/issuemill` ||
        isRepo(found.full_name, issuemillRepo()))
    ) {
      await requests(repo, found.id, token).catch(() => {})
    }
    const path = `repos/${found.id}/pipelines?event=push&branch=main&perPage=10`
    const list = PipelinePage(await woodpecker(host, token, path))
    if (list instanceof type.errors) return null
    const pushes = list
      .filter(({ event, ref }) => event === `push` && ref === `refs/heads/main`)
      .sort((a, b) => b.number - a.number)
    const newest = pushes[0]
    if (!newest) return null
    const mixed = pushes.some((run) => run.commit !== newest.commit)
    const stale = pushes.filter((run) =>
      run.number < newest.number && run.commit && run.commit !== newest.commit &&
      (run.status === `pending` || run.status === `running`)
    )
    // A match can only suppress work. Never reuse a tip for a step or cancellation.
    const page = mixed && !stale.length
      ? JSON.stringify(pushes.map(({ number, status, commit }) => [number, status, commit]))
      : undefined
    if (page && page === donePage) return null
    const main = mixed ? await readMain(repo) : undefined
    if (mixed && !main?.tip) return null
    const current = main ? pushes.find((run) => run.commit === main.tip) : newest
    if (!current?.status) return null
    if (
      main?.cancel && current === newest &&
      [`pending`, `running`, `success`].includes(current.status)
    ) {
      let fresh: ReturnType<typeof readMain> | undefined
      // Until the tip is green, the oldest build runs on: merges faster than CI would otherwise
      // cancel each one in turn, and main would never get a result.
      let spare = current.status !== `success`
      for (const run of stale.toReversed()) {
        const detail = `repos/${found.id}/pipelines/${run.number}`
        const build = MainBuild(await woodpecker(host, token, detail).catch(() => null))
        if (
          build instanceof type.errors || build.number !== run.number ||
          build.commit !== run.commit
        ) continue
        if (spare) {
          spare = false
          continue
        }
        fresh ??= readMain(repo, true)
        if ((await fresh)?.tip !== main.tip) break
        await woodpecker(host, token, `${detail}/cancel`, `POST`).catch(() => null)
      }
    }
    return { number: current.number, status: current.status, ...(page && { page }) }
  } catch {
    return null
  }
}

// Woodpecker lists a pipeline before it has loaded its configuration and saved the workflows.
const Built = type({ status: `string`, workflows: `unknown[] > 0` })
const Edit = type({
  event: "'pull_request_metadata'",
  ref: /^refs\/pull\/[1-9]\d*\/(head|merge)$/,
  number: `number.integer > 0`,
  commit: /^[a-f0-9]{40}$/,
  refspec: `string`,
  author: `string`,
  status: "'success' | 'pending' | 'running'",
  workflows: [{ name: "'ready'" }],
})
const Push = type({
  event: "'pull_request'",
  number: `number.integer > 0`,
  ref: `string`,
  commit: `string`,
  refspec: `string`,
  author: `string`,
  workflows: [{ name: "'wip'" }],
})

/**
 * An edit cannot tell us whether a full run exists. Inspect the latest push to that PR head.
 * Prefer restarting the WIP push because another edit cannot cancel a push. When Woodpecker
 * missed the push, restart the request instead. The dispatcher serializes polls and rechecks
 * history on startup. A failed read or restart leaves that request for the next poll.
 */
export function checkRequests(
  host: ConditionHost,
  github: Pick<GitHub, `mergeView`>,
  requiredChecks?: (
    repo: string,
  ) => readonly string[] | undefined | Promise<readonly string[] | undefined>,
) {
  let seen = new Set<number>()
  return async (repo: string, id: number, token: string) => {
    const base = `repos/${id}/pipelines`
    const get = (suffix: string) => woodpecker(host, token, base + suffix)
    const edits = PipelinePage(await get(`?event=pull_request_metadata&branch=main&perPage=50`))
    if (edits instanceof type.errors) return
    const recent = new Set(
      edits.filter((row) => row.event === `pull_request_metadata`).map((row) => row.number),
    )
    const done = await readAll(recent, async (number) => {
      if (seen.has(number)) return true
      const detail = await get(`/${number}`)
      if (!Built.allows(detail) || detail.status === `created`) return false
      const edit = Edit(detail)
      if (
        edit instanceof type.errors || edit.number !== number || edit.author !== install().owner
      ) {
        return true
      }
      const runs = PipelinePage(await get(`?ref=${encodeURIComponent(edit.ref)}&perPage=50`))
      if (runs instanceof type.errors) return false
      const match = runs.filter((run) => run.ref === edit.ref && run.commit === edit.commit)
        .sort((a, b) => b.number - a.number)
      if (match[0]?.number !== edit.number) return true
      const source = match.find((run) => run.event === `pull_request`)
      if (source) {
        const prior = await get(`/${source.number}`)
        if (!Built.allows(prior) || RUNNING.includes(prior.status)) return false
        const push = Push(prior)
        if (
          push instanceof type.errors || push.author !== edit.author || push.ref !== edit.ref ||
          push.commit !== edit.commit || push.number !== source.number ||
          push.refspec !== edit.refspec
        ) return true
      }
      const view = await github.mergeView(`${repo}#${edit.ref.split(`/`)[2]}`)
      const required = await requiredChecks?.(repo)
      const needsWoodpecker = !required || required.includes(`ci/woodpecker/pr/ci`)
      if (
        view.author?.login !== install().owner || view.isCrossRepository ||
        view.state !== `OPEN` || view.isDraft || view.title.startsWith(`[WIP]`) ||
        view.headRefOid !== edit.commit ||
        `${view.headRefName}:${view.baseRefName}` !== edit.refspec ||
        view.statusCheckRollup?.some(({ context, name }) =>
          context === `ci/woodpecker/pr/ci` ||
          (!needsWoodpecker && required.includes(`ci`) && (name ?? context) === `ci`)
        )
      ) return true
      return !!await woodpecker(host, token, `${base}/${source?.number ?? edit.number}`, `POST`)
    }, false)
    seen = new Set([...recent].filter((number) => done.get(number)))
  }
}
