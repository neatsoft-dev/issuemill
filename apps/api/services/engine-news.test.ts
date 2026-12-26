import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { UserMFAStatus } from "@domain/identity"
import { createFreshCache } from "@server/engine-overview/fresh-cache.ts"
import { engineOperationsOnBuses } from "../features/engine/operations.ts"
import { listenForEngineNews } from "./engine-news.ts"

/** Drive the Postgres callbacks and read both pages on each socket hint. */
function fixture(time: FakeTime) {
  const events: string[] = []
  const pages: Promise<number[]>[] = []
  let change: () => void
  let reconnect: () => void
  const sql = {
    listen(_channel: string, notify: (payload: string) => void, listen: () => void) {
      change = () => notify(JSON.stringify({ changed: 1 }))
      reconnect = listen
      if (state.rejectListen) {
        listen()
        return Promise.reject(new Error(`listen failed`))
      }
      return Promise.resolve({ unlisten: () => Promise.resolve(events.push(`unlisten`)) })
    },
  } as unknown as postgres.Sql
  const state = {
    version: 1,
    rejectListen: false,
    pageOpen: true,
    overviewFails: false,
    overview: Promise.resolve(),
    readers: Promise.resolve(),
    project: Promise.resolve(),
  }
  const options = {
    maxAgeMs: 15_000,
    maxServedAgeMs: 300_000,
    maxEntries: 2,
    onError: () => events.push(`cache error`),
  }
  const overview = createFreshCache(() => {
    events.push(`read`)
    if (state.overviewFails) return Promise.reject(new Error(`database down`))
    const version = state.version
    return state.overview.then(() => version)
  }, options)
  const projects = createFreshCache(() => {
    const version = state.version
    return state.project.then(() => version)
  }, options)
  return {
    async advance(ms: number) {
      await time.tickAsync(ms)
      await time.tickAsync(0)
    },
    events,
    pages,
    state,
    overview,
    projects,
    change: () => change(),
    reconnect: () => reconnect(),
    start: () =>
      listenForEngineNews(
        sql,
        () => {
          events.push(`readers`)
          return state.readers.then(() => [7])
        },
        {
          notifyEngineChange(ids) {
            const sent = events.push(`hint ${ids}`)
            if (!state.pageOpen) return sent
            const page = Promise.all([overview.get(`all`), projects.get(`one`)])
            // A test that expects the read to fail awaits it later.
            page.catch(() => {})
            pages.push(page)
            return sent
          },
        },
        () => events.push(`error`),
        { overview, projects },
      ),
  }
}

/** A flush, then the read of the page that got its hint. */
const batch = [`readers`, `hint 7`, `read`]

describe(`engine news`, () => {
  it(`hints once per second of sustained notices, never while idle`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    await h.advance(5000)
    expect(h.events).toEqual([])
    for (let second = 0; second < 2; second++) {
      for (let i = 0; i < 10; i++) {
        h.change()
        await h.advance(99)
      }
      expect(h.pages.length).toBe(second)
      await h.advance(10)
      expect(h.events).toEqual(Array(second + 1).fill(batch).flat())
    }
    await h.advance(5000)
    expect(h.pages.length).toBe(2)
  })

  it(`reads no overview for a batch while no page asks`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    await h.overview.get(`all`)
    h.events.length = 0
    h.state.pageOpen = false
    h.change()
    await h.advance(5000)
    expect(h.events).toEqual([`readers`, `hint 7`])
  })

  it(`sends the hint even when overview reads fail`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    h.state.overviewFails = true
    h.change()
    await h.advance(5000)
    expect(h.events).toEqual(batch)
    await expect(h.pages[0]).rejects.toThrow(`database down`)
  })

  it(`batches a reconnect and catches up even without a write`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    h.reconnect()
    await h.advance(999)
    expect(h.events).toEqual([])
    await h.advance(1)
    expect(h.events).toEqual(batch)
  })

  it(`gives a page reading on the hint data from after the change, for the overview and the project page`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    await h.overview.get(`all`)
    await h.projects.get(`one`)
    h.state.version++
    h.change()
    await h.advance(1000)
    expect(await h.pages[0]).toEqual([2, 2])
  })

  it(`never gives a page reading on the hint a read that started before the change`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    const gate = Promise.withResolvers<void>()
    h.state.overview = gate.promise
    h.state.project = gate.promise
    const old = Promise.all([h.overview.get(`all`), h.projects.get(`one`)])
    h.state.version++
    h.change()
    await h.advance(1000)
    gate.resolve()
    expect(await old).toEqual([1, 1])
    expect(await h.pages[0]).toEqual([2, 2])
  })

  for (const notice of [`change`, `reconnect`] as const) {
    it(`gives a page read between a ${notice} and its hint the new data`, async () => {
      using time = new FakeTime()
      const h = fixture(time)
      await h.start()
      await h.overview.get(`all`)
      await h.projects.get(`one`)
      h.state.version++
      h[notice]()
      expect(await Promise.all([h.overview.get(`all`), h.projects.get(`one`)])).toEqual([2, 2])
      expect(h.events).not.toContain(`hint 7`)
    })
  }

  it(`gives a page read after a change heard during a flush the new data`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    h.state.readers = new Promise(() => {})
    h.change()
    await h.advance(1000)
    await h.overview.get(`all`)
    await h.projects.get(`one`)
    h.state.version++
    h.change()
    expect(await Promise.all([h.overview.get(`all`), h.projects.get(`one`)])).toEqual([2, 2])
  })

  it(`keeps the pages when a flush with a waiting change ends after stop`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    const stop = await h.start()
    const gate = Promise.withResolvers<void>()
    h.state.readers = gate.promise
    h.change()
    await h.advance(1000)
    h.change()
    await stop()
    const read = () => Promise.all([h.overview.get(`all`), h.projects.get(`one`)])
    await read()
    h.state.version++
    gate.resolve()
    await h.advance(0)
    expect(await read()).toEqual([1, 1])
  })

  /** A kept version 1 of both pages, then one `engine.pause.set` over a bus that runs `command`. */
  async function setPause(time: FakeTime, command: (h: ReturnType<typeof fixture>) => unknown) {
    const h = fixture(time)
    const read = () => Promise.all([h.overview.get(`all`), h.projects.get(`one`)])
    await read()
    const bus = { execute: async () => await command(h) as never }
    const operations = engineOperationsOnBuses({
      commandBus: bus,
      keptPages: { overview: h.overview, projects: h.projects },
    })
    const done = operations[`engine.pause.set`].handle({
      actor: {
        userId: 7,
        userMfa: UserMFAStatus.NOT_CONFIGURED,
        sessionSecondFactor: SecondFactorStatus.NotRequired,
      },
      requestId: `req`,
      signal: new AbortController().signal,
      idempotencyKey: `key`,
      payload: {},
    })
    return { done, read }
  }

  it(`gives a page read right after a successful engine command the new data`, async () => {
    using time = new FakeTime()
    const { done, read } = await setPause(time, (h) => {
      h.state.version++
      return `saved`
    })
    expect(await done).toBe(`saved`)
    expect(await read()).toEqual([2, 2])
  })

  it(`keeps the pages and passes the error of a refused engine command through`, async () => {
    using time = new FakeTime()
    const refusal = new Error(`refused`)
    const { done, read } = await setPause(time, (h) => {
      h.state.version++
      throw refusal
    })
    await expect(done).rejects.toBe(refusal)
    expect(await read()).toEqual([1, 1])
  })

  it(`serializes a final batch for writes during a flush`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    const gate = Promise.withResolvers<void>()
    h.state.readers = gate.promise
    h.change()
    await h.advance(1000)
    h.state.version++
    h.change()
    h.change()
    await h.advance(2000)
    expect(h.events).toEqual([`readers`])
    gate.resolve()
    await h.advance(3000)
    expect(h.events).toEqual([...batch, ...batch])
    expect(await h.pages[1]).toEqual([2, 2])
  })

  it(`logs a failed operator lookup and retries after a second without another write`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    const gate = Promise.withResolvers<void>()
    h.state.readers = gate.promise
    h.change()
    await h.advance(1000)
    gate.reject(new Error(`database down`))
    h.state.readers = Promise.resolve()
    await h.advance(999)
    expect(h.events).toEqual([`readers`, `error`])
    await h.advance(1)
    expect(h.events).toEqual([`readers`, `error`, ...batch])
  })

  it(`stops during a flush without sending or retrying`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    const stop = await h.start()
    const gate = Promise.withResolvers<void>()
    h.state.readers = gate.promise
    h.change()
    await h.advance(1000)
    h.change()
    await stop()
    gate.resolve()
    await h.advance(5000)
    expect(h.events).toEqual([`readers`, `unlisten`])
  })

  it(`cancels a pending batch on stop and ignores later callbacks`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    const stop = await h.start()
    h.change()
    await stop()
    h.reconnect()
    await h.advance(2000)
    expect(h.events).toEqual([`unlisten`])
  })

  it(`cancels work queued before subscription failed`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    h.state.rejectListen = true
    await expect(h.start()).rejects.toThrow(`listen failed`)
    await h.advance(2000)
    expect(h.events).toEqual([])
  })
})
