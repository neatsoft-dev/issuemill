import { signal } from "@preact/signals"
import { type EngineRunPage, type RunStop, type WaitingAnswer, waitingKey } from "@domain/engine"
import { ReadRefused } from "@spy4x/realtime/read-cache"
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

/** The API path of one run's page. */
export const engineRunPath = (id: string): string => `/api/engine/runs/${encodeURIComponent(id)}`

/** One read's outcome: the run, no such run, or why it could not be read. */
export type EngineRunRead =
  | { ok: true; run: EngineRunPage }
  | { ok: false; missing: true; status?: number; code?: string }
  | (EngineReadFailure & { missing?: false })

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
      ? { ok: false, missing: true, status: result.status, code: result.error.code }
      : readFailure(result)
  },
}

/**
 * A run page's state: the last read of the open run (`null` until the first one arrives), why the
 * last read failed (`failure`: refused or unreachable), when the device's copy shown was taken
 * (`readAt`, `null` while the run shown is the server's answer), and the id when the mirror holds
 * no such run. It reads only while a run's page
 * is open (`open` returns the close), so a hint that the mirror changed costs nothing on any other
 * page. An answer older than a later read, for another run, or one that arrives after the page
 * closed or the person signed out, is dropped. A failed read keeps the run already shown, unless the
 * server refused this person. The device keeps each run's last answer; it shows at once while no
 * run is shown, until the server's answer replaces it.
 */
export function createEngineRunStore(
  dependencies: EngineRunDependencies = engineRunHttp,
  device: LocalReads = noLocalReads,
) {
  const run = signal<EngineRunPage | null>(null)
  const failure = signal<ReadFailure | null>(null)
  const age = createDataAge()
  // When the device's copy shown was taken (ISO); `null` while fresh or within the grace period.
  const readAt = age.readAt
  const refreshing = signal(false)
  const missing = signal<string | null>(null)
  let openId: string | null = null
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0

  async function refresh(): Promise<void> {
    const id = openId
    if (!isOpen() || id === null) return
    const read = ++reads
    const startedAt = Date.now()
    const current = () => read === reads && opened > 0 && openId === id
    refreshing.value = true
    try {
      const answer = await device.through(
        READ_KEYS.engineRun(id),
        async () => {
          const result = await dependencies.read(id)
          if (result.ok) return result.run
          if (result.missing) throw new ReadRefused(result, result.status ?? 404, result.code)
          return refusedRead(result)
        },
        (copy) => {
          if (!current() || (copy && run.value !== null)) return false
          run.value = copy?.value ?? null
          if (copy) age.copied(copy.savedAt)
          else age.reset()
        },
      )
      if (!current()) return
      if (answer.fresh) {
        run.value = answer.value
        age.fresh()
      } else if (run.value === null) {
        run.value = answer.value
        age.copied(answer.savedAt)
      } else age.failed(startedAt)
      failure.value = null
      missing.value = null
    } catch (cause) {
      if (!current()) return
      if (cause instanceof ReadRefused && (cause.failure as { missing?: boolean }).missing) {
        run.value = null
        age.reset()
        failure.value = null
        missing.value = id
        return
      }
      failure.value = failureOf(cause)
      if (failure.value === `refused`) {
        run.value = null
        age.reset()
      } else if (run.value !== null) age.failed(startedAt)
    } finally {
      if (current()) refreshing.value = false
    }
  }

  /** The page of run `id` opened: read now, and on every refresh until the returned close runs. */
  function open(id: string): () => void {
    if (openId !== id) {
      // Another run's page: drop what the last one showed, so it never stands in for this one.
      reads++
      refreshing.value = false
      run.value = null
      age.reset()
      failure.value = null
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
    refreshing.value = false
    openId = null
    run.value = null
    age.reset()
    failure.value = null
    missing.value = null
  }

  return {
    run,
    readAt,
    refreshing,
    failure,
    missing,
    isOpen,
    refresh,
    open,
    applyStop,
    applyAnswer,
    reset,
  }
}

export type EngineRunStore = ReturnType<typeof createEngineRunStore>

/** The app's one run page store, over the device's copies. */
export const engineRunStore = createEngineRunStore(engineRunHttp, localReads)
