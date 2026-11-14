import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { RunListRow } from "@domain/engine"
import { createEngineRunsStore, type EngineRunsRead } from "./engine-runs.ts"

const RUN = { id: `01a1cd00-0000-7000-8000-00000000000a`, status: `running` } as RunListRow

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: ((read: EngineRunsRead) => void)[] = []
  const data = createEngineRunsStore({ read: () => new Promise((settle) => pending.push(settle)) })
  return { data, pending }
}

describe(`engine runs store`, () => {
  it(`reads nothing while the Runs page is closed, and reads every run when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open()
    pending[0]({ ok: true, runs: [RUN] })
    await Promise.resolve()
    expect(data.runs.value).toEqual([RUN])
  })

  it(`reads again on a refresh while open, and stops once the page closes`, () => {
    const { data, pending } = store()
    const close = data.open()
    void data.refresh()
    expect(pending).toHaveLength(2)
    close()
    close()
    void data.refresh()
    expect(pending).toHaveLength(2)
  })

  it(`keeps the runs shown and records the reason when a read fails, then clears it`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, runs: [RUN] })
    await Promise.resolve()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await Promise.resolve()
    expect(data.runs.value).toEqual([RUN])
    expect(data.error.value).toBe(`Server error`)
    void data.refresh()
    pending[2]({ ok: true, runs: [] })
    await Promise.resolve()
    expect(data.error.value).toBeNull()
  })

  it(`records a thrown read as the error`, async () => {
    const data = createEngineRunsStore({ read: () => Promise.reject(new Error(`offline`)) })
    data.open()
    await Promise.resolve()
    await Promise.resolve()
    expect(data.error.value).toBe(`offline`)
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    pending[1]({ ok: true, runs: [RUN] })
    await Promise.resolve()
    pending[0]({ ok: true, runs: [] })
    await Promise.resolve()
    expect(data.runs.value).toEqual([RUN])
  })

  it(`drops an answer that arrives after the page closed or the person signed out`, async () => {
    const { data, pending } = store()
    const close = data.open()
    close()
    pending[0]({ ok: true, runs: [RUN] })
    await Promise.resolve()
    expect(data.runs.value).toBeNull()
    data.open()
    data.reset()
    pending[1]({ ok: true, runs: [RUN] })
    await Promise.resolve()
    expect(data.runs.value).toBeNull()
  })
})
