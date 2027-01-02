import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { spy } from "@std/testing/mock"
import { FakeTime } from "@std/testing/time"
import { type EngineRunList, NO_FILTERS, type RunListRow } from "@domain/engine"
import { DATA_AGE_ALLOWANCE_MS } from "./data-age.ts"
import {
  createEngineRunsStore,
  type EngineRunsRead,
  type RunsAsk,
  type RunsQuery,
  runsReadPath,
} from "./engine-runs.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

const row = (n: number) =>
  ({ id: `01a1cd00-0000-7000-8000-${String(n).padStart(12, `0`)}`, status: `done` }) as RunListRow
const RUN = row(10)
const FORMAT = { locale: `en-GB`, timeZone: `Asia/Ho_Chi_Minh` }
const QUERY: RunsQuery = { filters: NO_FILTERS, format: FORMAT, language: `en` }

/** A list of `runs`, with `next` when more are left. */
const list = (runs: RunListRow[], next: string | null = null): EngineRunList => ({
  runs,
  next,
  total: runs.length,
  counts: { status: {}, project: {}, kind: {} },
  choices: { status: [], project: [], kind: [] },
})

/** An answer of `runs`, with `next` when more are left. */
const page = (runs: RunListRow[], next: string | null = null): EngineRunsRead => ({
  ok: true,
  list: list(runs, next),
})

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: ((read: EngineRunsRead) => void)[] = []
  const asks: RunsAsk[] = []
  const data = createEngineRunsStore({
    read: (ask) => {
      asks.push(ask)
      return new Promise((settle) => pending.push(settle))
    },
  })
  return { data, pending, asks }
}

const tick = () => new Promise((settle) => setTimeout(settle, 0))

describe(`engine runs store`, () => {
  it(`reads nothing while the Runs page is closed, and reads the first page when it opens`, async () => {
    const { data, pending, asks } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    void data.setQuery(QUERY)
    expect(pending).toHaveLength(0)
    data.open()
    expect(asks[0]).toEqual({ query: QUERY, limit: 50, cursor: null })
    pending[0](page([RUN]))
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.meta.value?.total).toBe(1)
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

  it(`keeps the runs shown and records an unreachable server when a read fails, then clears it`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0](page([RUN]))
    await tick()
    void data.refresh()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.failure.value).toBe(`unreachable`)
    void data.refresh()
    pending[2](page([]))
    await tick()
    expect(data.failure.value).toBeNull()
  })

  it(`keeps the runs shown and records an unreachable server when the read throws with no copy`, async () => {
    let reads = 0
    const data = createEngineRunsStore({
      read: () => reads++ === 0 ? Promise.resolve(page([RUN])) : Promise.reject(new TypeError(`x`)),
    })
    data.open()
    await tick()
    await data.refresh()
    expect(data.runs.value).toEqual([RUN])
    expect(data.failure.value).toBe(`unreachable`)
    expect(data.readAt.value).toBeNull()
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = store()
    data.open()
    void data.refresh()
    pending[1](page([RUN]))
    await tick()
    pending[0](page([]))
    await tick()
    expect(data.runs.value).toEqual([RUN])
  })

  it(`drops an answer that arrives after the page closed or the person signed out`, async () => {
    const { data, pending } = store()
    const close = data.open()
    close()
    pending[0](page([RUN]))
    await tick()
    expect(data.runs.value).toBeNull()
    data.open()
    data.reset()
    pending[1](page([RUN]))
    await tick()
    expect(data.runs.value).toBeNull()
  })

  it(`appends the next page after the last one, with the answer's cursor`, async () => {
    const { data, pending, asks } = store()
    data.open()
    pending[0](page([row(1), row(2)], `c1`))
    await tick()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    expect(asks[1]).toMatchObject({ limit: 50, cursor: `c1` })
    pending[1](page([row(3)]))
    await tick()
    expect(data.runs.value).toEqual([row(1), row(2), row(3)])
    expect(data.meta.value?.next).toBeNull()
    expect(data.more.value).toBe(`idle`)
    void data.loadMore()
    expect(asks).toHaveLength(2)
  })

  it(`appends only the runs of the next page that are not shown already`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0](page([row(1), row(2)], `c1`))
    await tick()
    void data.loadMore()
    pending[1](page([row(2), row(3)]))
    await tick()
    expect(data.runs.value).toEqual([row(1), row(2), row(3)])
  })

  it(`keeps the filters of the runs shown until the next query's answer arrives`, async () => {
    const { data, pending } = store()
    const blocked = { ...QUERY, filters: { ...NO_FILTERS, status: [`blocked`] } }
    void data.setQuery(blocked)
    data.open()
    pending[0](page([]))
    await tick()
    expect(data.answered.value).toEqual(blocked.filters)
    void data.setQuery(QUERY)
    expect(data.answered.value).toEqual(blocked.filters)
    pending[1](page([RUN]))
    await tick()
    expect(data.answered.value).toEqual(NO_FILTERS)
    data.reset()
    expect(data.answered.value).toEqual(NO_FILTERS)
  })

  it(`keeps the runs shown and marks "Show more" failed when the next page fails`, async () => {
    const { data, pending } = store()
    data.open()
    pending[0](page([row(1)], `c1`))
    await tick()
    void data.loadMore()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(data.runs.value).toEqual([row(1)])
    expect(data.more.value).toBe(`failed`)
    expect(data.failure.value).toBeNull()
  })

  it(`refreshes as many runs as are shown, from the start, and replaces them`, async () => {
    const { data, pending, asks } = store()
    data.open()
    const first = Array.from({ length: 50 }, (_, i) => row(i))
    pending[0](page(first, `c1`))
    await tick()
    void data.loadMore()
    pending[1](page([row(50), row(51)], `c2`))
    await tick()
    void data.refresh()
    expect(asks[2]).toMatchObject({ limit: 52, cursor: null })
    pending[2](page([row(99)], `c3`))
    await tick()
    expect(data.runs.value).toEqual([row(99)])
  })

  it(`never asks for more than the most a page holds on a refresh`, async () => {
    const { data, pending, asks } = store()
    data.open()
    pending[0](page(Array.from({ length: 600 }, (_, i) => row(i))))
    await tick()
    void data.refresh()
    expect(asks[1].limit).toBe(500)
  })

  /** An open store showing one run with `c1` as its next page. */
  async function shown() {
    const state = store()
    void state.data.setQuery(QUERY)
    const close = state.data.open()
    state.pending[0](page([row(1)], `c1`))
    await tick()
    return { ...state, close }
  }
  const FAILED: RunsQuery = { ...QUERY, filters: { ...NO_FILTERS, status: [`failed`] } }

  it(`reads the next page after a refresh that ran during a press on "Show more"`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    expect(asks).toHaveLength(2)
    pending[1](page([row(5)], `c5`))
    await tick()
    expect(asks[2]).toEqual({ query: QUERY, limit: 50, cursor: `c5` })
    pending[2](page([row(6)]))
    await tick()
    expect(data.runs.value).toEqual([row(5), row(6)])
    expect(data.more.value).toBe(`idle`)
  })

  it(`drops a page of "Show more" that a refresh overtook, and reads the next page again`, async () => {
    const { data, pending, asks } = await shown()
    void data.loadMore()
    void data.refresh()
    expect(data.more.value).toBe(`loading`)
    pending[2](page([row(5)], `c5`))
    await tick()
    pending[1](page([row(2)]))
    await tick()
    expect(data.runs.value).toEqual([row(5)])
    expect(asks[3]).toEqual({ query: QUERY, limit: 50, cursor: `c5` })
    pending[3](page([row(6)]))
    await tick()
    expect(data.runs.value).toEqual([row(5), row(6)])
    expect(data.more.value).toBe(`idle`)
  })

  it(`adds no page of new filters to the runs of the old ones when the read for the new ones fails`, async () => {
    const { data, pending, asks } = await shown()
    void data.setQuery(FAILED)
    void data.loadMore()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(asks).toHaveLength(2)
    expect(data.runs.value).toEqual([row(1)])
    expect(data.more.value).toBe(`idle`)
    expect(data.failure.value).toBe(`unreachable`)
  })

  it(`reads one next page for two presses during one refresh`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    void data.loadMore()
    pending[1](page([row(5)], `c5`))
    await tick()
    expect(asks).toHaveLength(3)
  })

  it(`reads one next page after the newest of two refreshes that follow a press`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    void data.refresh()
    pending[1](page([row(4)], `c4`))
    await tick()
    expect(asks).toHaveLength(3)
    pending[2](page([row(5)], `c5`))
    await tick()
    expect(asks).toHaveLength(4)
    expect(asks[3].cursor).toBe(`c5`)
  })

  it(`forgets a press when the refresh it waited for finds no next page`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    pending[1](page([row(1)]))
    await tick()
    expect(data.more.value).toBe(`idle`)
    expect(asks).toHaveLength(2)
  })

  it(`reads the next page with the old cursor when the refresh during a press fails`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(asks[2]).toEqual({ query: QUERY, limit: 50, cursor: `c1` })
    pending[2](page([row(2)]))
    await tick()
    expect(data.runs.value).toEqual([row(1), row(2)])
  })

  it(`reads nothing more when the server refuses the refresh during a press`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    pending[1]({ ok: false, status: 403, error: `Forbidden` })
    await tick()
    expect(data.more.value).toBe(`idle`)
    expect(data.runs.value).toBeNull()
    expect(asks).toHaveLength(2)
  })

  it(`drops a press when the filters change, and reads only the new first page`, async () => {
    const { data, pending, asks } = await shown()
    void data.refresh()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    void data.setQuery(FAILED)
    expect(data.more.value).toBe(`idle`)
    pending[2](page([row(7)], `c7`))
    await tick()
    expect(asks).toHaveLength(3)
    expect(data.runs.value).toEqual([row(7)])
  })

  it(`reads the new list's next page for a press during the read a filter change started`, async () => {
    const { data, pending, asks } = await shown()
    void data.setQuery(FAILED)
    void data.loadMore()
    pending[1](page([row(7)], `c7`))
    await tick()
    expect(asks[2]).toEqual({ query: FAILED, limit: 50, cursor: `c7` })
  })

  for (const leave of [`closed`, `signed out`]) {
    it(`reads nothing for a press when the page is ${leave} before the refresh ends`, async () => {
      const { data, pending, asks, close } = await shown()
      void data.refresh()
      void data.loadMore()
      expect(data.more.value).toBe(`loading`)
      if (leave === `closed`) close()
      else data.reset()
      pending[1](page([row(5)], `c5`))
      await tick()
      expect(asks).toHaveLength(2)
      data.open()
      expect(data.more.value).toBe(`idle`)
    })
  }

  it(`does not carry a press into a new opening of the page`, async () => {
    const { data, pending, asks, close } = await shown()
    void data.refresh()
    void data.loadMore()
    expect(data.more.value).toBe(`loading`)
    close()
    data.open()
    expect(data.more.value).toBe(`idle`)
    pending[2](page([row(5)], `c5`))
    await tick()
    expect(asks).toHaveLength(3)
  })

  it(`clears a failed "Show more" when the list is refreshed`, async () => {
    const { data, pending } = await shown()
    void data.loadMore()
    pending[1]({ ok: false, error: `Server error` })
    await tick()
    expect(data.more.value).toBe(`failed`)
    void data.refresh()
    expect(data.more.value).toBe(`idle`)
  })

  it(`drops the last visit's runs for a changed query while closed, and reads nothing`, async () => {
    const { data, asks, close } = await shown()
    close()
    void data.setQuery({ ...QUERY })
    expect(data.runs.value).toEqual([row(1)])
    void data.setQuery(FAILED)
    expect(data.runs.value).toBeNull()
    expect(data.meta.value).toBeNull()
    expect(asks).toHaveLength(1)
  })

  it(`reads the first page again when the filters change, and nothing when they do not`, async () => {
    const { data, pending, asks } = store()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([row(1)], `c1`))
    await tick()
    void data.setQuery({ ...QUERY })
    expect(asks).toHaveLength(1)
    const failed = { ...QUERY, filters: { ...NO_FILTERS, status: [`failed`] } }
    void data.setQuery(failed)
    expect(asks[1]).toEqual({ query: failed, limit: 50, cursor: null })
    void data.loadMore()
    expect(asks).toHaveLength(2)
  })
})

describe(`runsReadPath`, () => {
  const NOW = Date.parse(`2026-11-12T10:00:00.000Z`)
  const ask = (filters = NO_FILTERS, cursor: string | null = null): RunsAsk => ({
    query: { filters, format: { ...FORMAT, hourCycle: `h23` }, language: `en` },
    limit: 50,
    cursor,
  })
  const params = (path: string) => Object.fromEntries(new URL(path, `http://x`).searchParams)

  it(`sends only the reader's format, the language and the size for no filters`, () => {
    expect(params(runsReadPath(ask(), NOW))).toEqual({
      tz: `Asia/Ho_Chi_Minh`,
      locale: `en-GB`,
      hour: `h23`,
      lang: `en`,
      limit: `50`,
    })
    // A reader with no clock of their own sends none, and the server takes the region's.
    const noClock = { ...ask(), query: { filters: NO_FILTERS, format: FORMAT, language: `en` } }
    expect(params(runsReadPath(noClock, NOW))).toEqual({
      tz: `Asia/Ho_Chi_Minh`,
      locale: `en-GB`,
      lang: `en`,
      limit: `50`,
    })
  })

  it(`sends the language the page shows, so the search matches its words`, () => {
    const arabic = { ...ask(), query: { ...ask().query, language: `ar` } }
    expect(params(runsReadPath(arabic, NOW)).lang).toBe(`ar`)
  })

  it(`sends every filter, the period as its start, and the cursor`, () => {
    const filters = {
      q: `#104`,
      status: [`failed`, `timeout`],
      project: `seed`,
      kind: `plan`,
      period: `7d` as const,
    }
    expect(params(runsReadPath(ask(filters, `c1`), NOW))).toMatchObject({
      q: `#104`,
      status: `failed,timeout`,
      project: `seed`,
      kind: `plan`,
      since: new Date(NOW - 7 * 24 * 60 * 60 * 1000).toISOString(),
      cursor: `c1`,
    })
  })

  it(`starts "Today" at this device's midnight, and cuts a search to 200 characters`, () => {
    const today = { ...NO_FILTERS, q: `x`.repeat(300), period: `today` as const }
    const sent = params(runsReadPath(ask(today), NOW))
    expect(sent.since).toBe(new Date(new Date(NOW).setHours(0, 0, 0, 0)).toISOString())
    expect(sent.q).toHaveLength(200)
  })
})

describe(`engine runs store on the device`, () => {
  const BLOCKED: RunsQuery = { ...QUERY, filters: { ...NO_FILTERS, status: [`blocked`] } }
  const keyOf = (query: RunsQuery) => READ_KEYS.engineRuns(JSON.stringify(query))

  /** A store over a device in memory, whose reads wait until the test settles them. */
  function onDevice() {
    const device = memoryDevice()
    const pending: ((read: EngineRunsRead) => void)[] = []
    const asks: RunsAsk[] = []
    const data = createEngineRunsStore(
      {
        read: (ask) => {
          asks.push(ask)
          return new Promise((settle) => pending.push(settle))
        },
      },
      device.device,
    )
    return { ...device, data, pending, asks }
  }

  const COPIED = Date.parse(`2026-11-12T09:00:00.000Z`)
  const BAD_GATEWAY: EngineRunsRead = { ok: false, status: 502, error: `Bad gateway` }

  const search: RunsQuery = { ...QUERY, filters: { ...NO_FILTERS, q: `run` } }

  it(`clears rows and cursors on a group switch and drops late pages`, async () => {
    const { data, pending, asks, copies } = onDevice()
    await data.setQuery(QUERY)
    data.open()
    await tick()
    pending[0](page([RUN], `next`))
    await tick()
    const more = data.loadMore()
    const selected = { ...QUERY, group: RUN.id }
    const first = data.setQuery(selected)
    expect(data.runs.value).toBeNull()
    expect(data.meta.value).toBeNull()
    expect(data.more.value).toBe(`idle`)
    await tick()
    expect(data.runs.value).toBeNull()
    expect(asks[2].cursor).toBeNull()
    expect(runsReadPath(asks[2], 0)).toContain(`group=${RUN.id}`)
    pending[2](page([row(2)]))
    await first
    pending[1](page([row(3)]))
    await more
    expect(data.runs.value).toEqual([row(2)])
    expect(copies.size).toBe(2)
    const all = data.setQuery({ ...QUERY, group: null })
    expect(data.runs.value).toBeNull()
    await tick()
    expect(data.runs.value).toEqual([RUN])
    pending[3](BAD_GATEWAY)
    await all
  })

  it(`keeps typed searches off the device on open, Show more and refresh`, async () => {
    const { data, pending, copies } = onDevice()
    await data.setQuery(search)
    data.open()
    pending[0](page([RUN], `next`))
    await tick()
    expect(copies.size).toBe(0)
    const more = data.loadMore()
    pending[1](page([row(2)]))
    await more
    expect(data.runs.value).toEqual([RUN, row(2)])
    expect(copies.size).toBe(0)
    const refresh = data.refresh()
    pending[2](page([row(3)]))
    await refresh
    expect(data.runs.value).toEqual([row(3)])
    expect(copies.size).toBe(0)
  })

  it(`keeps search rows on a failed refresh but clears them when leaving search offline`, async () => {
    const { data, pending } = onDevice()
    await data.setQuery(search)
    data.open()
    pending[0](page([RUN]))
    await tick()
    const refresh = data.refresh()
    pending[1](BAD_GATEWAY)
    await refresh
    expect(data.runs.value).toEqual([RUN])
    expect(data.failure.value).toBe(`unreachable`)
    const changed = data.setQuery(BLOCKED)
    pending[2](BAD_GATEWAY)
    await changed
    expect(data.failure.value).toBe(`unreachable`)
    expect(data.runs.value).toBeNull()
  })

  it(`ignores a saved search and clears another query's rows when offline`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(search), list([row(2)]))
    data.open()
    pending[0](page([RUN]))
    await tick()
    const reading = data.setQuery(search)
    await tick()
    expect(data.readAt.value).toBeNull()
    pending[1](BAD_GATEWAY)
    await reading
    expect(data.failure.value).toBe(`unreachable`)
    expect(data.runs.value).toBeNull()
    expect(data.meta.value).toBeNull()
  })

  const rows = (start: number, length: number) => Array.from({ length }, (_, i) => row(start + i))

  /** Page through 600 runs, recording every write to the device. */
  async function deepList() {
    const state = onDevice()
    const { data, pending, copies } = state
    const writes = spy(copies, `set`)
    await data.setQuery(QUERY)
    const close = data.open()
    for (let i = 0; i < 12; i++) {
      if (i) void data.loadMore()
      pending[i](page(rows(i * 50, 50), `old-${i}`))
      await tick()
    }
    return { ...state, writes, close }
  }

  it(`refreshes all 600 runs together and continues after the last distinct row`, async () => {
    const { data, pending, asks } = await deepList()
    const refreshing = data.refresh()
    pending[12](page(rows(1, 500), `a`))
    await tick()
    expect(data.runs.value).toHaveLength(600)
    expect(asks[13]).toEqual({ query: QUERY, limit: 100, cursor: `a` })
    pending[13](page(rows(500, 100), `b`))
    await tick()
    expect(asks[14]).toEqual({ query: QUERY, limit: 1, cursor: `b` })
    pending[14](page([row(600)], `c`))
    await refreshing
    expect(data.runs.value).toEqual(rows(1, 600))
    void data.loadMore()
    expect(asks[15]).toEqual({ query: QUERY, limit: 50, cursor: `c` })
  })

  it(`stops saving beyond 500 and writes only the refreshed prefix with its cursor once`, async () => {
    const { data, pending, copies, writes } = await deepList()
    expect(writes.calls).toHaveLength(10)
    const refreshing = data.refresh()
    pending[12](page(rows(1, 500), `a`))
    await tick()
    pending[13](page([row(501)]))
    await refreshing
    expect(data.runs.value).toHaveLength(501)
    expect(data.meta.value?.next).toBeNull()
    expect(writes.calls).toHaveLength(11)
    expect(copies.get(keyOf(QUERY))?.value).toEqual(list(rows(1, 500), `a`))
  })

  for (const outcome of [`offline`, `refused`, `stalled`, `closed`, `reset`, `superseded`]) {
    it(`discards a partial refresh when ${outcome}`, async () => {
      const { data, pending, close, copies, asks } = await deepList()
      const refreshing = data.refresh()
      pending[12](page(rows(1, 500), `a`))
      await tick()
      expect(asks[13]?.cursor).toBe(`a`)
      if (outcome === `closed`) close()
      if (outcome === `reset`) data.reset()
      if (outcome === `superseded`) void data.setQuery(BLOCKED)
      if (outcome === `offline`) pending[13](BAD_GATEWAY)
      else if (outcome === `refused`) pending[13]({ ok: false, status: 403, error: `Forbidden` })
      else pending[13](page([row(501)], outcome === `stalled` ? `a` : null))
      await refreshing
      if (outcome === `refused`) {
        expect(copies.has(keyOf(QUERY))).toBe(false)
        expect(data.failure.value).toBe(`refused`)
      } else if (outcome === `offline` || outcome === `stalled`) {
        expect(data.failure.value).toBe(`unreachable`)
      } else {
        expect(data.failure.value).toBeNull()
        expect((copies.get(keyOf(QUERY))?.value as EngineRunList).next).toBe(`old-9`)
      }
      expect(data.runs.value).toEqual(
        outcome === `reset` || outcome === `refused` ? null : rows(0, 600),
      )
    })
  }

  it(`shows a fresh answer as no copy, with no failure`, async () => {
    const { data, pending } = onDevice()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([RUN]))
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.failure.value).toBeNull()
    expect(data.readAt.value).toBeNull()
  })

  it(`shows the copy with the time it was taken when a proxy answers instead of the server`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(QUERY), list([RUN]), COPIED)
    void data.setQuery(QUERY)
    data.open()
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.readAt.value).toBe(`2026-11-12T09:00:00.000Z`)
    expect(data.failure.value).toBeNull()
  })

  it(`clears the runs shown and records a refusal when the server refuses`, async () => {
    const { data, pending, copies } = onDevice()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([RUN]))
    await tick()
    void data.refresh()
    pending[1]({ ok: false, status: 403, code: `forbidden`, error: `Forbidden` })
    await tick()
    expect(data.runs.value).toBeNull()
    expect(data.failure.value).toBe(`refused`)
    expect(data.readAt.value).toBeNull()
    expect(copies.has(keyOf(QUERY))).toBe(false)
  })

  it(`keeps the runs shown on fallback and sets readAt after the allowance period`, async () => {
    const { data, pending } = onDevice()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([RUN]))
    await tick()
    const time = new FakeTime()
    try {
      const startedAt = Date.now()
      const fallback = data.refresh()
      pending[1](BAD_GATEWAY)
      await time.runMicrotasks()
      await fallback
      expect(data.runs.value).toEqual([RUN])
      expect(data.readAt.value).toBeNull()
      await time.tickAsync(DATA_AGE_ALLOWANCE_MS)
      expect(data.readAt.value).toBe(new Date(startedAt).toISOString())
      expect(data.failure.value).toBeNull()
    } finally {
      time.restore()
    }
  })

  it(`stops calling the runs a copy once the server answers again`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(QUERY), list([RUN]), COPIED)
    void data.setQuery(QUERY)
    data.open()
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).not.toBeNull()
    void data.refresh()
    pending[1](page([RUN]))
    await tick()
    expect(data.readAt.value).toBeNull()
    expect(data.failure.value).toBeNull()
  })

  it(`appends "Show more"'s page, keeps the longer list as the copy and stops calling it one`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(keyOf(QUERY), list([row(1)], `c1`), COPIED)
    void data.setQuery(QUERY)
    data.open()
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).not.toBeNull()
    void data.loadMore()
    pending[1](page([row(2)]))
    await tick()
    expect(data.runs.value).toEqual([row(1), row(2)])
    expect(data.readAt.value).toBeNull()
    const kept = copies.get(keyOf(QUERY))?.value as EngineRunList
    expect(kept.runs).toEqual([row(1), row(2)])
    expect(kept.next).toBeNull()
  })

  it(`reads the next page for a press during a refresh the device's copy answers`, async () => {
    const { data, pending, asks } = onDevice()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([row(1)], `c1`))
    await tick()
    void data.refresh()
    void data.loadMore()
    pending[1](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).toBeNull()
    expect(asks[2]).toEqual({ query: QUERY, limit: 50, cursor: `c1` })
  })

  it(`shows the device's copy of the query before the server answers`, async () => {
    const { data, save } = onDevice()
    save(keyOf(QUERY), list([RUN]))
    void data.setQuery(QUERY)
    data.open()
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.answered.value).toEqual(NO_FILTERS)
  })

  it(`replaces the copy with the server's answer, and keeps that answer for the next visit`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(keyOf(QUERY), list([row(1)]))
    void data.setQuery(QUERY)
    data.open()
    await tick()
    pending[0](page([RUN]))
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect((copies.get(keyOf(QUERY))?.value as EngineRunList).runs).toEqual([RUN])
  })

  it(`drops an answer older than a later read, and a copy that arrives after an answer`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(QUERY), list([row(1)]))
    void data.setQuery(QUERY)
    data.open()
    void data.refresh()
    pending[1](page([RUN]))
    await tick()
    pending[0](page([row(2)]))
    await tick()
    expect(data.runs.value).toEqual([RUN])
  })

  it(`shows each query's own copy`, async () => {
    const { data, pending, save } = onDevice()
    save(keyOf(QUERY), list([row(1)]))
    save(keyOf(BLOCKED), list([row(2)]))
    void data.setQuery(QUERY)
    data.open()
    await tick()
    pending[0](page([row(1)]))
    await tick()
    void data.setQuery(BLOCKED)
    await tick()
    expect(data.runs.value).toEqual([row(2)])
    expect(data.answered.value).toEqual(BLOCKED.filters)
  })

  it(`shows no copy after a sign-out`, async () => {
    const { data, pending, signOut, copies } = onDevice()
    void data.setQuery(QUERY)
    data.open()
    pending[0](page([RUN]))
    await tick()
    expect(copies.has(keyOf(QUERY))).toBe(true)
    data.reset()
    await signOut()
    void data.refresh()
    await tick()
    expect(data.runs.value).toBeNull()
    expect(copies.size).toBe(0)
  })

  it(`keeps the fresher runs on screen when a failed read returns an older saved copy`, async () => {
    const stale = list([row(1)])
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
    } as unknown as Parameters<typeof createEngineRunsStore>[1]
    const data = createEngineRunsStore({ read: () => Promise.resolve(page([RUN])) }, device)
    void data.setQuery(QUERY)
    data.open()
    await tick()
    expect(data.runs.value).toEqual([RUN])
    expect(data.refreshing.value).toBe(false)

    const second = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveSecond()
    await second
    expect(data.refreshing.value).toBe(false)
    expect(data.runs.value).toEqual([RUN])
    expect(data.readAt.value).toBeNull()
  })
})
