import { signal } from "@preact/signals"
import type { EngineSpend } from "@domain/engine"
import type { DateRange } from "@spy4x/time/date"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { type EngineReadFailure, failedRead, readFailure, refusedRead } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of the Spend page's read. */
export const ENGINE_SPEND_PATH = `/api/engine/spend`

/** One read's outcome: the Spend page, or why it could not be read. */
export type EngineSpendRead = { ok: true; spend: EngineSpend } | EngineReadFailure

/** What the store calls. Injected so tests need no network. */
export interface EngineSpendDependencies {
  read(range: DateRange): Promise<EngineSpendRead>
}

/** The read of `GET /api/engine/spend?from=…&to=…`. */
export const engineSpendHttp: EngineSpendDependencies = {
  read: async ({ from, to }) => {
    const query = new URLSearchParams({ from, to })
    const result = await apiFetch<EngineSpend>(`${ENGINE_SPEND_PATH}?${query}`, {})
    return result.ok ? { ok: true, spend: result.data } : readFailure(result)
  },
}

/**
 * The Spend page's state: the last read (`null` until the first arrives; its `range` says which
 * days it covers) and why the last read failed. It reads only while the page is open (`open`
 * returns the close), for the range the page last asked for. An answer older than a later read,
 * or one that arrives after the page closed or the person signed out, is dropped. A failed read
 * keeps what is shown, unless the server refused this person. The device's last copy of the range
 * shows at once while what is shown covers other days, until the server's answer replaces it.
 */
export function createEngineSpendStore(
  dependencies: EngineSpendDependencies = engineSpendHttp,
  device: LocalReads = noLocalReads,
) {
  const spend = signal<EngineSpend | null>(null)
  const error = signal<string | null>(null)
  let range: DateRange | null = null
  let opened = 0
  let reads = 0

  async function refresh(): Promise<void> {
    if (opened === 0 || range === null) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    const asked = range
    const covers = () => spend.value?.range.from === asked.from && spend.value.range.to === asked.to
    try {
      const answer = await device.through(
        READ_KEYS.engineSpend(asked.from, asked.to),
        async () => {
          const result = await dependencies.read(asked)
          return result.ok ? result.spend : refusedRead(result)
        },
        (copy) => {
          if (!current() || (copy && covers())) return false
          spend.value = copy?.value ?? null
        },
      )
      if (!current()) return
      spend.value = answer.value
      error.value = null
    } catch (cause) {
      if (!current()) return
      const failed = failedRead(cause)
      if (failed.refused) spend.value = null
      error.value = failed.error
    }
  }

  /**
   * The page opened on `asked`, or moved to it: read now, and on every refresh until the returned
   * close runs. A failure of another range's read no longer applies.
   */
  function open(asked: DateRange): () => void {
    opened++
    if (range?.from !== asked.from || range.to !== asked.to) error.value = null
    range = asked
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
    range = null
    spend.value = null
    error.value = null
  }

  return { spend, error, refresh, open, reset }
}

export type EngineSpendStore = ReturnType<typeof createEngineSpendStore>

/** The app's one Spend page store, over the device's copies. */
export const engineSpendStore = createEngineSpendStore(engineSpendHttp, localReads)
