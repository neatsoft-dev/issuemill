import type { AskAnswerErrorCode } from "./answer.ts"
import type { RunStopErrorCode } from "./run.ts"

/**
 * Why an engine operation (`engine.answer`, `engine.answer.undo`, `engine.run.stop`) was refused:
 * the person is below administrator, an answer or Undo was refused, a stop was refused, or the run
 * does not exist.
 */
export type EngineErrorCode =
  | `ENGINE_ADMIN_ONLY`
  | AskAnswerErrorCode
  | RunStopErrorCode
  | `RUN_NOT_FOUND`

/** The English sentence of each refusal, the one the API sends as `message`. */
export const ENGINE_ERROR_MESSAGES: Record<EngineErrorCode, string> = {
  ENGINE_ADMIN_ONLY: `Only an administrator can change this. Nothing changed.`,
  ANSWER_INVALID:
    `This answer can't be read. Pick one of the options or write a note of up to 2,000 characters.`,
  ANSWER_EMPTY: `Pick an option or write a note. Nothing changed.`,
  ANSWER_OPTION_INVALID: `This option isn't one of the choices here. Nothing changed.`,
  ASK_NOT_WAITING: `This no longer needs you. Nothing changed.`,
  ASK_ANSWERED: `This is answered already. Nothing changed.`,
  ANSWER_NOT_FOUND: `There's no such answer.`,
  ANSWER_UNDONE: `This answer is undone already. Nothing changed.`,
  STOP_INVALID: `This stop can't be read. Choose to wrap up and stop, or to stop now.`,
  RUN_ENDED: `This run had already ended. Nothing was stopped.`,
  RUN_NOT_FOUND: `No such run`,
}

/** An engine operation refused for {@link EngineErrorCode}; nothing was written. */
export class EngineError extends Error {
  constructor(public readonly code: EngineErrorCode) {
    super(ENGINE_ERROR_MESSAGES[code])
    this.name = `EngineError`
  }
}
