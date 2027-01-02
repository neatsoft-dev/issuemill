import { expect } from "@std/expect"
import {
  QUOTA_BUCKET_MS,
  recoverLocalHourObservations,
  stretchObservationTimes,
} from "./quota-hours.ts"
import type { QuotaStretch } from "./quota-week.ts"

const stretch = (
  firstAt: string,
  lastAt: string,
  percent: number,
  extra: Partial<QuotaStretch> = {},
): QuotaStretch => ({
  firstAt,
  lastAt,
  percent,
  resetsAt: `2027-01-01T00:00:00.000Z`,
  refill: false,
  ...extra,
})

Deno.test(`QUOTA_BUCKET_MS is 15 minutes`, () => {
  expect(QUOTA_BUCKET_MS).toBe(15 * 60_000)
})

Deno.test(`stretchObservationTimes returns exact quarter ends plus lastAt when present`, () => {
  const s = stretch(`2026-12-26T10:02:00.000Z`, `2026-12-26T10:47:00.000Z`, 40, {
    quarterEnds: [
      `2026-12-26T10:12:00.000Z`,
      `2026-12-26T10:28:00.000Z`,
      `2026-12-26T10:40:00.000Z`,
    ],
  })
  expect(stretchObservationTimes(s)).toEqual({
    times: [
      `2026-12-26T10:12:00.000Z`,
      `2026-12-26T10:28:00.000Z`,
      `2026-12-26T10:40:00.000Z`,
      `2026-12-26T10:47:00.000Z`,
    ],
    complete: true,
  })
})

Deno.test(`stretchObservationTimes treats a single-bucket stretch without quarterEnds as complete`, () => {
  const s = stretch(`2026-12-26T10:02:00.000Z`, `2026-12-26T10:14:00.000Z`, 40)
  expect(stretchObservationTimes(s)).toEqual({
    times: [`2026-12-26T10:14:00.000Z`],
    complete: true,
  })
})

Deno.test(`stretchObservationTimes returns only endpoints marked incomplete for legacy multi-bucket stretches`, () => {
  const s = stretch(`2026-12-26T10:02:00.000Z`, `2026-12-26T13:14:00.000Z`, 40)
  expect(stretchObservationTimes(s)).toEqual({
    times: [`2026-12-26T10:02:00.000Z`, `2026-12-26T13:14:00.000Z`],
    complete: false,
  })
})

Deno.test(`recoverLocalHourObservations recovers exact last observation per local hour across midnight without filling gaps`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-12-26T22:50:00.000Z`, `2026-12-27T00:21:00.000Z`, 40, {
      quarterEnds: [
        `2026-12-26T22:55:00.000Z`,
        `2026-12-26T23:06:00.000Z`,
        `2026-12-26T23:21:00.000Z`,
        `2026-12-26T23:36:00.000Z`,
        `2026-12-26T23:51:00.000Z`,
        `2026-12-27T00:15:00.000Z`,
      ],
    }),
    // Three missing hours: 01:00, 02:00, 03:00 UTC have no observation.
    stretch(`2026-12-27T04:10:00.000Z`, `2026-12-27T04:10:00.000Z`, 42),
  ]
  const hours = recoverLocalHourObservations(history, `UTC`)
  expect(hours.map((h) => ({
    hourStart: h.hourStart,
    localDate: h.localDate,
    localHour: h.localHour,
    lastObservedAt: h.lastObservedAt,
    percent: h.percent,
  }))).toEqual([
    {
      hourStart: `2026-12-26T22:00:00.000Z`,
      localDate: `2026-12-26`,
      localHour: 22,
      lastObservedAt: `2026-12-26T22:55:00.000Z`,
      percent: 40,
    },
    {
      hourStart: `2026-12-26T23:00:00.000Z`,
      localDate: `2026-12-26`,
      localHour: 23,
      lastObservedAt: `2026-12-26T23:51:00.000Z`,
      percent: 40,
    },
    {
      hourStart: `2026-12-27T00:00:00.000Z`,
      localDate: `2026-12-27`,
      localHour: 0,
      lastObservedAt: `2026-12-27T00:21:00.000Z`,
      percent: 40,
    },
    {
      hourStart: `2026-12-27T04:00:00.000Z`,
      localDate: `2026-12-27`,
      localHour: 4,
      lastObservedAt: `2026-12-27T04:10:00.000Z`,
      percent: 42,
    },
  ])
})

Deno.test(`recoverLocalHourObservations handles fractional timezone offsets (Asia/Kathmandu +05:45 and Asia/Kolkata +05:30)`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-12-26T00:10:00.000Z`, `2026-12-26T00:20:00.000Z`, 35, {
      quarterEnds: [`2026-12-26T00:10:00.000Z`],
    }),
  ]
  // Kathmandu (+05:45): 00:10Z = 05:55 local (hourStart 23:15Z), 00:20Z = 06:05 local (hourStart 00:15Z).
  const kathmandu = recoverLocalHourObservations(history, `Asia/Kathmandu`)
  expect(kathmandu.map((h) => [h.localDate, h.localHour, h.hourStart, h.offset, h.lastObservedAt]))
    .toEqual([
      [`2026-12-26`, 5, `2026-12-25T23:15:00.000Z`, `GMT+5:45`, `2026-12-26T00:10:00.000Z`],
      [`2026-12-26`, 6, `2026-12-26T00:15:00.000Z`, `GMT+5:45`, `2026-12-26T00:20:00.000Z`],
    ])
  // Kolkata (+05:30): both 00:10Z (05:40 local) and 00:20Z (05:50 local) fall in local hour 05.
  const kolkata = recoverLocalHourObservations(history, `Asia/Kolkata`)
  expect(kolkata.map((h) => [h.localDate, h.localHour, h.hourStart, h.offset, h.lastObservedAt]))
    .toEqual([
      [`2026-12-26`, 5, `2026-12-25T23:30:00.000Z`, `GMT+5:30`, `2026-12-26T00:20:00.000Z`],
    ])
})

Deno.test(`recoverLocalHourObservations keeps repeated DST fall-back hours distinct`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-11-01T05:30:00.000Z`, `2026-11-01T05:30:00.000Z`, 50),
    stretch(`2026-11-01T06:30:00.000Z`, `2026-11-01T06:30:00.000Z`, 52),
  ]
  const hours = recoverLocalHourObservations(history, `America/New_York`)
  expect(hours.map((h) => [h.localDate, h.localHour, h.offset, h.hourStart, h.percent])).toEqual([
    [`2026-11-01`, 1, `GMT-4`, `2026-11-01T05:00:00.000Z`, 50],
    [`2026-11-01`, 1, `GMT-5`, `2026-11-01T06:00:00.000Z`, 52],
  ])
})

Deno.test(`recoverLocalHourObservations preserves rollover, confirmed refill, fractional percents and missing deadlines`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-12-26T10:05:00.000Z`, `2026-12-26T10:05:00.000Z`, 98.25, {
      resetsAt: `2026-12-26T10:10:00.000Z`,
    }),
    stretch(`2026-12-26T10:11:00.000Z`, `2026-12-26T10:11:00.000Z`, 0, {
      resetsAt: `2027-01-02T10:10:00.000Z`,
    }),
    stretch(`2026-12-26T10:20:00.000Z`, `2026-12-26T10:20:00.000Z`, 2.5, {
      resetsAt: `2027-01-02T10:10:00.000Z`,
    }),
    stretch(`2026-12-26T10:35:00.000Z`, `2026-12-26T10:35:00.000Z`, 0.75, {
      resetsAt: null,
      refill: true,
    }),
  ]
  const [hour] = recoverLocalHourObservations(history, `UTC`)
  expect(hour.percent).toBe(0.75)
  expect(hour.resetsAt).toBeNull()
  expect(hour.lastObservedAt).toBe(`2026-12-26T10:35:00.000Z`)
  expect(hour.events).toEqual([
    {
      at: `2026-12-26T10:05:00.000Z`,
      percent: 98.25,
      resetsAt: `2026-12-26T10:10:00.000Z`,
      refill: false,
    },
    {
      at: `2026-12-26T10:11:00.000Z`,
      percent: 0,
      resetsAt: `2027-01-02T10:10:00.000Z`,
      refill: false,
    },
    {
      at: `2026-12-26T10:20:00.000Z`,
      percent: 2.5,
      resetsAt: `2027-01-02T10:10:00.000Z`,
      refill: false,
    },
    {
      at: `2026-12-26T10:35:00.000Z`,
      percent: 0.75,
      resetsAt: null,
      refill: true,
    },
  ])
})

Deno.test(`recoverLocalHourObservations never invents intervening hours for legacy stretches`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-12-26T10:02:00.000Z`, `2026-12-26T13:14:00.000Z`, 40),
  ]
  const hours = recoverLocalHourObservations(history, `UTC`)
  expect(hours.map((h) => [h.localHour, h.lastObservedAt])).toEqual([
    [10, `2026-12-26T10:02:00.000Z`],
    [13, `2026-12-26T13:14:00.000Z`],
  ])
})

Deno.test(`recoverLocalHourObservations marks only firstAt as a refill when a refill stretch extends`, () => {
  const history: QuotaStretch[] = [
    stretch(`2026-12-26T09:05:00.000Z`, `2026-12-26T10:05:00.000Z`, 8, {
      refill: true,
      quarterEnds: [
        `2026-12-26T09:12:00.000Z`,
        `2026-12-26T09:25:00.000Z`,
      ],
    }),
  ]
  const hours = recoverLocalHourObservations(history, `UTC`)
  expect(hours.map((h) => ({
    localHour: h.localHour,
    lastObservedAt: h.lastObservedAt,
    events: h.events.map((e) => [e.at, e.refill]),
  }))).toEqual([
    {
      localHour: 9,
      lastObservedAt: `2026-12-26T09:25:00.000Z`,
      events: [
        [`2026-12-26T09:05:00.000Z`, true],
        [`2026-12-26T09:12:00.000Z`, false],
        [`2026-12-26T09:25:00.000Z`, false],
      ],
    },
    {
      localHour: 10,
      lastObservedAt: `2026-12-26T10:05:00.000Z`,
      events: [
        [`2026-12-26T10:05:00.000Z`, false],
      ],
    },
  ])
})
