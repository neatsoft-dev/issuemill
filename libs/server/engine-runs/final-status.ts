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
 * with no result event failed, or stopped when the machine is shutting down, since a reboot is no
 * failed attempt; a result with no valid answer failed.
 *
 * @param serviceResult systemd's `Result` of the unit (`success`, `timeout`, `exit-code`...)
 * @param result the stored result: the answer's fields plus `subtype`, or null when none came
 * @param stopped whether the run was stopped at once
 * @param shuttingDown whether systemd is stopping: a reboot, shutdown or logout
 * @param limited whether its provider refused it at the usage limit (`limit-refusal.ts`): a run that
 *   would end failed ends limited instead, so it costs no attempt
 */
export function finalStatus(
  serviceResult: string | null,
  result: Record<string, unknown> | null,
  stopped: boolean,
  shuttingDown = false,
  limited = false,
): RunStatus {
  if (stopped) return RunStatus.Stopped
  if (serviceResult === `timeout`) return RunStatus.Timeout
  const failed = limited ? RunStatus.Limited : RunStatus.Failed
  if (!result) return shuttingDown ? RunStatus.Stopped : failed
  if (result.subtype === `error_max_budget_usd`) return RunStatus.Budget
  if (result.subtype === `error_max_turns`) return RunStatus.Turns
  return answerStatus(result) ?? failed
}

/** The status a valid answer in a successful `result` names, or undefined without one. */
export function answerStatus(result: Record<string, unknown> | null): RunStatus | undefined {
  if (result?.subtype !== `success` || typeof result.status !== `string`) return undefined
  return Object.hasOwn(ANSWER_STATUS, result.status) ? ANSWER_STATUS[result.status] : undefined
}
