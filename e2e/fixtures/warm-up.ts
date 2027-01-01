/** How many times the warm-up browses the app before it gives up. */
export const WARM_ATTEMPTS = 3

/**
 * How long one navigation or wait of the warm-up may take: matches the specs' navigation timeout.
 * At a load average of 64 on 16 CPUs a cold dev server's first compile of a page took longer than
 * 30 s in every attempt.
 */
export const WARM_TIMEOUT = 90_000

/**
 * How long the whole warm-up may take, from its first request. An attempt loads nine pages, and
 * each may wait `WARM_TIMEOUT` twice, so attempts alone could take far longer than any fixture
 * timeout. The warm-up stops itself at this deadline and says why; the fixture's own timeout sits
 * a little above it.
 */
export const WARM_BUDGET = 480_000

/**
 * Whether the warm-up starts another attempt after attempt `attempt` failed, `elapsed` ms after it
 * began: one is left, and so is the time one page may take.
 */
export function mayTryAgain(attempt: number, elapsed: number): boolean {
  return attempt < WARM_ATTEMPTS && WARM_BUDGET - elapsed >= WARM_TIMEOUT
}

/** One warm-up attempt's steps, on a context of type `C` such as a browser context. */
export interface WarmUpSteps<C> {
  open(): Promise<C>
  /** Browses the app in `context`; a throw fails the attempt. */
  browse(context: C): Promise<void>
  /** Closes `context`: after each attempt, and at the deadline so the attempt fails at once. */
  close(context: C): Promise<void>
}

/**
 * Makes warm-up attempts, each in a fresh context, until one succeeds or `mayTryAgain` says no;
 * then throws `warmUpFailure` with the last error. `elapsed` answers the ms since the warm-up
 * began. A failed attempt that may be made again is only warned about.
 */
export async function warmUpAttempts<C>(steps: WarmUpSteps<C>, elapsed: () => number) {
  for (let attempt = 1;; attempt++) {
    const context = await steps.open()
    // At the deadline the context closes, so whatever the attempt waits on fails at once.
    const deadline = setTimeout(
      () => void steps.close(context).catch(() => {}),
      Math.max(0, WARM_BUDGET - elapsed()),
    )
    try {
      await steps.browse(context)
      return
    } catch (error) {
      const spent = elapsed()
      if (!mayTryAgain(attempt, spent)) throw warmUpFailure(attempt, spent, error)
      const reason = errorText(error).split(`\n`)[0]
      console.warn(`warm-up attempt ${attempt} of ${WARM_ATTEMPTS} failed, again: ${reason}`)
    } finally {
      clearTimeout(deadline)
      await steps.close(context)
    }
  }
}

/** The whole message of `error`, every line of it, or the thrown value itself as text. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The warm-up's last error, which names a busy machine as the likely cause and the way out. It
 * keeps the whole of `last`: the page errors, requests and console that `gotoApp` added to it.
 */
export function warmUpFailure(attempts: number, elapsed: number, last: unknown): Error {
  return new Error(
    `The dev server's warm-up failed after ${attempts} of ${WARM_ATTEMPTS} attempts in ` +
      `${Math.round(elapsed / 1000)} s (its limit is ${WARM_BUDGET / 1000} s, ` +
      `${WARM_TIMEOUT / 1000} s per page). A busy machine makes Vite's first compile of a page ` +
      `this slow: run again when the load falls, or with E2E_SPA=built, which compiles nothing.` +
      `\nThe last attempt: ${errorText(last)}`,
  )
}
