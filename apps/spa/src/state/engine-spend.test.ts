import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineSpend } from "@domain/engine"
import type { DateRange } from "@spy4x/time/date"
import { createEngineSpendStore, type EngineSpendRead } from "./engine-spend.ts"

const NOVEMBER = { from: `2026-11-01`, to: `2026-11-30` }
const OCTOBER = { from: `2026-10-01`, to: `2026-10-31` }

const spendOf = (range: DateRange) => ({ range, todayMicros: 1_000_000 }) as unknown as EngineSpend

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: { range: DateRange; settle: (read: EngineSpendRead) => void }[] = []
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
    await Promise.resolve()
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
    await Promise.resolve()
    expect(data.spend.value).toEqual(spendOf(OCTOBER))
  })

  it(`keeps what is shown when a read fails, and forgets the failure on another month`, async () => {
    const { data, pending } = store()
    const close = data.open(NOVEMBER)
    pending[0].settle({ ok: true, spend: spendOf(NOVEMBER) })
    await Promise.resolve()
    void data.refresh()
    pending[1].settle({ ok: false, error: `Server error` })
    await Promise.resolve()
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
    await Promise.resolve()
    expect(data.spend.value).toBeNull()
    const failing = createEngineSpendStore({ read: () => Promise.reject(new Error(`offline`)) })
    failing.open(NOVEMBER)
    await Promise.resolve()
    await Promise.resolve()
    expect(failing.error.value).toBe(`offline`)
  })
})
