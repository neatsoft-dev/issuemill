import { effect, type ReadonlySignal, signal, untracked } from "@preact/signals"

/** How long a live page keeps quiet after losing the server before showing how old its data is. */
export const DATA_AGE_ALLOWANCE_MS = 60_000

const socketClosedAt = signal<number | null>(null)
const hiddenSkippedAt = signal<number | null>(null)
const recheckTick = signal(0)
const deviceOnline = signal(true)

/** Records when the realtime socket transitioned from open to not-open. */
export function recordSocketClosed(at: number = Date.now()): void {
  if (socketClosedAt.value === null) socketClosedAt.value = at
}

/** Clears the recorded socket close time when the socket opens again. */
export function clearSocketClosed(): void {
  socketClosedAt.value = null
}

/** Records when a hidden tab skipped an engine read. */
export function recordHiddenSkipped(at: number = Date.now()): void {
  hiddenSkippedAt.value = at
}

/** Clears the recorded hidden-tab skip time on sign-out or session reset. */
export function clearHiddenSkipped(): void {
  hiddenSkippedAt.value = null
}

/** Re-evaluates every live page's data age against the current time. */
export function recheckDataAge(): void {
  recheckTick.value++
}

/** Clears shared loss timestamps, as stopping the session's changes does. */
export function resetDataAgeLosses(): void {
  socketClosedAt.value = null
  hiddenSkippedAt.value = null
}

/** Updates the device's online state shared with every engine store's data-age tracker. */
export function setDeviceOnline(online: boolean): void {
  deviceOnline.value = online
}

export interface DataAgeLosses {
  socketClosedAt: ReadonlySignal<number | null>
  hiddenSkippedAt: ReadonlySignal<number | null>
}

export interface DataAgeOptions {
  now?: () => number
  online?: ReadonlySignal<boolean>
  losses?: DataAgeLosses
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void
}

/**
 * Tracks when a store's shown data counts as behind (`readAt` ISO string, or `null` while fresh
 * or still inside the {@link DATA_AGE_ALLOWANCE_MS} allowance).
 *
 * - Empty: `readAt` is `null`.
 * - Opened over a saved copy: behind immediately with `savedAt`.
 * - Live (has received a fresh server answer): stays `null` for 60 s after the earliest loss
 *   (socket close, hidden-tab skip, or failed read start) that happened at or after `freshAt`,
 *   unless the device is offline, which shows `readAt` immediately.
 */
export function createDataAge(options: DataAgeOptions = {}) {
  const now = options.now ?? (() => Date.now())
  const online = options.online ?? deviceOnline
  const losses = options.losses ?? { socketClosedAt, hiddenSkippedAt }
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id))

  const readAt = signal<string | null>(null)
  let mode: `empty` | `copied` | `live` = `empty`
  let copiedAt: number | null = null
  let freshAt = 0
  let hiddenLostAt: number | null = null
  let failedReadStartedAt: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
  }

  function evaluate(isOnline: boolean, sock: number | null, skip: number | null): void {
    cancelTimer()
    if (mode === `empty`) {
      readAt.value = null
      return
    }
    if (mode === `copied`) {
      readAt.value = copiedAt === null ? null : new Date(copiedAt).toISOString()
      return
    }
    if (skip === null) {
      hiddenLostAt = null
    } else if (skip >= freshAt) {
      hiddenLostAt = hiddenLostAt === null ? skip : Math.min(hiddenLostAt, skip)
    }
    const candidates: number[] = []
    if (sock !== null && sock >= freshAt) candidates.push(sock)
    if (hiddenLostAt !== null && hiddenLostAt >= freshAt) candidates.push(hiddenLostAt)
    if (failedReadStartedAt !== null && failedReadStartedAt >= freshAt) {
      candidates.push(failedReadStartedAt)
    }
    const lostAt = candidates.length > 0 ? Math.min(...candidates) : null

    if (!isOnline) {
      readAt.value = new Date(lostAt ?? freshAt).toISOString()
      return
    }
    if (lostAt === null) {
      readAt.value = null
      return
    }
    const elapsed = now() - lostAt
    if (elapsed >= DATA_AGE_ALLOWANCE_MS) {
      readAt.value = new Date(lostAt).toISOString()
      return
    }
    readAt.value = null
    timer = setTimer(() => {
      timer = null
      evaluate(online.peek(), losses.socketClosedAt.peek(), losses.hiddenSkippedAt.peek())
    }, DATA_AGE_ALLOWANCE_MS - elapsed)
  }

  const stop = effect(() => {
    const isOnline = online.value
    const sock = losses.socketClosedAt.value
    const skip = losses.hiddenSkippedAt.value
    void recheckTick.value
    untracked(() => evaluate(isOnline, sock, skip))
  })

  function reevaluate(): void {
    evaluate(online.peek(), losses.socketClosedAt.peek(), losses.hiddenSkippedAt.peek())
  }

  /** Marks the shown rows as freshly answered by the server now. */
  function fresh(): void {
    mode = `live`
    copiedAt = null
    freshAt = now()
    hiddenLostAt = null
    failedReadStartedAt = null
    reevaluate()
  }

  /** Marks the shown rows as coming from a saved copy taken at `savedAt`. */
  function copied(savedAt: number | null): void {
    mode = `copied`
    copiedAt = savedAt
    hiddenLostAt = null
    failedReadStartedAt = null
    reevaluate()
  }

  /** Records a failed read that started at `startedAt` while rows are already shown. */
  function failed(startedAt: number = now()): void {
    if (mode !== `live`) return
    failedReadStartedAt = failedReadStartedAt === null
      ? startedAt
      : Math.min(failedReadStartedAt, startedAt)
    reevaluate()
  }

  /** Clears shown data state and cancels any pending allowance timer. */
  function reset(): void {
    mode = `empty`
    copiedAt = null
    freshAt = 0
    hiddenLostAt = null
    failedReadStartedAt = null
    cancelTimer()
    readAt.value = null
  }

  function dispose(): void {
    stop()
    cancelTimer()
  }

  return { readAt, fresh, copied, failed, reset, dispose }
}
