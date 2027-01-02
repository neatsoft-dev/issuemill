/**
 * The dispatcher's trouble pushes (docs/queue-pushes.md, "Trouble pushes"), ported from the old
 * engine's `pushGhFailures` and `dryPush` in `src/agent-run.ts`: after each pass, one urgent push
 * per `gh` read that failed, at most once a local engine day, and one push when the queue holds
 * work but nothing can start, sent once until a run starts again. A third, new one: one ask
 * push when a queued or waiting merge hand-off stays on the same PRs and heads for two days, once
 * per hand-off episode. Only live projects count: the old engine still sends both ported pushes
 * for the projects in shadow mode. Marks live in `tick_push_marks`; `gh` and `dry`
 * marks are written only once sent, while a stale hand-off's episode keeps `since` with
 * `pushed: false` before two days elapse so unrelated `updated_at` changes do not reset it. Fails
 * open: an error is one line and never stops the pass.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { readGithubShortage } from "./github-rest.ts"
import { readRunningRows, runProject, SLOT_MODES } from "./mirror.ts"
import { type Decision, DecisionKind, QueueStatus } from "./queue.ts"
import { NO_QUEUED_ITEM, noneStarted } from "./stops.ts"
import { liveProjects } from "./store.ts"

/** What starts every line this step logs. */
const LOG = `trouble-push:`
/** The mark of the "nothing to start" push; a start clears it. */
export const DRY_KEY = `dry_pushed`
/** The mark of a failed `gh` read's push: the start of the local day it last went out. */
export const ghKey = (site: string) => `gh_failed:${site}`
/** The mark of a stale merge hand-off's episode: a JSON {@link HandoffEpisode}. */
export const handoffKey = (issue: string) => `stale_handoff:${issue}`
/** How long a queued or waiting merge hand-off may sit before its push: two days. */
export const STALE_HANDOFF_MS = 2 * 24 * 60 * 60 * 1000
/** How many of the most frequent hold reasons the "nothing to start" push names. */
export const TOP_REASONS = 3

/** A live queued or waiting row carrying at least one merge hand-off entry. */
export interface ActiveHandoff {
  issue: string
  project: string
  merges: readonly { pr: string; head: string }[]
  updatedAt: Date
}

/** The decisions that start or continue a run. */
export const STARTS = new Set([
  DecisionKind.Start,
  DecisionKind.Continue,
  DecisionKind.Plan,
  DecisionKind.WouldStart,
  DecisionKind.WouldContinue,
  DecisionKind.WouldPlan,
])
/** The decisions that hold an item in the queue. */
const HOLDS = new Set([DecisionKind.Skipped, DecisionKind.Waiting])

/** The `tick_push_marks` rows: one key each, set once its push was sent. */
export interface PushMarks {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  clear(key: string): Promise<void>
}

/** What the trouble pushes need. */
export interface TroubleDeps {
  marks: PushMarks
  /** The projects off shadow mode. */
  live(): Promise<ReadonlySet<string>>
  /** Whether a lead or planning run of one of the `live` projects is running. */
  leadActive(live: ReadonlySet<string>): Promise<boolean>
  /** Live queued or waiting rows carrying at least one merge hand-off entry. */
  activeHandoffs(live: ReadonlySet<string>): Promise<readonly ActiveHandoff[]>
  push: Pusher
  now(): Date
  log(text: string): void
}

/** The `owner/repo#n` refs and the bare "it" of a reason, which a read site names "an issue". */
const REF = /[\w.-]+\/[\w.-]+#\d+|\bit\b/g

/**
 * The `gh` reads of live projects that failed in `decisions`, by site (the reason with its refs
 * and bare "it" named "an issue"), each with the items it failed on.
 */
export function ghFailures(
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
): Map<string, string[]> {
  const sites = new Map<string, string[]>()
  for (const { reason, project, issue } of decisions) {
    if (!reason.startsWith(`gh could not read`) || !project || !live.has(project)) continue
    const site = reason.replace(REF, `an issue`)
    sites.set(site, [...sites.get(site) ?? [], ...issue ? [issue] : []])
  }
  return sites
}

/** Whether a pass ended only because every item was held: `no queued item` or none started. */
const heldEnd = (reason: string) =>
  reason === NO_QUEUED_ITEM || reason === noneStarted(parseInt(reason, 10))

/**
 * What `decisions` say about "nothing to start": `started` when a run of a live project starts or
 * continues, and `top`, the {@link TOP_REASONS} most frequent hold reasons with their counts, when
 * live items are held, none starts and the pass ended for that alone (no pause, ceiling or load
 * hold ended it); else `top` is `null`. When every live start decided is in `failed`, it
 * answers neither: the standstill push covers starts that keep failing.
 */
export function dryReasons(
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
  failed: ReadonlyMap<Decision, string> = new Map(),
): { started: boolean; top: [string, number][] | null } {
  const ours = decisions.filter((d) => d.project !== null && live.has(d.project))
  const decided = ours.filter((d) => STARTS.has(d.kind))
  if (decided.length) return { started: decided.some((d) => !failed.has(d)), top: null }
  const otherStop = decisions.some((d) => d.kind === DecisionKind.Stopped && !heldEnd(d.reason))
  const held = ours.filter((d) => d.issue !== null && HOLDS.has(d.kind))
  if (otherStop || held.length === 0) return { started: false, top: null }
  const counts = new Map<string, number>()
  for (const { reason } of held) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_REASONS)
  return { started: false, top }
}

/**
 * One urgent push per failed read site, unless it went out today. None while GitHub's requests are
 * used up, whose own push names the cause (`github-outage.ts`).
 */
async function pushGhFailures(deps: TroubleDeps, sites: Map<string, string[]>): Promise<void> {
  if (sites.size && (await readGithubShortage(deps.marks, deps.now()))?.usedUp) return
  const day = localDayBounds(deps.now()).start.toISOString()
  for (const [site, issues] of sites) {
    const key = ghKey(site)
    if (await deps.marks.get(key) === day) continue
    const outcome = await deps.push({
      kind: PushKind.Urgent,
      title: `Engine: ${site}`,
      body: [
        issues.length ? `${site}: ${issues.join(`, `)}.` : `${site}.`,
        `The tick skipped each item this pass; it stays queued and is read again on a later ` +
        `pass. The next push about this read is tomorrow.`,
      ].join(`\n`),
    }, null)
    deps.log(`${LOG} ${site}: ${outcome.detail}`)
    if (outcome.sent) await deps.marks.set(key, day)
  }
}

/** The "nothing to start" push, once until a run starts again. */
async function pushDry(
  deps: TroubleDeps,
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
  failed: ReadonlyMap<Decision, string>,
) {
  const { started, top } = dryReasons(decisions, live, failed)
  if (started) return await deps.marks.clear(DRY_KEY)
  if (!top || await deps.marks.get(DRY_KEY) || await deps.leadActive(live)) return
  const outcome = await deps.push({
    kind: PushKind.Ask,
    title: `Engine: nothing to start`,
    body: [
      `No item in the queue can start, so no run starts and no tokens are spent.`,
      ...top.map(([reason, n]) => `- ${n}× ${reason}`),
    ].join(`\n`),
  }, null)
  deps.log(`${LOG} nothing to start: ${outcome.detail}`)
  if (outcome.sent) await deps.marks.set(DRY_KEY, deps.now().toISOString())
}

/** The episode a merge hand-off is in, as {@link handoffKey} keeps it. */
const HandoffEpisode = type({
  fingerprint: `string`,
  since: `string.date.iso`,
  pushed: `boolean`,
})

/** Stable fingerprint of a hand-off's PRs and heads, independent of array order. */
const handoffFingerprint = (merges: readonly { pr: string; head: string }[]): string =>
  merges.map((m) => `${m.pr}@${m.head}`).sort().join(`,`)

/** One ask push per live queued or waiting merge hand-off stuck for {@link STALE_HANDOFF_MS}. */
async function pushStaleHandoffs(deps: TroubleDeps, live: ReadonlySet<string>): Promise<void> {
  const now = deps.now()
  const handoffs = await deps.activeHandoffs(live)
  for (const handoff of handoffs) {
    if (!live.has(handoff.project) || handoff.merges.length === 0) continue
    const key = handoffKey(handoff.issue)
    const fp = handoffFingerprint(handoff.merges)
    let stored: unknown = null
    try {
      stored = JSON.parse(await deps.marks.get(key) ?? `null`)
    } catch {
      // An unreadable mark starts a new episode.
    }
    const was = HandoffEpisode(stored)
    const save = (episode: typeof HandoffEpisode.infer) =>
      deps.marks.set(key, JSON.stringify(episode))
    let isNew = false
    let episode: typeof HandoffEpisode.infer
    if (was instanceof type.errors || was.fingerprint !== fp) {
      isNew = true
      const initial = handoff.updatedAt.getTime() < now.getTime() ? handoff.updatedAt : now
      episode = { fingerprint: fp, since: initial.toISOString(), pushed: false }
      if (now.getTime() - initial.getTime() < STALE_HANDOFF_MS) {
        await save(episode)
        continue
      }
    } else {
      episode = was
    }
    if (episode.pushed) continue
    const ageMs = now.getTime() - Date.parse(episode.since)
    if (ageMs < STALE_HANDOFF_MS) continue
    const prs = [...new Set(handoff.merges.map((m) => m.pr))].join(`, `)
    const days = Math.floor(ageMs / 86_400_000)
    const outcome = await deps.push({
      kind: PushKind.Ask,
      title: `Engine: merge hand-off stuck on ${handoff.issue}`,
      body: [
        `${handoff.issue} has waited ${days} days since ${episode.since} on merge hand-off ` +
        `PR(s): ${prs}.`,
        `This push is sent once for this hand-off.`,
      ].join(`\n`),
    }, null)
    deps.log(`${LOG} stale hand-off ${handoff.issue}: ${outcome.detail}`)
    if (outcome.sent) await save({ ...episode, pushed: true })
    else if (isNew) await save(episode)
  }
}

/**
 * The trouble pushes for one pass's `decisions`. With no live project nothing is sent. Each push
 * fails open: its error is one line and the others still run. A start in `unstarted` (what
 * `startDecided` answered) counts as none.
 */
export async function troublePushes(
  decisions: readonly Decision[],
  deps: TroubleDeps,
  unstarted: ReadonlyMap<Decision, string> = new Map(),
): Promise<void> {
  const failed = (what: string) => (error: unknown) =>
    deps.log(`${LOG} ${what} failed: ${error instanceof Error ? error.message : error}`)
  let live: ReadonlySet<string>
  try {
    live = await deps.live()
  } catch (error) {
    return failed(`reading the live projects`)(error)
  }
  if (live.size === 0) return
  await pushGhFailures(deps, ghFailures(decisions, live)).catch(failed(`the gh push`))
  await pushDry(deps, decisions, live, unstarted).catch(failed(`the nothing-to-start push`))
  await pushStaleHandoffs(deps, live).catch(failed(`the stale hand-off push`))
}

/** {@link PushMarks} in `tick_push_marks`. */
export function sqlMarks(sql: postgres.Sql): PushMarks {
  return {
    get: async (key) =>
      (await sql<{ value: string }[]>`SELECT value FROM tick_push_marks WHERE key = ${key}`)[0]
        ?.value ?? null,
    set: async (key, value) => {
      await sql`INSERT INTO tick_push_marks (key, value) VALUES (${key}, ${value})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    },
    clear: async (key) => {
      await sql`DELETE FROM tick_push_marks WHERE key = ${key}`
    },
  }
}

/** Extracts merge entries with non-empty trimmed `pr` strings from `queue_items.merges`. */
function mergeEntries(merges: unknown): { pr: string; head: string }[] {
  if (!Array.isArray(merges)) return []
  return merges.flatMap((entry) => {
    if (!entry || typeof entry !== `object` || typeof entry.pr !== `string`) return []
    const pr = entry.pr.trim()
    if (pr.length === 0) return []
    const head = typeof entry.head === `string` ? entry.head : ``
    return [{ pr, head }]
  })
}

/** {@link TroubleDeps} on this host's Postgres. */
export function hostTroubleDeps(
  sql: postgres.Sql,
  push: Pusher,
  now: () => Date,
  log: (text: string) => void,
): TroubleDeps {
  return {
    marks: sqlMarks(sql),
    live: () => liveProjects(sql),
    leadActive: async (live) =>
      (await readRunningRows(sql)).some((run) =>
        SLOT_MODES.includes(run.mode) && live.has(runProject(run.project, run.issue, run.cwd))
      ),
    activeHandoffs: async (live) => {
      if (live.size === 0) return []
      const rows = await sql<
        { issue: string; project: string; merges: unknown; updated_at: Date }[]
      >`
        SELECT issue, project, merges, updated_at
        FROM queue_items
        WHERE status IN (${QueueStatus.Queued}, ${QueueStatus.Waiting})
          AND merges IS NOT NULL
          AND CASE WHEN jsonb_typeof(merges) = 'array' THEN jsonb_array_length(merges) ELSE 0 END > 0
          AND project = ANY(${[...live]}::text[])
        ORDER BY updated_at ASC, issue ASC
      `
      return rows.flatMap((row) => {
        const merges = mergeEntries(row.merges)
        return merges.length > 0
          ? [{ issue: row.issue, project: row.project, merges, updatedAt: row.updated_at }]
          : []
      })
    },
    push,
    now,
    log,
  }
}
