/** Antigravity's usage command reports separate weekly model pools without a turn. */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { type } from "arktype"
import { parse } from "./lines.ts"
import type { UsageWindow } from "./usage.ts"

const Usage = type({
  status: `'SUCCESS'`,
  num_turns: `0`,
  command: { name: `'usage'`, data: { groups: type({ buckets: `unknown[]` }).array() } },
})
const Identified = type({ id: `string` })
const Weekly = type({
  window: `'weekly'`,
  remaining_fraction: `0 <= number <= 1`,
  reset_time: type(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/).or(`null`),
})

/** Each known id must occur exactly once, even across groups. */
function weekly(buckets: unknown[], id: string, now: number): UsageWindow | null {
  const matches = buckets.filter((bucket) => Identified.allows(bucket) && bucket.id === id)
  if (matches.length !== 1 || !Weekly.allows(matches[0])) return null
  const { reset_time, remaining_fraction } = matches[0]
  const resetsAt = reset_time === null ? null : new Date(reset_time)
  // Reject impossible calendar dates that Date silently rolls forward.
  if (
    resetsAt &&
    (!(resetsAt.getTime() > now) || resetsAt.toISOString() !== reset_time?.replace(`Z`, `.000Z`))
  ) return null
  return { percent: Math.round((1 - remaining_fraction) * 10_000) / 100, resetsAt }
}

const failed = (reason: string) => ({ success: false as const, error: `agy ${reason}` })

/**
 * The host selects a verified login and must stop the child on abort. A failed read says why in our
 * words, without command output. A reading can lack one weekly window. Rejects when `exec` does.
 */
export async function readAgyQuota(
  exec: (
    argv: string[],
    signal: AbortSignal,
  ) => Promise<Pick<RunCommandResult, `success` | `code` | `stdout` | `error`>>,
) {
  const controller = new AbortController()
  const deadline = Promise.withResolvers<null>()
  const timer = setTimeout(() => {
    deadline.resolve(null)
    controller.abort()
  }, 15_000)
  try {
    const result = await Promise.race([
      exec([`agy`, `usage`, `--json`], controller.signal),
      deadline.promise,
    ])
    if (!result) return failed(`timed out after 15 s`)
    // `error` is set only when the program could not be started. Its text is never passed on.
    if (result.error !== undefined) return failed(`could not start`)
    if (!result.success) return failed(`failed with exit code ${result.code}`)
    const response = result.stdout.length > 64 * 1024 ? null : parse(result.stdout)
    if (!Usage.allows(response)) return failed(`printed an unexpected reply`)
    const buckets = response.command.data.groups.flatMap((group) => group.buckets)
    const now = Date.now()
    const output = {
      gemini: weekly(buckets, `gemini-weekly`, now),
      "3p": weekly(buckets, `3p-weekly`, now),
    }
    if (!output.gemini && !output["3p"]) return failed(`printed no weekly usage`)
    return { success: true as const, output }
  } finally {
    clearTimeout(timer)
  }
}
