/**
 * Seven days of weekly quota readings for each subscription and model pool
 * (docs/queue-dispatch.md, "Quota history"). A row of `engine_quota_history` is one stretch of equal
 * readings: `first_at` when first seen, `last_at` its freshness. Aliases of one subscription
 * (`engine_accounts.quota_primary`) write and read one timeline.
 *
 * @module
 */
import type postgres from "postgres"
import { QUOTA_BUCKET_MS, QUOTA_GAP_MS } from "@domain/engine"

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
  /** Whether `at` is the reading's own observation time (default `true`). */
  dated?: boolean
}

/** One stretch of equal readings. */
export interface QuotaObservation {
  firstAt: Date
  lastAt: Date
  percent: number
  resetsAt: Date | null
  source: QuotaSource
  refill: boolean
  quarterEnds: Date[] | null
}

/**
 * Whether `account`'s shared timeline holds a confirmed refill that blocks a reading whose weekly
 * reset is `resetsAt` (`null` for a missing window or reset). Acquires {@link QUOTA_LOCK} in the
 * caller's transaction, so callers must take any `engine_usage` row lock first.
 */
export async function refillBlocks(
  tx: postgres.TransactionSql,
  account: string,
  pool: string,
  resetsAt: Date | null,
): Promise<boolean> {
  const [identity] = await tx<{ provider: number; subscription: string }[]>`
    SELECT provider, COALESCE(quota_primary, account) AS subscription
      FROM engine_accounts WHERE account = ${account}`
  if (!identity) return false
  const { provider, subscription } = identity
  const timeline = `${provider}:${subscription}:${pool}`
  await tx`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${timeline}))`
  const [found] = await tx`
    SELECT 1 FROM engine_quota_history
     WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
       AND refill AND (resets_at IS NULL OR ${resetsAt}::timestamptz IS NULL OR ${resetsAt} <= resets_at)
     LIMIT 1`
  return found !== undefined
}

/**
 * Locks the shared timeline for `provider`, `subscription` and `pool` in the caller's transaction
 * and returns its latest observation, or `undefined` when empty. Callers must take any
 * `engine_usage` row lock before calling this helper.
 */
export async function latestQuotaLocked(
  tx: postgres.TransactionSql,
  provider: number,
  subscription: string,
  pool: string,
): Promise<{ percent: number; resetsAt: Date | null; lastAt: Date; refill: boolean } | undefined> {
  const timeline = `${provider}:${subscription}:${pool}`
  await tx`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${timeline}))`
  const [latest] = await tx<{
    percent: number
    resetsAt: Date | null
    lastAt: Date
    refill: boolean
  }[]>`
    SELECT percent, resets_at AS "resetsAt", last_at AS "lastAt", refill
      FROM engine_quota_history
     WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
     ORDER BY first_at DESC, tie_order DESC LIMIT 1`
  return latest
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
  const { account, pool, percent, resetsAt, at, source, refill, dated = true } = reading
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
      percent, resets_at AS "resetsAt", refill, quarter_ends AS "quarterEnds"
      FROM engine_quota_history
     WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
     ORDER BY first_at DESC, tie_order DESC LIMIT 1`
  let tieOrder = 0
  if (latest) {
    const reset = resetsAt?.getTime()
    const latestReset = latest.resetsAt?.getTime()
    if (
      !dated && latest.percent === percent &&
      (latestReset === reset || (reset === undefined && latestReset !== undefined))
    ) {
      return false
    }
    const elapsed = at.getTime() - latest.lastAt.getTime()
    if (elapsed < 0 || (elapsed === 0 && (latest.refill || refill))) return false
    if (latest.refill && latestReset !== undefined && reset === undefined) return false
    if (
      reset === undefined && latestReset !== undefined &&
      (source === QuotaSource.RunStream || source === QuotaSource.HostFiles)
    ) {
      const [refilled] = await tx`
        SELECT 1 FROM engine_quota_history
         WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
           AND refill AND (resets_at IS NULL OR resets_at >= ${latest.resetsAt})
         LIMIT 1`
      if (refilled) return false
    }
    const equal = latest.percent === percent && latestReset === reset
    if (!refill && equal && elapsed <= QUOTA_GAP_MS) {
      const sameBucket = Math.floor(at.getTime() / QUOTA_BUCKET_MS) ===
        Math.floor(latest.lastAt.getTime() / QUOTA_BUCKET_MS)
      if (latest.quarterEnds !== null) {
        if (sameBucket) {
          await tx`
            UPDATE engine_quota_history
               SET last_at = ${at}, source = ${source}
             WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
               AND first_at = ${latest.firstAt} AND tie_order = ${latest.tieOrder}`
        } else {
          await tx`
            UPDATE engine_quota_history
               SET last_at = ${at}, source = ${source},
                   quarter_ends = array_append(quarter_ends, last_at)
             WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
               AND first_at = ${latest.firstAt} AND tie_order = ${latest.tieOrder}`
        }
        return true
      }
      if (sameBucket) {
        await tx`
          UPDATE engine_quota_history
             SET last_at = ${at}, source = ${source}
           WHERE provider = ${provider} AND subscription = ${subscription} AND pool = ${pool}
             AND first_at = ${latest.firstAt} AND tie_order = ${latest.tieOrder}`
        return true
      }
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
      (provider, subscription, pool, first_at, tie_order, last_at, percent, resets_at, source,
       refill, quarter_ends)
    VALUES (${provider}, ${subscription}, ${pool}, ${at}, ${tieOrder}, ${at}, ${percent},
      ${resetsAt}, ${source}, ${refill}, ARRAY[]::TIMESTAMPTZ(3)[])`
  return true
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
