import type {
  AccountGroupChange,
  CeilingChange,
  GroupLimitChange,
  LeadLimitChange,
  LoadLimitsChange,
  PauseChange,
  PrioritiesChange,
  ProjectAccountChange,
  ProjectChecksChange,
  ProjectGroupChange,
  ProjectLiveChange,
  ProjectReviewChange,
  ProjectStopChange,
  TestPushRequest,
  WaitingAnswer,
  WeeklyIdea,
  WorkstationCpuChange,
  WorkstationCpuRetryResult,
} from "@domain/engine"
import type { Actor } from "@domain/identity"
import type { Operations } from "@spy4x/realtime/operations"
import {
  EngineAccountGroupCommand,
  EngineAccountPauseSetCommand,
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineCeilingSetCommand,
  EngineChatRetryCommand,
  EngineChatSendCommand,
  type EngineChatSendResult,
  EngineGroupLimitCommand,
  EngineGroupPauseSetCommand,
  EngineLoadLimitsSetCommand,
  EnginePauseSetCommand,
  EnginePrioritiesSetCommand,
  EngineProjectAccountCommand,
  EngineProjectAddCommand,
  type EngineProjectAddResult,
  EngineProjectChecksCommand,
  EngineProjectGroupCommand,
  EngineProjectLeadLimitCommand,
  EngineProjectLiveCommand,
  EngineProjectReviewCommand,
  EngineProjectStopCommand,
  EnginePushTestCommand,
  EngineRunMessageCommand,
  type EngineRunMessageResult,
  EngineRunStopCommand,
  type EngineRunStopResult,
  EngineWeeklyIdeaAnswerCommand,
  EngineWeeklyIdeaUndoCommand,
  EngineWorkstationCpuRetryCommand,
  EngineWorkstationCpuSetCommand,
} from "../../cqrs/commands.ts"
import { discardingPages, type KeptPages } from "../../services/engine-news.ts"
import type { OperationBuses } from "../operation-buses.ts"

/** What the engine operations need from the app: the command bus, one port per command. */
export interface EngineOperationDependencies {
  addProject(command: EngineProjectAddCommand): Promise<EngineProjectAddResult>
  answer(command: EngineAnswerCommand): Promise<WaitingAnswer>
  answerWeeklyIdea(command: EngineWeeklyIdeaAnswerCommand): Promise<WeeklyIdea>
  messageRun(command: EngineRunMessageCommand): Promise<EngineRunMessageResult>
  requestTestPush(command: EnginePushTestCommand): Promise<TestPushRequest>
  retryChat(command: EngineChatRetryCommand): Promise<EngineChatSendResult>
  sendChat(command: EngineChatSendCommand): Promise<EngineChatSendResult>
  setAccountGroup(command: EngineAccountGroupCommand): Promise<AccountGroupChange>
  setAccountPause(command: EngineAccountPauseSetCommand): Promise<PauseChange>
  setCeiling(command: EngineCeilingSetCommand): Promise<CeilingChange>
  setGroupLimit(command: EngineGroupLimitCommand): Promise<GroupLimitChange>
  setGroupPause(command: EngineGroupPauseSetCommand): Promise<PauseChange>
  setLeadLimit(command: EngineProjectLeadLimitCommand): Promise<LeadLimitChange>
  setLoadLimits(command: EngineLoadLimitsSetCommand): Promise<LoadLimitsChange>
  setPause(command: EnginePauseSetCommand): Promise<PauseChange>
  setPriorities(command: EnginePrioritiesSetCommand): Promise<PrioritiesChange>
  setProjectAccount(command: EngineProjectAccountCommand): Promise<ProjectAccountChange>
  setProjectChecks(command: EngineProjectChecksCommand): Promise<ProjectChecksChange>
  setProjectGroup(command: EngineProjectGroupCommand): Promise<ProjectGroupChange>
  setProjectLive(command: EngineProjectLiveCommand): Promise<ProjectLiveChange>
  setProjectReview(command: EngineProjectReviewCommand): Promise<ProjectReviewChange>
  setProjectStop(command: EngineProjectStopCommand): Promise<ProjectStopChange>
  retryWorkstationCpu(command: EngineWorkstationCpuRetryCommand): Promise<WorkstationCpuRetryResult>
  setWorkstationCpu(command: EngineWorkstationCpuSetCommand): Promise<WorkstationCpuChange>
  stopRun(command: EngineRunStopCommand): Promise<EngineRunStopResult>
  undoAnswer(command: EngineAnswerUndoCommand): Promise<{ id: string }>
  undoWeeklyIdea(command: EngineWeeklyIdeaUndoCommand): Promise<WeeklyIdea>
}

/**
 * {@link createEngineOperations} with each request dispatched on the command bus. A command that
 * succeeds discards `keptPages` before its answer.
 */
export function engineOperationsOnBuses(
  buses: Pick<OperationBuses, "commandBus"> & { keptPages: KeptPages },
): Operations<Actor> {
  const commandBus = discardingPages(buses.commandBus, buses.keptPages)
  return createEngineOperations({
    addProject: (command) => commandBus.execute(command),
    answer: (command) => commandBus.execute(command),
    answerWeeklyIdea: (command) => commandBus.execute(command),
    messageRun: (command) => commandBus.execute(command),
    requestTestPush: (command) => commandBus.execute(command),
    retryChat: (command) => commandBus.execute(command),
    sendChat: (command) => commandBus.execute(command),
    setAccountGroup: (command) => commandBus.execute(command),
    setAccountPause: (command) => commandBus.execute(command),
    setCeiling: (command) => commandBus.execute(command),
    setGroupLimit: (command) => commandBus.execute(command),
    setGroupPause: (command) => commandBus.execute(command),
    setLeadLimit: (command) => commandBus.execute(command),
    setLoadLimits: (command) => commandBus.execute(command),
    setPause: (command) => commandBus.execute(command),
    setPriorities: (command) => commandBus.execute(command),
    setProjectAccount: (command) => commandBus.execute(command),
    setProjectChecks: (command) => commandBus.execute(command),
    setProjectGroup: (command) => commandBus.execute(command),
    setProjectLive: (command) => commandBus.execute(command),
    setProjectReview: (command) => commandBus.execute(command),
    setProjectStop: (command) => commandBus.execute(command),
    retryWorkstationCpu: (command) => commandBus.execute(command),
    setWorkstationCpu: (command) => commandBus.execute(command),
    stopRun: (command) => commandBus.execute(command),
    undoAnswer: (command) => commandBus.execute(command),
    undoWeeklyIdea: (command) => commandBus.execute(command),
  })
}

/**
 * The engine's writes, one per {@link EngineOperationDependencies} port, each sent by the page that
 * shows what it changes, if any. Each is a command, so a retry with its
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
    "engine.chat.retry": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.retryChat(
          new EngineChatRetryCommand({ actor, payload, requestId, idempotencyKey }),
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
    "engine.account_pause.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setAccountPause(
          new EngineAccountPauseSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.group_pause.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setGroupPause(
          new EngineGroupPauseSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.live": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectLive(
          new EngineProjectLiveCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.checks": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectChecks(
          new EngineProjectChecksCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.stop": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectStop(
          new EngineProjectStopCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.project.review": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setProjectReview(
          new EngineProjectReviewCommand({ actor, payload, requestId, idempotencyKey }),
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
    "engine.workstation_cpu.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setWorkstationCpu(
          new EngineWorkstationCpuSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.workstation_cpu.retry": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.retryWorkstationCpu(
          new EngineWorkstationCpuRetryCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.priorities.set": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.setPriorities(
          new EnginePrioritiesSetCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.push.test": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.requestTestPush(
          new EnginePushTestCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.weekly_idea.answer": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.answerWeeklyIdea(
          new EngineWeeklyIdeaAnswerCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
    "engine.weekly_idea.undo": {
      kind: "command",
      handle: async ({ actor, requestId, payload, idempotencyKey }) =>
        await dependencies.undoWeeklyIdea(
          new EngineWeeklyIdeaUndoCommand({ actor, payload, requestId, idempotencyKey }),
        ),
    },
  }
}
