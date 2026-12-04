/**
 * Stopping one run from its page (spy4x/ringmaster-prototype#347), through the project page's one `stopRun`
 * call, so the stop has a single way to the API.
 *
 * @module
 */
import type { RunStop } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { type ProjectActionsDependencies, projectActionsHttp } from "./project-actions.ts"

/**
 * What asking a run to stop came to: the stop now pending, a run that had ended, or a failure. A
 * message is the refusal's text in the page's language, as the call port words it
 * (`withTranslatedErrors`); `null` means no refusal came back, so the page says it with its own
 * text (`RunStop.ended`, `RunStop.failed`).
 */
export type StopOutcome =
  | { kind: `asked`; stop: RunStop }
  | { kind: `ended`; message: string | null }
  | { kind: `failed`; message: string | null }

/**
 * Asks run `id` to wrap up and stop, or with `now` to stop at once, through the command
 * `engine.run.stop`. A run that had ended already (`RUN_ENDED`) is its own outcome; any other
 * refusal is a failure. Both carry the refusal's text in the page's language, and no answer at
 * all is a failure with none.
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
      return { kind: `failed`, message: null }
    }
    if (cause.reason === `RUN_ENDED`) {
      return { kind: `ended`, message: cause.message || null }
    }
    return { kind: `failed`, message: cause.message || null }
  }
}
