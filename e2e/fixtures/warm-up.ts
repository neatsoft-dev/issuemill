/** How many times the warm-up browses the app before it gives up. */
export const WARM_ATTEMPTS = 3

/**
 * How long one navigation or wait of the warm-up may take: three times the specs' 30 s. At a load
 * average of 64 on 16 CPUs a cold dev server's first compile of a page took longer than 30 s in
 * every attempt.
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
