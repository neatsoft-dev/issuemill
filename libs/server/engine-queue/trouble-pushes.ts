/**
 * The dispatcher's trouble pushes (docs/engine-queue.md, "Trouble pushes"), ported from the old
 * engine's `pushGhFailures` and `dryPush` in `src/agent-run.ts`: after each pass, one urgent push
 * per `gh` read that failed, at most once a local engine day, and one push when the queue holds
 * work but nothing can start, sent once until a run starts again. New here: one urgent push per
 * outage of the usage reading, which stops every start. Only live projects count: the
 * old engine still sends both for the projects in shadow mode. A mark in `tick_push_marks` is
 * written only once its push was sent, so a failed push is tried again next pass. Fails open: an
 * error is one line and never stops the pass.
 *
 * @module
 */
import type postgres from "postgres"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { PushKind } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { readRunningRows, runProject, SLOT_MODES } from "./mirror.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import { NO_QUEUED_ITEM, noneStarted, USAGE_UNKNOWN } from "./stops.ts"
import { liveProjects } from "./store.ts"

/** What starts every line this step logs. */
const LOG = `trouble-push:`
/** The mark of the "nothing to start" push; a start clears it. */
export const DRY_KEY = `dry_pushed`
/** The mark of the unknown-usage push; any pass not stopped by unknown usage clears it. */
export const USAGE_KEY = `usage_unknown`
/** The mark of a failed `gh` read's push: the start of the local day it last went out. */
export const ghKey = (site: string) => `gh_failed:${site}`
/** How many of the most frequent hold reasons the "nothing to start" push names. */
export const TOP_REASONS = 3

/** The decisions that start or continue a run. */
const STARTS = new Set([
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
 * hold ended it); else `top` is `null`.
 */
export function dryReasons(
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
): { started: boolean; top: [string, number][] | null } {
  const ours = decisions.filter((d) => d.project !== null && live.has(d.project))
  if (ours.some((d) => STARTS.has(d.kind))) return { started: true, top: null }
  const otherStop = decisions.some((d) => d.kind === DecisionKind.Stopped && !heldEnd(d.reason))
  const held = ours.filter((d) => d.issue !== null && HOLDS.has(d.kind))
  if (otherStop || held.length === 0) return { started: false, top: null }
  const counts = new Map<string, number>()
  for (const { reason } of held) counts.set(reason, (counts.get(reason) ?? 0) + 1)
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_REASONS)
  return { started: false, top }
}

/** One urgent push per failed read site, unless it went out today. */
async function pushGhFailures(deps: TroubleDeps, sites: Map<string, string[]>): Promise<void> {
  const day = localDayBounds(deps.now()).start.toISOString()
  for (const [site, issues] of sites) {
    const key = ghKey(site)
    if (await deps.marks.get(key) === day) continue
    const outcome = await deps.push({
      kind: PushKind.Urgent,
      title: `Engine: ${site}`,
      body: [
        `${site}: ${issues.join(`, `)}.`,
        `The tick treated the failed read as empty and held or dropped the item; the next push ` +
        `about this read is tomorrow.`,
      ].join(`\n`),
    }, null)
    deps.log(`${LOG} ${site}: ${outcome.detail}`)
    if (outcome.sent) await deps.marks.set(key, day)
  }
}

/** Whether the pass stopped because the usage reading failed or is stale. */
const usageUnknown = (decisions: readonly Decision[]) =>
  decisions.some((d) => d.kind === DecisionKind.Stopped && d.reason === USAGE_UNKNOWN)

/** The "nothing to start" push, once until a run starts again. */
async function pushDry(
  deps: TroubleDeps,
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
) {
  const { started, top } = dryReasons(decisions, live)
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

/**
 * The urgent push for a pass stopped by {@link USAGE_UNKNOWN}, once per outage: the tick reads no
 * queue then, so nothing starts until the reading is fixed. A pass that starts something of a live
 * project anyway (a gate-passed PR adopted before the stops) sends nothing and keeps the mark; any
 * other pass not stopped by it clears the mark.
 */
async function pushUsageUnknown(
  deps: TroubleDeps,
  decisions: readonly Decision[],
  live: ReadonlySet<string>,
) {
  if (dryReasons(decisions, live).started) return
  if (!usageUnknown(decisions)) return await deps.marks.clear(USAGE_KEY)
  if (await deps.marks.get(USAGE_KEY) || await deps.leadActive(live)) return
  const outcome = await deps.push({
    kind: PushKind.Urgent,
    title: `Engine: nothing to start`,
    body: `The usage reading failed or is stale, so no run starts and no tokens are spent until ` +
      `it can be read again.`,
  }, null)
  deps.log(`${LOG} usage unknown: ${outcome.detail}`)
  if (outcome.sent) await deps.marks.set(USAGE_KEY, deps.now().toISOString())
}

/**
 * The three trouble pushes for one pass's `decisions`. With no live project nothing is read or sent.
 * Each push fails open: its error is one line and the others still run.
 */
export async function troublePushes(
  decisions: readonly Decision[],
  deps: TroubleDeps,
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
  await pushDry(deps, decisions, live).catch(failed(`the nothing-to-start push`))
  await pushUsageUnknown(deps, decisions, live).catch(failed(`the unknown-usage push`))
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
    push,
    now,
    log,
  }
}
