import { type Provider, WEEK_MS } from "@domain/engine"
import type { QuotaObservation } from "./quota-history.ts"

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
 * Index active terms once per history read. Conflicting evidence disables the benefit for that
 * scope. Return only the intersection with the current weekly window, without account identifiers.
 */
export function activePromotions(records: readonly QuotaPromotion[], now: Date) {
  const active = new Map<string, PromotionInterval | null>()
  for (const record of records) {
    const { evidence, start, end, multiplier, providerAdjusted } = record
    if (evidence !== `provider` && evidence !== `explicit`) continue
    if (!(start <= now && now < end && Number.isFinite(multiplier) && multiplier > 1)) continue
    const id = key(record)
    const prior = active.get(id)
    if (
      providerAdjusted !== false || prior === null ||
      (prior && (prior.multiplier !== multiplier || +prior.start !== +start || +prior.end !== +end))
    ) {
      active.set(id, null)
    } else {
      active.set(id, { start, end, multiplier })
    }
  }

  return (scope: Scope, history: Pick<QuotaObservation, "firstAt" | "resetsAt" | "refill">[]) => {
    const offer = active.get(key(scope))
    const reset = history.at(-1)?.resetsAt
    if (!offer || !reset || !(now < reset && +reset - +now <= WEEK_MS)) return null
    const refill = history.findLast((sample) => sample.refill)?.firstAt
    const start = new Date(Math.max(+offer.start, +reset - WEEK_MS, refill?.getTime() ?? -Infinity))
    if (start > now) return null
    return { start, end: new Date(Math.min(+offer.end, +reset)), multiplier: offer.multiplier }
  }
}
