import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { ProjectListRow } from "@domain/engine"
import { createEngineProjectsStore, type EngineProjectsRead } from "./engine-projects.ts"

const ROW = {
  name: `financy`,
  running: 1,
  leadLimit: 2,
  queued: 0,
  needsYou: 0,
  spend7Micros: 3_000_000,
  live: false,
  account: `personal`,
  group: null,
} satisfies ProjectListRow

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: ((read: EngineProjectsRead) => void)[] = []
  const data = createEngineProjectsStore({
    read: () => new Promise((settle) => pending.push(settle)),
  })
  return { data, pending }
}

describe(`engine projects store`, () => {
  it(`reads nothing while the Projects page is closed, and reads every project when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toEqual([ROW])
  })

  it(`keeps the engine's own pause and ceiling from a read, and forgets them on reset`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: `deploy freeze`, ceiling: 4 })
    await Promise.resolve()
    expect(data.engine.value).toEqual({ pause: `deploy freeze`, ceiling: 4 })
    data.reset()
    expect(data.engine.value).toBeNull()
  })

  it(`keeps the load limits from a read, none from an older server, and forgets them on reset`, async () => {
    const { data, pending } = store()
    data.open()
    const loadLimits = { pressure: 40, ci: 4, pressureOther: 20, ciOther: 2, finishCap: 2 }
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0, loadLimits })
    await Promise.resolve()
    expect(data.engine.value?.loadLimits).toEqual(loadLimits)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.engine.value?.loadLimits).toBeUndefined()
    data.reset()
    expect(data.engine.value).toBeNull()
  })

  it(`keeps who changed each setting from a read, none from an older server, and forgets on reset`, async () => {
    const { data, pending } = store()
    data.open()
    const changes = {
      pause: { at: `2026-11-15T10:00:00.000Z`, by: null, engine: true },
      ceiling: null,
      budget: null,
      loadLimits: null,
      leadLimit: {},
      live: {},
    }
    pending[0]({ ok: true, projects: [ROW], pause: `two runs failed`, ceiling: 0, changes })
    await Promise.resolve()
    expect(data.changes.value).toEqual(changes)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.changes.value).toBeNull()
    void data.refresh()
    pending[2]({ ok: true, projects: [ROW], pause: null, ceiling: 0, changes })
    await Promise.resolve()
    expect(data.changes.value).toEqual(changes)
    data.reset()
    expect(data.changes.value).toBeNull()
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

  it(`keeps the projects shown and records the reason when a read fails, then clears it`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await Promise.resolve()
    expect(data.projects.value).toEqual([ROW])
    expect(data.error.value).toBe(`Server error`)
    void data.refresh()
    pending[2]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.error.value).toBeNull()
  })

  it(`records a thrown read as the error`, async () => {
    const data = createEngineProjectsStore({ read: () => Promise.reject(new Error(`offline`)) })
    data.open()
    await Promise.resolve()
    await Promise.resolve()
    expect(data.error.value).toBe(`offline`)
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    pending[0]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toEqual([ROW])
  })

  it(`drops an answer that arrives after the page closed or the person signed out`, async () => {
    const { data, pending } = store()
    const close = data.open()
    close()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toBeNull()
    data.open()
    data.reset()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toBeNull()
  })
})
