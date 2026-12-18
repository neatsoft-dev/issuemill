import type postgres from "postgres"
import { CommandBus } from "@spy4x/platform/cqrs"
import { createIdempotencyMiddleware, PostgresIdempotencyStore } from "@spy4x/server/idempotency"
import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/answers.ts"
import { retryChat, sendChat } from "@server/engine-runs/chat-request.ts"
import { sendMessage } from "@server/engine-runs/message-request.ts"
import { askStop } from "@server/engine-runs/stop-request.ts"
import { setProjectAccount } from "@server/engine-settings/account.ts"
import { addProject } from "@server/engine-settings/add-project.ts"
import {
  readGroupScope,
  readProjectGroups,
  setAccountGroup,
  setGroupLimit,
  setProjectGroup,
} from "@server/engine-settings/groups.ts"
import { setLeadLimit } from "@server/engine-settings/lead-limit.ts"
import { setPause } from "@server/engine-settings/pause.ts"
import { setProjectLive } from "@server/engine-settings/live.ts"
import { setProjectChecks } from "@server/engine-settings/checks.ts"
import { setProjectStop } from "@server/engine-settings/stop.ts"
import { setProjectReview } from "@server/engine-settings/review.ts"
import { setCeiling } from "@server/engine-settings/ceiling.ts"
import { setLoadLimits } from "@server/engine-settings/load-limits.ts"
import { setPriorities } from "@server/engine-settings/priorities.ts"
import { requestTestPush } from "@server/engine-pushes/state.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import { fakeEngineDependencies } from "../../apps/api/_testing/fake-engine-dependencies.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  WEB_APP_URL,
} from "../../apps/api/_testing/mutation-requests.ts"
import {
  EngineAccountGroupCommand,
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineCeilingSetCommand,
  EngineChatRetryCommand,
  EngineChatSendCommand,
  EngineGroupLimitCommand,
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
} from "../../apps/api/cqrs/commands.ts"
import { createSessionGate } from "../../apps/api/cqrs/session-gate.ts"
import {
  createEngineAccountGroupHandler,
  createEngineAnswerHandler,
  createEngineAnswerUndoHandler,
  createEngineCeilingSetHandler,
  createEngineChatRetryHandler,
  createEngineChatSendHandler,
  createEngineGroupLimitHandler,
  createEngineLoadLimitsSetHandler,
  createEnginePauseSetHandler,
  createEnginePrioritiesSetHandler,
  createEngineProjectAccountHandler,
  createEngineProjectAddHandler,
  createEngineProjectChecksHandler,
  createEngineProjectGroupHandler,
  createEngineProjectLeadLimitHandler,
  createEngineProjectLiveHandler,
  createEngineProjectReviewHandler,
  createEngineProjectStopHandler,
  createEnginePushTestHandler,
  createEngineRunMessageHandler,
  createEngineRunStopHandler,
} from "../../apps/api/features/engine/handlers.ts"
import { createEngineOperations } from "../../apps/api/features/engine/operations.ts"
import { createCallRoute } from "../../apps/api/routes/call.ts"
import { toRequestError } from "../../apps/api/services/realtime.ts"

/** One call's answer: its status, and the operation's result or the API's error body. */
export interface EngineCallAnswer {
  status: number
  /** Typed as `Response.json()` is, so a test reads the fields it expects. */
  json(): ReturnType<Response[`json`]>
}

/** How one call is sent: its idempotency key (a fresh one by default) and its headers. */
export interface EngineCallOptions {
  key?: string
  headers?: Readonly<Record<string, string>>
}

/**
 * The engine operations as the API serves them, on `app`: `POST /api/call/<name>` over a command
 * bus with the session gate and the idempotency middleware on Postgres, the real handlers and the
 * real stores. The role is read from `users`, as in production; `userId` is the signed-in person,
 * or `null` for no session; `auth` replaces that session, such as one waiting for its second
 * factor. `json()` answers the operation's result on success and the error body `{ error }`
 * otherwise.
 */
export function engineCalls(
  app: postgres.Sql,
  userId: number | null,
  now: () => Date,
  auth = userId === null ? null : buildAuthData({ user: { id: userId } }),
) {
  const bus = new CommandBus()
  bus.use(createSessionGate([]))
  bus.use(createIdempotencyMiddleware({ store: new PostgresIdempotencyStore(app) }))
  const dependencies = fakeEngineDependencies({
    roleOf: (id) => liveUserRole(app, id),
    answer: (input, actor, scope) => answerRow(app, input, actor, scope),
    undoAnswer: (id, actor, scope) => undoAnswer(app, id, actor, scope),
    stopRun: (id, stopNow, actor, scope, at) => askStop(app, id, stopNow, actor, scope, at),
    messageRun: (id, text, actor, scope, at) => sendMessage(app, id, text, actor, scope, at),
    sendChat: (question, actor, scope, at) => sendChat(app, question, actor, scope, at),
    retryChat: (turnId, actor, scope) => retryChat(app, turnId, actor, scope),
    scopeOf: async (id) => readGroupScope(app, id, await liveUserRole(app, id)),
    projectGroupOf: async (name) => (await readProjectGroups(app)).get(name)?.group.id ?? null,
    addProject: (name, account, actor, scope) => addProject(app, name, account, actor, scope),
    setLeadLimit: (name, value, expected, actor) => setLeadLimit(app, name, value, expected, actor),
    setPause: (value, expected, actor, until, at) =>
      setPause(app, value, expected, actor, until, at),
    setProjectLive: (name, live, actor) => setProjectLive(app, name, live, actor),
    setProjectChecks: (name, rule, actor) => setProjectChecks(app, name, rule, actor),
    setProjectStop: (name, value, expected, actor) =>
      setProjectStop(app, name, value, expected, actor),
    setProjectReview: (name, on, actor) => setProjectReview(app, { name, on }, actor),
    setProjectAccount: (name, value, expected, actor, scope) =>
      setProjectAccount(app, name, value, expected, actor, scope),
    setAccountGroup: (account, group, expected, actor, scope) =>
      setAccountGroup(app, account, group, expected, actor, scope),
    setProjectGroup: (name, group, account, expected, actor, scope) =>
      setProjectGroup(app, name, group, account, expected, actor, scope),
    setGroupLimit: (group, value, expected, actor, scope, at) =>
      setGroupLimit(app, group, value, expected, actor, scope, at),
    setCeiling: (value, expected, actor) => setCeiling(app, value, expected, actor),
    setLoadLimits: (value, expected, actor) => setLoadLimits(app, value, expected, actor),
    setPriorities: (value, expected, actor, scope, at) =>
      setPriorities(app, value, expected, actor, scope, at),
    requestTestPush: (actor, at) => requestTestPush(app, actor, at),
    now,
  })
  bus.register(EngineAnswerCommand, createEngineAnswerHandler(dependencies))
  bus.register(EngineAnswerUndoCommand, createEngineAnswerUndoHandler(dependencies))
  bus.register(EngineRunStopCommand, createEngineRunStopHandler(dependencies))
  bus.register(EngineRunMessageCommand, createEngineRunMessageHandler(dependencies))
  bus.register(EngineChatSendCommand, createEngineChatSendHandler(dependencies))
  bus.register(EngineChatRetryCommand, createEngineChatRetryHandler(dependencies))
  bus.register(EngineProjectAddCommand, createEngineProjectAddHandler(dependencies))
  bus.register(EngineProjectLeadLimitCommand, createEngineProjectLeadLimitHandler(dependencies))
  bus.register(EnginePauseSetCommand, createEnginePauseSetHandler(dependencies))
  bus.register(EngineProjectLiveCommand, createEngineProjectLiveHandler(dependencies))
  bus.register(EngineProjectChecksCommand, createEngineProjectChecksHandler(dependencies))
  bus.register(EngineProjectStopCommand, createEngineProjectStopHandler(dependencies))
  bus.register(EngineProjectReviewCommand, createEngineProjectReviewHandler(dependencies))
  bus.register(EngineProjectAccountCommand, createEngineProjectAccountHandler(dependencies))
  bus.register(EngineAccountGroupCommand, createEngineAccountGroupHandler(dependencies))
  bus.register(EngineProjectGroupCommand, createEngineProjectGroupHandler(dependencies))
  bus.register(EngineGroupLimitCommand, createEngineGroupLimitHandler(dependencies))
  bus.register(EngineCeilingSetCommand, createEngineCeilingSetHandler(dependencies))
  bus.register(EngineLoadLimitsSetCommand, createEngineLoadLimitsSetHandler(dependencies))
  bus.register(EnginePrioritiesSetCommand, createEnginePrioritiesSetHandler(dependencies))
  bus.register(EnginePushTestCommand, createEnginePushTestHandler(dependencies))
  const route = createCallRoute({
    operations: createEngineOperations({
      answer: (command) => bus.execute(command),
      undoAnswer: (command) => bus.execute(command),
      stopRun: (command) => bus.execute(command),
      messageRun: (command) => bus.execute(command),
      retryChat: (command) => bus.execute(command),
      sendChat: (command) => bus.execute(command),
      addProject: (command) => bus.execute(command),
      setLeadLimit: (command) => bus.execute(command),
      setPause: (command) => bus.execute(command),
      setProjectLive: (command) => bus.execute(command),
      setProjectChecks: (command) => bus.execute(command),
      setProjectStop: (command) => bus.execute(command),
      setProjectReview: (command) => bus.execute(command),
      setProjectAccount: (command) => bus.execute(command),
      setAccountGroup: (command) => bus.execute(command),
      setProjectGroup: (command) => bus.execute(command),
      setGroupLimit: (command) => bus.execute(command),
      setCeiling: (command) => bus.execute(command),
      setLoadLimits: (command) => bus.execute(command),
      setPriorities: (command) => bus.execute(command),
      requestTestPush: (command) => bus.execute(command),
    }),
    mapError: toRequestError,
    log: () => {},
    expectedOrigin: WEB_APP_URL,
  })
  const mounted = mountRoute(`/call`, route, auth)
  return async (
    name: string,
    payload: unknown,
    options: EngineCallOptions = {},
  ): Promise<EngineCallAnswer> => {
    const response = await mounted.request(`${API_URL}/call/${name}`, {
      method: `POST`,
      headers: {
        ...(options.headers ?? sameOriginHeaders),
        "x-realtime-user": String(userId ?? 0),
        "idempotency-key": options.key ?? uuidV7(),
      },
      body: JSON.stringify(payload),
    })
    const body = await response.json()
    return {
      status: response.status,
      json: () => Promise.resolve(response.ok ? body.result : body),
    }
  }
}
