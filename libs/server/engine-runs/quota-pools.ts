/**
 * The weekly allowances a viewer may see, one per subscription and model pool
 * (docs/queue-dispatch.md, "Reading the history"), and the one place that turns stored readings
 * into what the week is compared by, for the Limits read and the dispatcher alike.
 *
 * @module
 */
import type postgres from "postgres"
import {
  compareWeek,
  type GroupScope,
  Provider,
  type QuotaPools,
  WEEK_MS,
  type WeekReading,
} from "@domain/engine"
import { QUOTA_HISTORY_MS, QUOTA_POOL_ALL, type QuotaObservation } from "./quota-history.ts"
import { type QuotaPromotion, windowPromotions } from "./quota-promotions.ts"

/** The pools each provider reports, the one the dispatcher places runs by first. */
export const quotaPools = (provider: Provider): readonly [string, ...string[]] =>
  provider === Provider.Antigravity ? [`gemini`, `3p`] : [QUOTA_POOL_ALL]

/**
 * The {@link WeekReading} of a timeline's `latest` row. `refill` is its latest confirmed refill,
 * which counts only when it belongs to the same week: a deadline alone never makes one.
 * `promotionsOf` is a {@link windowPromotions} of the same moment.
 */
export function weekReading(
  scope: { provider: Provider; subscription: string; pool: string },
  latest: Pick<QuotaObservation, "lastAt" | "percent" | "resetsAt">,
  refill: Pick<QuotaObservation, "firstAt" | "resetsAt"> | undefined,
  promotionsOf: ReturnType<typeof windowPromotions>,
): WeekReading {
  const { lastAt, percent, resetsAt } = latest
  const refillAt = refill && resetsAt &&
      refill.firstAt <= lastAt &&
      refill.firstAt.getTime() > resetsAt.getTime() - WEEK_MS &&
      (refill.resetsAt === null || refill.resetsAt.getTime() === resetsAt.getTime())
    ? refill.firstAt
    : null
  const promotions = resetsAt ? promotionsOf(scope, resetsAt, refillAt) : []
  return {
    at: lastAt.toISOString(),
    percent,
    resetsAt: resetsAt?.toISOString() ?? null,
    refillAt: refillAt?.toISOString() ?? null,
    promotions: promotions?.map(({ start, end, multiplier }) => ({
      start: start.toISOString(),
      end: end.toISOString(),
      multiplier,
    })) ?? null,
  }
}

/**
 * Every weekly allowance behind the offered accounts that `scope` sees, as of `now`, by account
 * name. Accounts sharing a subscription give one result per pool; a deleted group counts as no
 * group. Each of the provider's pools without a reading in the last {@link QUOTA_HISTORY_MS} is
 * there too, as missing. The subscription's key can be the name of an account outside `scope`, so
 * it stays here: neither the result nor its order shows it. Reads the database only.
 */
export async function readQuotaPools(
  sql: postgres.Sql,
  scope: GroupScope,
  now: Date,
  promotions: readonly QuotaPromotion[] = [],
): Promise<QuotaPools> {
  const since = new Date(now.getTime() - QUOTA_HISTORY_MS)
  const rows = await sql<
    (
      & { accounts: string[]; provider: Provider; subscription: string }
      & (
        | { pool: string } & QuotaObservation
        | { pool: null }
      )
    )[]
  >`
    WITH visible AS (
      SELECT a.provider, COALESCE(a.quota_primary, a.account) AS subscription,
             array_agg(a.account ORDER BY a.account) AS accounts
        FROM engine_accounts a
        LEFT JOIN account_groups m ON m.account = a.account
        LEFT JOIN groups g ON g.id = m.group_id AND g.deleted_at IS NULL
       WHERE g.id = ANY(${[...scope.groups]}::uuid[]) OR (g.id IS NULL AND ${scope.unassigned})
       GROUP BY 1, 2)
    SELECT v.accounts, v.provider, v.subscription, h.pool, h.first_at AS "firstAt",
           h.last_at AS "lastAt", h.percent, h.resets_at AS "resetsAt", h.source, h.refill,
           h.quarter_ends AS "quarterEnds"
      FROM visible v
      LEFT JOIN engine_quota_history h
        ON h.provider = v.provider AND h.subscription = v.subscription AND h.last_at >= ${since}
     ORDER BY v.accounts, h.pool, h.first_at, h.tie_order`
  const promotionsOf = windowPromotions(promotions, now)
  const pools: QuotaPools["pools"] = []
  // An account has one subscription, so its name keys the subscription's rows.
  for (const own of Map.groupBy(rows, (row) => row.accounts[0]).values()) {
    const { accounts, provider, subscription } = own[0]
    const samples = Map.groupBy(own.filter((row) => row.pool !== null), (row) => row.pool)
    for (const pool of new Set([...quotaPools(provider), ...samples.keys()])) {
      const history = samples.get(pool) ?? []
      const latest = history.at(-1)
      const refill = history.findLast((sample) => sample.refill && sample.firstAt <= now)
      const reading = latest
        ? weekReading({ provider, subscription, pool }, latest, refill, promotionsOf)
        : null
      pools.push({
        accounts,
        provider,
        pool,
        ...compareWeek(reading, now),
        reading,
        history: history.map(({ firstAt, lastAt, percent, resetsAt, refill, quarterEnds }) => ({
          firstAt: firstAt.toISOString(),
          lastAt: lastAt.toISOString(),
          percent,
          resetsAt: resetsAt?.toISOString() ?? null,
          refill,
          ...(quarterEnds && quarterEnds.length > 0
            ? { quarterEnds: quarterEnds.map((t) => t.toISOString()) }
            : {}),
        })),
      })
    }
  }
  return { now: now.toISOString(), pools }
}
