import type { WaitingAnswer } from "@domain/engine"
import type { Actor } from "@domain/identity"
import type { Operations } from "@spy4x/realtime/operations"
import {
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineRunStopCommand,
  type EngineRunStopResult,
} from "../../cqrs/commands.ts"

/** What the engine operations need from the app: the command bus, one port per command. */
export interface EngineOperationDependencies {
  answer(command: EngineAnswerCommand): Promise<WaitingAnswer>
  undoAnswer(command: EngineAnswerUndoCommand): Promise<{ id: string }>
  stopRun(command: EngineRunStopCommand): Promise<EngineRunStopResult>
}

/**
 * `engine.answer`, `engine.answer.undo` and `engine.run.stop`, the engine's writes from Now and a
 * project's page. Each is a command, so a retry with its idempotency key runs once. The payload is
 * passed on unread: the handler checks the role first, then the payload (`handlers.ts`).
 */
export function createEngineOperations(
  dependencies: EngineOperationDependencies,
): Operations<Actor> {
  return {
    "engine.answer": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.answer(
          new EngineAnswerCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.answer.undo": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.undoAnswer(
          new EngineAnswerUndoCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.run.stop": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.stopRun(
          new EngineRunStopCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
  }
}
