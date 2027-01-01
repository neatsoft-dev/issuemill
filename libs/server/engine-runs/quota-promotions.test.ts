import { expect } from "@std/expect"
import { Provider } from "@domain/engine"
import { activePromotions, type QuotaPromotion, windowPromotions } from "./quota-promotions.ts"

const day = (n: number) => new Date(Date.UTC(2026, 11, n))
const scope = { provider: Provider.Codex, subscription: `primary`, pool: `all` }
const interval = { start: day(3), end: day(5), multiplier: 2 }
const offer: QuotaPromotion = {
  ...scope,
  ...interval,
  evidence: `provider`,
  providerAdjusted: false,
}
const week = [{ firstAt: day(2), resetsAt: day(8), refill: false }]

Deno.test(`a partial double allowance starts inclusively and expires at the end`, () => {
  for (
    const [now, expected] of [
      [day(2), null],
      [day(3), interval],
      [day(4), interval],
      [day(5), null],
      [day(6), null],
    ] as const
  ) {
    expect(activePromotions([offer], now)(scope, week)).toEqual(expected)
  }
})

Deno.test(`an explicit promotion is clipped to the week and the latest confirmed refill`, () => {
  const resolve = activePromotions([{
    ...offer,
    evidence: `explicit`,
    start: day(0),
    end: day(10),
  }], day(4))
  expect(resolve(scope, week)).toEqual({ start: day(1), end: day(8), multiplier: 2 })
  expect(resolve(scope, [
    ...week,
    { ...week[0], firstAt: day(3), refill: true },
    { ...week[0], firstAt: day(4), refill: true },
    { ...week[0], firstAt: day(4), refill: false },
  ])).toEqual({ start: day(4), end: day(8), multiplier: 2 })
})

Deno.test(`missing, stale and implausible resets give no allowance`, () => {
  const resolve = activePromotions([offer], day(4))
  for (const resetsAt of [null, day(4), day(12)]) {
    expect(resolve(scope, [...week, { ...week[0], resetsAt }])).toBeNull()
  }
})

Deno.test(`only the verified provider, subscription and pool match`, () => {
  const resolve = activePromotions([offer], day(4))
  for (
    const change of [
      { provider: Provider.Claude },
      { subscription: `other` },
      { pool: `opus` },
    ]
  ) expect(resolve({ ...scope, ...change }, week)).toBeNull()
})

Deno.test(`no evidence, a possible reset and an adjusted reading give no extra allowance`, () => {
  expect(activePromotions([], day(4))(scope, week)).toBeNull()
  for (const evidence of [undefined, `possible-reset`] as const) {
    // @ts-expect-error Unverified input must also be ignored at runtime.
    expect(activePromotions([{ ...offer, evidence }], day(4))(scope, week)).toBeNull()
  }
  expect(activePromotions([{ ...offer, providerAdjusted: true }], day(4))(scope, week))
    .toBeNull()
})

Deno.test(`invalid intervals and multipliers give no allowance`, () => {
  for (
    const change of [
      { start: new Date(NaN) },
      { end: new Date(NaN) },
      { start: day(5) },
      { start: day(6) },
      ...[NaN, Infinity, -1, 0, 0.5, 1].map((multiplier) => ({ multiplier })),
    ]
  ) expect(activePromotions([{ ...offer, ...change }], day(4))(scope, week)).toBeNull()
})

Deno.test(`duplicates count once and conflicting active terms cancel the benefit in either order`, () => {
  expect(activePromotions([offer, { ...offer }], day(4))(scope, week)).toEqual(interval)
  for (
    const conflict of [
      { ...offer, providerAdjusted: true },
      { ...offer, multiplier: 3 },
      { ...offer, start: day(4) },
      { ...offer, end: day(6) },
    ]
  ) {
    for (const records of [[offer, conflict], [conflict, offer, offer]]) {
      expect(activePromotions(records, day(4))(scope, week)).toBeNull()
    }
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
