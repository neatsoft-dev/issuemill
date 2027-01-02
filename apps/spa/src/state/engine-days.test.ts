import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { DailyDigestPage } from "@domain/engine"
import { createEngineDayStore, engineDayPath, type EngineDayRead } from "./engine-days.ts"
import { memoryDevice } from "./memory-reads.ts"
import { countsTowardEngineLimit, READ_KEYS } from "./read-keys.ts"

const GROUP_A = `01900000-0000-7000-8000-00000000000a`
const GROUP_B = `01900000-0000-7000-8000-00000000000b`

function dayPage(date: string, groupName: string): DailyDigestPage {
  return {
    date,
    windowStart: `${date}T00:00:00Z`,
    windowEnd: `${date}T23:59:59Z`,
    previousDate: null,
    nextDate: null,
    empty: false,
    spend: {
      spendMicros: 1_000_000,
      billedCashMicros: null,
      pendingEstimateCount: 0,
      pendingEstimateMicros: 0,
      limitUsd: 10,
      heldAt: null,
      previousDaySpendMicros: null,
    },
    providers: [],
    projects: [],
    groups: [{
      id: groupName,
      name: groupName,
      spendMicros: 1_000_000,
      limitUsd: 10,
      heldAt: null,
    }],
  }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe(`engineDayPath`, () => {
  it(`encodes date and optional group query parameter`, () => {
    expect(engineDayPath(`2026-12-16`)).toBe(`/api/engine/days/2026-12-16`)
    expect(engineDayPath(`2026-12-16`, GROUP_A)).toBe(
      `/api/engine/days/2026-12-16?group=${GROUP_A}`,
    )
  })
})

describe(`READ_KEYS.engineDay`, () => {
  it(`includes both date and group and counts toward engine copy limit`, () => {
    expect(READ_KEYS.engineDay(`2026-12-16`, null)).toBe(`engine-day:2026-12-16:`)
    expect(READ_KEYS.engineDay(`2026-12-16`, GROUP_A)).toBe(`engine-day:2026-12-16:${GROUP_A}`)
    expect(countsTowardEngineLimit(READ_KEYS.engineDay(`2026-12-16`, GROUP_A))).toBe(true)
  })
})

describe(`createEngineDayStore`, () => {
  it(`shows a stale offline copy before replacing it with fresh data`, async () => {
    const { device, save, copies } = memoryDevice()
    const key = READ_KEYS.engineDay(`2026-12-16`, GROUP_A)
    save(key, dayPage(`2026-12-16`, `cached`), 123)
    const pending = Promise.withResolvers<EngineDayRead>()
    const store = createEngineDayStore({
      read: () => pending.promise,
    }, device)

    const close = store.open(`2026-12-16`, GROUP_A)
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`cached`)
    expect(store.readAt.value).toBe(`1970-01-01T00:00:00.123Z`)

    pending.resolve({ ok: true, page: dayPage(`2026-12-16`, `fresh`) })
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`fresh`)
    expect(store.readAt.value).toBeNull()
    expect(copies.get(key)?.value).toEqual(dayPage(`2026-12-16`, `fresh`))
    close()
  })

  it(`isolates cached data by group so switching groups never leaks another group's copy`, async () => {
    const { device } = memoryDevice()
    const pendingB = Promise.withResolvers<EngineDayRead>()
    const store = createEngineDayStore({
      read: (date, group) =>
        group === GROUP_A
          ? Promise.resolve({ ok: true, page: dayPage(date, `alpha`) })
          : pendingB.promise,
    }, device)

    const closeA = store.open(`2026-12-16`, GROUP_A)
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`alpha`)
    closeA()

    const closeB = store.open(`2026-12-16`, GROUP_B)
    // Immediately cleared before GROUP_B resolves.
    expect(store.page.value).toBeNull()
    pendingB.resolve({ ok: true, page: dayPage(`2026-12-16`, `beta`) })
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`beta`)
    closeB()
  })

  it(`drops late responses across both group switch and same-group date switch`, async () => {
    const pendingA = Promise.withResolvers<EngineDayRead>()
    const pendingB = Promise.withResolvers<EngineDayRead>()
    const pendingDate1 = Promise.withResolvers<EngineDayRead>()
    const pendingDate2 = Promise.withResolvers<EngineDayRead>()
    const store = createEngineDayStore({
      read: (date, group) => {
        if (group === GROUP_A) return pendingA.promise
        if (date === `2026-12-16`) return pendingB.promise
        if (date === `2026-12-17`) return pendingDate1.promise
        return pendingDate2.promise
      },
    })

    const closeA = store.open(`2026-12-16`, GROUP_A)
    const closeB = store.open(`2026-12-16`, GROUP_B)
    pendingB.resolve({ ok: true, page: dayPage(`2026-12-16`, `beta`) })
    await settle()
    pendingA.resolve({ ok: true, page: dayPage(`2026-12-16`, `stale-alpha`) })
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`beta`)

    const closeD1 = store.open(`2026-12-17`, GROUP_B)
    const closeD2 = store.open(`2026-12-18`, GROUP_B)
    pendingDate2.resolve({ ok: true, page: dayPage(`2026-12-18`, `day-18`) })
    await settle()
    pendingDate1.resolve({ ok: true, page: dayPage(`2026-12-17`, `stale-day-17`) })
    await settle()
    expect(store.page.value?.date).toBe(`2026-12-18`)
    expect(store.page.value?.groups[0].name).toBe(`day-18`)

    closeA()
    closeB()
    closeD1()
    closeD2()
  })

  it(`clears cached copy on 404 not_found refusal`, async () => {
    const { device, copies } = memoryDevice()
    let refuse = false
    const store = createEngineDayStore({
      read: (date) =>
        refuse
          ? Promise.resolve({
            ok: false,
            status: 404,
            code: `not_found`,
            error: `Group not found`,
          })
          : Promise.resolve({ ok: true, page: dayPage(date, `alpha`) }),
    }, device)

    const close = store.open(`2026-12-16`, GROUP_A)
    await settle()
    expect(store.page.value?.groups[0].name).toBe(`alpha`)
    expect(copies.size).toBe(1)

    refuse = true
    await store.refresh()
    expect(store.page.value).toBeNull()
    expect(store.error.value).toBe(`Group not found`)
    expect(copies.size).toBe(0)
    close()
  })

  it(`clears state on reset()`, async () => {
    const store = createEngineDayStore({
      read: (date) => Promise.resolve({ ok: true, page: dayPage(date, `alpha`) }),
    })

    const close = store.open(`2026-12-16`, GROUP_A)
    await settle()
    expect(store.page.value).not.toBeNull()
    store.reset()
    expect(store.page.value).toBeNull()
    expect(store.error.value).toBeNull()
    expect(store.readAt.value).toBeNull()
    close()
  })
})
