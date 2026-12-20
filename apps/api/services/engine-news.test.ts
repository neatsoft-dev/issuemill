import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import { createFreshCache } from "@server/engine-overview/fresh-cache.ts"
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
    events.push(`refresh`)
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
            pages.push(Promise.all([overview.get(`all`), projects.get(`one`)]))
            return events.push(`hint ${ids}`)
          },
        },
        () => events.push(`error`),
        { overview, projects, key: `all` },
      ),
  }
}

const batch = [`refresh`, `readers`, `hint 7`]

describe(`engine news`, () => {
  it(`reads and hints once per second of sustained notices, never while idle`, async () => {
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

  it(`serves the previous overview during refresh and skips a pre-change project read on hint`, async () => {
    using time = new FakeTime()
    const h = fixture(time)
    await h.start()
    await h.overview.get(`all`)
    await h.projects.get(`one`)
    h.events.length = 0
    const project = Promise.withResolvers<void>()
    h.state.project = project.promise
    const old = h.projects.refresh(`one`)
    const refresh = Promise.withResolvers<void>()
    h.state.overview = refresh.promise
    const before = h.overview.refresh(`all`)
    h.state.version++
    h.change()
    await h.advance(1000)
    expect(h.events).toEqual([`refresh`])
    expect(await h.overview.get(`all`)).toBe(1)
    refresh.resolve()
    expect(await before).toBe(1)
    await h.advance(0)
    expect(h.events).toEqual([`refresh`, ...batch])
    project.resolve()
    expect(await old).toBe(1)
    expect(await h.pages[0]).toEqual([2, 2])
  })

  for (const phase of [`overview`, `readers`] as const) {
    it(`serializes a final batch for writes during ${phase}`, async () => {
      using time = new FakeTime()
      const h = fixture(time)
      await h.start()
      const gate = Promise.withResolvers<void>()
      h.state[phase] = gate.promise
      h.change()
      await h.advance(1000)
      h.state.version++
      h.change()
      h.change()
      await h.advance(2000)
      expect(h.events).toEqual(phase === `overview` ? [`refresh`] : [`refresh`, `readers`])
      gate.resolve()
      await h.advance(3000)
      expect(h.events).toEqual([...batch, ...batch])
      expect(await h.pages[1]).toEqual([2, 2])
    })

    it(`logs a failed ${phase} and retries after a second without another write`, async () => {
      using time = new FakeTime()
      const h = fixture(time)
      await h.start()
      const gate = Promise.withResolvers<void>()
      h.state[phase] = gate.promise
      h.change()
      await h.advance(1000)
      gate.reject(new Error(phase))
      h.state[phase] = Promise.resolve()
      await h.advance(999)
      const failed = phase === `overview` ? [`refresh`, `error`] : [`refresh`, `readers`, `error`]
      expect(h.events).toEqual(failed)
      await h.advance(1)
      expect(h.events).toEqual([...failed, ...batch])
    })

    it(`stops during ${phase} without sending or retrying`, async () => {
      using time = new FakeTime()
      const h = fixture(time)
      const stop = await h.start()
      const gate = Promise.withResolvers<void>()
      h.state[phase] = gate.promise
      h.change()
      await h.advance(1000)
      h.change()
      await stop()
      gate.resolve()
      await h.advance(5000)
      expect(h.events).toEqual(
        phase === `overview` ? [`refresh`, `unlisten`] : [`refresh`, `readers`, `unlisten`],
      )
    })
  }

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
