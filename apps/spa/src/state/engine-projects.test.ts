import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { signal } from "@preact/signals"
import type { ProjectListRow } from "@domain/engine"
import { createEngineProjectsStore, type EngineProjectsRead } from "./engine-projects.ts"
import { memoryDevice } from "./memory-reads.ts"
import { PAUSE_END_SLACK_MS } from "./pause-end.ts"
import { READ_KEYS } from "./read-keys.ts"

/** Lets a settled read, and the device's copy, reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

const ROW = {
  name: `shop`,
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
    await tick()
    expect(data.projects.value).toEqual([ROW])
  })

  it(`keeps the engine's own pause and ceiling from a read, and forgets them on reset`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: `deploy freeze`, ceiling: 4 })
    await tick()
    expect(data.engine.value).toEqual({ pause: `deploy freeze`, ceiling: 4 })
    data.reset()
    expect(data.engine.value).toBeNull()
  })

  it(`keeps the CPU limit from a read, none from an older server, and forgets them on reset`, async () => {
    const { data, pending } = store()
    data.open()
    const loadLimits = { pressure: 40 }
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0, loadLimits })
    await tick()
    expect(data.engine.value?.loadLimits).toEqual(loadLimits)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.engine.value?.loadLimits).toBeUndefined()
    data.reset()
    expect(data.engine.value).toBeNull()
  })

  it(`keeps workstationCpu and runningCount from a read, none from an older server, and forgets them on reset`, async () => {
    const { data, pending } = store()
    data.open()
    const workstationCpu = {
      settings: { selection: `automatic` as const, focus: 12.5, normal: 50, away: 100 },
      configured: true,
      generation: 2,
      status: {
        mode: `normal` as const,
        reason: `unlocked` as const,
        onlineCpus: 8,
        targetPercent: 50,
        actualCpus: 4,
        error: null,
        observedGeneration: 2,
        checkedAt: `2026-11-15T10:00:00.000Z`,
      },
    }
    pending[0]({
      ok: true,
      projects: [ROW],
      pause: null,
      ceiling: 0,
      workstationCpu,
      runningCount: 3,
    })
    await tick()
    expect(data.engine.value?.workstationCpu).toEqual(workstationCpu)
    expect(data.engine.value?.runningCount).toBe(3)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.engine.value?.workstationCpu).toBeUndefined()
    expect(data.engine.value?.runningCount).toBeUndefined()
    data.reset()
    expect(data.engine.value).toBeNull()
  })

  it(`keeps the planning orders from a read, none from an older server`, async () => {
    const { data, pending } = store()
    data.open()
    const plans = [{
      repo: `acme/shop`,
      runId: `01a1cc62-8ac8-75b4-ba95-0229c4530fc3`,
      endedAt: `2026-11-13T08:00:00.000Z`,
      order: [`acme/shop#2`, `acme/shop#1`],
    }]
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0, plans })
    await tick()
    expect(data.engine.value?.plans).toEqual(plans)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.engine.value?.plans).toBeUndefined()
  })

  it(`keeps who changed each setting from a read, none from an older server, and forgets on reset`, async () => {
    const { data, pending } = store()
    data.open()
    const changes = {
      pause: { at: `2026-11-15T10:00:00.000Z`, by: null, engine: true },
      ceiling: null,
      loadLimits: null,
      leadLimit: {},
      live: {},
    }
    pending[0]({ ok: true, projects: [ROW], pause: `moving to a new server`, ceiling: 0, changes })
    await tick()
    expect(data.changes.value).toEqual(changes)
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.changes.value).toBeNull()
    void data.refresh()
    pending[2]({ ok: true, projects: [ROW], pause: null, ceiling: 0, changes })
    await tick()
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

  it(`keeps the projects shown and records an unreachable server when a read fails, then clears it`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(data.projects.value).toEqual([ROW])
    expect(data.error.value).toBe(`Server error`)
    expect(data.failure.value).toBe(`unreachable`)
    void data.refresh()
    pending[2]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await tick()
    expect(data.error.value).toBeNull()
    expect(data.failure.value).toBeNull()
  })

  it(`records a thrown read as the error`, async () => {
    const data = createEngineProjectsStore({ read: () => Promise.reject(new Error(`offline`)) })
    data.open()
    await tick()
    await tick()
    expect(data.error.value).toBe(`offline`)
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    pending[0]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await tick()
    expect(data.projects.value).toEqual([ROW])
  })

  it(`drops an answer that arrives after the page closed or the person signed out`, async () => {
    const { data, pending } = store()
    const close = data.open()
    close()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.projects.value).toBeNull()
    data.open()
    data.reset()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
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
    await tick()
    void data.refresh()
    selected.value = GROUP_B
    expect(asked).toEqual([GROUP_A, GROUP_A, GROUP_B])
    // A's rows no longer show under B, and A's late answer is dropped.
    expect(data.projects.value).toBeNull()
    pending[1]({ ok: true, projects: [ROW], pause: null, ceiling: 0 })
    await tick()
    expect(data.projects.value).toBeNull()
    pending[2]({ ok: true, projects: [], pause: null, ceiling: 0 })
    await tick()
    expect(data.projects.value).toEqual([])
  })

  it(`shows no group's limits under another group while its read is pending`, async () => {
    const { data, pending, selected } = store(signal<string | null>(GROUP_A))
    const limitA = { id: GROUP_A, name: `A`, limitUsd: 5, todayMicros: 1_000_000 }
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: null, ceiling: 0, groupLimits: [limitA] })
    await tick()
    expect(data.groupLimits.value).toEqual([limitA])
    selected.value = GROUP_B
    expect(data.groupLimits.value).toEqual([])
    expect(data.engine.value).toBeNull()
  })

  it(`reads nothing when the group changes while the page is closed`, () => {
    const { data, asked, selected } = store()
    data.open()()
    selected.value = GROUP_A
    expect(asked).toEqual([null])
  })
})

describe(`engine projects store on the device`, () => {
  const LIST = { projects: [ROW], pause: null, ceiling: 0 }
  const OTHER = { ...ROW, name: `seed` }

  /** A store over a device in memory, whose reads wait until the test settles them. */
  function onDevice(selected = signal<string | null>(GROUP_A)) {
    const device = memoryDevice()
    const pending: ((read: EngineProjectsRead) => void)[] = []
    const data = createEngineProjectsStore(
      { read: () => new Promise((settle) => pending.push(settle)) },
      selected,
      device.device,
    )
    return { ...device, data, pending, selected }
  }

  const COPIED = Date.parse(`2026-11-12T09:00:00.000Z`)
  const BAD_GATEWAY: EngineProjectsRead = { ok: false, status: 502, error: `Bad gateway` }

  it(`shows a fresh answer as no copy, with no failure`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_A), LIST, COPIED)
    data.open()
    await tick()
    pending[0]({ ok: true, ...LIST })
    await tick()
    expect(data.projects.value).toEqual([ROW])
    expect(data.readAt.value).toBeNull()
    expect(data.failure.value).toBeNull()
  })

  it(`shows the copy with the time it was taken when a proxy answers instead of the server`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_A), LIST, COPIED)
    data.open()
    await tick()
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.projects.value).toEqual([ROW])
    expect(data.readAt.value).toBe(`2026-11-12T09:00:00.000Z`)
    expect(data.failure.value).toBeNull()
  })

  it(`clears the projects shown and records a refusal when the server refuses`, async () => {
    const { data, pending, copies } = onDevice()
    data.open()
    pending[0]({ ok: true, ...LIST })
    await tick()
    void data.refresh()
    pending[1]({ ok: false, status: 403, code: `forbidden`, error: `Forbidden` })
    await tick()
    expect(data.projects.value).toBeNull()
    expect(data.failure.value).toBe(`refused`)
    expect(data.readAt.value).toBeNull()
    expect(copies.has(READ_KEYS.engineProjects(GROUP_A))).toBe(false)
  })

  it(`stops calling the projects a copy once the server answers again`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_A), LIST, COPIED)
    data.open()
    await tick()
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).not.toBeNull()
    void data.refresh()
    pending[1]({ ok: true, ...LIST })
    await tick()
    expect(data.readAt.value).toBeNull()
  })

  it(`shows the device's copy of the selected group before the server answers`, async () => {
    const { data, save } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_A), { ...LIST, pause: { reason: `copy` } })
    data.open()
    await tick()
    expect(data.projects.value).toEqual([ROW])
    expect(data.engine.value?.pause).toEqual({ reason: `copy` })
  })

  it(`replaces the copy with the server's answer, and keeps that answer for the next visit`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_A), LIST)
    data.open()
    await tick()
    pending[0]({ ok: true, ...LIST, projects: [OTHER] })
    await tick()
    expect(data.projects.value).toEqual([OTHER])
    expect(copies.get(READ_KEYS.engineProjects(GROUP_A))?.value).toEqual({
      ...LIST,
      projects: [OTHER],
    })
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = onDevice()
    data.open()
    void data.refresh()
    pending[1]({ ok: true, ...LIST })
    await tick()
    pending[0]({ ok: true, ...LIST, projects: [OTHER] })
    await tick()
    expect(data.projects.value).toEqual([ROW])
  })

  it(`shows each group's own copy, and none of another group's`, async () => {
    const { data, pending, save, selected } = onDevice()
    save(READ_KEYS.engineProjects(GROUP_B), { ...LIST, projects: [OTHER] })
    data.open()
    pending[0]({ ok: true, ...LIST })
    await tick()
    selected.value = GROUP_B
    await tick()
    expect(data.projects.value).toEqual([OTHER])
    selected.value = null
    await tick()
    expect(data.projects.value).toBeNull()
  })

  it(`shows no copy after a sign-out`, async () => {
    const { data, pending, signOut, copies } = onDevice()
    const close = data.open()
    pending[0]({ ok: true, ...LIST })
    await tick()
    expect(copies.has(READ_KEYS.engineProjects(GROUP_A))).toBe(true)
    close()
    data.reset()
    await signOut()
    data.open()
    await tick()
    expect(data.projects.value).toBeNull()
    expect(copies.size).toBe(0)
  })
})

describe(`engine projects store, a timed pause`, () => {
  const NOW = Date.parse(`2026-11-30T10:00:00.000Z`)
  const END = `2026-11-30T10:30:00.000Z`

  it(`shows the pause ended and reads once more when its end passes while the page is open`, async () => {
    using time = new FakeTime(NOW)
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, projects: [ROW], pause: `until night`, pauseUntil: END, ceiling: 0 })
    await time.tickAsync(0)
    expect(data.engine.value?.pauseUntil).toBe(END)
    await time.tickAsync(Date.parse(END) - NOW)
    expect(pending).toHaveLength(1)
    await time.tickAsync(PAUSE_END_SLACK_MS)
    expect(data.engine.value).toMatchObject({ pause: null, pauseUntil: null })
    expect(pending).toHaveLength(2)
  })

  it(`moves its wait to a new end, and clears it when the page closes`, async () => {
    using time = new FakeTime(NOW)
    const { data, pending } = store()
    const close = data.open()
    pending[0]({ ok: true, projects: [ROW], pause: `x`, pauseUntil: END, ceiling: 0 })
    await time.tickAsync(0)
    const later = new Date(NOW + 2 * 60 * 60_000).toISOString()
    data.engine.value = { ...data.engine.value!, pauseUntil: later }
    await time.tickAsync(60 * 60_000)
    expect(pending).toHaveLength(1)
    close()
    await time.tickAsync(2 * 60 * 60_000)
    expect(pending).toHaveLength(1)
  })

  it(`drops only the ended account pause when it passes, leaving future engine and account pauses`, async () => {
    using time = new FakeTime(NOW)
    const { data, pending } = store()
    data.open()
    const later = new Date(NOW + 2 * 60 * 60_000).toISOString()
    pending[0]({
      ok: true,
      projects: [ROW],
      pause: `engine`,
      pauseUntil: later,
      ceiling: 0,
      accounts: [
        {
          name: `alpha`,
          signedIn: true,
          group: null,
          projects: [],
          usage: null,
          hold: null,
          pause: { reason: `ending`, until: END },
        },
        {
          name: `beta`,
          signedIn: true,
          group: null,
          projects: [],
          usage: null,
          hold: null,
          pause: { reason: `staying`, until: later },
        },
      ],
    })
    await time.tickAsync(0)
    await time.tickAsync(Date.parse(END) - NOW + PAUSE_END_SLACK_MS)
    expect(data.engine.value).toMatchObject({ pause: `engine`, pauseUntil: later })
    expect(data.accounts.value.map((a) => [a.name, a.pause])).toEqual([
      [`alpha`, null],
      [`beta`, { reason: `staying`, until: later }],
    ])
    expect(pending).toHaveLength(2)
  })
})

describe(`engine projects store, a save shown while a read is on its way`, () => {
  const rows = (leadLimit: number) => [{ ...ROW, leadLimit }]
  const answer = (leadLimit: number): EngineProjectsRead => ({
    ok: true,
    projects: rows(leadLimit),
    pause: null,
    ceiling: 0,
  })

  /** Shows a save of `leadLimit`, as a writer does. */
  function save(data: ReturnType<typeof createEngineProjectsStore>, leadLimit: number): void {
    data.saved()
    data.projects.value = rows(leadLimit)
  }

  /** A page showing lead limit 0, with a second read on its way. */
  async function reading() {
    const built = store(signal<string | null>(GROUP_A))
    const close = built.data.open()
    built.pending[0](answer(0))
    await tick()
    void built.data.refresh()
    return { ...built, close }
  }

  it(`reads once more after two saves, and again after a save during that read`, async () => {
    const { data, pending } = await reading()
    save(data, 1)
    save(data, 2)
    pending[1](answer(0))
    await tick()
    expect(pending).toHaveLength(3)
    save(data, 3)
    pending[2](answer(2))
    await tick()
    expect(data.projects.value).toEqual(rows(3))
    expect(pending).toHaveLength(4)
    pending[3](answer(4))
    await tick()
    expect(data.projects.value).toEqual(rows(4))
    expect(pending).toHaveLength(4)
  })

  it(`shows nothing and reads nothing for a page closed, regrouped or signed out since`, async () => {
    type Reading = Awaited<ReturnType<typeof reading>>
    for (
      const [leave, shown, sent] of [
        [({ close }: Reading) => close(), rows(1), 2],
        [({ selected }: Reading) => void (selected.value = GROUP_B), null, 3],
        [({ data }: Reading) => data.reset(), null, 2],
      ] as const
    ) {
      const built = await reading()
      save(built.data, 1)
      leave(built)
      built.pending[1](answer(0))
      await tick()
      expect(built.data.projects.value).toEqual(shown)
      expect(built.pending).toHaveLength(sent)
      built.close()
    }
  })

  it(`handles an older read that fails as before: saved value kept, or rows refused`, async () => {
    const { data, pending } = await reading()
    save(data, 1)
    pending[1]({ ok: false, error: `Offline` })
    await tick()
    expect(data.projects.value).toEqual(rows(1))
    expect(data.error.value).toBe(`Offline`)
    expect(pending).toHaveLength(2)
    void data.refresh()
    save(data, 2)
    pending[2]({ ok: false, error: `Sign in again`, status: 401, code: `unauthorized` })
    await tick()
    expect(data.projects.value).toBeNull()
    expect(data.error.value).toBe(`Sign in again`)
    expect(pending).toHaveLength(3)
  })

  it(`keeps the fresher projects on screen when a failed read returns an older saved copy`, async () => {
    const stale = { projects: [{ ...ROW, name: `old` }], pause: null, ceiling: 0 }
    const fresh = { projects: [ROW], pause: null, ceiling: 2 }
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
    } as unknown as Parameters<typeof createEngineProjectsStore>[2]
    const data = createEngineProjectsStore(
      { read: () => Promise.resolve({ ok: true, ...fresh }) },
      signal(null),
      device,
    )
    data.open()
    await tick()
    expect(data.projects.value).toEqual([ROW])
    expect(data.refreshing.value).toBe(false)

    const second = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveSecond()
    await second
    expect(data.refreshing.value).toBe(false)
    expect(data.projects.value).toEqual([ROW])
    expect(data.readAt.value).toBeNull()
  })
})
