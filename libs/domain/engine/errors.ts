import type { AskAnswerErrorCode } from "./answer.ts"
import type { BudgetErrorCode } from "./budget.ts"
import { MAX_DAILY_BUDGET_USD } from "./overview.ts"
import { type LeadLimitErrorCode, MAX_PROJECT_LEADS, type ProjectAddErrorCode } from "./project.ts"
import type { RunStopErrorCode } from "./run.ts"

/**
 * Why an engine operation was refused: the person is below administrator, an answer or Undo was
 * refused, a stop was refused, the run does not exist, "Add project" refused a name, the project
 * has no page, or a lead limit or the daily budget was refused.
 */
export type EngineErrorCode =
  | `ENGINE_ADMIN_ONLY`
  | AskAnswerErrorCode
  | RunStopErrorCode
  | `RUN_NOT_FOUND`
  | ProjectAddErrorCode
  | `PROJECT_NOT_FOUND`
  | LeadLimitErrorCode
  | BudgetErrorCode

/** A refusal that names the value now, because the page showed another one. */
export type EngineChangedCode = `LEAD_LIMIT_CHANGED` | `BUDGET_CHANGED`

/** A refusal whose words are always the same. */
export type EngineFixedCode = Exclude<EngineErrorCode, EngineChangedCode>

/** The English sentence of each fixed refusal, the one the API sends as `message`. */
export const ENGINE_ERROR_MESSAGES: Record<EngineFixedCode, string> = {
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
  PROJECT_NAME_INVALID:
    `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`,
  PROJECT_EXISTS: `This project is registered already. Nothing changed.`,
  PROJECT_NO_CHECKOUT: `There's no checkout of this repository on this machine.`,
  PROJECT_NOT_FOUND: `Project not found`,
  LEAD_LIMIT_INVALID: `Choose a whole number from 0 to ${MAX_PROJECT_LEADS}. Nothing was saved.`,
  BUDGET_INVALID:
    `Choose a whole number of dollars from 0 to ${MAX_DAILY_BUDGET_USD}. Nothing was saved.`,
}

/** The English sentence of each refusal that names the value now. */
export const ENGINE_CHANGED_MESSAGES: Record<EngineChangedCode, (current: number) => string> = {
  LEAD_LIMIT_CHANGED: (current) =>
    `The lead limit changed since you opened this page. It's now ${current}. Nothing was saved.`,
  BUDGET_CHANGED: (current) =>
    `The daily budget changed since you opened this page. It's now $${current}. Nothing was saved.`,
}

/**
 * An engine operation refused for {@link EngineErrorCode}; nothing was written. A
 * {@link EngineChangedCode} carries the value now as `current`, so the page can show it.
 */
export class EngineError extends Error {
  /** The value now, for a {@link EngineChangedCode}; else `undefined`. */
  readonly current?: number
  constructor(code: EngineFixedCode)
  constructor(code: EngineChangedCode, current: number)
  constructor(public readonly code: EngineErrorCode, current?: number) {
    super(
      current === undefined
        ? ENGINE_ERROR_MESSAGES[code as EngineFixedCode]
        : ENGINE_CHANGED_MESSAGES[code as EngineChangedCode](current),
    )
    this.name = `EngineError`
    this.current = current
  }
}
