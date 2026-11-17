import type postgres from "postgres"
import { CommandBus } from "@spy4x/platform/cqrs"
import { createIdempotencyMiddleware, PostgresIdempotencyStore } from "@spy4x/server/idempotency"
import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/answers.ts"
import { askStop } from "@server/engine-runs/stop-request.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  WEB_APP_URL,
} from "../../apps/api/_testing/mutation-requests.ts"
import {
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineRunStopCommand,
} from "../../apps/api/cqrs/commands.ts"
import { createSessionGate } from "../../apps/api/cqrs/session-gate.ts"
import {
  createEngineAnswerHandler,
  createEngineAnswerUndoHandler,
  createEngineRunStopHandler,
  type EngineHandlerDependencies,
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
 * or `null` for no session. `json()` answers the operation's result on success and the error body
 * `{ error }` otherwise.
 */
export function engineCalls(app: postgres.Sql, userId: number | null, now: () => Date) {
  const bus = new CommandBus()
  bus.use(createSessionGate([]))
  bus.use(createIdempotencyMiddleware({ store: new PostgresIdempotencyStore(app) }))
  const dependencies: EngineHandlerDependencies = {
    roleOf: (id) => liveUserRole(app, id),
    answer: (input, actor) => answerRow(app, input, actor),
    undoAnswer: (id, actor) => undoAnswer(app, id, actor),
    stopRun: (id, stopNow, actor, at) => askStop(app, id, stopNow, actor, at),
    now,
  }
  bus.register(EngineAnswerCommand, createEngineAnswerHandler(dependencies))
  bus.register(EngineAnswerUndoCommand, createEngineAnswerUndoHandler(dependencies))
  bus.register(EngineRunStopCommand, createEngineRunStopHandler(dependencies))
  const route = createCallRoute({
    operations: createEngineOperations({
      answer: (command) => bus.execute(command),
      undoAnswer: (command) => bus.execute(command),
      stopRun: (command) => bus.execute(command),
    }),
    mapError: toRequestError,
    log: () => {},
    expectedOrigin: WEB_APP_URL,
  })
  const auth = userId === null ? null : buildAuthData({ user: { id: userId } })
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
