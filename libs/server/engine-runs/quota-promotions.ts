import { type Provider, WEEK_MS } from "@domain/engine"

interface Scope {
  provider: Provider
  subscription: string
  pool: string
}

export interface PromotionInterval {
  start: Date
  end: Date
  multiplier: number
}

/** Trusted server evidence for one subscription and pool, never inferred from usage. */
export interface QuotaPromotion extends Scope, PromotionInterval {
  evidence: `provider` | `explicit`
  providerAdjusted: boolean
}

const key = ({ provider, subscription, pool }: Scope) =>
  JSON.stringify([provider, subscription, pool])

/**
 * Index trusted promotion records that have started by `now` (including ones that expired earlier
 * inside the current weekly window). Unstarted future promotions are ignored. Provider-adjusted
 * records are not double-counted: if they do not conflict with an unadjusted record, they yield no
 * extra interval; if any adjusted record overlaps an unadjusted one, or two unadjusted intervals
 * overlap with different multipliers, returns `null` to disable urgency for that scope.
 */
export function windowPromotions(records: readonly QuotaPromotion[], now: Date) {
  const byScope = new Map<string, QuotaPromotion[]>()
  for (const record of records) {
    const { evidence, start, end, multiplier } = record
    if (evidence !== `provider` && evidence !== `explicit`) continue
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) continue
    if (!(start < end && start <= now && Number.isFinite(multiplier) && multiplier > 1)) continue
    const id = key(record)
    const list = byScope.get(id)
    if (list) list.push(record)
    else byScope.set(id, [record])
  }

  return (scope: Scope, reset: Date, refillAt: Date | null): PromotionInterval[] | null => {
    const list = byScope.get(key(scope))
    if (!list) return []
    const windowStart = Math.max(+reset - WEEK_MS, refillAt?.getTime() ?? -Infinity)
    const windowEnd = +reset
    if (!(windowStart < windowEnd)) return []
    const adjusted: { start: number; end: number }[] = []
    const unadjusted: PromotionInterval[] = []
    const seen = new Set<string>()
    for (const record of list) {
      const startMs = Math.max(windowStart, +record.start)
      const endMs = Math.min(windowEnd, +record.end)
      if (!(startMs < endMs)) continue
      if (record.providerAdjusted !== false) {
        adjusted.push({ start: startMs, end: endMs })
      } else {
        const dedupeKey = `${startMs}:${endMs}:${record.multiplier}`
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey)
          unadjusted.push({
            start: new Date(startMs),
            end: new Date(endMs),
            multiplier: record.multiplier,
          })
        }
      }
    }
    for (const u of unadjusted) {
      if (adjusted.some((a) => +u.start < a.end && a.start < +u.end)) return null
    }
    for (let i = 0; i < unadjusted.length; i++) {
      for (let j = i + 1; j < unadjusted.length; j++) {
        const a = unadjusted[i]
        const b = unadjusted[j]
        if (+a.start < +b.end && +b.start < +a.end && a.multiplier !== b.multiplier) return null
      }
    }
    return unadjusted
  }
}
