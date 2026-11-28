/**
 * Stopping one run from its page (spy4x/ringmaster-prototype#347), through the project page's one `stopRun`
 * call, so the stop has a single way to the API.
 *
 * @module
 */
import type { RunStop } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { STOP_TEXT } from "@ui/engine-run-text.ts"
import { type ProjectActionsDependencies, projectActionsHttp } from "./project-actions.ts"

/** What asking a run to stop came to: the stop now pending, a run that had ended, or a failure. */
export type StopOutcome =
  | { kind: `asked`; stop: RunStop }
  | { kind: `ended`; message: string }
  | { kind: `failed`; message: string }

/**
 * Asks run `id` to wrap up and stop, or with `now` to stop at once, through the command
 * `engine.run.stop`. A run that had ended already (`RUN_ENDED`) is its own outcome, with the
 * server's words; any other refusal is a failure with the server's words, and no answer at all a
 * failure with the page's own.
 */
export async function requestStop(
  id: string,
  now: boolean,
  dependencies: Pick<ProjectActionsDependencies, `stopRun`> = projectActionsHttp,
): Promise<StopOutcome> {
  try {
    const answer = await dependencies.stopRun(id, { now }) as { stop: RunStop }
    return { kind: `asked`, stop: answer.stop }
  } catch (cause) {
    if (!(cause instanceof RealtimeRequestError)) {
      return { kind: `failed`, message: STOP_TEXT.failed }
    }
    if (cause.reason === `RUN_ENDED`) {
      return { kind: `ended`, message: cause.message || STOP_TEXT.ended }
    }
    return { kind: `failed`, message: cause.message || STOP_TEXT.failed }
  }
}
