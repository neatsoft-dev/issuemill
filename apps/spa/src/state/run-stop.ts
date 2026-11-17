/**
 * Stopping one run from its page (spy4x/ringmaster#347), through the project page's one `stopRun`
 * call, so the stop has a single way to the API.
 *
 * @module
 */
import type { RunStop } from "@domain/engine"
import { STOP_TEXT } from "@ui/engine-run-text.ts"
import { type ProjectActionsDependencies, projectActionsHttp } from "./project-actions.ts"

/** What asking a run to stop came to: the stop now pending, a run that had ended, or a failure. */
export type StopOutcome =
  | { kind: `asked`; stop: RunStop }
  | { kind: `ended`; message: string }
  | { kind: `failed`; message: string }

/**
 * Asks run `id` to wrap up and stop, or with `now` to stop at once. A run that had ended already
 * (409 `RUN_ENDED`) is its own outcome, with the API's words; any other refusal, or no answer at
 * all, is a failure with the API's words or the page's own.
 */
export async function requestStop(
  id: string,
  now: boolean,
  dependencies: Pick<ProjectActionsDependencies, `stopRun`> = projectActionsHttp,
): Promise<StopOutcome> {
  try {
    const answer = await dependencies.stopRun(id, { now })
    if (answer.ok) return { kind: `asked`, stop: (answer.data as { stop: RunStop }).stop }
    if (answer.error.reason === `RUN_ENDED`) {
      return { kind: `ended`, message: answer.error.message || STOP_TEXT.ended }
    }
    return { kind: `failed`, message: answer.error.message || STOP_TEXT.failed }
  } catch {
    return { kind: `failed`, message: STOP_TEXT.failed }
  }
}
