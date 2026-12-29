import { signal } from "@preact/signals"
import type { EngineSpend } from "@domain/engine"
import type { DateRange } from "@spy4x/time/date"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import {
  copyTime,
  type EngineReadFailure,
  failedRead,
  readFailure,
  refusedRead,
} from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of the Spend page's read. */
export const ENGINE_SPEND_PATH = `/api/engine/spend`

/** One read's outcome: the Spend page, or why it could not be read. */
export type EngineSpendRead = { ok: true; spend: EngineSpend } | EngineReadFailure

/** What the store calls. Injected so tests need no network. */
export interface EngineSpendDependencies {
  /** Reads `range`, or the current month in the engine's zone for `null`. */
  read(range: DateRange | null): Promise<EngineSpendRead>
}

/**
 * The address of the read of `range`: `?from=…&to=…`, or no query for the current month (`null`),
 * which the engine picks in its own zone.
 */
export function engineSpendPath(range: DateRange | null): string {
  if (range === null) return ENGINE_SPEND_PATH
  return `${ENGINE_SPEND_PATH}?${new URLSearchParams({ from: range.from, to: range.to })}`
}

/** The read of `GET /api/engine/spend`, with the range's days or none. */
export const engineSpendHttp: EngineSpendDependencies = {
  read: async (range) => {
    const result = await apiFetch<EngineSpend>(engineSpendPath(range), {})
    return result.ok ? { ok: true, spend: result.data } : readFailure(result)
  },
}

/** The device-copy key of an ask: a range of days, or the current month (`null`). */
const keyOf = (range: DateRange | null) =>
  range === null ? READ_KEYS.engineSpendCurrent : READ_KEYS.engineSpend(range.from, range.to)

/**
 * The Spend page's state: the last read (`null` until the first arrives; its `range` says which
 * days it covers) and why the last read failed. It reads only while the page is open (`open`
 * returns the close), for what the page last asked: a range of days, or the current month in the
 * engine's zone (`null`). An answer older than a later read, or one that arrives after the page
 * closed or the person signed out, is dropped. A failed read keeps what is shown, unless the
 * server refused this person. The device's last copy of the ask shows at once unless an answer to
 * the same ask is shown, until the server's answer replaces it.
 */
export function createEngineSpendStore(
  dependencies: EngineSpendDependencies = engineSpendHttp,
  device: LocalReads = noLocalReads,
) {
  const spend = signal<EngineSpend | null>(null)
  const readAt = signal<string | null>(null)
  const error = signal<string | null>(null)
  let range: DateRange | null = null
  /** The key of the open ask; `null` before the page opens. */
  let key: string | null = null
  /** The key of the ask whose spend, or copy, is shown. */
  let shown: string | null = null
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0

  async function refresh(): Promise<void> {
    if (!isOpen() || key === null) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    const asked = range
    const askedKey = key
    try {
      const answer = await device.through(
        askedKey,
        async () => {
          const result = await dependencies.read(asked)
          return result.ok ? result.spend : refusedRead(result)
        },
        (copy) => {
          if (!current() || (copy && shown === askedKey)) return false
          spend.value = copy?.value ?? null
          readAt.value = copy ? copyTime(copy) : null
          shown = copy ? askedKey : null
        },
      )
      if (!current()) return
      spend.value = answer.value
      readAt.value = copyTime(answer)
      shown = askedKey
      error.value = null
    } catch (cause) {
      if (!current()) return
      const failed = failedRead(cause)
      if (failed.refused) {
        spend.value = null
        readAt.value = null
        shown = null
      }
      error.value = failed.error
    }
  }

  /**
   * The page opened on `asked`, a range or the current month (`null`), or moved to it: read now,
   * and on every refresh until the returned close runs. A failure of another ask's read no longer
   * applies.
   */
  function open(asked: DateRange | null): () => void {
    opened++
    const next = keyOf(asked)
    if (key !== next) error.value = null
    key = next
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
    key = null
    shown = null
    spend.value = null
    readAt.value = null
    error.value = null
  }

  return { spend, readAt, error, isOpen, refresh, open, reset }
}

export type EngineSpendStore = ReturnType<typeof createEngineSpendStore>

/** The app's one Spend page store, over the device's copies. */
export const engineSpendStore = createEngineSpendStore(engineSpendHttp, localReads)
