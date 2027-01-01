/**
 * {@link beforeDeadline}, apart from rescue.ts: scratch-tree.ts needs it, and rescue.ts reads each
 * provider's log through `agentFor`, whose modules import scratch-tree.ts in turn.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"

/**
 * The result of `start`, or `null` when the deadline cut it off. It answers at the deadline even
 * while a hook still runs: aborting kills git, but the hook's children keep git's output pipe open,
 * and the command's result waits for that pipe to close.
 */
export function beforeDeadline(
  signal: AbortSignal,
  start: () => Promise<RunCommandResult>,
): Promise<RunCommandResult | null> {
  if (signal.aborted) return Promise.resolve(null)
  return Promise.race([
    start(),
    new Promise<null>((resolve) =>
      signal.addEventListener(`abort`, () => resolve(null), { once: true })
    ),
  ])
}
