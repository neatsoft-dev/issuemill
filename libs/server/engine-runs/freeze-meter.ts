/**
 * How long the machine kept this process frozen (`systemctl --user freeze`), so a run's time limits
 * can leave it out (docs/engine-runs.md). A frozen process makes no calls, so a long gap between two
 * calls was a freeze.
 *
 * @module
 */
import { FREEZE_GAP_MS } from "./run.ts"

/**
 * A meter of frozen time, starting at this call. Each call of the answer compares `now` with the call
 * before: a gap longer than {@link FREEZE_GAP_MS} is added whole, a smaller or negative one adds
 * nothing. It answers the total in ms. Call it at least every few seconds, and at each use.
 */
export function freezeMeter(now: () => Date): () => number {
  let last = now().getTime()
  let total = 0
  return () => {
    const at = now().getTime()
    if (at - last > FREEZE_GAP_MS) total += at - last
    last = at
    return total
  }
}
