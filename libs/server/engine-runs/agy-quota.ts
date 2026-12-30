/** Antigravity's usage command reports separate weekly model pools without a turn. */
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

/**
 * The host selects a verified login and must stop the child on abort. A failed read returns
 * null without command output. A successful response can lack either or both weekly windows.
 */
export async function readAgyQuota(
  exec: (argv: string[], signal: AbortSignal) => Promise<{ success: boolean; output: string }>,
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
    if (!result?.success || result.output.length > 64 * 1024) return null
    const response = parse(result.output)
    if (!Usage.allows(response)) return null
    const buckets = response.command.data.groups.flatMap((group) => group.buckets)
    const now = Date.now()
    return {
      gemini: weekly(buckets, `gemini-weekly`, now),
      "3p": weekly(buckets, `3p-weekly`, now),
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
