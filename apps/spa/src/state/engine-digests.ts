import { signal } from "@preact/signals"
import type { DigestList, DigestPage, DigestRow } from "@domain/engine"
import { ReadRefused } from "@spy4x/realtime/read-cache"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { createDataAge } from "./data-age.ts"
import { type EngineReadFailure, failedRead, readFailure, refusedRead } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"
import { apiFetch } from "./api.ts"

/** The API path of the digest list, from the newest or after the digest `before`. */
export const engineDigestsPath = (before: string | null): string =>
  before === null ? `/api/engine/digests` : `/api/engine/digests?${new URLSearchParams({ before })}`

/** The API path of one digest's page. */
export const engineDigestPath = (id: string): string =>
  `/api/engine/digests/${encodeURIComponent(id)}`

/** One read of a page of the list: the page, or why it could not be read. */
export type DigestsRead = { ok: true; list: DigestList } | EngineReadFailure

/** One read of a digest, including the API code that distinguishes a missing digest from a proxy. */
export type DigestRead = { ok: true; digest: DigestPage } | EngineReadFailure

/** What the stores call. Injected so tests need no network. */
export interface DigestsDependencies {
  list(before: string | null): Promise<DigestsRead>
  read(id: string): Promise<DigestRead>
}

/** The reads of `/api/engine/digests` and `/api/engine/digests/:id`. */
export const digestsHttp: DigestsDependencies = {
  list: async (before) => {
    const result = await apiFetch<DigestList>(engineDigestsPath(before), {})
    return result.ok ? { ok: true, list: result.data } : readFailure(result)
  },
  read: async (id) => {
    const result = await apiFetch<DigestPage>(engineDigestPath(id), {})
    return result.ok ? { ok: true, digest: result.data } : readFailure(result)
  },
}

/**
 * The digest list's state: the digests read so far (`null` until the first page), the id the next
 * page starts after, why the last read failed, and where "Show more" stands. Opening the page
 * reads the newest page again. Hints can replace that page during pagination. A refusal on
 * either request clears the rows and invalidates both requests.
 */
export function createDigestsStore(
  dependencies: DigestsDependencies = digestsHttp,
  device: LocalReads = noLocalReads,
) {
  const age = createDataAge()
  const readAt = age.readAt
  const refreshing = signal(false)
  const digests = signal<DigestRow[] | null>(null)
  const next = signal<string | null>(null)
  const error = signal<string | null>(null)
  const more = signal<`idle` | `loading` | `failed`>(`idle`)
  let reads = 0
  let generation = 0
  let opened = false
  const isOpen = () => opened
  let expanded = false

  function open(): Promise<void> {
    opened = true
    return refresh()
  }

  /** A hint replaces the first page but keeps older rows and their cursor after Show more. */
  async function refresh(): Promise<void> {
    if (!isOpen()) return
    const read = ++reads
    const startedAt = Date.now()
    refreshing.value = true
    function show(list: DigestList | null, savedAt: number | null) {
      if (!list) age.reset()
      else if (savedAt === null) age.fresh()
      else age.copied(savedAt)
      if (list && (expanded || more.value === `loading`) && digests.value) {
        const newest = new Set(list.digests.map((row) => row.id))
        digests.value = [...list.digests, ...digests.value.filter((row) => !newest.has(row.id))]
      } else {
        digests.value = list?.digests ?? null
        next.value = list?.next ?? null
        expanded = false
      }
    }
    try {
      const answer = await device.through(
        READ_KEYS.engineDigests,
        async () => {
          const result = await dependencies.list(null)
          return result.ok ? result.list : refusedRead(result)
        },
        (copy) => {
          if (read !== reads || (copy && digests.value !== null)) return false
          show(copy?.value ?? null, copy ? copy.savedAt : null)
          error.value = null
        },
      )
      if (read !== reads) return
      if (answer.fresh) show(answer.value, null)
      else if (digests.value === null) show(answer.value, answer.savedAt)
      else age.failed(startedAt)
      error.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) clear()
      else if (digests.value !== null) age.failed(startedAt)
      error.value = failure.error
    } finally {
      if (read === reads) refreshing.value = false
    }
  }

  /** Appends the next page, while there is one and nothing else is reading it. */
  async function loadMore(): Promise<void> {
    const before = next.value
    if (before === null || more.value === `loading`) return
    const page = generation
    more.value = `loading`
    try {
      const result = await dependencies.list(before)
      if (page !== generation) return
      if (!result.ok) refusedRead(result)
      expanded = true
      const shown = new Set(digests.value?.map((digest) => digest.id))
      digests.value = [
        ...digests.value ?? [],
        ...result.list.digests.filter((digest) => !shown.has(digest.id)),
      ]
      next.value = result.list.next
      more.value = `idle`
    } catch (cause) {
      if (page !== generation) return
      const failure = failedRead(cause)
      if (!failure.refused) {
        more.value = `failed`
        return
      }
      clear()
      error.value = failure.error
      // Only the refusal goes through the newest page's key. Never save a cursor page there.
      await device.through(READ_KEYS.engineDigests, () => Promise.reject(cause)).catch(() => {})
    }
  }

  function clear(): void {
    reads++
    generation++
    refreshing.value = false
    expanded = false
    age.reset()
    digests.value = null
    next.value = null
    error.value = null
    more.value = `idle`
  }

  function reset(): void {
    opened = false
    clear()
  }

  return {
    digests,
    readAt,
    refreshing,
    open,
    next,
    error,
    more,
    isOpen,
    refresh,
    loadMore,
    reset,
  }
}

/**
 * One digest's state: the digest shown (`null` until it arrives), why the last read failed, and
 * the id when no digest has it. Opening another digest drops the one shown, so it never stands in
 * for the new one; an answer for a digest no longer open, or after a reset, is dropped.
 */
export function createDigestStore(
  dependencies: DigestsDependencies = digestsHttp,
  device: LocalReads = noLocalReads,
) {
  const age = createDataAge()
  const readAt = age.readAt
  const refreshing = signal(false)
  const digest = signal<DigestPage | null>(null)
  const error = signal<string | null>(null)
  const missing = signal<string | null>(null)
  let openId: string | null = null
  let reads = 0

  async function refresh(): Promise<void> {
    const id = openId
    if (id === null) return
    const read = ++reads
    const startedAt = Date.now()
    refreshing.value = true
    try {
      const answer = await device.through(
        READ_KEYS.engineDigest(id),
        async () => {
          const result = await dependencies.read(id)
          return result.ok ? result.digest : refusedRead(result)
        },
        (copy) => {
          if (read !== reads || (copy && digest.value !== null)) return false
          digest.value = copy?.value ?? null
          if (copy) age.copied(copy.savedAt)
          else age.reset()
          missing.value = null
          error.value = null
        },
      )
      if (read !== reads) return
      if (answer.fresh) {
        digest.value = answer.value
        age.fresh()
      } else if (digest.value === null) {
        digest.value = answer.value
        age.copied(answer.savedAt)
      } else age.failed(startedAt)
      error.value = null
      missing.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) {
        digest.value = null
        age.reset()
      } else if (digest.value !== null) age.failed(startedAt)
      if (cause instanceof ReadRefused && cause.status === 404 && cause.code === `not_found`) {
        error.value = null
        missing.value = id
      } else {
        missing.value = null
        error.value = failure.error
      }
    } finally {
      if (read === reads) refreshing.value = false
    }
  }

  /** Shows digest `id`: drops another digest shown, and reads it. */
  function open(id: string): Promise<void> {
    if (openId !== id) reset()
    openId = id
    return refresh()
  }

  function reset(): void {
    reads++
    refreshing.value = false
    age.reset()
    openId = null
    digest.value = null
    error.value = null
    missing.value = null
  }

  return {
    digest,
    readAt,
    refreshing,
    error,
    missing,
    open,
    isOpen: () => openId !== null,
    refresh,
    reset,
  }
}

/** The app's one digest list store and one digest page store. */
export const digestsStore = createDigestsStore(digestsHttp, localReads)
export const digestStore = createDigestStore(digestsHttp, localReads)
