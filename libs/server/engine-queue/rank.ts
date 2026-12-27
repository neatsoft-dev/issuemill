/**
 * Which project gets the next free lead run when several want one, ported from the old engine's
 * `rankProjects` and `scheduleItems` (spy4x/ringmaster `src/priorities.ts`). Precedence, highest
 * first: the longest wait, then weight, then the order breaks ties (docs/engine-queue.md, "Set the
 * priorities"). Projects whose run hours per weight fall in one {@link SHARE_BAND} go by their
 * account's weekly pace first (`weeklyPace`, spy4x/ringmaster#566); no other tier reads the pace. `scheduledItems` comes from
 * `scheduledItems` of `src/agent-run.ts`: the order a pass tries its queued items in, worked out
 * one item at a time, so a project is charged only for an item that takes a slot. Pure.
 *
 * @module
 */
import { DEFAULT_WEIGHT, type Priorities } from "@domain/engine"
import { isUnblock, type QueueItem } from "./queue.ts"

/** The window run hours are counted over, in hours. */
export const WINDOW_HOURS = 24
/** The run hours one start is assumed to take while the rest of the queue is ordered. */
export const START_HOURS = 1
/**
 * The width, in run hours per weight, of the bands the ranking compares the weekly pace within:
 * shares in one band (`Math.floor(share / SHARE_BAND)`) go by higher pace first, then by the exact
 * share. Bands, not a tolerance between two shares, keep the comparison transitive.
 */
export const SHARE_BAND = 0.5

/** The global setting the ranking reads: the longest wait (0: off). */
export type Policy = Pick<Priorities, `waitHours`>

/** One project as the ranking sees it. */
export interface Standing {
  name: string
  /** Its place in the order, 0 first. */
  position: number
  weight: number
  /** Lead and planning run hours in the last {@link WINDOW_HOURS} hours. */
  runHours: number
  /** When its last lead or planning run started, in ms, or `null` for never. */
  lastStart: number | null
  /** Lead and planning runs running now. */
  running: number
  /** Its account's `weeklyPace` in percent per hour, 0 for no account or an unknown pace. */
  pace: number
}

/** What the ranking needs on a pass: the policy and every registered project's standing. */
export interface Ranking {
  policy: Policy
  standings: Standing[]
}

/** Why a project is placed where it is. */
export type Reason = `wait` | `share` | `spare`

/**
 * The project's tier (lower first) and reason. The longest wait covers a project with queued work,
 * weight above 0, nothing running, and no start in `waitHours` hours.
 */
function tier(
  p: Standing,
  policy: Policy,
  now: number,
  queued: boolean,
): { tier: number; reason: Reason } {
  const waited = p.lastStart === null || now - p.lastStart >= policy.waitHours * 3600_000
  if (queued && policy.waitHours > 0 && p.weight > 0 && p.running === 0 && waited) {
    return { tier: 0, reason: `wait` }
  }
  return p.weight === 0 ? { tier: 2, reason: `spare` } : { tier: 1, reason: `share` }
}

/**
 * `standings` in the order they get the next free run, each with its reason. Within a tier: the
 * longest wait by oldest start (never first), share by run hours per weight (within one
 * {@link SHARE_BAND} by higher pace first), then the order. `queued` says whether a project has
 * queued work; one without never takes the longest wait.
 */
export function rankProjects(
  standings: readonly Standing[],
  policy: Policy,
  now: number,
  queued: (name: string) => boolean = () => true,
): { standing: Standing; reason: Reason }[] {
  const keyed = standings.map((standing) => ({
    standing,
    ...tier(standing, policy, now, queued(standing.name)),
  }))
  const share = (p: Standing) => p.weight > 0 ? p.runHours / p.weight : Infinity
  const band = (p: Standing) => Math.floor(share(p) / SHARE_BAND)
  return keyed.sort((a, b) =>
    a.tier - b.tier ||
    (a.tier === 0 ? (a.standing.lastStart ?? -1) - (b.standing.lastStart ?? -1) : 0) ||
    (a.reason === `share`
      ? band(a.standing) - band(b.standing) || b.standing.pace - a.standing.pace ||
        share(a.standing) - share(b.standing)
      : 0) ||
    a.standing.position - b.standing.position
  ).map(({ standing, reason }) => ({ standing, reason }))
}

/**
 * Yields `items` (in queue order): first the `unranked` ones as they stand, then the others across
 * projects, each from the project {@link rankProjects} puts first among those with items left. An
 * item keeps its place among its own project's items. When the caller asks for the item after a
 * ranked one, `took` says whether that one took a slot; only then its project counts one more run
 * running and {@link START_HOURS} more run hours. `standings` stay as they are. A
 * project without a standing competes with weight {@link DEFAULT_WEIGHT}, after every known project
 * in the order, never started.
 */
export function* scheduleItems<T>(
  items: readonly T[],
  projectOf: (item: T) => string,
  standings: readonly Standing[],
  policy: Policy,
  now: number,
  unranked: (item: T) => boolean,
  took: (item: T) => boolean,
): Generator<T> {
  const known = new Map(standings.map((s) => [s.name, s]))
  const live = [...new Set(items.map(projectOf))].map((name, i) =>
    structuredClone(
      known.get(name) ?? {
        name,
        position: standings.length + i,
        weight: DEFAULT_WEIGHT,
        runHours: 0,
        lastStart: null,
        running: 0,
        pace: 0,
      },
    )
  )
  yield* items.filter(unranked)
  const queues = Map.groupBy(items.filter((item) => !unranked(item)), projectOf)
  const left = () => live.filter((s) => queues.get(s.name)?.length)
  for (let waiting = left(); waiting.length > 0; waiting = left()) {
    const next = rankProjects(waiting, policy, now)[0].standing
    const item = queues.get(next.name)!.shift()!
    yield item
    if (!took(item)) continue
    next.running++
    next.runHours += START_HOURS
  }
}

/**
 * `items` (queued, by rank) in the order a pass tries them, as the old engine's `scheduledItems`:
 * items queued to unblock another one first, by rank, then the others by `ranking`
 * ({@link scheduleItems}, which `took` charges). Without a ranking (a pass with no live project)
 * they keep their rank order.
 */
export function* scheduledItems(
  items: readonly QueueItem[],
  ranking: Ranking | undefined,
  now: Date,
  took: (item: QueueItem) => boolean,
): Generator<QueueItem> {
  if (!ranking) return yield* items
  yield* scheduleItems(
    items,
    (item) => item.project,
    ranking.standings,
    ranking.policy,
    now.getTime(),
    (item) => isUnblock(item.source),
    took,
  )
}
