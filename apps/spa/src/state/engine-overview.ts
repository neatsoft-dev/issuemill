import { signal } from "@preact/signals"
import type { EngineOverview } from "@domain/engine"
import { apiFetch } from "./api.ts"

/** The API path of the overview of the old engine's projects. */
export const ENGINE_OVERVIEW_PATH = `/api/engine/overview`

/** One read's outcome: the overview, or why it could not be read. */
export type EngineOverviewRead = { ok: true; overview: EngineOverview } | {
  ok: false
  error: string
}

/** What the store calls. Injected so tests need no network. */
export interface EngineOverviewDependencies {
  read(): Promise<EngineOverviewRead>
}

/** The read of `/api/engine/overview`, the operator's own route. */
export const engineOverviewHttp: EngineOverviewDependencies = {
  read: async () => {
    const result = await apiFetch<EngineOverview>(ENGINE_OVERVIEW_PATH, {})
    return result.ok
      ? { ok: true, overview: result.data }
      : { ok: false, error: result.error.message }
  },
}

/**
 * The dashboard's state: the last overview read (`null` until the first one arrives) and why the
 * last read failed. It reads only while the page is open (`open` returns the close), so a hint that
 * the mirror changed costs nothing on any other page. An answer older than a later read, or one
 * that arrives after the page closed or the person signed out, is dropped.
 */
export function createEngineOverviewStore(
  dependencies: EngineOverviewDependencies = engineOverviewHttp,
) {
  const overview = signal<EngineOverview | null>(null)
  const error = signal<string | null>(null)
  let opened = 0
  let reads = 0

  async function refresh(): Promise<void> {
    if (opened === 0) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    try {
      const result = await dependencies.read()
      if (!current()) return
      if (result.ok) overview.value = result.overview
      error.value = result.ok ? null : result.error
    } catch (cause) {
      if (current()) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  /** The page opened: read now, and on every refresh until the returned close runs. */
  function open(): () => void {
    opened++
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  function reset(): void {
    reads++
    overview.value = null
    error.value = null
  }

  return { overview, error, refresh, open, reset }
}

export type EngineOverviewStore = ReturnType<typeof createEngineOverviewStore>

/** The app's one dashboard store. */
export const engineOverviewStore = createEngineOverviewStore()
