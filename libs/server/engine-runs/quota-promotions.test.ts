import { expect } from "@std/expect"
import { Provider } from "@domain/engine"
import { type QuotaPromotion, windowPromotions } from "./quota-promotions.ts"

const day = (n: number) => new Date(Date.UTC(2026, 11, n))
const scope = { provider: Provider.Codex, subscription: `primary`, pool: `all` }
const interval = { start: day(3), end: day(5), multiplier: 2 }
const offer: QuotaPromotion = {
  ...scope,
  ...interval,
  evidence: `provider`,
  providerAdjusted: false,
}

Deno.test(`a promotion counts from its start on, the start included`, () => {
  for (const [now, expected] of [[day(2), []], [day(3), [interval]]] as const) {
    expect(windowPromotions([offer], now)(scope, day(8), null)).toEqual(expected)
  }
})

Deno.test(`an explicit promotion is clipped to the week and the confirmed refill`, () => {
  const resolve = windowPromotions([{
    ...offer,
    evidence: `explicit`,
    start: day(0),
    end: day(10),
  }], day(4))
  expect(resolve(scope, day(8), null)).toEqual([{ start: day(1), end: day(8), multiplier: 2 }])
  expect(resolve(scope, day(8), day(4))).toEqual([{ start: day(4), end: day(8), multiplier: 2 }])
})

Deno.test(`only the verified provider, subscription and pool match`, () => {
  const resolve = windowPromotions([offer], day(4))
  for (
    const change of [
      { provider: Provider.Claude },
      { subscription: `other` },
      { pool: `opus` },
    ]
  ) expect(resolve({ ...scope, ...change }, day(8), null)).toEqual([])
})

Deno.test(`missing evidence, invalid intervals and invalid multipliers give no promotion`, () => {
  for (const evidence of [undefined, `possible-reset`] as const) {
    // @ts-expect-error Unverified input must also be ignored at runtime.
    expect(windowPromotions([{ ...offer, evidence }], day(4))(scope, day(8), null)).toEqual([])
  }
  for (
    const change of [
      { start: new Date(NaN) },
      { end: new Date(NaN) },
      { start: day(5) },
      { start: day(6) },
      ...[NaN, Infinity, -1, 0, 0.5, 1].map((multiplier) => ({ multiplier })),
    ]
  ) {
    expect(windowPromotions([{ ...offer, ...change }], day(4))(scope, day(8), null)).toEqual([])
  }
})

Deno.test(`windowPromotions keeps expired and active intervals clipped to the window and skips future ones`, () => {
  const expired: QuotaPromotion = { ...offer, start: day(0), end: day(3), multiplier: 2 }
  const active: QuotaPromotion = { ...offer, start: day(3), end: day(10), multiplier: 2 }
  const future: QuotaPromotion = { ...offer, start: day(5), end: day(7), multiplier: 3 }
  const resolved = windowPromotions([expired, active, future], day(4))(scope, day(8), day(2))
  expect(resolved).toEqual([
    { start: day(2), end: day(3), multiplier: 2 },
    { start: day(3), end: day(8), multiplier: 2 },
  ])
})

Deno.test(`windowPromotions skips double-counting adjusted records and cancels on conflict`, () => {
  const adjusted: QuotaPromotion = { ...offer, providerAdjusted: true }
  expect(windowPromotions([adjusted], day(4))(scope, day(8), null)).toEqual([])
  expect(windowPromotions([adjusted, offer], day(4))(scope, day(8), null)).toBeNull()
  expect(windowPromotions([offer, adjusted], day(4))(scope, day(8), null)).toBeNull()
  expect(
    windowPromotions([offer, { ...offer, start: day(4), end: day(6), multiplier: 3 }], day(4))(
      scope,
      day(8),
      null,
    ),
  ).toBeNull()
})

Deno.test(`windowPromotions deduplicates identical records and filters scope and invalid entries`, () => {
  const otherScope = { ...offer, subscription: `other` }
  const bad = { ...offer, multiplier: 1 }
  expect(windowPromotions([offer, { ...offer }, otherScope, bad], day(4))(scope, day(8), null))
    .toEqual([interval])
})
