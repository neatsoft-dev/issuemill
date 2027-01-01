import { signal } from "@preact/signals"
import {
  type EngineRunList,
  NO_FILTERS,
  periodStart,
  RUN_PAGE_MAX,
  RUN_PAGE_SIZE,
  RUN_SEARCH_MAX,
  type RunFilters,
  type RunListRow,
} from "@domain/engine"
import type { HourCycle } from "@spy4x/time/format"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { createDataAge } from "./data-age.ts"
import {
  type EngineReadFailure,
  failureOf,
  type ReadFailure,
  readFailure,
  refusedRead,
} from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of the Runs page's list. */
export const ENGINE_RUNS_PATH = `/api/engine/runs`

/**
 * What the list shows: the page's filters, the reader's format the search's titles use, and the
 * interface language the page shows, whose words the search matches besides the English ones.
 */
export interface RunsQuery {
  group?: string | null
  filters: RunFilters
  format: { locale: string; timeZone: string; hourCycle?: HourCycle }
  language: string
}

/** One read of the list: the query, how many runs, and the cursor it starts after. */
export interface RunsAsk {
  query: RunsQuery
  limit: number
  cursor: string | null
}

/** One read's outcome: a page of runs, or why it could not be read. */
export type EngineRunsRead = { ok: true; list: EngineRunList } | EngineReadFailure

/** What the store calls. Injected so tests need no network. */
export interface EngineRunsDependencies {
  read(ask: RunsAsk): Promise<EngineRunsRead>
}

/**
 * The address of one read. The period becomes `since` at the moment of the read, so "Today" starts
 * at this device's midnight and "7 days" counts back from now; a search longer than the API takes
 * is cut to it.
 */
export function runsReadPath(ask: RunsAsk, now: number): string {
  const { filters, format } = ask.query
  const params = new URLSearchParams()
  if (ask.query.group != null) params.set(`group`, ask.query.group)
  if (filters.q.trim() !== ``) params.set(`q`, filters.q.slice(0, RUN_SEARCH_MAX))
  if (filters.status.length > 0) params.set(`status`, filters.status.join(`,`))
  if (filters.project !== null) params.set(`project`, filters.project)
  if (filters.kind !== null) params.set(`kind`, filters.kind)
  const since = periodStart(filters.period, now, new Date(now).setHours(0, 0, 0, 0))
  if (since !== null) params.set(`since`, new Date(since).toISOString())
  params.set(`tz`, format.timeZone)
  params.set(`locale`, format.locale)
  if (format.hourCycle) params.set(`hour`, format.hourCycle)
  params.set(`lang`, ask.query.language)
  params.set(`limit`, String(ask.limit))
  if (ask.cursor !== null) params.set(`cursor`, ask.cursor)
  return `${ENGINE_RUNS_PATH}?${params}`
}

/** The read of `GET /api/engine/runs`. */
export const engineRunsHttp: EngineRunsDependencies = {
  read: async (ask) => {
    const result = await apiFetch<EngineRunList>(runsReadPath(ask, Date.now()), {})
    return result.ok ? { ok: true, list: result.data } : readFailure(result)
  },
}

/** Everything of the last answer but its rows: the next cursor, the total, the counts, the choices. */
export type RunsMeta = Omit<EngineRunList, `runs`>

/** Where "Show more" stands: nothing asked, reading, or the last one failed. */
export type RunsMore = `idle` | `loading` | `failed`

/**
 * The Runs page's state: the runs read so far (`null` until the first page arrives), the filters
 * those runs were read for, the last answer's total, counts, choices and next cursor, why the last
 * read failed (`failure`: refused or unreachable), when the device's copy shown was taken
 * (`readAt`, `null` while the runs shown are the server's answer), and where "Show more" stands.
 * It reads only while the page is open (`open` returns the close), so a hint that the mirror
 * changed costs nothing on any other page.
 *
 * A new query reads its first page; "Show more" appends the next one; a refresh (the mirror's hint,
 * Try again) reads from the start again as many runs as are shown, one page at a time, and
 * replaces them. An answer older than a later read, one that arrives after the page closed or the
 * person signed out, and a page of "Show more" that a later read overtook, are dropped. A press on
 * "Show more" during a read is kept (`more` stays `loading`) and the next page is read after the
 * newest read ends; a changed query or a new opening forgets it. A changed query while the page is
 * closed drops the runs of the last visit and reads nothing. A failed
 * read keeps the runs already shown, except on refusal or a switch to or from a different
 * search. Without search text the device keeps up to RUN_PAGE_MAX runs per query. It shows that
 * copy while waiting for the server if the list is empty or belongs to another query.
 */
export function createEngineRunsStore(
  dependencies: EngineRunsDependencies = engineRunsHttp,
  device: LocalReads = noLocalReads,
) {
  const runs = signal<RunListRow[] | null>(null)
  const meta = signal<RunsMeta | null>(null)
  const answered = signal<RunFilters>(NO_FILTERS)
  const failure = signal<ReadFailure | null>(null)
  const age = createDataAge()
  // When the device's copy shown was taken (ISO); `null` while fresh or within the grace period.
  const readAt = age.readAt
  const refreshing = signal(false)
  const more = signal<RunsMore>(`idle`)
  let query: RunsQuery = {
    filters: NO_FILTERS,
    format: { locale: `en-GB`, timeZone: `UTC` },
    language: `en`,
  }
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0
  let reading = false

  /** Reads `limit` runs from the start and replaces those shown. */
  async function load(limit: number): Promise<void> {
    if (!isOpen()) return
    const read = ++reads
    const startedAt = Date.now()
    const current = () => read === reads && opened > 0
    reading = true
    refreshing.value = true
    if (more.value === `failed`) more.value = `idle`
    const asked = query
    const show = (list: EngineRunList | null, savedAt: number | null = null) => {
      const { runs: page = null, ...rest } = list ?? {}
      if (!list) age.reset()
      else if (savedAt === null) age.fresh()
      else age.copied(savedAt)
      runs.value = page
      answered.value = list ? asked.filters : NO_FILTERS
      meta.value = list ? rest as RunsMeta : null
    }
    const sameFilters = () => JSON.stringify(answered.value) === JSON.stringify(asked.filters)
    try {
      let full: EngineRunList | undefined
      const source = asked.filters.q ? noLocalReads : device
      const answer = await source.through(
        READ_KEYS.engineRuns(JSON.stringify(asked)),
        async () => {
          const result = await dependencies.read({
            query: asked,
            limit: Math.min(limit, RUN_PAGE_MAX),
            cursor: null,
          })
          if (!current()) throw new Error(`Runs refresh cancelled`)
          if (!result.ok) refusedRead(result)
          const first = result.list
          if (limit <= RUN_PAGE_MAX || !first.next) return first

          // Only the first page and its matching cursor go to the device.
          const rows = [...first.runs]
          const seen = new Set(rows.map((run) => run.id))
          const cursors = new Set<string>()
          let last = first
          while (rows.length < limit && last.next) {
            cursors.add(last.next)
            const next = await dependencies.read({
              query: asked,
              limit: Math.min(limit - rows.length, RUN_PAGE_MAX),
              cursor: last.next,
            })
            if (!current()) throw new Error(`Runs refresh cancelled`)
            if (!next.ok) refusedRead(next)
            last = next.list
            const before = rows.length
            for (const run of last.runs) {
              if (seen.has(run.id)) continue
              seen.add(run.id)
              rows.push(run)
            }
            if (last.next && (cursors.has(last.next) || rows.length === before)) {
              throw new Error(`Runs cursor did not advance`)
            }
          }
          full = { ...last, runs: rows }
          return first
        },
        (copy) => {
          if (!current() || (copy && runs.value !== null && sameFilters())) return false
          show(copy?.value ?? null, copy ? copy.savedAt : null)
        },
      )
      if (!current()) return
      if (!answer.fresh && limit > RUN_PAGE_MAX && answer.value.runs.length < limit) {
        failure.value = `unreachable`
        if (runs.value !== null && sameFilters()) age.failed(startedAt)
        return
      }
      if (answer.fresh) show(full ?? answer.value, null)
      else if (runs.value === null || !sameFilters()) show(answer.value, answer.savedAt)
      else age.failed(startedAt)
      failure.value = null
    } catch (cause) {
      if (!current()) return
      failure.value = failureOf(cause)
      const changedSearch = (asked.filters.q || answered.value.q) && !sameFilters()
      if (failure.value === `refused` || changedSearch) show(null)
      else if (runs.value !== null && sameFilters()) age.failed(startedAt)
    } finally {
      if (read === reads) {
        reading = false
        if (opened > 0) refreshing.value = false
        if (more.value === `loading`) void readNext()
      }
    }
  }

  /** Reads again from the start, as many runs as are shown now. */
  function refresh(): Promise<void> {
    const shown = runs.value?.length ?? 0
    return load(Math.max(RUN_PAGE_SIZE, shown))
  }

  /**
   * Shows `next`'s runs: a changed query reads its first page, or, while the page is closed, only
   * drops the runs of the last visit; the same query reads nothing.
   */
  function setQuery(next: RunsQuery): Promise<void> {
    // Keep the original device key for all groups, including an explicit null.
    if (next.group === null) {
      const { group: _group, ...all } = next
      next = all
    }
    const changed = JSON.stringify(next) !== JSON.stringify(query)
    if (next.group !== query.group) reset()
    query = next
    if (!changed) return Promise.resolve()
    if (!isOpen()) return Promise.resolve(reset())
    more.value = `idle`
    return load(RUN_PAGE_SIZE)
  }

  /**
   * "Show more": appends the next page. While the list is being read, the press is kept and the
   * page is read when that read ends.
   */
  function loadMore(): Promise<void> {
    if (opened === 0 || more.value === `loading`) return Promise.resolve()
    if (!reading) return readNext()
    more.value = `loading`
    return Promise.resolve()
  }

  /**
   * Reads the page after the runs shown; with no page left, or while the runs shown are another
   * filter's (the read for the new one failed), `more` goes back to `idle`. The
   * server answered, so the runs shown count as fresh. Save the longer list while it fits one page.
   */
  async function readNext(): Promise<void> {
    const cursor = meta.value?.next
    const sameFilters = JSON.stringify(answered.value) === JSON.stringify(query.filters)
    if (opened === 0 || !cursor || !sameFilters) {
      more.value = `idle`
      return
    }
    const read = reads
    const current = () => read === reads && opened > 0
    const asked = query
    more.value = `loading`
    try {
      const result = await dependencies.read({ query: asked, limit: RUN_PAGE_SIZE, cursor })
      if (!current()) return
      if (result.ok) {
        const { runs: page, ...rest } = result.list
        const shown = new Set(runs.value?.map((run) => run.id))
        runs.value = [...runs.value ?? [], ...page.filter((run) => !shown.has(run.id))]
        meta.value = rest
        age.fresh()
        failure.value = null
        more.value = `idle`
        if (asked.filters.q || runs.value.length > RUN_PAGE_MAX) return
        // `LocalReads` writes a copy only through a read: this one answers with the list shown.
        const longer: EngineRunList = { ...rest, runs: runs.value }
        await device.through(READ_KEYS.engineRuns(JSON.stringify(asked)), async () => longer)
      } else more.value = `failed`
    } catch {
      if (current()) more.value = `failed`
    }
  }

  /** The page opened: read now, and on every refresh until the returned close runs. */
  function open(): () => void {
    opened++
    more.value = `idle`
    void load(RUN_PAGE_SIZE)
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  function reset(): void {
    reads++
    reading = false
    refreshing.value = false
    runs.value = null
    answered.value = NO_FILTERS
    meta.value = null
    age.reset()
    failure.value = null
    more.value = `idle`
  }

  return {
    runs,
    answered,
    meta,
    readAt,
    refreshing,
    failure,
    more,
    isOpen,
    refresh,
    setQuery,
    loadMore,
    open,
    reset,
  }
}

export type EngineRunsStore = ReturnType<typeof createEngineRunsStore>

/** The app's one Runs page store, over the device's copies. */
export const engineRunsStore = createEngineRunsStore(engineRunsHttp, localReads)
