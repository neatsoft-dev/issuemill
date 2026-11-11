/**
 * The status a run ends with, from what systemd, the CLI and the stop events say.
 *
 * @module
 */
import { RunStatus } from "./run.ts"

const ANSWER_STATUS: Record<string, RunStatus> = {
  done: RunStatus.Done,
  parked: RunStatus.Parked,
  blocked: RunStatus.Blocked,
  waiting: RunStatus.Waiting,
  failed: RunStatus.Failed,
}

/**
 * A stop wins, then systemd's deadline, then the CLI's own limits, then the run's answer. A run
 * with no result event, or a result with no valid answer, failed.
 *
 * @param serviceResult systemd's `Result` of the unit (`success`, `timeout`, `exit-code`...)
 * @param result the stored result: the answer's fields plus `subtype`, or null when none came
 * @param stopped whether the run was stopped at once
 */
export function finalStatus(
  serviceResult: string | null,
  result: Record<string, unknown> | null,
  stopped: boolean,
): RunStatus {
  if (stopped) return RunStatus.Stopped
  if (serviceResult === `timeout`) return RunStatus.Timeout
  if (!result) return RunStatus.Failed
  if (result.subtype === `error_max_budget_usd`) return RunStatus.Budget
  if (result.subtype === `error_max_turns`) return RunStatus.Turns
  const answered = typeof result.status === `string` ? ANSWER_STATUS[result.status] : undefined
  if (result.subtype === `success` && answered) return answered
  return RunStatus.Failed
}
