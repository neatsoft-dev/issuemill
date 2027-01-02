/**
 * The stores behind a history list and one of its pages, such as the daily digests and the weekly
 * messages: rows newest first with "Show more", and one page opened by its id. Both keep the last
 * answer on the device.
 *
 * @module
 */
import { signal } from "@preact/signals"
import { ReadRefused } from "@spy4x/realtime/read-cache"
import type { LocalReads } from "../modules.ts"
import { createDataAge } from "./data-age.ts"
import { type EngineReadFailure, failedRead, refusedRead } from "./engine-read.ts"

/** One read of a page of a list: the page, or why it could not be read. */
export type HistoryListRead<List> = { ok: true; list: List } | EngineReadFailure

/** Where a list store reads from. `List` is the API's answer, and what the device keeps. */
export interface HistoryListSource<List, Row> {
  /** The name of the device's copy of the newest page. */
  key: string
  /** Reads the newest page (`null`), or the one after the row `before`. */
  read: (before: string | null) => Promise<HistoryListRead<List>>
  /** The rows of one answer. */
  rowsOf: (list: List) => Row[]
}

/** One read of a history page, including the API code that tells a missing page from a proxy. */
export type HistoryPageRead<Page> = { ok: true; page: Page } | EngineReadFailure

/**
 * A history list's state: the rows read so far (`null` until the first page), the id the next
 * page starts after, why the last read failed, and where "Show more" stands. Opening the page
 * reads the newest page again. Hints can replace that page during pagination. A refusal on
 * either request clears the rows and invalidates both requests.
 */
export function createHistoryListStore<
  Row extends { id: string },
  List extends { next: string | null },
>(
  { key, read: readList, rowsOf }: HistoryListSource<List, Row>,
  device: LocalReads,
) {
  const age = createDataAge()
  const readAt = age.readAt
  const refreshing = signal(false)
  const rows = signal<Row[] | null>(null)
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
    function show(list: List | null, savedAt: number | null) {
      if (!list) age.reset()
      else if (savedAt === null) age.fresh()
      else age.copied(savedAt)
      if (list && (expanded || more.value === `loading`) && rows.value) {
        const first = rowsOf(list)
        const newest = new Set(first.map((row) => row.id))
        rows.value = [...first, ...rows.value.filter((row) => !newest.has(row.id))]
      } else {
        rows.value = list ? rowsOf(list) : null
        next.value = list?.next ?? null
        expanded = false
      }
    }
    try {
      const answer = await device.through(
        key,
        async () => {
          const result = await readList(null)
          return result.ok ? result.list : refusedRead(result)
        },
        (copy) => {
          if (read !== reads || (copy && rows.value !== null)) return false
          show(copy?.value ?? null, copy ? copy.savedAt : null)
          error.value = null
        },
      )
      if (read !== reads) return
      if (answer.fresh) show(answer.value, null)
      else if (rows.value === null) show(answer.value, answer.savedAt)
      else age.failed(startedAt)
      error.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) clear()
      else if (rows.value !== null) age.failed(startedAt)
      error.value = failure.error
    } finally {
      if (read === reads) refreshing.value = false
    }
  }

  /** Appends the next page, while there is one and nothing else is reading it. */
  async function loadMore(): Promise<void> {
    const before = next.value
    if (before === null || more.value === `loading`) return
    const turn = generation
    more.value = `loading`
    try {
      const result = await readList(before)
      if (turn !== generation) return
      if (!result.ok) refusedRead(result)
      expanded = true
      const shown = new Set(rows.value?.map((row) => row.id))
      rows.value = [
        ...rows.value ?? [],
        ...rowsOf(result.list).filter((row) => !shown.has(row.id)),
      ]
      next.value = result.list.next
      more.value = `idle`
    } catch (cause) {
      if (turn !== generation) return
      const failure = failedRead(cause)
      if (!failure.refused) {
        more.value = `failed`
        return
      }
      clear()
      error.value = failure.error
      // Only the refusal goes through the newest page's key. Never save a cursor page there.
      await device.through(key, () => Promise.reject(cause)).catch(() => {})
    }
  }

  function clear(): void {
    reads++
    generation++
    refreshing.value = false
    expanded = false
    age.reset()
    rows.value = null
    next.value = null
    error.value = null
    more.value = `idle`
  }

  function reset(): void {
    opened = false
    clear()
  }

  return { rows, readAt, refreshing, open, next, error, more, isOpen, refresh, loadMore, reset }
}

/**
 * One history page's state: the page shown (`null` until it arrives), why the last read failed, and
 * the id when no page has it. Opening another page drops the one shown, so it never stands in
 * for the new one; an answer for a page no longer open, or after a reset, is dropped.
 */
export function createHistoryPageStore<Page>(
  key: (id: string) => string,
  fetchPage: (id: string) => Promise<HistoryPageRead<Page>>,
  device: LocalReads,
) {
  const age = createDataAge()
  const readAt = age.readAt
  const refreshing = signal(false)
  const page = signal<Page | null>(null)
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
        key(id),
        async () => {
          const result = await fetchPage(id)
          return result.ok ? result.page : refusedRead(result)
        },
        (copy) => {
          if (read !== reads || (copy && page.value !== null)) return false
          page.value = copy?.value ?? null
          if (copy) age.copied(copy.savedAt)
          else age.reset()
          missing.value = null
          error.value = null
        },
      )
      if (read !== reads) return
      if (answer.fresh) {
        page.value = answer.value
        age.fresh()
      } else if (page.value === null) {
        page.value = answer.value
        age.copied(answer.savedAt)
      } else age.failed(startedAt)
      error.value = null
      missing.value = null
    } catch (cause) {
      if (read !== reads) return
      const failure = failedRead(cause)
      if (failure.refused) {
        page.value = null
        age.reset()
      } else if (page.value !== null) age.failed(startedAt)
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

  /** Shows page `id`: drops another page shown, and reads it. */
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
    page.value = null
    error.value = null
    missing.value = null
  }

  return {
    page,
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
