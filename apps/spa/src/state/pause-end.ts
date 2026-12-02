/**
 * Reads again when a timed pause ends while its page is open (spy4x/ringmaster#565): the server
 * sends no hint at that moment, so the page would keep showing the pause until a reload.
 *
 * @module
 */
import { effect, type ReadonlySignal } from "@preact/signals"

/** How long after the end the read waits, so a clock slightly ahead of this one has ended it too. */
export const PAUSE_END_SLACK_MS = 1_000

/** The longest wait `setTimeout` keeps; a later end schedules nothing, no page stays open so long. */
const MAX_WAIT_MS = 2 ** 31 - 1

/**
 * While the returned stop has not run, calls `ended` once at `until` (an ISO time) plus
 * {@link PAUSE_END_SLACK_MS}. A new end replaces the wait; `null` or `undefined` cancels it. An end
 * already called for is not called for again, so a read that still shows it schedules no loop.
 */
export function watchPauseEnd(
  until: ReadonlySignal<string | null | undefined>,
  ended: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let called: string | null = null
  const stop = effect(() => {
    const end = until.value
    clearTimeout(timer)
    timer = undefined
    if (end == null || end === called) return
    const wait = Math.max(0, Date.parse(end) - Date.now() + PAUSE_END_SLACK_MS)
    if (!(wait <= MAX_WAIT_MS)) return
    timer = setTimeout(() => {
      timer = undefined
      called = end
      ended()
    }, wait)
  })
  return () => {
    stop()
    clearTimeout(timer)
    timer = undefined
  }
}
