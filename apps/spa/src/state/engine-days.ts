import { signal } from "@preact/signals"
import type { DailyDigestPage } from "@domain/engine"
import { createReadLifetime } from "@spy4x/realtime/read-cache"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { createDataAge } from "./data-age.ts"
import { type EngineReadFailure, failedRead, readFailure, refusedRead } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of one calendar day's structured digest page. */
export function engineDayPath(date: string, group: string | null = null): string {
  const base = `/api/engine/days/${encodeURIComponent(date)}`
  return group === null ? base : `${base}?${new URLSearchParams({ group })}`
}

/** One read's outcome: the Day page, or why it could not be read. */
export type EngineDayRead = { ok: true; page: DailyDigestPage } | EngineReadFailure

/** What the store calls. Injected so tests need no network. */
export interface EngineDayDependencies {
  read(date: string, group: string | null): Promise<EngineDayRead>
}

/** The read of `GET /api/engine/days/:date`, optionally scoped to a group. */
export const engineDayHttp: EngineDayDependencies = {
  read: async (date, group) => {
    const result = await apiFetch<DailyDigestPage>(engineDayPath(date, group), {})
    return result.ok ? { ok: true, page: result.data } : readFailure(result)
  },
}

/**
 * The Day page's state: mirrors {@link createEngineSpendStore} so switching the active group
 * immediately clears and isolates the device cache (zero cross-group leaks), late responses from
 * an earlier date or group are dropped, and `404` with an API error code (such as `not_found`
 * with reason `GROUP_NOT_FOUND`) clears any shown copy.
 */
export function createEngineDayStore(
  dependencies: EngineDayDependencies = engineDayHttp,
  device: LocalReads = noLocalReads,
) {
  const page = signal<DailyDigestPage | null>(null)
  const age = createDataAge()
  const readAt = age.readAt
  const refreshing = signal(false)
  const error = signal<string | null>(null)
  let date: string | null = null
  let group: string | null = null
  let key: string | null = null
  let shown: string | null = null
  const lifetime = createReadLifetime()
  const isOpen = () => lifetime.isOpen

  async function refresh(): Promise<void> {
    if (!isOpen() || key === null || date === null) return
    const current = lifetime.begin()
    const startedAt = Date.now()
    const askedDate = date
    const askedGroup = group
    const askedKey = key
    refreshing.value = true
    try {
      const answer = await device.through(
        askedKey,
        async () => {
          const result = await dependencies.read(askedDate, askedGroup)
          if (!current()) throw new Error(`Day refresh cancelled`)
          return result.ok ? result.page : refusedRead(result)
        },
        (copy) => {
          if (!current() || (copy && shown === askedKey)) return false
          page.value = copy?.value ?? null
          if (copy) age.copied(copy.savedAt)
          else age.reset()
          shown = copy ? askedKey : null
        },
      )
      if (!current()) return
      if (answer.fresh) {
        page.value = answer.value
        age.fresh()
        shown = askedKey
      } else if (shown !== askedKey) {
        page.value = answer.value
        age.copied(answer.savedAt)
        shown = askedKey
      } else age.failed(startedAt)
      error.value = null
    } catch (cause) {
      if (!current()) return
      const failed = failedRead(cause)
      if (failed.refused) {
        page.value = null
        age.reset()
        shown = null
      } else if (shown === askedKey) age.failed(startedAt)
      error.value = failed.error
    } finally {
      if (current()) refreshing.value = false
    }
  }

  /**
   * Opens the Day page on `askedDate` and `selected` group (`null`: all groups in scope).
   * Switching group clears shown data immediately so another group's cache never leaks.
   */
  function open(askedDate: string, selected: string | null = null): () => void {
    const close = lifetime.open()
    if (group !== selected) reset()
    group = selected
    const next = READ_KEYS.engineDay(askedDate, selected)
    if (key !== next) {
      page.value = null
      age.reset()
      shown = null
      error.value = null
    }
    key = next
    date = askedDate
    void refresh()
    return close
  }

  function reset(): void {
    lifetime.invalidate()
    refreshing.value = false
    date = null
    group = null
    key = null
    shown = null
    page.value = null
    age.reset()
    error.value = null
  }

  return { page, readAt, refreshing, error, isOpen, refresh, open, reset }
}

export type EngineDayStore = ReturnType<typeof createEngineDayStore>

/** The app's one Day page store, over the device's copies. */
export const engineDayStore = createEngineDayStore(engineDayHttp, localReads)
