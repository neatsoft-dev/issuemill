import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type EngineOverview, needsYouCount } from "@domain/engine"
import { createEngineOverviewStore, type EngineOverviewRead } from "./engine-overview.ts"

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

describe(`engine overview store`, () => {
  it(`reads nothing while the page is closed, and reads when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open()
    expect(pending).toHaveLength(1)
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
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

  it(`keeps the last overview and records the reason when a read fails`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await Promise.resolve()
    expect(data.overview.value).toBe(OVERVIEW)
    expect(data.error.value).toBe(`Server error`)
  })

  it(`drops an answer that a later read overtook`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    const newer = { ...OVERVIEW, now: `2026-11-12T10:05:00.000Z` }
    pending[1]({ ok: true, overview: newer })
    await Promise.resolve()
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
    expect(data.overview.value).toBe(newer)
  })

  it(`drops an answer that arrives after a sign-out reset`, async () => {
    const { data, pending } = store()
    data.open()
    data.reset()
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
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
    await Promise.resolve()
    void data.refresh()
    expect(scopes).toEqual([`seed`, `seed`])
    const newer = { ...OVERVIEW, project: `seed`, now: `2026-11-12T10:05:00.000Z` }
    pending[1]({ ok: true, overview: newer })
    await Promise.resolve()
    expect(data.scope.value).toBe(`seed`)
    expect(data.overview.value).toBe(newer)
  })

  it(`forgets the last page and drops its late answer when another project opens`, async () => {
    const { data, pending, scopes } = store()
    const close = data.open()
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
    void data.refresh()
    close()
    data.open(`seed`)
    expect(data.overview.value).toBeNull()
    expect(scopes).toEqual([null, null, `seed`])
    pending[1]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
    expect(data.overview.value).toBeNull()
  })

  it(`keeps the open page when the same project opens again`, async () => {
    const { data, pending } = store()
    const close = data.open(`seed`)
    pending[0]({ ok: true, overview: OVERVIEW })
    await Promise.resolve()
    close()
    data.open(`seed`)
    expect(data.overview.value).toBe(OVERVIEW)
  })

  it(`marks a project without a page as not found`, async () => {
    const { data, pending } = store()
    data.open(`gone`)
    pending[0]({ ok: false, error: `Project not found`, notFound: true })
    await Promise.resolve()
    expect(data.notFound.value).toBe(true)
    expect(data.overview.value).toBeNull()
  })
})

describe(`needsYouCount`, () => {
  it(`counts the unanswered rows of Needs you, and none before a read`, () => {
    const waiting = (rows: number) =>
      ({
        ...OVERVIEW,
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
