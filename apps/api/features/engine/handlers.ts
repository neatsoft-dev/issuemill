import { type } from "arktype"
import {
  AccountBody,
  AccountGroupBody,
  AccountPauseBody,
  AddProjectBody,
  AnswerBody,
  type AnswerInput,
  CeilingBody,
  CHAT_CONTEXTS,
  ChatContext,
  ChatRetryBody,
  ChatSendBody,
  EngineError,
  GroupLimitBody,
  GroupPauseBody,
  type GroupScope,
  inScope,
  LeadLimitBody,
  type LoadLimits,
  LoadLimitsBody,
  PAUSE_UNTIL_MAX_DAYS,
  PauseBody,
  pauseSeen,
  type Priorities,
  PrioritiesBody,
  ProjectChecksBody,
  ProjectGroupBody,
  ProjectLiveBody,
  ProjectName,
  ProjectReviewBody,
  ProjectStopBody,
  PushTestBody,
  RunMessageBody,
  StopRunBody,
  type TestPushRequest,
  type WeeklyDecision,
  type WeeklyIdea,
  WeeklyIdeaAnswerBody,
  type WorkstationCpu,
  WorkstationCpuBody,
  WorkstationCpuRetryBody,
} from "@domain/engine"
import { canSteerEngine, type UserRole } from "@domain/identity"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { AnswerActor, AnswerOutcome, UndoOutcome } from "@server/engine-asks/+lib.ts"
import type {
  AskStopOutcome,
  ChatQuestion,
  RetryChatOutcome,
  SendChatOutcome,
  SendMessageOutcome,
} from "@server/engine-runs/+lib.ts"
import {
  type AccountPause,
  type AddProjectOutcome,
  ownerRepo,
  type RetryWorkstationCpuOutcome,
  type SetAccountGroupOutcome,
  type SetAccountOutcome,
  type SetAccountPauseOutcome,
  type SetCeilingOutcome,
  type SetGroupLimitOutcome,
  type SetGroupPauseOutcome,
  type SetLeadLimitOutcome,
  type SetLoadLimitsOutcome,
  type SetPauseOutcome,
  type SetPrioritiesOutcome,
  type SetProjectChecksOutcome,
  type SetProjectGroupOutcome,
  type SetProjectLiveOutcome,
  type SetProjectReviewOutcome,
  type SetProjectStopOutcome,
  type SetWorkstationCpuOutcome,
} from "@server/engine-settings/+lib.ts"
import type { WeeklyAnswerOutcome } from "@server/engine-weekly/answers.ts"
import type {
  EngineAccountGroupCommand,
  EngineAccountPauseSetCommand,
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineCeilingSetCommand,
  EngineChatRetryCommand,
  EngineChatSendCommand,
  EngineGroupLimitCommand,
  EngineGroupPauseSetCommand,
  EngineLoadLimitsSetCommand,
  EnginePauseSetCommand,
  EnginePrioritiesSetCommand,
  EngineProjectAccountCommand,
  EngineProjectAddCommand,
  EngineProjectChecksCommand,
  EngineProjectGroupCommand,
  EngineProjectLeadLimitCommand,
  EngineProjectLiveCommand,
  EngineProjectReviewCommand,
  EngineProjectStopCommand,
  EnginePushTestCommand,
  EngineRunMessageCommand,
  EngineRunStopCommand,
  EngineWeeklyIdeaAnswerCommand,
  EngineWeeklyIdeaUndoCommand,
  EngineWorkstationCpuRetryCommand,
  EngineWorkstationCpuSetCommand,
  EngineWritePayload,
} from "../../cqrs/commands.ts"

/** What the engine's write handlers need from the app: the live role and the engine's writes. */
export interface EngineHandlerDependencies {
  /**
   * Registers a valid repository name as `<owner>/<name>` on `account`, in that account's group,
   * with its audit row; an account of a group outside `scope` is not on offer.
   */
  addProject(
    name: string,
    account: string,
    actor: AnswerActor,
    scope: GroupScope,
  ): Promise<AddProjectOutcome>
  /**
   * Stores an answer to one "Needs you" row, with its audit row; a row of a project of a group
   * outside `scope` is `not_waiting`.
   */
  answer(input: AnswerInput, actor: AnswerActor, scope: GroupScope): Promise<AnswerOutcome>
  /**
   * Approves or skips weekly idea `id` at `at`, with its audit row; an idea is `not_found` unless
   * `scope` sees every group.
   */
  answerWeeklyIdea(
    id: string,
    decision: WeeklyDecision,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<WeeklyAnswerOutcome>
  /**
   * Records the trimmed message `text` to run `id` at `at`, with its audit row; a run of a group
   * outside `scope` is `not_found`.
   */
  messageRun(
    id: string,
    text: string,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<SendMessageOutcome>
  now?: () => Date
  /** The group of project `name` now; `null` when it has none, or no project has the name. */
  projectGroupOf(name: string): Promise<string | null>
  /** Records a test push request at `at`, or answers the one that waits already. */
  requestTestPush(actor: AnswerActor, at: Date): Promise<TestPushRequest>
  /** The role of the live, unblocked person `userId`; `null` when there is none. */
  /**
   * Has turn `turnId` of a chat of `actor`'s answered again, with its audit row; a chat about a
   * run of a group outside `scope` is `chat_not_found`.
   */
  retryChat(
    turnId: string,
    actor: AnswerActor,
    scope: GroupScope,
  ): Promise<RetryChatOutcome>
  retryWorkstationCpu(
    expected: WorkstationCpu,
    actor: AnswerActor,
  ): Promise<RetryWorkstationCpuOutcome>
  roleOf(userId: number): Promise<UserRole | null>
  /**
   * What person `userId` may see and change (docs/engine-projects.md, "Groups"): the live groups
   * they are a member of, and what belongs to no group when they are an administrator.
   */
  scopeOf(userId: number): Promise<GroupScope>
  /**
   * Records the chat question `question` at `at`, with its audit row; a run of a group outside
   * `scope` is `run_not_found`, and a chat about one `chat_not_found`.
   */
  sendChat(
    question: ChatQuestion,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<SendChatOutcome>
  /** Assigns or moves `account` to `group` when its group is `expected` now, with its audit row. */
  setAccountGroup(
    account: string,
    group: string,
    expected: string | null,
    actor: AnswerActor,
    scope: GroupScope,
  ): Promise<SetAccountGroupOutcome>
  /**
   * Pauses `account` for `value` until `until` (`null`: no end), or resumes it on `null`, when the
   * pause in force at `at` is `expected`; an account outside `scope` is `not_found`.
   */
  setAccountPause(
    account: string,
    value: string | null,
    expected: AccountPause | null,
    actor: AnswerActor,
    until: Date | null,
    at: Date,
    scope: GroupScope,
  ): Promise<SetAccountPauseOutcome>
  /** Sets the own lead ceiling to `value` (0 for none) when it is `expected` now. */
  setCeiling(value: number, expected: number, actor: AnswerActor): Promise<SetCeilingOutcome>
  /**
   * Sets the daily limit of `group` to `value` when it is `expected` now, with its audit row,
   * the group's spend read at `at`; a group outside `scope` is not found.
   */
  setGroupLimit(
    group: string,
    value: number,
    expected: number,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<SetGroupLimitOutcome>
  /**
   * Pauses `group` for `value` until `until` (`null`: no end), or resumes it on `null`, when the
   * pause in force at `at` is `expected`; a group outside `scope` is `not_found`.
   */
  setGroupPause(
    group: string,
    value: string | null,
    expected: AccountPause | null,
    actor: AnswerActor,
    until: Date | null,
    at: Date,
    scope: GroupScope,
  ): Promise<SetGroupPauseOutcome>
  /** Sets a project's lead limit to `value` when it is `expected` now, with its audit row. */
  setLeadLimit(
    name: string,
    value: number,
    expected: number,
    actor: AnswerActor,
  ): Promise<SetLeadLimitOutcome>
  /** Sets the own load-hold limit to `value` when it is `expected` now. */
  setLoadLimits(
    value: LoadLimits,
    expected: LoadLimits,
    actor: AnswerActor,
  ): Promise<SetLoadLimitsOutcome>
  /**
   * Pauses for the reason `value` until `until` (`null`: no end), or resumes on `null`, when the
   * pause in force at `at` is `expected`.
   */
  setPause(
    value: string | null,
    expected: AccountPause | null,
    actor: AnswerActor,
    until: Date | null,
    at: Date,
  ): Promise<SetPauseOutcome>
  /**
   * Sets the priorities of the projects `scope` sees to `value` when what it sees of the ones in
   * force at `at` is `expected`; every other project keeps its place, weight and focus.
   */
  setPriorities(
    value: Priorities,
    expected: Priorities,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<SetPrioritiesOutcome>
  /**
   * Sets a project's account to `value`, one of its group's, when it is `expected` now, with its
   * audit row; a project outside `scope` is not found.
   */
  setProjectAccount(
    name: string,
    value: string,
    expected: string,
    actor: AnswerActor,
    scope: GroupScope,
  ): Promise<SetAccountOutcome>
  /**
   * Sets a project's required checks, whether it may merge without CI and, when `merging` is
   * given, whether it merges on green at all, with its audit row.
   */
  setProjectChecks(
    name: string,
    rule: { required: string[]; withoutCi: boolean; merging?: boolean },
    actor: AnswerActor,
  ): Promise<SetProjectChecksOutcome>
  /** Moves project `name` to `group` on `account` when its group is `expected` now. */
  setProjectGroup(
    name: string,
    group: string,
    account: string,
    expected: string | null,
    actor: AnswerActor,
    scope: GroupScope,
  ): Promise<SetProjectGroupOutcome>
  /** Turns Live on or off for a project, with its audit row. */
  setProjectLive(name: string, live: boolean, actor: AnswerActor): Promise<SetProjectLiveOutcome>
  /** Turns a project's daily review on or off, with its audit row. */
  setProjectReview(name: string, on: boolean, actor: AnswerActor): Promise<SetProjectReviewOutcome>
  /** Stops a project for the reason `value`, or clears its stop on `null`, when it is `expected`. */
  setProjectStop(
    name: string,
    value: string | null,
    expected: string | null,
    actor: AnswerActor,
  ): Promise<SetProjectStopOutcome>
  setWorkstationCpu(
    value: WorkstationCpu,
    expected: WorkstationCpu,
    actor: AnswerActor,
  ): Promise<SetWorkstationCpuOutcome>
  /**
   * Asks run `id` to stop at `at`, gracefully or now, with its audit row; a run of a group outside
   * `scope` is `not_found`.
   */
  stopRun(
    id: string,
    now: boolean,
    actor: AnswerActor,
    scope: GroupScope,
    at: Date,
  ): Promise<AskStopOutcome>
  /**
   * Undoes the live answer `id`, with its audit row; an answer on a project of a group outside
   * `scope` is `not_found`.
   */
  undoAnswer(id: string, actor: AnswerActor, scope: GroupScope): Promise<UndoOutcome>
  /** Takes the answer of weekly idea `id` back, as `answerWeeklyIdea` scopes it. */
  undoWeeklyIdea(id: string, actor: AnswerActor, scope: GroupScope): Promise<WeeklyAnswerOutcome>
}

const Uuid = type(`string.uuid`)
/** An Undo's payload: the answer's id. Any other key is refused. */
const UndoPayload = type({ "+": `reject`, id: `unknown` })
/** A stop's payload before its `now` is read: the run's id beside it. */
const StopPayload = type({ "id?": `unknown`, "+": `ignore` })
/** A message's payload before its `text` is read: the run's id beside it. */
const MessagePayload = type({ id: `unknown`, "+": `ignore` })
/** A project write's payload before its other keys are read: the project's name beside them. */
const NamedPayload = type({ "name?": `unknown`, "+": `ignore` })

/**
 * Refuses anyone below administrator with `ENGINE_ADMIN_ONLY`, before the payload is read: these
 * writes steer agent runs that act with full rights on the owner's machine. The role is read live,
 * so a person demoted or blocked since signing in is refused at once. Answers the audit actor.
 */
async function administrator(
  dependencies: EngineHandlerDependencies,
  data: EngineWritePayload,
): Promise<AnswerActor> {
  if (!canSteerEngine(await dependencies.roleOf(data.actor.userId))) {
    throw new EngineError(`ENGINE_ADMIN_ONLY`)
  }
  return { userId: data.actor.userId, requestId: data.requestId }
}

/**
 * The writer's scope, after refusing project `name` with `PROJECT_NOT_FOUND` when its group is not
 * one they are a member of: to someone outside its group, a project does not exist.
 */
async function memberScope(
  dependencies: EngineHandlerDependencies,
  data: EngineWritePayload,
  name: string,
): Promise<GroupScope> {
  const scope = await dependencies.scopeOf(data.actor.userId)
  if (!inScope(scope, await dependencies.projectGroupOf(name))) {
    throw new EngineError(`PROJECT_NOT_FOUND`)
  }
  return scope
}

/**
 * `engine.answer`: answers one "Needs you" row with an {@link AnswerBody}. A payload that is no
 * `AnswerBody` is `ANSWER_INVALID`; the store's refusals are `ANSWER_EMPTY`,
 * `ANSWER_OPTION_INVALID`, `ASK_NOT_WAITING` and `ASK_ANSWERED`; a row of a project of a group the
 * writer is not in is `ASK_NOT_WAITING`, whether it is answered or not. Each refusal writes nothing.
 */
export function createEngineAnswerHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAnswerCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const input = AnswerBody(data.payload)
    if (input instanceof type.errors) throw new EngineError(`ANSWER_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.answer(input, actor, scope)
    switch (result.outcome) {
      case `answered`:
        return result.answer
      case `empty`:
        throw new EngineError(`ANSWER_EMPTY`)
      case `option_invalid`:
        throw new EngineError(`ANSWER_OPTION_INVALID`)
      case `not_waiting`:
        throw new EngineError(`ASK_NOT_WAITING`)
      case `answered_already`:
        throw new EngineError(`ASK_ANSWERED`)
    }
  }
}

/**
 * `engine.answer.undo`: Undo of the answer `{ id }`. A payload that is not one answer's UUID under
 * `id`, an id no answer has, or an answer on a project of a group the writer is not in, is
 * `ANSWER_NOT_FOUND`, the last whether it is undone or not; an answer undone already is
 * `ANSWER_UNDONE`. Each refusal writes nothing.
 */
export function createEngineAnswerUndoHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAnswerUndoCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = UndoPayload(data.payload)
    const id = payload instanceof type.errors ? null : Uuid(payload.id)
    if (id === null || id instanceof type.errors) throw new EngineError(`ANSWER_NOT_FOUND`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const outcome = await dependencies.undoAnswer(id, actor, scope)
    if (outcome === `not_found`) throw new EngineError(`ANSWER_NOT_FOUND`)
    if (outcome === `undone_already`) throw new EngineError(`ANSWER_UNDONE`)
    return { id }
  }
}

/**
 * `engine.run.stop`: asks run `id` of the new engine to wrap up and stop (`now: false`) or to stop
 * now, with `{ id, now }`. A payload that is no object, or whose other keys are no
 * {@link StopRunBody}, is `STOP_INVALID`; an id that is no UUID, no run of the new engine or a run
 * of a group the writer is not in is `RUN_NOT_FOUND`; a run that is not running is `RUN_ENDED`.
 * Asking again what is pending answers the same stop and writes nothing.
 */
export function createEngineRunStopHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineRunStopCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = StopPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`STOP_INVALID`)
    const { id: given, ...rest } = payload
    const id = Uuid(given)
    if (id instanceof type.errors) throw new EngineError(`RUN_NOT_FOUND`)
    const body = StopRunBody(rest)
    if (body instanceof type.errors) throw new EngineError(`STOP_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.stopRun(id, body.now, actor, scope, now())
    switch (result.outcome) {
      case `asked`:
        return { id, stop: result.stop }
      case `not_found`:
        throw new EngineError(`RUN_NOT_FOUND`)
      case `ended`:
        throw new EngineError(`RUN_ENDED`)
    }
  }
}

/**
 * `engine.run.message`: sends running run `id` of the new engine the owner's message, with
 * `{ id, text }`, and answers `{ id, messageId }`. A payload that is no object, has no `id`, or
 * whose other keys are no {@link RunMessageBody} is `MESSAGE_INVALID`; an id that is no UUID, no
 * run of the new engine or a run of a group the writer is not in is `RUN_NOT_FOUND`; a run that is
 * not running is `RUN_ENDED`.
 */
export function createEngineRunMessageHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineRunMessageCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = MessagePayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`MESSAGE_INVALID`)
    const { id: given, ...rest } = payload
    const body = RunMessageBody(rest)
    if (body instanceof type.errors) throw new EngineError(`MESSAGE_INVALID`)
    const id = Uuid(given)
    if (id instanceof type.errors) throw new EngineError(`RUN_NOT_FOUND`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.messageRun(id, body.text, actor, scope, now())
    switch (result.outcome) {
      case `sent`:
        return { id, messageId: result.messageId }
      case `not_found`:
        throw new EngineError(`RUN_NOT_FOUND`)
      case `ended`:
        throw new EngineError(`RUN_ENDED`)
    }
  }
}

/**
 * `engine.chat.send`: records the owner's question with
 * `{ chatId?, runId?, context?, imageId?, text }` and answers `{ chatId, turnId }`: a new chat
 * about run `runId` without `chatId` (context `run`), or with `context` `recent` or `none` (the
 * default) and no run, a follow-up in chat `chatId` with it. An `imageId` attaches that uploaded
 * image to the new turn.
 * A payload that is no {@link ChatSendBody}, a new chat's `context` that is not `run` beside a
 * `runId` or is `run` without one, a `context` beside a `chatId` that is not that chat's, or a
 * `runId` beside a `chatId` that is not that chat's run, is `CHAT_INVALID`; a `chatId` that is no UUID, no chat or a chat
 * about a run of a group the writer is not in is `CHAT_NOT_FOUND`; a new chat's `runId` that is no
 * UUID, no run or a run of such a group is `RUN_NOT_FOUND`; a chat whose last question is not
 * answered yet is `CHAT_BUSY`; an `imageId` that is no UUID, no image, another person's, attached
 * already or expired is `CHAT_IMAGE_NOT_FOUND`. Each refusal writes nothing.
 */
export function createEngineChatSendHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineChatSendCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = ChatSendBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`CHAT_INVALID`)
    let chatId: string | null = null
    if (body.chatId !== undefined) {
      const id = Uuid(body.chatId)
      if (id instanceof type.errors) throw new EngineError(`CHAT_NOT_FOUND`)
      chatId = id.toLowerCase()
    }
    let runId: string | null = null
    if (body.runId !== undefined) {
      const id = Uuid(body.runId)
      if (id instanceof type.errors) {
        throw new EngineError(chatId === null ? `RUN_NOT_FOUND` : `CHAT_INVALID`)
      }
      runId = id.toLowerCase()
    }
    const given = body.context === undefined ? null : CHAT_CONTEXTS[body.context]
    let context = given
    if (chatId === null) {
      if (
        runId !== null ? given !== null && given !== ChatContext.Run : given === ChatContext.Run
      ) {
        throw new EngineError(`CHAT_INVALID`)
      }
      context = runId !== null ? ChatContext.Run : given ?? ChatContext.None
    }
    let imageId: string | null = null
    if (body.imageId !== undefined) {
      const id = Uuid(body.imageId)
      // Empty, never the raw value: the store refuses it after its chat and run checks.
      imageId = id instanceof type.errors ? `` : id.toLowerCase()
    }
    const question = { chatId, runId, context, imageId, text: body.text }
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.sendChat(question, actor, scope, now())
    switch (result.outcome) {
      case `sent`:
        return { chatId: result.chatId, turnId: result.turnId }
      case `run_not_found`:
        throw new EngineError(`RUN_NOT_FOUND`)
      case `chat_not_found`:
        throw new EngineError(`CHAT_NOT_FOUND`)
      case `run_mismatch`:
        throw new EngineError(`CHAT_INVALID`)
      case `busy`:
        throw new EngineError(`CHAT_BUSY`)
      case `image_not_found`:
        throw new EngineError(`CHAT_IMAGE_NOT_FOUND`)
    }
  }
}

/**
 * `engine.chat.retry`: has the chat starter answer a question again, with `{ turnId }`, and answers
 * `{ chatId, turnId }`. A payload that is no {@link ChatRetryBody} is `CHAT_INVALID`; a `turnId`
 * that is no UUID, no turn, a turn of a chat someone else started or about a run of a group the
 * writer is not in is `CHAT_NOT_FOUND`; a turn that is not its chat's last, or was answered `done`,
 * is `CHAT_INVALID`; a turn with no run linked yet, or whose run still runs, is `CHAT_BUSY`.
 * Each refusal writes nothing.
 */
export function createEngineChatRetryHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineChatRetryCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = ChatRetryBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`CHAT_INVALID`)
    const id = Uuid(body.turnId)
    if (id instanceof type.errors) throw new EngineError(`CHAT_NOT_FOUND`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.retryChat(id.toLowerCase(), actor, scope)
    switch (result.outcome) {
      case `retried`:
        return { chatId: result.chatId, turnId: result.turnId }
      case `chat_not_found`:
        throw new EngineError(`CHAT_NOT_FOUND`)
      case `invalid`:
        throw new EngineError(`CHAT_INVALID`)
      case `busy`:
        throw new EngineError(`CHAT_BUSY`)
    }
  }
}

/**
 * `engine.project.add`: registers `<owner>/<name>` at lead limit 0 with `{ name }` and answers
 * `{ name, repo }`. A payload that is not exactly a `RepositoryName` under `name` is
 * `PROJECT_NAME_INVALID`; a name registered already is `PROJECT_EXISTS`; a name with no checkout
 * on the host is `PROJECT_NO_CHECKOUT`; an account no group owns yet is `ACCOUNT_NO_GROUP`, and one
 * with no sign-in or of a group the writer is not a member of is `ACCOUNT_NOT_SIGNED_IN`. The
 * project joins its account's group. Each refusal writes nothing.
 */
export function createEngineProjectAddHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectAddCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = AddProjectBody(data.payload)
    if (body instanceof type.errors) {
      // A bad or missing account alone says so; anything else is the name's refusal, as before.
      const named = AddProjectBody.omit(`account`)(omitAccount(data.payload))
      const accountBad = !(named instanceof type.errors)
      throw new EngineError(accountBad ? `ACCOUNT_INVALID` : `PROJECT_NAME_INVALID`)
    }
    const scope = await dependencies.scopeOf(data.actor.userId)
    const outcome = await dependencies.addProject(body.name, body.account, actor, scope)
    if (outcome === `exists`) throw new EngineError(`PROJECT_EXISTS`)
    if (outcome === `no_checkout`) throw new EngineError(`PROJECT_NO_CHECKOUT`)
    if (outcome === `not_offered`) throw new EngineError(`ACCOUNT_NOT_SIGNED_IN`)
    if (outcome === `no_group`) throw new EngineError(`ACCOUNT_NO_GROUP`)
    return { name: body.name, repo: ownerRepo(body.name), account: body.account }
  }
}

/** `payload` without its `account` key, to read the rest of an add on its own. */
function omitAccount(payload: unknown): unknown {
  if (typeof payload !== `object` || payload === null || Array.isArray(payload)) return payload
  const { account: _, ...rest } = payload as Record<string, unknown>
  return rest
}

/**
 * `engine.project.account`: sets project `name`'s account with `{ name, value, expected }` (an
 * `AccountBody` beside the name) and answers the `ProjectAccountChange`. A name that is not a
 * `ProjectName`, that no project with a page has, or whose group the writer is not a member of, is
 * `PROJECT_NOT_FOUND`; a project with no account (no group) is `PROJECT_NO_GROUP`; a payload that
 * is no object, or whose value is no `AccountName`, is `ACCOUNT_INVALID`; an account that is not
 * `expected` now is `ACCOUNT_CHANGED` with the account now; one of another group is
 * `ACCOUNT_OTHER_GROUP`; one with no token file on the host is `ACCOUNT_NOT_SIGNED_IN`. A `value`
 * equal to the account now writes nothing.
 */
export function createEngineProjectAccountHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectAccountCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`ACCOUNT_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    const scope = await memberScope(dependencies, data, name)
    const body = AccountBody(rest)
    if (body instanceof type.errors) throw new EngineError(`ACCOUNT_INVALID`)
    const result = await dependencies.setProjectAccount(
      name,
      body.value,
      body.expected,
      actor,
      scope,
    )
    switch (result.outcome) {
      case `set`:
      case `unchanged`:
        return result.change
      case `not_found`:
        throw new EngineError(`PROJECT_NOT_FOUND`)
      case `no_group`:
        throw new EngineError(`PROJECT_NO_GROUP`)
      case `changed`:
        throw new EngineError(`ACCOUNT_CHANGED`, result.current)
      case `other_group`:
        throw new EngineError(`ACCOUNT_OTHER_GROUP`)
      case `not_offered`:
        throw new EngineError(`ACCOUNT_NOT_SIGNED_IN`)
    }
  }
}

/**
 * `engine.account.group`: assigns an account to a group, or moves it to another, with an
 * `AccountGroupBody` `{ account, group, expected }` and answers the `AccountGroupChange`. A payload
 * that is no `AccountGroupBody` is `GROUP_INVALID`; an account neither on the host nor in a group,
 * a group that is not live, or a group (target or current) the writer is not a member of, is
 * `GROUP_NOT_FOUND`; a group now that is not `expected` is `GROUP_CHANGED`; an account a project
 * still runs on is `ACCOUNT_IN_USE`, since that project would be left on another group's account.
 * An account of a deleted group counts as one of no group, and its projects move with it.
 * Each refusal writes nothing.
 */
export function createEngineAccountGroupHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAccountGroupCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = AccountGroupBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`GROUP_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.setAccountGroup(
      body.account,
      body.group,
      body.expected,
      actor,
      scope,
    )
    switch (result.outcome) {
      case `set`:
      case `unchanged`:
        return result.change
      case `not_found`:
        throw new EngineError(`GROUP_NOT_FOUND`)
      case `changed`:
        throw new EngineError(`GROUP_CHANGED`, result.current)
      case `in_use`:
        throw new EngineError(`ACCOUNT_IN_USE`)
    }
  }
}

/**
 * `engine.project.group`: moves project `name` to another group, onto one of that group's
 * accounts, with `{ name, group, account, expected }` (a `ProjectGroupBody` beside the name) and
 * answers the `ProjectGroupChange`. A name that is not a `ProjectName`, that no project with a
 * page has, or whose group the writer is not a member of, is `PROJECT_NOT_FOUND`; a payload that is
 * no object or no `ProjectGroupBody` is `GROUP_INVALID`; a group that is not live or not one of the
 * writer's is `GROUP_NOT_FOUND`; a group now that is not `expected` is `GROUP_CHANGED`; an account
 * outside the target group is `ACCOUNT_OTHER_GROUP`; one with no sign-in is
 * `ACCOUNT_NOT_SIGNED_IN`. Each refusal writes nothing.
 */
export function createEngineProjectGroupHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectGroupCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`GROUP_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    const scope = await memberScope(dependencies, data, name)
    const body = ProjectGroupBody(rest)
    if (body instanceof type.errors) throw new EngineError(`GROUP_INVALID`)
    const result = await dependencies.setProjectGroup(
      name,
      body.group,
      body.account,
      body.expected,
      actor,
      scope,
    )
    switch (result.outcome) {
      case `set`:
      case `unchanged`:
        return result.change
      case `not_found`:
        throw new EngineError(`PROJECT_NOT_FOUND`)
      case `group_not_found`:
        throw new EngineError(`GROUP_NOT_FOUND`)
      case `changed`:
        throw new EngineError(`GROUP_CHANGED`, result.current)
      case `other_group`:
        throw new EngineError(`ACCOUNT_OTHER_GROUP`)
      case `not_offered`:
        throw new EngineError(`ACCOUNT_NOT_SIGNED_IN`)
    }
  }
}

/**
 * `engine.project.lead-limit`: sets project `name`'s lead limit with `{ name, value, expected }`
 * (a `LeadLimitBody` beside the name) and answers the `LeadLimitChange`. A name that is not a
 * `ProjectName`, or that no project with a page has, is `PROJECT_NOT_FOUND`; a payload that is no
 * object, or whose numbers are no `LeadLimitBody`, is `LEAD_LIMIT_INVALID`; a limit that is not
 * `expected` now is `LEAD_LIMIT_CHANGED` with the limit now. A `value` equal to the limit now
 * writes nothing whatever `expected` says, so a retry that landed already is no conflict.
 */
export function createEngineProjectLeadLimitHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectLeadLimitCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`LEAD_LIMIT_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    await memberScope(dependencies, data, name)
    const body = LeadLimitBody(rest)
    if (body instanceof type.errors) throw new EngineError(`LEAD_LIMIT_INVALID`)
    const result = await dependencies.setLeadLimit(name, body.value, body.expected, actor)
    switch (result.outcome) {
      case `set`:
      case `unchanged`:
        return result.change
      case `not_found`:
        throw new EngineError(`PROJECT_NOT_FOUND`)
      case `changed`:
        throw new EngineError(`LEAD_LIMIT_CHANGED`, result.current)
    }
  }
}

/**
 * `engine.group.limit`: sets a group's daily limit with a `GroupLimitBody` `{ group, value,
 * expected }` and answers the `GroupLimitChange`. A payload that is no `GroupLimitBody` is
 * `GROUP_LIMIT_INVALID`; a group that is not live or not one of the writer's is `GROUP_NOT_FOUND`;
 * a limit that is not `expected` now is `GROUP_LIMIT_CHANGED` with the limit now. A `value` equal
 * to `expected` and to the limit now writes nothing.
 */
export function createEngineGroupLimitHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineGroupLimitCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = GroupLimitBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`GROUP_LIMIT_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.setGroupLimit(
      body.group,
      body.value,
      body.expected,
      actor,
      scope,
      now(),
    )
    switch (result.outcome) {
      case `set`:
      case `unchanged`:
        return result.change
      case `not_found`:
        throw new EngineError(`GROUP_NOT_FOUND`)
      case `changed`:
        throw new EngineError(`GROUP_LIMIT_CHANGED`, result.current)
    }
  }
}

/**
 * `engine.pause.set`: pauses the new engine or resumes it with a `PauseBody`
 * `{ value, expected, expectedUntil?, until? }` and answers the `PauseChange`. A payload that is no
 * `PauseBody`, or an `until` at or before the clock or more than {@link PAUSE_UNTIL_MAX_DAYS} days
 * after it, is `PAUSE_INVALID`; a reason or end that is not the expected one now is `PAUSE_CHANGED`
 * with the reason now. A
 * `value` and `until` equal to the pause now write nothing.
 */
export function createEnginePauseSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EnginePauseSetCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = PauseBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`PAUSE_INVALID`)
    const at = now()
    const until = body.until ?? null
    const ahead = until === null ? 1 : until.getTime() - at.getTime()
    if (ahead <= 0 || ahead > PAUSE_UNTIL_MAX_DAYS * 86_400_000) {
      throw new EngineError(`PAUSE_INVALID`)
    }
    const result = await dependencies.setPause(body.value, pauseSeen(body), actor, until, at)
    if (result.outcome === `changed`) throw new EngineError(`PAUSE_CHANGED`, result.current)
    return result.change
  }
}

/**
 * `engine.account_pause.set`: pauses one account or resumes it with an `AccountPauseBody`
 * `{ account, value, expected, expectedUntil?, until? }` and answers the `PauseChange`. An account
 * outside the writer's scope, or unknown, is `GROUP_NOT_FOUND` before checking `expected`; a payload that is
 * no `AccountPauseBody`, or an `until` not ahead within {@link PAUSE_UNTIL_MAX_DAYS} days, is
 * `PAUSE_INVALID`; a reason or end that is not the expected one now is `PAUSE_CHANGED` with the
 * reason now.
 */
export function createEngineAccountPauseSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAccountPauseSetCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = AccountPauseBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`PAUSE_INVALID`)
    const at = now()
    const until = body.until ?? null
    const ahead = until === null ? 1 : until.getTime() - at.getTime()
    if (ahead <= 0 || ahead > PAUSE_UNTIL_MAX_DAYS * 86_400_000) {
      throw new EngineError(`PAUSE_INVALID`)
    }
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.setAccountPause(
      body.account,
      body.value,
      pauseSeen(body),
      actor,
      until,
      at,
      scope,
    )
    if (result.outcome === `not_found`) throw new EngineError(`GROUP_NOT_FOUND`)
    if (result.outcome === `changed`) throw new EngineError(`PAUSE_CHANGED`, result.current)
    return result.change
  }
}

/**
 * `engine.group_pause.set`: pauses one group or resumes it with a `GroupPauseBody`
 * `{ group, value, expected, expectedUntil?, until? }` and answers the `PauseChange`. A group
 * outside the writer's scope, deleted, or unknown is `GROUP_NOT_FOUND` before checking `expected`;
 * a payload that is no `GroupPauseBody`, or an `until` not ahead within {@link PAUSE_UNTIL_MAX_DAYS}
 * days, is `PAUSE_INVALID`; a reason or end that is not the expected one now is `PAUSE_CHANGED` with
 * the reason now.
 */
export function createEngineGroupPauseSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineGroupPauseSetCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = GroupPauseBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`PAUSE_INVALID`)
    const at = now()
    const until = body.until ?? null
    const ahead = until === null ? 1 : until.getTime() - at.getTime()
    if (ahead <= 0 || ahead > PAUSE_UNTIL_MAX_DAYS * 86_400_000) {
      throw new EngineError(`PAUSE_INVALID`)
    }
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.setGroupPause(
      body.group,
      body.value,
      pauseSeen(body),
      actor,
      until,
      at,
      scope,
    )
    if (result.outcome === `not_found`) throw new EngineError(`GROUP_NOT_FOUND`)
    if (result.outcome === `changed`) throw new EngineError(`PAUSE_CHANGED`, result.current)
    return result.change
  }
}

/**
 * `engine.project.live`: turns Live on or off for project `name` with `{ name, live }`
 * and answers the `ProjectLiveChange`. A name that is not a `ProjectName`, or that no project with
 * a page has, is `PROJECT_NOT_FOUND`; a payload that is no object, or whose other keys are no
 * `ProjectLiveBody`, is `PROJECT_LIVE_INVALID`. A project already in that state writes nothing.
 */
export function createEngineProjectLiveHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectLiveCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`PROJECT_LIVE_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    await memberScope(dependencies, data, name)
    const body = ProjectLiveBody(rest)
    if (body instanceof type.errors) throw new EngineError(`PROJECT_LIVE_INVALID`)
    const result = await dependencies.setProjectLive(name, body.live, actor)
    if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
    return result.change
  }
}

/**
 * `engine.project.checks`: sets the checks project `name`'s pull requests need green, whether a
 * head with no checks may merge and, with `merging`, whether merge on green merges there at all,
 * with `{ name, required, withoutCi, merging? }`, and answers the
 * `ProjectChecksChange` (docs/engine-projects.md, "Set a project's checks"). A name that is not a
 * `ProjectName`, or that no project with a page has, is `PROJECT_NOT_FOUND`; a payload that is no
 * object, or whose other keys are no `ProjectChecksBody`, is `PROJECT_CHECKS_INVALID`. The same
 * rule again writes nothing.
 */
export function createEngineProjectChecksHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectChecksCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`PROJECT_CHECKS_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    await memberScope(dependencies, data, name)
    const body = ProjectChecksBody(rest)
    if (body instanceof type.errors) throw new EngineError(`PROJECT_CHECKS_INVALID`)
    const rule = {
      required: [...body.required],
      withoutCi: body.withoutCi,
      ...(body.merging === undefined ? {} : { merging: body.merging }),
    }
    const result = await dependencies.setProjectChecks(name, rule, actor)
    if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
    return result.change
  }
}

/**
 * `engine.project.stop`: stops project `name` for a reason, or clears its stop, with
 * `{ name, value, expected }` and answers the `ProjectStopChange`. A name that is not a
 * `ProjectName`, or that no project with a page has, is `PROJECT_NOT_FOUND`; a payload that is no
 * object, or whose other keys are no `ProjectStopBody`, is `PROJECT_STOP_INVALID`; a reason that is
 * not `expected` now is `PROJECT_STOP_CHANGED` with the reason now. A `value` equal to the reason
 * now writes nothing.
 */
export function createEngineProjectStopHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectStopCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`PROJECT_STOP_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    await memberScope(dependencies, data, name)
    const body = ProjectStopBody(rest)
    if (body instanceof type.errors) throw new EngineError(`PROJECT_STOP_INVALID`)
    const result = await dependencies.setProjectStop(name, body.value, body.expected, actor)
    if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
    if (result.outcome === `changed`) {
      throw new EngineError(`PROJECT_STOP_CHANGED`, result.current)
    }
    return result.change
  }
}

/**
 * `engine.project.review`: turns project `name`'s daily review on or off with `{ name, on }` and
 * answers the `ProjectReviewChange`. A name that is not a `ProjectName`, or that no project with a
 * page has, is `PROJECT_NOT_FOUND`; a payload that is no object, or whose other keys are no
 * `ProjectReviewBody`, is `PROJECT_REVIEW_INVALID`. A review already in that state writes nothing.
 */
export function createEngineProjectReviewHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineProjectReviewCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = NamedPayload(data.payload)
    if (payload instanceof type.errors) throw new EngineError(`PROJECT_REVIEW_INVALID`)
    const { name: given, ...rest } = payload
    const name = ProjectName(given)
    if (name instanceof type.errors) throw new EngineError(`PROJECT_NOT_FOUND`)
    await memberScope(dependencies, data, name)
    const body = ProjectReviewBody(rest)
    if (body instanceof type.errors) throw new EngineError(`PROJECT_REVIEW_INVALID`)
    const result = await dependencies.setProjectReview(name, body.on, actor)
    if (result.outcome === `not_found`) throw new EngineError(`PROJECT_NOT_FOUND`)
    return result.change
  }
}

/**
 * `engine.ceiling.set`: sets the new engine's own lead ceiling with a `CeilingBody`
 * `{ value, expected }` and answers the `CeilingChange`. A payload that is no `CeilingBody` is
 * `CEILING_INVALID`; a ceiling that is neither `expected` nor `value` now is `CEILING_CHANGED` with
 * the ceiling now. A `value` equal to the ceiling now writes no audit row or notice, whatever
 * `expected` says (`setCeiling`).
 */
export function createEngineCeilingSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineCeilingSetCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = CeilingBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`CEILING_INVALID`)
    const result = await dependencies.setCeiling(body.value, body.expected, actor)
    if (result.outcome === `changed`) throw new EngineError(`CEILING_CHANGED`, result.current)
    return result.change
  }
}

/**
 * `engine.load_limits.set`: sets the new engine's own load-hold limit with a `LoadLimitsBody`
 * `{ value, expected }` and answers the `LoadLimitsChange`. A payload that is no `LoadLimitsBody`
 * is `LOAD_LIMITS_INVALID`; a limit now that is neither `expected` nor `value` is
 * `LOAD_LIMITS_CHANGED` with the limit now. A `value` equal to the limit now writes nothing
 * whatever `expected` says.
 */
export function createEngineLoadLimitsSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineLoadLimitsSetCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = LoadLimitsBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`LOAD_LIMITS_INVALID`)
    const result = await dependencies.setLoadLimits(body.value, body.expected, actor)
    if (result.outcome === `changed`) throw new EngineError(`LOAD_LIMITS_CHANGED`, result.current)
    return result.change
  }
}

/** Save one workstation policy for all groups after checking the live role. */
export function createEngineWorkstationCpuSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineWorkstationCpuSetCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = WorkstationCpuBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`WORKSTATION_CPU_INVALID`)
    const result = await dependencies.setWorkstationCpu(body.value, body.expected, actor)
    if (result.outcome === `changed`) {
      throw new EngineError(`WORKSTATION_CPU_CHANGED`, result.current)
    }
    return result.change
  }
}

/** Request a retry of the shared CPU budget after checking the live role. */
export function createEngineWorkstationCpuRetryHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineWorkstationCpuRetryCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = WorkstationCpuRetryBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`WORKSTATION_CPU_INVALID`)
    const result = await dependencies.retryWorkstationCpu(body.expected, actor)
    if (result.outcome === `changed`) {
      throw new EngineError(`WORKSTATION_CPU_CHANGED`, result.current)
    }
    return result.result
  }
}

/**
 * `engine.priorities.set`: sets the new engine's own project priorities with a `PrioritiesBody`
 * `{ value, expected }` and answers the `PrioritiesChange`, both within the writer's group scope:
 * they order, weigh and focus the projects of their groups (and, for an administrator, those of
 * no group), and every other project keeps its place, weight and focus, unnamed in any answer. A
 * payload that is no `PrioritiesBody`, or whose `value` does not list exactly the projects in
 * scope, is `PRIORITIES_INVALID`; priorities in scope that are neither `expected` nor `value` now
 * are `PRIORITIES_CHANGED` with those priorities now. A `value` equal to the priorities now
 * writes nothing whatever `expected` says. The mode and the longest wait are host-wide.
 */
export function createEnginePrioritiesSetHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EnginePrioritiesSetCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = PrioritiesBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`PRIORITIES_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    const result = await dependencies.setPriorities(body.value, body.expected, actor, scope, now())
    if (result.outcome === `invalid`) throw new EngineError(`PRIORITIES_INVALID`)
    if (result.outcome === `changed`) throw new EngineError(`PRIORITIES_CHANGED`, result.current)
    return result.change
  }
}

/**
 * `engine.push.test`: asks the engine on the host to send a test push on its next poll, with `{}`,
 * and answers the {@link TestPushRequest}: a new one, or the one that waits already, so asking
 * again before it goes out sends one push. Any other payload is `PUSH_TEST_INVALID`.
 */
export function createEnginePushTestHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EnginePushTestCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    if (PushTestBody(data.payload) instanceof type.errors) {
      throw new EngineError(`PUSH_TEST_INVALID`)
    }
    return await dependencies.requestTestPush(actor, now())
  }
}

/** The idea an answer or Undo stored, or its refusal as an {@link EngineError}. */
function answeredIdea(result: WeeklyAnswerOutcome): WeeklyIdea {
  switch (result.outcome) {
    case `saved`:
    case `unchanged`:
      return result.idea
    case `not_found`:
      throw new EngineError(`WEEKLY_IDEA_NOT_FOUND`)
    case `answered`:
      throw new EngineError(`WEEKLY_IDEA_ANSWERED`)
  }
}

/**
 * `engine.weekly_idea.answer`: approves or skips one idea of a weekly message with a
 * {@link WeeklyIdeaAnswerBody}, and answers the idea as stored. Any other payload is
 * `WEEKLY_IDEA_INVALID`; an idea that does not exist, or whose writer does not see every group, is
 * `WEEKLY_IDEA_NOT_FOUND`; one with the other answer is `WEEKLY_IDEA_ANSWERED`.
 */
export function createEngineWeeklyIdeaAnswerHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineWeeklyIdeaAnswerCommand> {
  const now = dependencies.now ?? (() => new Date())
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const body = WeeklyIdeaAnswerBody(data.payload)
    if (body instanceof type.errors) throw new EngineError(`WEEKLY_IDEA_INVALID`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    return answeredIdea(
      await dependencies.answerWeeklyIdea(body.id, body.decision, actor, scope, now()),
    )
  }
}

/**
 * `engine.weekly_idea.undo`: takes the answer of idea `{ id }` back, and answers the idea as
 * stored. A payload that is not one UUID under `id` is `WEEKLY_IDEA_NOT_FOUND`, as is an idea that
 * does not exist or whose writer does not see every group.
 */
export function createEngineWeeklyIdeaUndoHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineWeeklyIdeaUndoCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = UndoPayload(data.payload)
    const id = payload instanceof type.errors ? null : Uuid(payload.id)
    if (id === null || id instanceof type.errors) throw new EngineError(`WEEKLY_IDEA_NOT_FOUND`)
    const scope = await dependencies.scopeOf(data.actor.userId)
    return answeredIdea(await dependencies.undoWeeklyIdea(id, actor, scope))
  }
}
