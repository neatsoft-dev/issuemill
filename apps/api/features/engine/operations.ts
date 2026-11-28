import type {
  AccountGroupChange,
  CeilingChange,
  GroupLimitChange,
  LeadLimitChange,
  LoadLimitsChange,
  PauseChange,
  PrioritiesChange,
  ProjectAccountChange,
  ProjectGroupChange,
  ProjectLiveChange,
  ProjectStopChange,
  WaitingAnswer,
} from "@domain/engine"
import type { Actor } from "@domain/identity"
import type { Operations } from "@spy4x/realtime/operations"
import {
  EngineAccountGroupCommand,
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineCeilingSetCommand,
  EngineChatSendCommand,
  type EngineChatSendResult,
  EngineGroupLimitCommand,
  EngineLoadLimitsSetCommand,
  EnginePauseSetCommand,
  EnginePrioritiesSetCommand,
  EngineProjectAccountCommand,
  EngineProjectAddCommand,
  type EngineProjectAddResult,
  EngineProjectGroupCommand,
  EngineProjectLeadLimitCommand,
  EngineProjectLiveCommand,
  EngineProjectStopCommand,
  EngineRunMessageCommand,
  type EngineRunMessageResult,
  EngineRunStopCommand,
  type EngineRunStopResult,
} from "../../cqrs/commands.ts"

/** What the engine operations need from the app: the command bus, one port per command. */
export interface EngineOperationDependencies {
  answer(command: EngineAnswerCommand): Promise<WaitingAnswer>
  undoAnswer(command: EngineAnswerUndoCommand): Promise<{ id: string }>
  stopRun(command: EngineRunStopCommand): Promise<EngineRunStopResult>
  messageRun(command: EngineRunMessageCommand): Promise<EngineRunMessageResult>
  sendChat(command: EngineChatSendCommand): Promise<EngineChatSendResult>
  addProject(command: EngineProjectAddCommand): Promise<EngineProjectAddResult>
  setLeadLimit(command: EngineProjectLeadLimitCommand): Promise<LeadLimitChange>
  setPause(command: EnginePauseSetCommand): Promise<PauseChange>
  setProjectLive(command: EngineProjectLiveCommand): Promise<ProjectLiveChange>
  setProjectStop(command: EngineProjectStopCommand): Promise<ProjectStopChange>
  setProjectAccount(command: EngineProjectAccountCommand): Promise<ProjectAccountChange>
  setAccountGroup(command: EngineAccountGroupCommand): Promise<AccountGroupChange>
  setProjectGroup(command: EngineProjectGroupCommand): Promise<ProjectGroupChange>
  setGroupLimit(command: EngineGroupLimitCommand): Promise<GroupLimitChange>
  setCeiling(command: EngineCeilingSetCommand): Promise<CeilingChange>
  setLoadLimits(command: EngineLoadLimitsSetCommand): Promise<LoadLimitsChange>
  setPriorities(command: EnginePrioritiesSetCommand): Promise<PrioritiesChange>
}

/**
 * The engine's writes: `engine.answer`, `engine.answer.undo` and `engine.run.stop` from Now and a
 * project's page, and `engine.project.add` and `engine.project.lead-limit`
 * from the Projects, project and Limits pages, `engine.pause.set`, `engine.project.live` and
 * `engine.ceiling.set` and `engine.load_limits.set` from the Limits page, `engine.priorities.set`
 * from the Priorities page, `engine.account.group` and `engine.group.limit` from the Limits page
 * and `engine.project.group` from a project's page, and `engine.project.stop`, `engine.run.message`
 * and `engine.chat.send`, which have no page yet. Each is a command, so a retry with its
 * idempotency key runs once. The payload is passed on unread: the handler checks the role first,
 * then the payload (`handlers.ts`).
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
    "engine.run.message": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.messageRun(
          new EngineRunMessageCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.chat.send": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.sendChat(
          new EngineChatSendCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.add": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.addProject(
          new EngineProjectAddCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.lead-limit": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setLeadLimit(
          new EngineProjectLeadLimitCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.pause.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setPause(
          new EnginePauseSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.live": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectLive(
          new EngineProjectLiveCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.stop": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectStop(
          new EngineProjectStopCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.account": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectAccount(
          new EngineProjectAccountCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.account.group": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setAccountGroup(
          new EngineAccountGroupCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.group": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectGroup(
          new EngineProjectGroupCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.group.limit": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setGroupLimit(
          new EngineGroupLimitCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.ceiling.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setCeiling(
          new EngineCeilingSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.load_limits.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setLoadLimits(
          new EngineLoadLimitsSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.priorities.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setPriorities(
          new EnginePrioritiesSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
  }
}
