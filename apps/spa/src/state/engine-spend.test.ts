import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type { EngineSpend } from "@domain/engine"
import type { DateRange } from "@spy4x/time/date"
import { DATA_AGE_ALLOWANCE_MS } from "./data-age.ts"
import { createEngineSpendStore, engineSpendPath, type EngineSpendRead } from "./engine-spend.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

/** Lets a settled read, and the device's copy, reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

const NOVEMBER = { from: `2026-11-01`, to: `2026-11-30` }
const OCTOBER = { from: `2026-10-01`, to: `2026-10-31` }

const spendOf = (range: DateRange) => ({ range, todayMicros: 1_000_000 }) as unknown as EngineSpend

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: { range: DateRange | null; settle: (read: EngineSpendRead) => void }[] = []
  const data = createEngineSpendStore({
    read: (range) => new Promise((settle) => pending.push({ range, settle })),
  })
  return { data, pending }
}

describe(`engine spend store`, () => {
  it(`reads nothing while the Spend page is closed, and reads the asked range when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open(NOVEMBER)
    expect(pending[0].range).toEqual(NOVEMBER)
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
  })

  it(`reads the same range again on a refresh while open, and stops once the page closes`, () => {
    const { data, pending } = store()
    const close = data.open(NOVEMBER)
    void data.refresh()
    expect(pending.map((read) => read.range)).toEqual([NOVEMBER, NOVEMBER])
    close()
    close()
    void data.refresh()
    expect(pending).toHaveLength(2)
  })

  it(`drops the answer for a month the page has moved away from`, async () => {
    const { data, pending } = store()
    const close = data.open(NOVEMBER)
    close()
    data.open(OCTOBER)
    pending[1].settle({ ok: true, spend: spendOf(OCTOBER) })
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(OCTOBER))
  })

  it(`keeps what is shown when a read fails, and forgets the failure on another month`, async () => {
    const { data, pending } = store()
    const close = data.open(NOVEMBER)
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    void data.refresh()
    pending[1].settle({ ok: false, error: `Server error` })
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
    expect(data.error.value).toBe(`Server error`)
    close()
    data.open(NOVEMBER)
    expect(data.error.value).toBe(`Server error`)
    data.open(OCTOBER)
    expect(data.error.value).toBeNull()
  })

  it(`drops an answer that arrives after sign-out, and a thrown read records its message`, async () => {
    const { data, pending } = store()
    data.open(NOVEMBER)
    data.reset()
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toBeNull()
    const failing = createEngineSpendStore({ read: () => Promise.reject(new Error(`offline`)) })
    failing.open(NOVEMBER)
    await tick()
    await tick()
    expect(failing.error.value).toBe(`offline`)
  })

  it(`reads the current month with no range, and again on every refresh`, () => {
    const { data, pending } = store()
    data.open(null)
    void data.refresh()
    expect(pending.map((read) => read.range)).toEqual([null, null])
  })

  it(`drops the current month's answer once the page moves to a named month, and back`, async () => {
    const { data, pending } = store()
    data.open(null)
    data.open(OCTOBER)
    pending[1].settle({ ok: true, spend: spendOf(OCTOBER) })
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(OCTOBER))
    data.open(null)
    data.open(OCTOBER)
    pending[2].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(OCTOBER))
  })

  it(`keeps a failure of the current month's read on reopening it, and forgets it on a named month`, async () => {
    const { data, pending } = store()
    data.open(null)
    pending[0].settle({ ok: false, error: `Server error` })
    await tick()
    expect(data.error.value).toBe(`Server error`)
    data.open(null)
    expect(data.error.value).toBe(`Server error`)
    data.open(OCTOBER)
    expect(data.error.value).toBeNull()
    pending[2].settle({ ok: false, error: `Server error` })
    await tick()
    data.open(null)
    expect(data.error.value).toBeNull()
  })
})

describe(`the Spend read's address`, () => {
  it(`sends a group with or without a range`, () => {
    expect(engineSpendPath(null, `one`)).toBe(`/api/engine/spend?group=one`)
    expect(engineSpendPath(NOVEMBER, `one`)).toBe(
      `/api/engine/spend?from=2026-11-01&to=2026-11-30&group=one`,
    )
  })

  it(`names no day for the current month, so the engine picks it in its own zone`, () => {
    expect(engineSpendPath(null)).toBe(`/api/engine/spend`)
  })

  it(`names the first and the last day of a named month`, () => {
    expect(engineSpendPath(OCTOBER)).toBe(`/api/engine/spend?from=2026-10-01&to=2026-10-31`)
  })
})

describe(`engine spend store on the device`, () => {
  const keyOf = ({ from, to }: DateRange) => READ_KEYS.engineSpend(from, to)

  /** A store over a device in memory, whose reads wait until the test settles them. */
  function onDevice() {
    const device = memoryDevice()
    const groups: (string | null)[] = []
    const pending: ((read: EngineSpendRead) => void)[] = []
    const data = createEngineSpendStore(
      {
        read: (_range, group) => {
          groups.push(group)
          return new Promise((settle) => pending.push(settle))
        },
      },
      device.device,
    )
    return { ...device, data, pending, groups }
  }

  for (const range of [null, NOVEMBER]) {
    it(`isolates ${range ? `named` : `current`} month copies and late answers by group`, async () => {
      const { data, pending, copies, groups } = onDevice()
      const all = spendOf(NOVEMBER)
      const one = { ...all, todayMicros: 2 }
      data.open(range)
      await tick()
      pending[0]({ ok: true, spend: all })
      await tick()
      const late = data.refresh()
      await tick()
      data.open(range, `one`)
      expect(data.spend.value).toBeNull()
      await tick()
      expect(data.spend.value).toBeNull()
      expect(groups).toEqual([null, null, `one`])
      pending[2]({ ok: true, spend: one })
      await tick()
      pending[1]({ ok: true, spend: { ...all, todayMicros: 3 } })
      await late
      expect(data.spend.value).toEqual(one)
      expect(copies.size).toBe(2)
      data.open(range, null)
      expect(data.spend.value).toBeNull()
      await tick()
      expect(data.spend.value).toEqual(all)
    })
  }

  it(`marks a fallback after a fresh read once the allowance ends until the server answers again (#1963)`, async () => {
    const { data, pending } = onDevice()
    data.open(NOVEMBER)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    const time = new FakeTime()
    try {
      const startedAt = Date.now()
      const fallback = data.refresh()
      pending[1]({ ok: false, status: 502, error: `Bad gateway` })
      await fallback
      expect(data.readAt.value).toBeNull()
      await time.tickAsync(DATA_AGE_ALLOWANCE_MS)
      expect(data.readAt.value).toBe(new Date(startedAt).toISOString())
      const retry = data.refresh()
      pending[2]({ ok: true, spend: spendOf(NOVEMBER) })
      await retry
      expect(data.readAt.value).toBeNull()
    } finally {
      time.restore()
    }
  })

  it(`shows the device's copy of the month before the server answers`, async () => {
    const { data, save } = onDevice()
    save(keyOf(NOVEMBER), spendOf(NOVEMBER), 123)
    data.open(NOVEMBER)
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
    expect(data.readAt.value).toBe(`1970-01-01T00:00:00.123Z`)
  })

  it(`replaces the copy with the server's answer, and keeps that answer for the next visit`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(keyOf(NOVEMBER), { ...spendOf(NOVEMBER), todayMicros: 1 })
    data.open(NOVEMBER)
    await tick()
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
    expect(copies.get(keyOf(NOVEMBER))?.value).toEqual(spendOf(NOVEMBER))
  })

  it(`drops the spend shown, and its copy, when the server refuses this person`, async () => {
    const { data, pending, copies } = onDevice()
    data.open(NOVEMBER)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    void data.refresh()
    pending[1]({ ok: false, error: `Forbidden`, status: 403, code: `forbidden` })
    await tick()
    expect(data.spend.value).toBeNull()
    expect(data.error.value).toBe(`Forbidden`)
    expect(copies.has(keyOf(NOVEMBER))).toBe(false)
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = onDevice()
    data.open(NOVEMBER)
    void data.refresh()
    pending[1]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    pending[0]({ ok: true, spend: { ...spendOf(NOVEMBER), todayMicros: 1 } })
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
  })

  it(`shows each month's own copy`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(OCTOBER), spendOf(OCTOBER))
    data.open(NOVEMBER)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    data.open(OCTOBER)
    await tick()
    expect(data.spend.value).toEqual(spendOf(OCTOBER))
  })

  it(`shows no copy after a sign-out`, async () => {
    const { data, pending, signOut, copies } = onDevice()
    data.open(NOVEMBER)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(copies.has(keyOf(NOVEMBER))).toBe(true)
    data.reset()
    await signOut()
    data.open(NOVEMBER)
    await tick()
    expect(data.spend.value).toBeNull()
    expect(copies.size).toBe(0)
  })

  it(`shows the device's copy of the current month at once, under its own key, until the server answers`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(READ_KEYS.engineSpendCurrent, { ...spendOf(NOVEMBER), todayMicros: 1 })
    data.open(null)
    await tick()
    expect(data.spend.value).toEqual({ ...spendOf(NOVEMBER), todayMicros: 1 })
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
    expect(copies.get(READ_KEYS.engineSpendCurrent)?.value).toEqual(spendOf(NOVEMBER))
    expect(copies.has(keyOf(NOVEMBER))).toBe(false)
  })

  it(`never lets the current month's copy replace its answer already shown`, async () => {
    const { data, pending, save } = onDevice()
    data.open(null)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    save(READ_KEYS.engineSpendCurrent, { ...spendOf(NOVEMBER), todayMicros: 1 })
    void data.refresh()
    await tick()
    expect(data.spend.value).toEqual(spendOf(NOVEMBER))
  })

  it(`drops the current month's spend shown when the server refuses this person`, async () => {
    const { data, pending, copies } = onDevice()
    data.open(null)
    pending[0]({ ok: true, spend: spendOf(NOVEMBER) })
    await tick()
    void data.refresh()
    pending[1]({ ok: false, error: `Forbidden`, status: 403, code: `forbidden` })
    await tick()
    expect(data.spend.value).toBeNull()
    expect(data.error.value).toBe(`Forbidden`)
    expect(copies.has(READ_KEYS.engineSpendCurrent)).toBe(false)
  })

  it(`keeps the fresher spend on screen when a failed read returns an older saved copy`, async () => {
    const fresh = spendOf(NOVEMBER)
    const stale = { ...fresh, todayMicros: 1 }
    let calls = 0
    let resolveSecond!: () => void
    const device = {
      through: async <T>(_key: string, fn: () => Promise<T>) => {
        calls++
        if (calls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
        await new Promise<void>((r) => resolveSecond = r)
        return { value: stale as T, fresh: false, savedAt: 1 }
      },
      clear: () => Promise.resolve(),
    } as unknown as Parameters<typeof createEngineSpendStore>[1]
    const data = createEngineSpendStore(
      { read: () => Promise.resolve({ ok: true, spend: fresh }) },
      device,
    )
    data.open(NOVEMBER)
    await tick()
    expect(data.spend.value).toEqual(fresh)
    expect(data.refreshing.value).toBe(false)

    const second = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveSecond()
    await second
    expect(data.refreshing.value).toBe(false)
    expect(data.spend.value).toEqual(fresh)
    expect(data.readAt.value).toBeNull()
  })
})
