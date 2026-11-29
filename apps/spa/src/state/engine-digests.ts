import { signal } from "@preact/signals"
import type { DigestList, DigestPage, DigestRow } from "@domain/engine"
import { apiFetch } from "./api.ts"

/** The API path of the digest list, from the newest or after the digest `before`. */
export const engineDigestsPath = (before: string | null): string =>
  before === null ? `/api/engine/digests` : `/api/engine/digests?${new URLSearchParams({ before })}`

/** The API path of one digest's page. */
export const engineDigestPath = (id: string): string =>
  `/api/engine/digests/${encodeURIComponent(id)}`

/** One read of a page of the list: the page, or why it could not be read. */
export type DigestsRead = { ok: true; list: DigestList } | { ok: false; error: string }

/** One read of a digest: the digest, no such digest, or why it could not be read. */
export type DigestRead =
  | { ok: true; digest: DigestPage }
  | { ok: false; missing: true }
  | { ok: false; missing?: false; error: string }

/** What the stores call. Injected so tests need no network. */
export interface DigestsDependencies {
  list(before: string | null): Promise<DigestsRead>
  read(id: string): Promise<DigestRead>
}

/** The reads of `/api/engine/digests` and `/api/engine/digests/:id`; a 404 is a missing digest. */
export const digestsHttp: DigestsDependencies = {
  list: async (before) => {
    const result = await apiFetch<DigestList>(engineDigestsPath(before), {})
    return result.ok ? { ok: true, list: result.data } : { ok: false, error: result.error.message }
  },
  read: async (id) => {
    const result = await apiFetch<DigestPage>(engineDigestPath(id), {})
    if (result.ok) return { ok: true, digest: result.data }
    return result.status === 404
      ? { ok: false, missing: true }
      : { ok: false, error: result.error.message }
  },
}

const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause)

/**
 * The digest list's state: the digests read so far (`null` until the first page), the id the next
 * page starts after, why the last read failed, and where "Show more" stands. Opening the page
 * reads the newest page again; an answer that arrives after a later read began, or after a reset,
 * is dropped. A failed first read keeps what was shown; a failed "Show more" keeps the rows.
 */
export function createDigestsStore(dependencies: DigestsDependencies = digestsHttp) {
  const digests = signal<DigestRow[] | null>(null)
  const next = signal<string | null>(null)
  const error = signal<string | null>(null)
  const more = signal<`idle` | `loading` | `failed`>(`idle`)
  let reads = 0

  /** Reads the newest page; it replaces every row shown. */
  async function refresh(): Promise<void> {
    const read = ++reads
    more.value = `idle`
    try {
      const result = await dependencies.list(null)
      if (read !== reads) return
      if (result.ok) {
        digests.value = result.list.digests
        next.value = result.list.next
        error.value = null
      } else error.value = result.error
    } catch (cause) {
      if (read === reads) error.value = message(cause)
    }
  }

  /** Appends the next page, while there is one and nothing else is reading it. */
  async function loadMore(): Promise<void> {
    const before = next.value
    if (before === null || more.value === `loading`) return
    const read = reads
    more.value = `loading`
    try {
      const result = await dependencies.list(before)
      if (read !== reads) return
      if (result.ok) {
        const shown = new Set(digests.value?.map((digest) => digest.id))
        digests.value = [
          ...digests.value ?? [],
          ...result.list.digests.filter((digest) => !shown.has(digest.id)),
        ]
        next.value = result.list.next
        more.value = `idle`
      } else more.value = `failed`
    } catch {
      if (read === reads) more.value = `failed`
    }
  }

  function reset(): void {
    reads++
    digests.value = null
    next.value = null
    error.value = null
    more.value = `idle`
  }

  return { digests, next, error, more, refresh, loadMore, reset }
}

/**
 * One digest's state: the digest shown (`null` until it arrives), why the last read failed, and
 * the id when no digest has it. Opening another digest drops the one shown, so it never stands in
 * for the new one; an answer for a digest no longer open, or after a reset, is dropped.
 */
export function createDigestStore(dependencies: DigestsDependencies = digestsHttp) {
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
      const result = await dependencies.read(id)
      if (read !== reads) return
      if (result.ok) {
        digest.value = result.digest
        error.value = null
        missing.value = null
      } else if (result.missing) {
        digest.value = null
        error.value = null
        missing.value = id
      } else error.value = result.error
    } catch (cause) {
      if (read === reads) error.value = message(cause)
    }
  }

  /** Shows digest `id`: drops another digest shown, and reads it. */
  function open(id: string): Promise<void> {
    if (openId !== id) {
      reads++
      digest.value = null
      error.value = null
      missing.value = null
    }
    openId = id
    return refresh()
  }

  function reset(): void {
    reads++
    openId = null
    digest.value = null
    error.value = null
    missing.value = null
  }

  return { digest, error, missing, open, refresh, reset }
}

/** The app's one digest list store and one digest page store. */
export const digestsStore = createDigestsStore()
export const digestStore = createDigestStore()
