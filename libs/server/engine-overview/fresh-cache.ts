/**
 * Keeps the last answer of a slow read in memory, so a page gets it at once.
 *
 * @module
 */

/** How a {@link createFreshCache} behaves. */
export interface FreshCacheOptions {
  /** An answer older than this is still served, while a new read runs behind it. */
  maxAgeMs: number
  /** An answer older than this is not served: the request waits for a new read. */
  maxServedAgeMs: number
  /** The most keys kept; the oldest key goes first. */
  maxEntries: number
  /** Told about a read nobody was waiting for that failed. */
  onError: (error: unknown) => void
  /** The clock, in milliseconds. */
  now?: () => number
}

/** The cache's calls. */
export interface FreshCache<T> {
  /** The answer for `key`: at once when a recent one is kept and no change has outdated it. */
  get(key: string): Promise<T>
  /** Outdates every answer: the next `get` waits for a read that started after this call. */
  invalidate(): void
  /** Starts a read of `key` now, so the next `get` finds it done or under way. */
  warm(key: string): void
}

interface Entry<T> {
  answer?: { value: T; readAt: number }
  outdated: boolean
  flight?: { promise: Promise<T>; generation: number }
}

/**
 * A cache over `read`. Concurrent requests for a key share one read. An answer past `maxAgeMs` is
 * served while a new read replaces it. An answer past `maxServedAgeMs`, or outdated by
 * {@link FreshCache.invalidate}, is never served. A failed background read keeps the last answer.
 */
export function createFreshCache<T>(
  read: (key: string) => Promise<T>,
  options: FreshCacheOptions,
): FreshCache<T> {
  const now = options.now ?? Date.now
  const entries = new Map<string, Entry<T>>()
  let generation = 0

  function entryOf(key: string): Entry<T> {
    const found = entries.get(key)
    if (found) return found
    const entry: Entry<T> = { outdated: false }
    entries.set(key, entry)
    if (entries.size > options.maxEntries) entries.delete(entries.keys().next().value as string)
    return entry
  }

  function refresh(key: string, entry: Entry<T>): Promise<T> {
    if (entry.flight?.generation === generation) return entry.flight.promise
    const started = generation
    const promise = read(key).then((value) => {
      if (started === generation) {
        entry.answer = { value, readAt: now() }
        entry.outdated = false
      }
      return value
    }).finally(() => {
      if (entry.flight?.promise === promise) entry.flight = undefined
    })
    entry.flight = { promise, generation: started }
    return promise
  }

  const inBackground = (key: string, entry: Entry<T>) =>
    void refresh(key, entry).catch(options.onError)

  return {
    get(key) {
      const entry = entryOf(key)
      if (!entry.answer || entry.outdated) return refresh(key, entry)
      const age = now() - entry.answer.readAt
      if (age > options.maxServedAgeMs) return refresh(key, entry)
      if (age > options.maxAgeMs) inBackground(key, entry)
      return Promise.resolve(entry.answer.value)
    },
    invalidate() {
      generation++
      for (const entry of entries.values()) entry.outdated = true
    },
    warm(key) {
      inBackground(key, entryOf(key))
    },
  }
}
