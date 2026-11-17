import { type } from "arktype"
import { AnswerBody, type AnswerInput, EngineError, StopRunBody } from "@domain/engine"
import { canSteerEngine, type UserRole } from "@domain/identity"
import type { CommandHandler } from "@spy4x/platform/cqrs"
import type { AnswerActor, AnswerOutcome, UndoOutcome } from "@server/engine-asks/answers.ts"
import type { AskStopOutcome } from "@server/engine-runs/stop-request.ts"
import type {
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineRunStopCommand,
  EngineWritePayload,
} from "../../cqrs/commands.ts"

/** What the engine's write handlers need from the app: the live role and the three writes. */
export interface EngineHandlerDependencies {
  /** The role of the live, unblocked person `userId`; `null` when there is none. */
  roleOf(userId: number): Promise<UserRole | null>
  /** Stores an answer to one "Needs you" row, with its audit row. */
  answer(input: AnswerInput, actor: AnswerActor): Promise<AnswerOutcome>
  /** Undoes the live answer `id`, with its audit row. */
  undoAnswer(id: string, actor: AnswerActor): Promise<UndoOutcome>
  /** Asks run `id` to stop at `at`, gracefully or now, with its audit row. */
  stopRun(id: string, now: boolean, actor: AnswerActor, at: Date): Promise<AskStopOutcome>
  now?: () => Date
}

const Uuid = type(`string.uuid`)
/** An Undo's payload: the answer's id. Any other key is refused. */
const UndoPayload = type({ "+": `reject`, id: `unknown` })
/** A stop's payload before its `now` is read: the run's id beside it. */
const StopPayload = type({ "id?": `unknown`, "+": `ignore` })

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
 * `engine.answer`: answers one "Needs you" row with an {@link AnswerBody}. A payload that is no
 * `AnswerBody` is `ANSWER_INVALID`; the store's refusals are `ANSWER_EMPTY`,
 * `ANSWER_OPTION_INVALID`, `ASK_NOT_WAITING` and `ASK_ANSWERED`. Each refusal writes nothing.
 */
export function createEngineAnswerHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAnswerCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const input = AnswerBody(data.payload)
    if (input instanceof type.errors) throw new EngineError(`ANSWER_INVALID`)
    const result = await dependencies.answer(input, actor)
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
 * `id`, or an id no answer has, is `ANSWER_NOT_FOUND`; an answer undone already is `ANSWER_UNDONE`.
 */
export function createEngineAnswerUndoHandler(
  dependencies: EngineHandlerDependencies,
): CommandHandler<EngineAnswerUndoCommand> {
  return async ({ data }) => {
    const actor = await administrator(dependencies, data)
    const payload = UndoPayload(data.payload)
    const id = payload instanceof type.errors ? null : Uuid(payload.id)
    if (id === null || id instanceof type.errors) throw new EngineError(`ANSWER_NOT_FOUND`)
    const outcome = await dependencies.undoAnswer(id, actor)
    if (outcome === `not_found`) throw new EngineError(`ANSWER_NOT_FOUND`)
    if (outcome === `undone_already`) throw new EngineError(`ANSWER_UNDONE`)
    return { id }
  }
}

/**
 * `engine.run.stop`: asks run `id` of the new engine to wrap up and stop (`now: false`) or to stop
 * now, with `{ id, now }`. A payload that is no object, or whose other keys are no
 * {@link StopRunBody}, is `STOP_INVALID`; an id that is no UUID or no run of the new engine is
 * `RUN_NOT_FOUND`; a run that is not running is `RUN_ENDED`. Asking again what is pending answers
 * the same stop and writes nothing.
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
    const result = await dependencies.stopRun(id, body.now, actor, now())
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
