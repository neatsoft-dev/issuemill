import { signal } from "@preact/signals"
import type { EngineRunList, RunListRow } from "@domain/engine"
import { apiFetch } from "./api.ts"

/** The API path of every run, as the Runs page lists them. */
export const ENGINE_RUNS_PATH = `/api/engine/runs`

/** One read's outcome: every run, or why they could not be read. */
export type EngineRunsRead = { ok: true; runs: RunListRow[] } | { ok: false; error: string }

/** What the store calls. Injected so tests need no network. */
export interface EngineRunsDependencies {
  read(): Promise<EngineRunsRead>
}

/** The read of `GET /api/engine/runs`. */
export const engineRunsHttp: EngineRunsDependencies = {
  read: async () => {
    const result = await apiFetch<EngineRunList>(ENGINE_RUNS_PATH, {})
    return result.ok
      ? { ok: true, runs: result.data.runs }
      : { ok: false, error: result.error.message }
  },
}

/**
 * The Runs page's state: the last read of every run (`null` until the first one arrives) and why
 * the last read failed. It reads only while the page is open (`open` returns the close), so a hint
 * that the mirror changed costs nothing on any other page. An answer older than a later read, or
 * one that arrives after the page closed or the person signed out, is dropped. A failed read keeps
 * the runs already shown.
 */
export function createEngineRunsStore(dependencies: EngineRunsDependencies = engineRunsHttp) {
  const runs = signal<RunListRow[] | null>(null)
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
      if (result.ok) {
        runs.value = result.runs
        error.value = null
      } else error.value = result.error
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
    runs.value = null
    error.value = null
  }

  return { runs, error, refresh, open, reset }
}

export type EngineRunsStore = ReturnType<typeof createEngineRunsStore>

/** The app's one Runs page store. */
export const engineRunsStore = createEngineRunsStore()
