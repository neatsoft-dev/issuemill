/**
 * Codex 0.179.0 session files for the tests of `codex-refusal.ts`, shaped on a refused session
 * recorded on the engine's host, with made-up ids.
 *
 * @module
 */
const line = (value: unknown) => `${JSON.stringify(value)}\n`

const meta = line({ type: `session_meta`, payload: { id: `0190a000-0000-7000-8000-00000000c0de` } })

/** The message of a refusal at the usage limit, ending in `again`, such as `at 4:59 AM.`. */
export const limitMessage = (again: string) =>
  `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more ` +
  `credits or try again ${again}`

/** A finished turn at `at`, with `error` when it failed. */
export const taskComplete = (at: Date, error?: unknown) =>
  line({
    timestamp: at.toISOString(),
    ordinal: 16,
    type: `event_msg`,
    payload: {
      type: `task_complete`,
      root_turn_id: `0190a000-0000-7000-8000-000000000001`,
      turn_id: `0190a000-0000-7000-8000-000000000001`,
      last_agent_message: null,
      ...(error === undefined ? {} : { error }),
      started_at: Math.floor(at.getTime() / 1000) - 2,
      completed_at: Math.floor(at.getTime() / 1000),
      duration_ms: 2122,
    },
  })

/** A session whose turn at `at` the usage limit refused, saying to try `again`. */
export const refusedSession = (at: Date, again: string) =>
  meta + taskComplete(at, {
    message: limitMessage(again),
    codex_error_info: `usage_limit_exceeded`,
  })

/** A session whose turn at `at` ended well. */
export const doneSession = (at: Date) => meta + taskComplete(at)

/** A session that failed at `at` for another reason. */
export const failedSession = (at: Date) =>
  meta + taskComplete(at, { message: `stream disconnected`, codex_error_info: `other` })

/** A session still running, or cut off: no turn has finished. */
export const runningSession = () =>
  meta + line({ type: `event_msg`, payload: { type: `task_started` } })

/**
 * The path of a session file under `codexHomeDir`, in the day folder of `day` (`2026/12/26`) and
 * started at `time` (`05-34-00`).
 */
export const rollout = (codexHomeDir: string, day: string, time: string) =>
  `${codexHomeDir}/sessions/${day}/rollout-${
    day.replaceAll(`/`, `-`)
  }T${time}-0190a000-0000-7000-8000-00000000c0de.jsonl`
