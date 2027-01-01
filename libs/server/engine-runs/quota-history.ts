/**
 * Seven days of weekly quota readings for each subscription and model pool
 * (docs/queue-dispatch.md, "Quota history"). A row of `engine_quota_history` is one stretch of equal
 * readings: `first_at` when first seen, `last_at` its freshness. Aliases of one subscription
 * (`engine_accounts.quota_primary`) write and read one timeline.
 *
 * @module
 */
import type postgres from "postgres"
import type { Provider } from "@domain/engine"
import { type GroupScope } from "@server/engine-settings/groups.ts"
import {
  activePromotions,
  type PromotionInterval,
  type QuotaPromotion,
} from "./quota-promotions.ts"

/** Where a reading came from. */
export enum QuotaSource {
  RunStream = 1,
  HostFiles = 2,
  Ping = 3,
  PlanRead = 4,
}

/** The pool of the weekly window that covers all models. */
export const QUOTA_POOL_ALL = `all`

/** How long a sample is kept after its freshness. */
export const QUOTA_HISTORY_MS = 7 * 24 * 60 * 60_000

/** Equal readings further apart than this stay two rows, so the gap stays visible. */
export const QUOTA_GAP_MS = 15 * 60_000

/** The first key of the per-timeline lock; the second is the hash of the timeline's identity. */
const QUOTA_LOCK = 4_903_119

/** One accepted weekly reading of `account`. */
export interface QuotaReading {
  account: string
  pool: string
  percent: number
  resetsAt: Date | null
  at: Date
  source: QuotaSource
  /** The provider confirmed a refill, so the percent may drop within the window. */
  refill: boolean
}

/** One stretch of equal readings. */
export interface QuotaObservation {
  firstAt: Date
  lastAt: Date
  percent: number
  resetsAt: Date | null
  source: QuotaSource
  refill: boolean
}

/** What one offered account sees of one pool. It never names the subscription behind it. */
export interface QuotaTimeline {
  account: string
  provider: Provider
  pool: string
  observations: QuotaObservation[]
  promotion: PromotionInterval | null
}

/**
 * Adds `reading` to the timeline of its account's subscription, in the caller's transaction. An
 * account that is not on offer has no verified identity, so nothing is written. An equal ordinary
 * reading within {@link QUOTA_GAP_MS} extends the latest row. A refill starts its own row so
 * firstAt records the confirmation time. An older observation or window, or a lower
 * percent of the same window without a refill, is a late one and adds nothing. Writers of one
 * timeline queue on a lock, taken after any row the caller already holds. Returns false only
 * when the timeline rejects the reading. An unoffered account can still save its own usage.
 */
export async function recordQuota(
  tx: postgres.TransactionSql,
  reading: QuotaReading,
): Promise<boolean> {
  const { account, pool, percent, resetsAt, at, source, refill } = reading
  const [identity] = await tx<{ provider: number; subscription: string }[]>`
    SELECT provider, COALESCE(quota_primary, account) AS subscription
      FROM engine_accounts WHERE account = ${account}`
  if (!identity) return true
  const { provider, subscription } = identity
  const timeline = `${provider}:${subscription}:${pool}`
  await tx`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${timeline}))`
  const [latest] = await tx<
    (Omit<QuotaObservation, "source"> & { tieOrder: number })[]
  >`
    SELECT first_at AS "firstAt", tie_order AS "tieOrder", last_at AS "lastAt",
      percent, resets_at AS "resetsAt", refill
      FROM engine_quota_history
     WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
     ORDER BY first_at DESC, tie_order DESC LIMIT 1`
  let tieOrder = 0
  if (latest) {
    const reset = resetsAt?.getTime()
    const latestReset = latest.resetsAt?.getTime()
    const elapsed = at.getTime() - latest.lastAt.getTime()
    if (elapsed < 0 || (elapsed === 0 && (latest.refill || refill))) return false
    if (latest.refill && latestReset !== undefined && reset === undefined) return false
    const equal = latest.percent === percent && latestReset === reset
    if (!refill && equal && elapsed <= QUOTA_GAP_MS) {
      await tx`
        UPDATE engine_quota_history
           SET last_at = ${at}, source = ${source}
         WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
           AND first_at = ${latest.firstAt} AND tie_order = ${latest.tieOrder}`
      return true
    }
    if (reset !== undefined && latestReset !== undefined) {
      if (reset < latestReset) return false
      if (reset === latestReset && percent < latest.percent && !refill) return false
    }
    // Keep distinct ordinary readings in the same millisecond in write order.
    if (at.getTime() === latest.firstAt.getTime()) tieOrder = latest.tieOrder + 1
  }
  await tx`
    INSERT INTO engine_quota_history
      (provider, subscription, pool, first_at, tie_order, last_at, percent, resets_at, source, refill)
    VALUES (${provider}, ${subscription}, ${pool}, ${at}, ${tieOrder}, ${at}, ${percent},
      ${resetsAt}, ${source}, ${refill})`
  return true
}

/**
 * The samples of the last {@link QUOTA_HISTORY_MS} of every offered account that `scope` sees
 * (`null`: all), by account and pool, oldest first. A deleted group counts as no group. Aliases of
 * one subscription each get the shared samples under their own name.
 */
export async function readQuotaHistory(
  sql: postgres.Sql,
  scope: GroupScope | null,
  now: Date,
  promotions: readonly QuotaPromotion[] = [],
): Promise<QuotaTimeline[]> {
  const since = new Date(now.getTime() - QUOTA_HISTORY_MS)
  const visible = scope === null ? sql`TRUE` : sql`(
    g.id::text = ANY(${[...scope.groups]}::text[]) OR (g.id IS NULL AND ${scope.unassigned}))`
  const rows = await sql<
    (QuotaObservation & {
      account: string
      provider: Provider
      subscription: string
      pool: string
    })[]
  >`
    SELECT a.account, a.provider, h.subscription, h.pool, h.first_at AS "firstAt", h.last_at AS "lastAt",
      h.percent, h.resets_at AS "resetsAt", h.source, h.refill
      FROM engine_accounts a
      LEFT JOIN account_groups m ON m.account = a.account
      LEFT JOIN groups g ON g.id = m.group_id AND g.deleted_at IS NULL
      JOIN engine_quota_history h
        ON h.provider = a.provider AND h.subscription = COALESCE(a.quota_primary, a.account)
     WHERE h.last_at >= ${since} AND ${visible}
     ORDER BY a.account, h.pool, h.first_at, h.tie_order`
  const timelines: QuotaTimeline[] = []
  const resolve = activePromotions(promotions, now)
  for (let i = 0; i < rows.length;) {
    const { account, provider, pool } = rows[i]
    const observations: QuotaObservation[] = []
    do {
      const { firstAt, lastAt, percent, resetsAt, source, refill } = rows[i++]
      observations.push({ firstAt, lastAt, percent, resetsAt, source, refill })
    } while (rows[i]?.account === account && rows[i].pool === pool)
    timelines.push({
      account,
      provider,
      pool,
      observations,
      promotion: resolve(rows[i - 1], observations),
    })
  }
  return timelines
}

/**
 * Removes every timeline's samples older than {@link QUOTA_HISTORY_MS} at `now`, also those of
 * accounts no longer on offer. Returns how many rows went.
 */
export async function purgeQuotaHistory(sql: postgres.Sql, now: Date): Promise<number> {
  const removed = await sql`
    DELETE FROM engine_quota_history
     WHERE last_at < ${new Date(now.getTime() - QUOTA_HISTORY_MS)}`
  return removed.count
}
