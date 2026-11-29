/**
 * Sending a message to a running run from its page (spy4x/ringmaster#512), through the command
 * `engine.run.message`. The server checks the text (1 to 2,000 characters after the trim), the
 * role (administrator) and the run (one of the new engine that runs).
 *
 * @module
 */
import { RealtimeRequestError } from "@spy4x/realtime"
import { callCommand } from "../modules.ts"

/** Why a message did not go: the run had ended, the server refused the text, or anything else. */
export enum MessageFailure {
  Ended = 1,
  Invalid = 2,
  Failed = 3,
}

/** What sending a message came to. */
export type MessageOutcome = { kind: `sent` } | { kind: `failed`; failure: MessageFailure }

/** The one call to the API, swapped in tests. */
export interface RunMessageDependencies {
  messageRun: (id: string, text: string) => Promise<unknown>
}

const http: RunMessageDependencies = {
  messageRun: (id, text) => callCommand(`engine.run.message`, { id, text }),
}

/**
 * Sends `text` to run `id`. A run that had ended (`RUN_ENDED`) and a text the server refused
 * (`MESSAGE_INVALID`) are their own failures; any other refusal, and no answer at all, is a plain
 * failure, so the page says to check the connection.
 */
export async function requestMessage(
  id: string,
  text: string,
  dependencies: RunMessageDependencies = http,
): Promise<MessageOutcome> {
  try {
    await dependencies.messageRun(id, text)
    return { kind: `sent` }
  } catch (cause) {
    const reason = cause instanceof RealtimeRequestError ? cause.reason : null
    if (reason === `RUN_ENDED`) return { kind: `failed`, failure: MessageFailure.Ended }
    if (reason === `MESSAGE_INVALID`) return { kind: `failed`, failure: MessageFailure.Invalid }
    return { kind: `failed`, failure: MessageFailure.Failed }
  }
}
