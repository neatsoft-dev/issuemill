import { signal } from "@preact/signals"
import type { DigestList, DigestPage, DigestRow } from "@domain/engine"
import { ReadRefused } from "@spy4x/realtime/read-cache"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import {
  copyTime,
  type EngineReadFailure,
  failedRead,
  readFailure,
  refusedRead,
} from "./engine-read.ts"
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
  const readAt = signal<string | null>(null)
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
    function show(list: DigestList | null, at: string | null) {
      readAt.value = at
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
          show(copy?.value ?? null, copy ? copyTime(copy) : null)
          error.value = null
        },
      )
      if (read !== reads) return
      show(answer.value, copyTime(answer))
      error.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) clear()
      error.value = failure.error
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
    expanded = false
    readAt.value = null
    digests.value = null
    next.value = null
    error.value = null
    more.value = `idle`
  }

  function reset(): void {
    opened = false
    clear()
  }

  return { digests, readAt, open, next, error, more, isOpen, refresh, loadMore, reset }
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
  const readAt = signal<string | null>(null)
  const digest = signal<DigestPage | null>(null)
  const error = signal<string | null>(null)
  const missing = signal<string | null>(null)
  let openId: string | null = null
  let reads = 0

  async function refresh(): Promise<void> {
    const id = openId
    if (id === null) return
    const read = ++reads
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
          readAt.value = copy ? copyTime(copy) : null
          missing.value = null
          error.value = null
        },
      )
      if (read !== reads) return
      digest.value = answer.value
      readAt.value = copyTime(answer)
      error.value = null
      missing.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) {
        digest.value = null
        readAt.value = null
      }
      if (cause instanceof ReadRefused && cause.status === 404 && cause.code === `not_found`) {
        error.value = null
        missing.value = id
      } else {
        missing.value = null
        error.value = failure.error
      }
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
    readAt.value = null
    openId = null
    digest.value = null
    error.value = null
    missing.value = null
  }

  return { digest, readAt, error, missing, open, isOpen: () => openId !== null, refresh, reset }
}

/** The app's one digest list store and one digest page store. */
export const digestsStore = createDigestsStore(digestsHttp, localReads)
export const digestStore = createDigestStore(digestsHttp, localReads)
