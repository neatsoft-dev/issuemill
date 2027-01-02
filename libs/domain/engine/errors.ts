import type { WorkstationCpu } from "./workstation-cpu.ts"
import type { AccountErrorCode } from "./account.ts"
import type { AskAnswerErrorCode } from "./answer.ts"
import type { GroupLimitErrorCode } from "./budget.ts"
import { CHAT_IMAGE_MESSAGES, type ChatErrorCode } from "./chat.ts"
import { type CeilingErrorCode, MAX_LEAD_CEILING } from "./ceiling.ts"
import { type LoadLimits, type LoadLimitsErrorCode, MAX_PRESSURE_PERCENT } from "./load-limits.ts"
import { PAUSE_REASON_MAX, PAUSE_UNTIL_MAX_DAYS, type PauseErrorCode } from "./pause.ts"
import type { PushTestErrorCode } from "./push-state.ts"
import {
  MAX_WAIT_HOURS,
  MAX_WEIGHT,
  type Priorities,
  type PrioritiesErrorCode,
} from "./priorities.ts"
import {
  CHECK_NAME_MAX,
  type LeadLimitErrorCode,
  MAX_PROJECT_LEADS,
  type ProjectAddErrorCode,
  type ProjectChecksErrorCode,
  type ProjectCloudErrorCode,
  type ProjectLiveErrorCode,
  type ProjectStopErrorCode,
  REQUIRED_CHECKS_MAX,
} from "./project.ts"
import type { ProjectReviewErrorCode } from "./review.ts"
import type { RunMessageErrorCode, RunStopErrorCode } from "./run.ts"
import type { WeeklyIdeaErrorCode } from "./weekly.ts"

/**
 * Why an engine operation was refused: the person is below administrator, an answer or Undo was
 * refused, a stop, a message or a chat question was refused, the run does not exist, "Add project"
 * refused a name, the project has no page, or a lead limit, a live set, a project stop, a review
 * switch, a group's daily limit, the pause, the ceiling, the CPU limit, the priorities or a weekly
 * idea's answer were refused.
 */
export type EngineErrorCode =
  | `ENGINE_ADMIN_ONLY`
  | AskAnswerErrorCode
  | RunStopErrorCode
  | RunMessageErrorCode
  | ChatErrorCode
  | `RUN_NOT_FOUND`
  | ProjectAddErrorCode
  | `PROJECT_NOT_FOUND`
  | LeadLimitErrorCode
  | ProjectLiveErrorCode
  | ProjectCloudErrorCode
  | ProjectChecksErrorCode
  | ProjectStopErrorCode
  | ProjectReviewErrorCode
  | AccountErrorCode
  | GroupLimitErrorCode
  | PauseErrorCode
  | PushTestErrorCode
  | CeilingErrorCode
  | LoadLimitsErrorCode
  | `WORKSTATION_CPU_INVALID`
  | `WORKSTATION_CPU_CHANGED`
  | PrioritiesErrorCode
  | WeeklyIdeaErrorCode

/** A refusal that names the number now, because the page showed another one. */
export type EngineNumberChangedCode =
  | `LEAD_LIMIT_CHANGED`
  | `GROUP_LIMIT_CHANGED`
  | `CEILING_CHANGED`

/** A refusal that names the value now, because the page showed another one. */
export type EngineChangedCode =
  | EngineNumberChangedCode
  | EngineReasonChangedCode
  | `LOAD_LIMITS_CHANGED`
  | `WORKSTATION_CPU_CHANGED`
  | `PRIORITIES_CHANGED`

/** A refusal that names the reason now, `null` for none, because the page showed another one. */
export type EngineReasonChangedCode =
  | `PAUSE_CHANGED`
  | `PROJECT_STOP_CHANGED`
  | `ACCOUNT_CHANGED`
  | `GROUP_CHANGED`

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
  MESSAGE_INVALID: `Write a message of 1 to 2,000 characters. Nothing was sent.`,
  CHAT_INVALID: `Write a question of 1 to 4,000 characters. Nothing was sent.`,
  CHAT_NOT_FOUND: `There's no such chat.`,
  CHAT_BUSY: `The last question in this chat has no answer yet. Nothing was sent.`,
  CHAT_IMAGE_NOT_FOUND: CHAT_IMAGE_MESSAGES.CHAT_IMAGE_NOT_FOUND,
  RUN_NOT_FOUND: `No such run`,
  PROJECT_NAME_INVALID:
    `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`,
  PROJECT_EXISTS: `This project is registered already. Nothing changed.`,
  PROJECT_NO_CHECKOUT: `There's no checkout of this repository on this machine.`,
  PROJECT_NOT_FOUND: `Project not found`,
  LEAD_LIMIT_INVALID: `Choose a whole number from 0 to ${MAX_PROJECT_LEADS}. Nothing was saved.`,
  GROUP_LIMIT_INVALID:
    `Choose a group and a whole number of dollars, 0 or more. Nothing was saved.`,
  PAUSE_INVALID:
    `Write a reason of 1 to ${PAUSE_REASON_MAX} characters, and an end time within the next ` +
    `${PAUSE_UNTIL_MAX_DAYS} days or none, or resume. Nothing was saved.`,
  PUSH_TEST_INVALID: `A test push takes no options. Nothing was asked for.`,
  PROJECT_LIVE_INVALID: `Turn Live on or off. Nothing was saved.`,
  PROJECT_CLOUD_INVALID: `Turn Cloud on or off. Nothing was saved.`,
  PROJECT_CHECKS_INVALID:
    `List at most ${REQUIRED_CHECKS_MAX} check names of 1 to ${CHECK_NAME_MAX} characters each, ` +
    `and choose whether the project may merge without CI. Nothing was saved.`,
  ACCOUNT_INVALID:
    `Choose an account: lowercase letters, digits and dashes, up to 40 characters. Nothing was saved.`,
  ACCOUNT_NOT_SIGNED_IN:
    `This account has no sign-in on this machine. Run claude-as <account> --setup first. Nothing was saved.`,
  GROUP_INVALID: `Choose a group and one of its accounts. Nothing was saved.`,
  GROUP_NOT_FOUND: `You are not a member of that group, or it doesn't exist. Nothing was saved.`,
  ACCOUNT_OTHER_GROUP:
    `This account belongs to another group than the project. Choose one of its group's accounts. Nothing was saved.`,
  ACCOUNT_NO_GROUP:
    `This account belongs to no group yet. Assign it to a group on Limits first. Nothing was saved.`,
  PROJECT_NO_GROUP:
    `This project belongs to no group yet. Put it on an account of a group first. Nothing was saved.`,
  ACCOUNT_IN_USE:
    `A project still runs on this account. Move that project to another account first. Nothing was saved.`,
  PROJECT_STOP_INVALID:
    `Write a reason of 1 to ${PAUSE_REASON_MAX} characters, or clear the stop. Nothing was saved.`,
  PROJECT_REVIEW_INVALID: `Turn the daily review on or off. Nothing was saved.`,
  CEILING_INVALID:
    `Choose a whole number from 0 to ${MAX_LEAD_CEILING}, where 0 is no ceiling. Nothing was saved.`,
  WORKSTATION_CPU_INVALID: `Choose a CPU mode and percentages above 0 and up to 100.`,
  LOAD_LIMITS_INVALID:
    `Choose a whole CPU pressure from 0 to ${MAX_PRESSURE_PERCENT}, where 0 is off. Nothing was saved.`,
  PRIORITIES_INVALID:
    `List every project once, each with a whole weight from 0 to ${MAX_WEIGHT}, and choose a longest wait from 0 to ${MAX_WAIT_HOURS} hours. Nothing was saved.`,
  WEEKLY_IDEA_INVALID: `Approve or skip one idea. Nothing changed.`,
  WEEKLY_IDEA_NOT_FOUND: `There's no such idea. Nothing changed.`,
  WEEKLY_IDEA_ANSWERED: `This idea has another answer already. Undo it first. Nothing changed.`,
}

/**
 * The English sentence of each refusal that names the value now. A pause's value is its reason, or
 * `null` when the engine is not paused, so that sentence says the engine is running instead.
 */
export const ENGINE_CHANGED_MESSAGES:
  & Record<EngineNumberChangedCode, (current: number) => string>
  & {
    PAUSE_CHANGED: (current: string | null) => string
    PROJECT_STOP_CHANGED: (current: string | null) => string
    ACCOUNT_CHANGED: (current: string | null) => string
    GROUP_CHANGED: (current: string | null) => string
    WORKSTATION_CPU_CHANGED: (current: WorkstationCpu) => string
    LOAD_LIMITS_CHANGED: (current: LoadLimits) => string
    PRIORITIES_CHANGED: (current: Priorities) => string
  } = {
    LEAD_LIMIT_CHANGED: (current) =>
      `The lead limit changed since you opened this page. It's now ${current}. Nothing was saved.`,
    GROUP_LIMIT_CHANGED: (current) =>
      `The group's daily limit changed since you opened this page. It's now $${current}. Nothing was saved.`,
    CEILING_CHANGED: (current) =>
      `The lead ceiling changed since you opened this page. It's now ${current}. Nothing was saved.`,
    PAUSE_CHANGED: (current) =>
      current === null
        ? `The pause changed since you opened this page. The engine is running now. Nothing was saved.`
        : `The pause changed since you opened this page. It's now paused for "${current}". Nothing was saved.`,
    PROJECT_STOP_CHANGED: (current) =>
      current === null
        ? `The stop changed since you opened this page. The project is not stopped now. Nothing was saved.`
        : `The stop changed since you opened this page. It's now stopped for "${current}". Nothing was saved.`,
    ACCOUNT_CHANGED: (current) =>
      `The account changed since you opened this page. It's now ${current}. Nothing was saved.`,
    // The group's id means nothing to a person; the page reads its name again.
    GROUP_CHANGED: () => `The group changed since you opened this page. Nothing was saved.`,
    WORKSTATION_CPU_CHANGED: () => `The CPU budgets changed. Reload before saving.`,
    LOAD_LIMITS_CHANGED: (current) =>
      `The CPU limit changed since you opened this page. It's now ${current.pressure}. Nothing was saved.`,
    // A whole order is too long for one sentence; the page shows it from `details.current`.
    PRIORITIES_CHANGED: () =>
      `The priorities changed since you opened this page. Nothing was saved.`,
  }

/**
 * An engine operation refused for {@link EngineErrorCode}; nothing was written. A
 * {@link EngineChangedCode} carries the value now as `current`, so the page can show it.
 */
export class EngineError extends Error {
  /** The value now, for a {@link EngineChangedCode}; else `undefined`. */
  readonly current?: number | string | null | LoadLimits | WorkstationCpu | Priorities
  constructor(code: EngineFixedCode)
  constructor(code: EngineNumberChangedCode, current: number)
  constructor(code: EngineReasonChangedCode, current: string | null)
  constructor(code: `WORKSTATION_CPU_CHANGED`, current: WorkstationCpu)
  constructor(code: `LOAD_LIMITS_CHANGED`, current: LoadLimits)
  constructor(code: `PRIORITIES_CHANGED`, current: Priorities)
  constructor(
    public readonly code: EngineErrorCode,
    current?: number | string | null | LoadLimits | WorkstationCpu | Priorities,
  ) {
    super(
      current === undefined
        ? ENGINE_ERROR_MESSAGES[code as EngineFixedCode]
        : (ENGINE_CHANGED_MESSAGES[code as EngineChangedCode] as (
          value: number | string | null | LoadLimits | WorkstationCpu | Priorities,
        ) => string)(current),
    )
    this.name = `EngineError`
    this.current = current
  }
}
