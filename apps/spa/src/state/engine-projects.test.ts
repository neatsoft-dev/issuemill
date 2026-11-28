import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { signal } from "@preact/signals"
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

const GROUP_A = `01a1cc62-8ac8-75b4-ba95-0229c4530fa1`
const GROUP_B = `01a1cc62-8ac8-75b4-ba95-0229c4530fb2`

/**
 * A store whose reads wait until the test settles them, in any order, and record the group each
 * asked for; `selected` is the rail's selected group.
 */
function store(selected = signal<string | null>(null)) {
  const pending: ((read: EngineProjectsRead) => void)[] = []
  const asked: (string | null)[] = []
  const data = createEngineProjectsStore({
    read: (group) => {
      asked.push(group)
      return new Promise((settle) => pending.push(settle))
    },
  }, selected)
  return { data, pending, asked, selected }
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

  it(`reads every group's rows while no group is selected`, () => {
    const { data, asked } = store()
    data.open()
    expect(asked).toEqual([null])
  })

  it(`reads the selected group, and again when another one is chosen while open, dropping the first answer`, async () => {
    const { data, pending, asked, selected } = store(signal<string | null>(GROUP_A))
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    void data.refresh()
    selected.value = GROUP_B
    expect(asked).toEqual([GROUP_A, GROUP_A, GROUP_B])
    // A's rows no longer show under B, and A's late answer is dropped.
    expect(data.projects.value).toBeNull()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toBeNull()
    pending[2]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await Promise.resolve()
    expect(data.projects.value).toEqual([])
  })

  it(`reads nothing when the group changes while the page is closed`, () => {
    const { data, asked, selected } = store()
    data.open()()
    selected.value = GROUP_A
    expect(asked).toEqual([null])
  })
})
