import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createFreshCache } from "./fresh-cache.ts"

/**
 * A cache whose reads wait until the test settles them, on a clock the test moves. `running()` is
 * the most reads that were under way at one time.
 */
function setup() {
  const reads: { key: string; resolve(value: number): void; reject(error: Error): void }[] = []
  const errors: unknown[] = []
  let time = 0
  let open = 0
  let most = 0
  const cache = createFreshCache<number>(
    (key) => {
      most = Math.max(most, ++open)
      return new Promise<number>((resolve, reject) => reads.push({ key, resolve, reject }))
        .finally(() => open--)
    },
    {
      maxAgeMs: 100,
      maxServedAgeMs: 1000,
      maxEntries: 2,
      onError: (error) => errors.push(error),
      now: () => time,
    },
  )
  return { cache, reads, errors, tick: (ms: number) => time += ms, running: () => most }
}

/** Lets settled reads finish their bookkeeping. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`fresh cache`, () => {
  it(`shares a cold refresh and reads again even when the answer is young`, async () => {
    const { cache, reads } = setup()
    const first = cache.refresh(`a`)
    const joined = cache.refresh(`a`)
    expect(reads).toHaveLength(1)
    reads[0].resolve(1)
    expect(await Promise.all([first, joined])).toEqual([1, 1])
    const next = cache.refresh(`a`)
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await next).toBe(2)
    expect(await cache.get(`a`)).toBe(2)
  })

  for (const outcome of [`succeeds`, `fails`]) {
    it(`shares one refresh after a read started before a soft mark ${outcome}`, async () => {
      const { cache, reads } = setup()
      cache.warm(`a`)
      cache.markStale()
      const first = cache.refresh(`a`)
      const joined = cache.refresh(`a`)
      expect(reads).toHaveLength(1)
      if (outcome === `fails`) reads[0].reject(new Error(`database down`))
      else reads[0].resolve(1)
      await settle()
      expect(reads).toHaveLength(2)
      if (outcome === `succeeds`) expect(await cache.get(`a`)).toBe(1)
      reads[1].resolve(2)
      expect(await Promise.all([first, joined])).toEqual([2, 2])
    })
  }

  it(`rejects a failed refresh and lets the caller retry`, async () => {
    const { cache, reads, errors } = setup()
    const failed = cache.refresh(`a`)
    reads[0].reject(new Error(`database down`))
    await expect(failed).rejects.toThrow(`database down`)
    expect(errors).toEqual([])
    const retry = cache.refresh(`a`)
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await retry).toBe(2)
  })

  it(`keeps a slow read across soft marks while one queued read serves waiting callers`, async () => {
    const { cache, reads, running } = setup()
    cache.warm(`a`)
    cache.markStale()
    const waiting = cache.get(`a`)
    cache.markStale()
    cache.warm(`a`)
    const alsoWaiting = cache.get(`a`)
    expect(reads).toHaveLength(1)
    reads[0].resolve(1)
    await settle()
    expect(reads).toHaveLength(2)
    expect(await cache.get(`a`)).toBe(1)
    reads[1].resolve(2)
    expect(await Promise.all([waiting, alsoWaiting])).toEqual([2, 2])
    expect(await cache.get(`a`)).toBe(2)
    expect(reads).toHaveLength(2)
    expect(running()).toBe(1)
  })

  it(`refreshes a marked young answer and retries after failure without extending its age`, async () => {
    const { cache, reads, errors, tick } = setup()
    const first = cache.get(`a`)
    cache.markStale()
    reads[0].resolve(1)
    await first
    tick(50)
    expect(await cache.get(`a`)).toBe(1)
    expect(reads).toHaveLength(2)
    const failure = new Error(`database down`)
    reads[1].reject(failure)
    await settle()
    expect(errors).toEqual([failure])
    expect(await cache.get(`a`)).toBe(1)
    expect(reads).toHaveLength(3)
    tick(950)
    expect(await cache.get(`a`)).toBe(1)
    tick(1)
    const expired = cache.get(`a`)
    reads[2].resolve(2)
    expect(await expired).toBe(2)
    expect(await cache.get(`a`)).toBe(2)
    expect(reads).toHaveLength(3)
  })

  it(`never revives a stored or pending answer across hard invalidation and soft marks`, async () => {
    const { cache, reads } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    cache.markStale()
    expect(await cache.get(`a`)).toBe(1)
    expect(reads).toHaveLength(2)
    cache.invalidate()
    cache.markStale()
    const after = cache.get(`a`)
    reads[1].resolve(2)
    await settle()
    const during = cache.get(`a`)
    reads[2].resolve(3)
    expect(await Promise.all([after, during])).toEqual([3, 3])
  })

  it(`shares one read between requests that arrive together`, async () => {
    const { cache, reads } = setup()
    const answers = Promise.all([cache.get(`a`), cache.get(`a`)])
    expect(reads).toHaveLength(1)
    reads[0].resolve(1)
    expect(await answers).toEqual([1, 1])
  })

  it(`answers from memory without a read while the answer is young`, async () => {
    const { cache, reads, tick } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    tick(100)
    expect(await cache.get(`a`)).toBe(1)
    expect(reads).toHaveLength(1)
  })

  it(`serves an old answer at once and replaces it behind the scenes`, async () => {
    const { cache, reads, tick } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    tick(101)
    expect(await cache.get(`a`)).toBe(1)
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    await settle()
    expect(await cache.get(`a`)).toBe(2)
  })

  it(`still serves an answer at the oldest age it may have`, async () => {
    const { cache, reads, tick } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    tick(1000)
    expect(await cache.get(`a`)).toBe(1)
  })

  it(`waits for a new read when the answer is too old to serve`, async () => {
    const { cache, reads, tick } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    tick(1001)
    const second = cache.get(`a`)
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await second).toBe(2)
  })

  it(`waits for a new read after a change outdated the answer`, async () => {
    const { cache, reads } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    cache.invalidate()
    const second = cache.get(`a`)
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await second).toBe(2)
  })

  it(`never keeps a read that started before the change`, async () => {
    const { cache, reads } = setup()
    const before = cache.get(`a`)
    cache.invalidate()
    const after = cache.get(`a`)
    reads[0].resolve(1)
    expect(await before).toBe(1)
    await settle()
    const during = cache.get(`a`)
    reads[1].resolve(2)
    expect(await during).toBe(2)
    expect(await after).toBe(2)
    await settle()
    expect(await cache.get(`a`)).toBe(2)
    expect(reads).toHaveLength(2)
  })

  it(`starts no second read while one from before a change runs, and reads once it ends`, async () => {
    const { cache, reads, running } = setup()
    const before = cache.get(`a`)
    cache.invalidate()
    const after = cache.get(`a`)
    expect(reads).toHaveLength(1)
    reads[0].resolve(1)
    await before
    await settle()
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await after).toBe(2)
    expect(running()).toBe(1)
  })

  it(`shares the one waiting read with every later request, warm and change`, async () => {
    const { cache, reads, running } = setup()
    void cache.get(`a`)
    cache.invalidate()
    const first = cache.get(`a`)
    cache.warm(`a`)
    cache.invalidate()
    const second = cache.get(`a`)
    expect(reads).toHaveLength(1)
    reads[0].resolve(1)
    await settle()
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await Promise.all([first, second])).toEqual([2, 2])
    await settle()
    expect(await cache.get(`a`)).toBe(2)
    expect(reads).toHaveLength(2)
    expect(running()).toBe(1)
  })

  it(`starts the waiting read when the read before the change fails`, async () => {
    const { cache, reads } = setup()
    const before = cache.get(`a`)
    cache.invalidate()
    const after = cache.get(`a`)
    reads[0].reject(new Error(`database down`))
    await expect(before).rejects.toThrow(`database down`)
    await settle()
    expect(reads).toHaveLength(2)
    reads[1].resolve(2)
    expect(await after).toBe(2)
  })

  it(`keeps the last answer when a background read fails, and reports it`, async () => {
    const { cache, reads, errors, tick } = setup()
    const first = cache.get(`a`)
    reads[0].resolve(1)
    await first
    tick(101)
    await cache.get(`a`)
    const failure = new Error(`database down`)
    reads[1].reject(failure)
    await settle()
    expect(errors).toEqual([failure])
    expect(await cache.get(`a`)).toBe(1)
  })

  it(`tells the waiting request when its read fails, and reads again next time`, async () => {
    const { cache, reads } = setup()
    const first = cache.get(`a`)
    reads[0].reject(new Error(`database down`))
    await expect(first).rejects.toThrow(`database down`)
    await settle()
    void cache.get(`a`)
    expect(reads).toHaveLength(2)
  })

  it(`warms a key so the next request joins the read under way`, () => {
    const { cache, reads } = setup()
    cache.warm(`a`)
    expect(reads).toHaveLength(1)
    void cache.get(`a`)
    expect(reads).toHaveLength(1)
  })

  it(`drops the oldest key past the limit`, async () => {
    const { cache, reads } = setup()
    for (const [index, key] of [`a`, `b`, `c`].entries()) {
      const answer = cache.get(key)
      reads[index].resolve(index)
      await answer
    }
    void cache.get(`a`)
    expect(reads).toHaveLength(4)
    void cache.get(`c`)
    expect(reads).toHaveLength(4)
  })
})
