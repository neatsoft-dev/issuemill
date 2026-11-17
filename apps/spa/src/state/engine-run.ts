import { signal } from "@preact/signals"
import { type EngineRunPage, type RunStop, type WaitingAnswer, waitingKey } from "@domain/engine"
import { apiFetch } from "./api.ts"

/** The API path of one run's page. */
export const engineRunPath = (id: string): string => `/api/engine/runs/${encodeURIComponent(id)}`

/** One read's outcome: the run, no such run, or why it could not be read. */
export type EngineRunRead =
  | { ok: true; run: EngineRunPage }
  | { ok: false; missing: true }
  | { ok: false; missing?: false; error: string }

/** What the store calls. Injected so tests need no network. */
export interface EngineRunDependencies {
  read(id: string): Promise<EngineRunRead>
}

/** The read of `/api/engine/runs/:id`; a 404 is a run the mirror does not hold. */
export const engineRunHttp: EngineRunDependencies = {
  read: async (id) => {
    const result = await apiFetch<EngineRunPage>(engineRunPath(id), {})
    if (result.ok) return { ok: true, run: result.data }
    return result.status === 404
      ? { ok: false, missing: true }
      : { ok: false, error: result.error.message }
  },
}

/**
 * A run page's state: the last read of the open run (`null` until the first one arrives), why the
 * last read failed, and the id when the mirror holds no such run. It reads only while a run's page
 * is open (`open` returns the close), so a hint that the mirror changed costs nothing on any other
 * page. An answer older than a later read, for another run, or one that arrives after the page
 * closed or the person signed out, is dropped. A failed read keeps the run already shown.
 */
export function createEngineRunStore(dependencies: EngineRunDependencies = engineRunHttp) {
  const run = signal<EngineRunPage | null>(null)
  const error = signal<string | null>(null)
  const missing = signal<string | null>(null)
  let openId: string | null = null
  let opened = 0
  let reads = 0

  async function refresh(): Promise<void> {
    const id = openId
    if (opened === 0 || id === null) return
    const read = ++reads
    const current = () => read === reads && opened > 0 && openId === id
    try {
      const result = await dependencies.read(id)
      if (!current()) return
      if (result.ok) {
        run.value = result.run
        error.value = null
        missing.value = null
      } else if (result.missing) {
        run.value = null
        error.value = null
        missing.value = id
      } else {
        error.value = result.error
      }
    } catch (cause) {
      if (current()) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  /** The page of run `id` opened: read now, and on every refresh until the returned close runs. */
  function open(id: string): () => void {
    if (openId !== id) {
      // Another run's page: drop what the last one showed, so it never stands in for this one.
      reads++
      run.value = null
      error.value = null
      missing.value = null
    }
    openId = id
    opened++
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  /**
   * Shows the stop the API just confirmed on run `id`, if its page is the one shown, without
   * waiting for the next read. A read already on its way may predate the stop, so it is dropped.
   */
  function applyStop(id: string, stop: RunStop): void {
    const current = run.peek()
    if (current?.id !== id) return
    reads++
    run.value = { ...current, stop }
  }

  /**
   * Puts `answer` on the shown run's "Needs you" row of `key` (`null` takes it off), without
   * waiting for the next read; a read already on its way may predate it, so it is dropped.
   */
  function applyAnswer(key: string, answer: WaitingAnswer | null): void {
    const current = run.peek()
    if (!current?.needsYou.some((row) => waitingKey(row) === key)) return
    reads++
    const needsYou = current.needsYou.map((row) =>
      waitingKey(row) === key ? { ...row, answer } : row
    )
    run.value = { ...current, needsYou }
  }

  function reset(): void {
    reads++
    openId = null
    run.value = null
    error.value = null
    missing.value = null
  }

  return { run, error, missing, refresh, open, applyStop, applyAnswer, reset }
}

export type EngineRunStore = ReturnType<typeof createEngineRunStore>

/** The app's one run page store. */
export const engineRunStore = createEngineRunStore()
