import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { createLocalReads, type ReadCache } from "@spy4x/realtime/read-cache"
import { type EngineOverview, needsYouCount } from "@domain/engine"
import { createEngineOverviewStore, type EngineOverviewRead } from "./engine-overview.ts"
import { PAUSE_END_SLACK_MS } from "./pause-end.ts"

const OVERVIEW = { now: `2026-11-12T10:00:00.000Z`, empty: true } as EngineOverview

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: ((read: EngineOverviewRead) => void)[] = []
  const scopes: (string | null)[] = []
  const data = createEngineOverviewStore({
    read: (project) => {
      scopes.push(project)
      return new Promise((resolve) => pending.push(resolve))
    },
  })
  return { data, pending, scopes }
}

/** A store over a device that already keeps `saved` for all projects. */
function storeWithCopy(saved: EngineOverview) {
  const copies = new Map<string, { value: unknown; savedAt: number }>([
    [`engine-overview:`, { value: saved, savedAt: 1 }],
  ])
  const cache = {
    get: (key: string) => Promise.resolve(copies.get(key)),
    set: (key: string, value: unknown) => {
      copies.set(key, { value, savedAt: 2 })
      return Promise.resolve(2)
    },
    delete: (key: string) => Promise.resolve(void copies.delete(key)),
    clear: () => Promise.resolve(copies.clear()),
  } as unknown as ReadCache
  const pending: ((read: EngineOverviewRead) => void)[] = []
  const data = createEngineOverviewStore(
    { read: () => new Promise((resolve) => pending.push(resolve)) },
    createLocalReads(() => cache),
  )
  return { data, pending, copies }
}

/** Lets the device's copy and a settled read reach the store. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`engine overview store`, () => {
  it(`shows the device's copy before the server answers, then the answer`, async () => {
    const saved = { ...OVERVIEW, now: `2026-11-11T10:00:00.000Z` }
    const { data, pending, copies } = storeWithCopy(saved)
    data.open()
    await settle()
    expect(data.overview.value).toEqual(saved)
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.overview.value).toEqual(OVERVIEW)
    expect(copies.get(`engine-overview:`)?.value).toEqual(OVERVIEW)
  })

  it(`takes the copy back when the server refuses this person the page`, async () => {
    const { data, pending, copies } = storeWithCopy(OVERVIEW)
    data.open()
    await settle()
    pending[0]({ ok: false, error: `Sign in again`, status: 401, code: `unauthorized` })
    await settle()
    expect(data.overview.value).toBeNull()
    expect(data.error.value).toBe(`Sign in again`)
    expect(copies.has(`engine-overview:`)).toBe(false)
  })

  it(`takes the overview off the screen when a later read is refused`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    void data.refresh()
    pending[1]({ ok: false, error: `Not found`, status: 404, code: `not_found` })
    await settle()
    expect(data.overview.value).toBeNull()
    expect(data.error.value).toBe(`Not found`)
    expect(data.failure.value).toBe(`refused`)
  })

  it(`shows a fresh answer as no copy, with no failure`, async () => {
    const { data, pending } = storeWithCopy(OVERVIEW)
    data.open()
    await settle()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.readAt.value).toBeNull()
    expect(data.failure.value).toBeNull()
  })

  it(`shows the copy with the time it was taken when a proxy answers instead of the server`, async () => {
    const { data, pending } = storeWithCopy(OVERVIEW)
    data.open()
    await settle()
    pending[0]({ ok: false, status: 502, error: `Bad gateway` })
    await settle()
    expect(data.overview.value).toEqual(OVERVIEW)
    expect(data.readAt.value).toBe(new Date(1).toISOString())
    expect(data.failure.value).toBeNull()
  })

  it(`clears the overview shown and records a refusal when the server refuses after an answer`, async () => {
    const { data, pending, copies } = storeWithCopy(OVERVIEW)
    data.open()
    await settle()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    void data.refresh()
    await settle()
    pending[1]({ ok: false, error: `Forbidden`, status: 403, code: `forbidden` })
    await settle()
    expect(data.overview.value).toBeNull()
    expect(data.failure.value).toBe(`refused`)
    expect(data.readAt.value).toBeNull()
    expect(copies.has(`engine-overview:`)).toBe(false)
  })

  it(`takes a painted copy off the screen when overlapping reads are refused`, async () => {
    const { data, pending } = storeWithCopy(OVERVIEW)
    data.open()
    await settle()
    void data.refresh()
    await settle()
    pending[0]({ ok: false, error: `Forbidden`, status: 403, code: `forbidden` })
    pending[1]({ ok: false, error: `Forbidden`, status: 403, code: `forbidden` })
    await settle()
    expect(data.overview.value).toBeNull()
  })

  it(`reads nothing while the page is closed, and reads when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open()
    expect(pending).toHaveLength(1)
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.overview.value).toBe(OVERVIEW)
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

  it(`keeps the last overview and records an unreachable server when a read fails`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await settle()
    expect(data.overview.value).toBe(OVERVIEW)
    expect(data.error.value).toBe(`Server error`)
    expect(data.failure.value).toBe(`unreachable`)
  })

  it(`drops an answer that a later read overtook`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    const newer = { ...OVERVIEW, now: `2026-11-12T10:05:00.000Z` }
    pending[1]({ ok: true, overview: newer })
    await settle()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.overview.value).toBe(newer)
  })

  it(`drops an answer that arrives after a sign-out reset`, async () => {
    const { data, pending } = store()
    data.open()
    data.reset()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.overview.value).toBeNull()
  })

  it(`records a read that threw as an error`, async () => {
    const data = createEngineOverviewStore({ read: () => Promise.reject(new Error(`offline`)) })
    data.open()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(data.error.value).toBe(`offline`)
  })

  it(`reads the open project's page again when the engine hint refreshes it`, async () => {
    const { data, pending, scopes } = store()
    data.open(`seed`)
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    void data.refresh()
    expect(scopes).toEqual([`seed`, `seed`])
    const newer = { ...OVERVIEW, project: `seed`, now: `2026-11-12T10:05:00.000Z` }
    pending[1]({ ok: true, overview: newer })
    await settle()
    expect(data.scope.value).toBe(`seed`)
    expect(data.overview.value).toBe(newer)
  })

  it(`forgets the last page and drops its late answer when another project opens`, async () => {
    const { data, pending, scopes } = store()
    const close = data.open()
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    void data.refresh()
    close()
    data.open(`seed`)
    expect(data.overview.value).toBeNull()
    expect(scopes).toEqual([null, null, `seed`])
    pending[1]({ ok: true, overview: OVERVIEW })
    await settle()
    expect(data.overview.value).toBeNull()
  })

  it(`keeps the open page when the same project opens again`, async () => {
    const { data, pending } = store()
    const close = data.open(`seed`)
    pending[0]({ ok: true, overview: OVERVIEW })
    await settle()
    close()
    data.open(`seed`)
    expect(data.overview.value).toBe(OVERVIEW)
  })

  it(`marks a project without a page as not found`, async () => {
    const { data, pending } = store()
    data.open(`gone`)
    pending[0]({ ok: false, error: `Project not found`, notFound: true })
    await settle()
    expect(data.notFound.value).toBe(true)
    expect(data.overview.value).toBeNull()
  })
})

describe(`needsYouCount`, () => {
  it(`counts the unanswered rows of Needs you, and none before a read`, () => {
    const waiting = (rows: number) =>
      ({
        ...OVERVIEW,
        banner: { held: [] } as unknown as EngineOverview[`banner`],
        waiting: {
          rows: [
            ...Array.from({ length: rows }, () => ({ answer: null })),
            { answer: { id: `a`, kind: `done`, option: null, note: null, at: `` } },
          ],
        },
      }) as EngineOverview
    expect(needsYouCount(waiting(3))).toBe(3)
    expect(needsYouCount(waiting(0))).toBe(0)
    expect(needsYouCount(null)).toBe(0)
  })
})

describe(`engine overview store, a timed pause`, () => {
  const NOW = Date.parse(`2026-11-30T10:00:00.000Z`)
  const END = `2026-11-30T11:00:00.000Z`
  const paused = (pausedUntil: string | null) =>
    ({
      ...OVERVIEW,
      banner: { now: OVERVIEW.now, paused: `until night`, pausedUntil },
    }) as EngineOverview

  it(`shows the pause ended and reads once more when its end passes while the page is open`, async () => {
    using time = new FakeTime(NOW)
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, overview: paused(END) })
    await time.tickAsync(0)
    await time.tickAsync(Date.parse(END) - NOW)
    expect(pending).toHaveLength(1)
    await time.tickAsync(PAUSE_END_SLACK_MS)
    expect(data.overview.value?.banner).toMatchObject({ paused: null, pausedUntil: null })
    expect(pending).toHaveLength(2)
    // A read that still shows the same end, from a clock behind this one, starts no loop.
    pending[1]({ ok: true, overview: paused(END) })
    await time.tickAsync(60 * 60_000)
    expect(pending).toHaveLength(2)
  })

  it(`reads nothing at the end of a pause without one, or after the page closed`, async () => {
    using time = new FakeTime(NOW)
    const { data, pending } = store()
    const close = data.open()
    pending[0]({ ok: true, overview: paused(null) })
    await time.tickAsync(0)
    await time.tickAsync(24 * 60 * 60_000)
    expect(pending).toHaveLength(1)
    close()
    data.open()()
    pending[1]({ ok: true, overview: paused(END) })
    await time.tickAsync(24 * 60 * 60_000)
    expect(pending).toHaveLength(2)
  })
})
