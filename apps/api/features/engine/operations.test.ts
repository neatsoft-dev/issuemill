import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CommandBus } from "@spy4x/platform/cqrs"
import { createIdempotencyMiddleware, MemoryIdempotencyStore } from "@spy4x/server/idempotency"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import {
  type AnswerInput,
  ENGINE_ERROR_MESSAGES,
  type EngineErrorCode,
  type RunStop,
  type WaitingAnswer,
} from "@domain/engine"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { ApiTokenError } from "@domain/api-tokens"
import { buildAuthData } from "../../_testing/fake-auth.ts"
import { apiError } from "../../_testing/api-error.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  WEB_APP_URL,
} from "../../_testing/mutation-requests.ts"
import {
  EngineAnswerCommand,
  EngineAnswerUndoCommand,
  EngineRunStopCommand,
} from "../../cqrs/commands.ts"
import { createSessionGate } from "../../cqrs/session-gate.ts"
import { createCallRoute } from "../../routes/call.ts"
import { toRequestError } from "../../services/realtime.ts"
import {
  createEngineAnswerHandler,
  createEngineAnswerUndoHandler,
  createEngineRunStopHandler,
} from "./handlers.ts"
import { createEngineOperations } from "./operations.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const USER = 7
const ASK = `01a1cc62-8ac8-75b4-ba95-0229c4530a01`
const GONE = `01a1cc62-8ac8-75b4-ba95-0229c4530a02`
const EMPTY = `01a1cc62-8ac8-75b4-ba95-0229c4530a04`
const NO_OPTION = `01a1cc62-8ac8-75b4-ba95-0229c4530a05`
const ANSWER_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530b01`
const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
const ENDED_RUN = `01a1cc62-8ac8-75b4-ba95-0229c4530c01`
const UNKNOWN_RUN = `01a1cc62-8ac8-75b4-ba95-0229c4530c02`
const GRACEFUL: RunStop = {
  askedAt: NOW.toISOString(),
  deadline: `2026-11-12T10:10:00.000Z`,
  now: false,
}
const STOP_NOW: RunStop = { askedAt: NOW.toISOString(), deadline: null, now: true }

type Audit = { userId: number; requestId: string | null }

/**
 * The engine operations as the API serves them: `POST /api/call/<name>` over a command bus with
 * the session gate and the idempotency middleware, the real handlers, and stores in memory that
 * behave as Postgres's do: a row answered once is answered already, an answer undone once is
 * undone already, a run asked to stop answers the pending stop again.
 */
function harness(role: UserRole | null = UserRole.ADMIN, failing = false, signedIn = true) {
  const answers: [AnswerInput, Audit][] = []
  const undos: [string, Audit][] = []
  const stops: [string, boolean, Audit, Date][] = []
  const answered = new Set<string>()
  const undone = new Set<string>()
  const pending = new Map<string, RunStop>()
  const bus = new CommandBus()
  bus.use(createSessionGate([]))
  bus.use(createIdempotencyMiddleware({ store: new MemoryIdempotencyStore({}) }))
  const dependencies = {
    roleOf: () => Promise.resolve(role),
    now: () => NOW,
    answer: (input: AnswerInput, actor: Audit) => {
      answers.push([input, actor])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      if (!(`askId` in input)) {
        return Promise.resolve({ outcome: `answered` as const, answer: stored(`done`) })
      }
      if (input.askId === GONE) return Promise.resolve({ outcome: `not_waiting` as const })
      if (input.askId === EMPTY) return Promise.resolve({ outcome: `empty` as const })
      if (input.askId === NO_OPTION) return Promise.resolve({ outcome: `option_invalid` as const })
      if (answered.has(input.askId)) {
        return Promise.resolve({ outcome: `answered_already` as const })
      }
      answered.add(input.askId)
      return Promise.resolve({ outcome: `answered` as const, answer: stored(`answer`) })
    },
    undoAnswer: (id: string, actor: Audit) => {
      undos.push([id, actor])
      if (id !== ANSWER_ID) return Promise.resolve(`not_found` as const)
      if (undone.has(id)) return Promise.resolve(`undone_already` as const)
      undone.add(id)
      return Promise.resolve(`undone` as const)
    },
    stopRun: (id: string, now: boolean, actor: Audit, at: Date) => {
      stops.push([id, now, actor, at])
      if (id === ENDED_RUN) return Promise.resolve({ outcome: `ended` as const })
      if (id !== RUN_ID) return Promise.resolve({ outcome: `not_found` as const })
      const stop = pending.get(id) ?? (now ? STOP_NOW : GRACEFUL)
      pending.set(id, stop)
      return Promise.resolve({ outcome: `asked` as const, stop })
    },
  }
  bus.register(EngineAnswerCommand, createEngineAnswerHandler(dependencies))
  bus.register(EngineAnswerUndoCommand, createEngineAnswerUndoHandler(dependencies))
  bus.register(EngineRunStopCommand, createEngineRunStopHandler(dependencies))
  const logged: unknown[][] = []
  const route = createCallRoute({
    operations: createEngineOperations({
      answer: (command) => bus.execute(command),
      undoAnswer: (command) => bus.execute(command),
      stopRun: (command) => bus.execute(command),
    }),
    mapError: toRequestError,
    log: (...data) => logged.push(data),
    expectedOrigin: WEB_APP_URL,
  })
  const app = mountRoute(`/call`, route, signedIn ? buildAuthData({ user: { id: USER } }) : null)
  let keys = 0
  /** Sends one call, with a fresh idempotency key unless `key` is given. */
  const call = async (
    name: string,
    body: string,
    key = `key-${++keys}`,
    headers: Readonly<Record<string, string>> = sameOriginHeaders,
  ) =>
    await app.request(`${API_URL}/call/${name}`, {
      method: `POST`,
      headers: { ...headers, "x-realtime-user": String(USER), "idempotency-key": key },
      body,
    })
  return { app, bus, call, answers, undos, stops, logged, writes: () => [answers, undos, stops] }
}

const stored = (kind: `answer` | `done`): WaitingAnswer => ({
  id: ANSWER_ID,
  kind,
  option: kind === `answer` ? `Ship today` : null,
  note: null,
  at: NOW.toISOString(),
})

const json = (value: unknown) => JSON.stringify(value)

/** The call's refusal: its status, then the API's error body, checked against the one error type. */
async function refusal(response: Response) {
  return { status: response.status, ...(await apiError(response)) }
}

const refused = (status: number, code: EngineErrorCode) => ({
  status,
  reason: code,
  message: ENGINE_ERROR_MESSAGES[code],
})

describe(`engine operations`, () => {
  it(`declares the answer, its Undo and the stop as commands`, () => {
    const operations = createEngineOperations({
      answer: () => Promise.reject(new Error(`not sent`)),
      undoAnswer: () => Promise.reject(new Error(`not sent`)),
      stopRun: () => Promise.reject(new Error(`not sent`)),
    })
    expect(Object.entries(operations).map(([name, { kind }]) => [name, kind])).toEqual([
      [`engine.answer`, `command`],
      [`engine.answer.undo`, `command`],
      [`engine.run.stop`, `command`],
    ])
  })

  it(`answers a row for an administrator, its note trimmed, with the call's id on the audit row`, async () => {
    const { call, answers } = harness()
    const response = await call(`engine.answer`, json({ askId: ASK, option: 0, note: ` go ` }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ result: stored(`answer`) })
    expect(answers.map(([input]) => input)).toEqual([{ askId: ASK, option: 0, note: `go` }])
    expect(answers[0][1].userId).toBe(USER)
    expect(answers[0][1].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`passes a blocked item's Mark done on with its since as toISOString writes it`, async () => {
    const { call, answers } = harness()
    const body = { issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00Z` }
    expect((await call(`engine.answer`, json(body))).status).toBe(200)
    expect(answers[0][0]).toEqual({ issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00.000Z` })
  })

  it(`undoes an answer and answers its id`, async () => {
    const { call, undos } = harness()
    const response = await call(`engine.answer.undo`, json({ id: ANSWER_ID }))
    expect(await response.json()).toEqual({ result: { id: ANSWER_ID } })
    expect(undos.map(([id]) => id)).toEqual([ANSWER_ID])
  })

  it(`asks a graceful stop or a stop now, read as of now, and answers the pending stop`, async () => {
    for (const [now, stop] of [[false, GRACEFUL], [true, STOP_NOW]] as const) {
      const { call, stops } = harness()
      const response = await call(`engine.run.stop`, json({ id: RUN_ID, now }))
      expect(await response.json()).toEqual({ result: { id: RUN_ID, stop } })
      expect(stops.map(([id, asked, , at]) => [id, asked, at])).toEqual([[RUN_ID, now, NOW]])
    }
  })
})

describe(`a retried engine call`, () => {
  it(`answers once: the same key replays the first answer, a new key is ASK_ANSWERED`, async () => {
    const { call, answers } = harness()
    const body = json({ askId: ASK, option: 0 })
    const first = await (await call(`engine.answer`, body, `retry-1`)).json()
    const again = await (await call(`engine.answer`, body, `retry-1`)).json()

    expect(again).toEqual(first)
    expect(answers).toHaveLength(1)
    expect(await refusal(await call(`engine.answer`, body))).toMatchObject(
      refused(409, `ASK_ANSWERED`),
    )
  })

  it(`undoes once: the same key replays the first Undo, a new key is ANSWER_UNDONE`, async () => {
    const { call, undos } = harness()
    const body = json({ id: ANSWER_ID })
    const first = await (await call(`engine.answer.undo`, body, `retry-2`)).json()
    const again = await (await call(`engine.answer.undo`, body, `retry-2`)).json()

    expect(again).toEqual(first)
    expect(undos).toHaveLength(1)
    expect(await refusal(await call(`engine.answer.undo`, body))).toMatchObject(
      refused(409, `ANSWER_UNDONE`),
    )
  })

  it(`asks a stop once: the same key replays the first stop without asking again`, async () => {
    const { call, stops } = harness()
    const body = json({ id: RUN_ID, now: false })
    const first = await (await call(`engine.run.stop`, body, `retry-3`)).json()
    const again = await (await call(`engine.run.stop`, body, `retry-3`)).json()

    expect(again).toEqual(first)
    expect(stops).toHaveLength(1)
  })

  it(`refuses the same key with another payload as IDEMPOTENCY_KEY_REUSED, writing nothing more`, async () => {
    const { call, answers } = harness()
    await call(`engine.answer`, json({ askId: ASK, option: 0 }), `retry-4`)
    const reused = await call(`engine.answer`, json({ askId: ASK, option: 1 }), `retry-4`)

    expect(await refusal(reused)).toMatchObject({ status: 409, reason: `IDEMPOTENCY_KEY_REUSED` })
    expect(answers).toHaveLength(1)
  })
})

/** Each engine operation with a payload that succeeds for an administrator. */
const WRITES = [
  [`engine.answer`, json({ askId: ASK, option: 0 })],
  [`engine.answer.undo`, json({ id: ANSWER_ID })],
  [`engine.run.stop`, json({ id: RUN_ID, now: false })],
] as const

describe(`engine operations need the administrator role`, () => {
  it(`refuses everyone below administrator, and anyone no longer live, with 403 ENGINE_ADMIN_ONLY, writing nothing`, async () => {
    const roles = [UserRole.VIEWER, UserRole.OPERATOR, UserRole.SUPERVISOR, null]
    for (const role of roles) {
      for (const [name, body] of WRITES) {
        const { call, writes } = harness(role)
        expect(await refusal(await call(name, body)), `${role} ${name}`).toMatchObject({
          ...refused(403, `ENGINE_ADMIN_ONLY`),
          code: `forbidden`,
        })
        expect(writes().flat(), `${role} ${name}`).toEqual([])
      }
    }
  })

  it(`refuses an operator before reading the payload: a bad payload is 403 too`, async () => {
    for (const [name] of WRITES) {
      const { call, writes } = harness(UserRole.OPERATOR)
      expect((await refusal(await call(name, `"not an object"`))).reason, name).toBe(
        `ENGINE_ADMIN_ONLY`,
      )
      expect(writes().flat()).toEqual([])
    }
  })

  it(`lets an administrator make each write`, async () => {
    for (const role of [UserRole.ADMIN]) {
      for (const [name, body] of WRITES) {
        expect((await harness(role).call(name, body)).status, `${role} ${name}`).toBe(200)
      }
    }
  })

  it(`refuses a personal API token at the session gate, writing nothing`, async () => {
    const { bus, writes } = harness()
    const actor = {
      userId: USER,
      userMfa: UserMFAStatus.NOT_CONFIGURED,
      sessionSecondFactor: SecondFactorStatus.NotRequired,
      token: { tokenId: `t1`, groupId: `g1`, canWrite: true },
    }
    const command = new EngineAnswerCommand({
      actor,
      payload: { askId: ASK, option: 0 },
      requestId: null,
      idempotencyKey: `token-1`,
    })
    const failure = await bus.execute(command).catch((error) => error)
    expect(failure).toBeInstanceOf(ApiTokenError)
    expect(failure.code).toBe(`TOKEN_SCOPE`)
    expect(writes().flat()).toEqual([])
  })

  it(`refuses a cross-site or signed-out call before anything runs`, async () => {
    const crossSite = harness()
    const [name, body] = WRITES[0]
    expect((await crossSite.call(name, body, `k`, crossSiteHeaders)).status).toBe(403)
    expect(crossSite.writes().flat()).toEqual([])

    const signedOut = harness(UserRole.ADMIN, false, false)
    const response = await signedOut.call(name, body, `k`, sameOriginWithoutCookieHeaders)
    expect(response.status).toBe(401)
    expect(signedOut.writes().flat()).toEqual([])
  })
})

describe(`engine refusals over POST /api/call`, () => {
  it(`answers each refusal of the answer store with its own status, reason and message`, async () => {
    const { call } = harness()
    await call(`engine.answer`, json({ askId: ASK, option: 0 }))
    const cases = [
      [GONE, 409, `ASK_NOT_WAITING`],
      [ASK, 409, `ASK_ANSWERED`],
      [EMPTY, 400, `ANSWER_EMPTY`],
      [NO_OPTION, 400, `ANSWER_OPTION_INVALID`],
    ] as const
    for (const [askId, status, code] of cases) {
      const response = await call(`engine.answer`, json({ askId, option: 3 }))
      expect(await refusal(response), code).toMatchObject(refused(status, code))
    }
  })

  it(`answers 400 ANSWER_INVALID for any payload that is no answer, storing nothing`, async () => {
    const { call, answers } = harness()
    const bodies = [
      `null`,
      `"text"`,
      `[]`,
      `{}`,
      json({ askId: `42` }),
      json({ askId: ASK, option: -1 }),
      json({ askId: ASK, note: `x`.repeat(2001) }),
      json({ askId: ASK, extra: 1 }),
      json({ issue: `spy4x/seed#7`, since: `2026-11-12T09:00:00Z`, option: 0 }),
    ]
    for (const body of bodies) {
      const response = await call(`engine.answer`, body)
      expect(await refusal(response), body.slice(0, 40)).toMatchObject(
        refused(400, `ANSWER_INVALID`),
      )
    }
    expect(answers).toEqual([])
  })

  it(`refuses a body over the call route's 64 KiB cap before any handler runs`, async () => {
    const { call, writes } = harness()
    const padded = `${` `.repeat(64 * 1024)}${json({ askId: ASK, option: 0 })}`
    for (const [name] of WRITES) {
      const response = await call(name, padded)
      expect(response.status, name).toBe(413)
      expect((await apiError(response)).code).toBe(`bad_request`)
    }
    expect(writes().flat()).toEqual([])
  })

  it(`answers 404 ANSWER_NOT_FOUND to the Undo of an unknown answer or no UUID, asking the store only for a UUID`, async () => {
    const { call, undos } = harness()
    for (const body of [json({ id: GONE }), json({ id: `42` }), json({ id: 42 }), `{}`, `null`]) {
      expect(await refusal(await call(`engine.answer.undo`, body)), body).toMatchObject(
        refused(404, `ANSWER_NOT_FOUND`),
      )
    }
    expect(undos.map(([id]) => id)).toEqual([GONE])
  })

  it(`answers 404 to an unknown run or no UUID, with the read's message and no reason`, async () => {
    const { call, stops } = harness()
    for (const id of [UNKNOWN_RUN, `42`, `'; DROP TABLE runs`]) {
      const response = await call(`engine.run.stop`, json({ id, now: true }))
      expect(response.status, id).toBe(404)
      const error = await apiError(response)
      expect(error).toMatchObject({
        code: `not_found`,
        message: ENGINE_ERROR_MESSAGES.RUN_NOT_FOUND,
      })
      expect(error.reason).toBeUndefined()
    }
    expect(stops.map(([id]) => id)).toEqual([UNKNOWN_RUN])
  })

  it(`answers 409 RUN_ENDED to a run that is not running`, async () => {
    const { call } = harness()
    const response = await call(`engine.run.stop`, json({ id: ENDED_RUN, now: false }))
    expect(await refusal(response)).toMatchObject(refused(409, `RUN_ENDED`))
  })

  it(`answers 400 STOP_INVALID for any payload that is no stop, asking nothing`, async () => {
    const { call, stops } = harness()
    const bodies = [
      `null`,
      `"text"`,
      json({ id: RUN_ID }),
      json({ id: RUN_ID, now: `true` }),
      json({ id: RUN_ID, now: 1 }),
      json({ id: RUN_ID, now: true, extra: 1 }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.run.stop`, body)), body).toMatchObject(
        refused(400, `STOP_INVALID`),
      )
    }
    expect(stops).toEqual([])
  })

  it(`answers 500 when the store fails, and hides why`, async () => {
    const { call, logged } = harness(UserRole.ADMIN, true)
    const response = await call(`engine.answer`, json({ askId: ASK, option: 0 }))
    expect(response.status).toBe(500)
    expect((await apiError(response)).message).toBe(`internal error`)
    expect(JSON.stringify(logged.map((entry) => entry.map(String)))).toContain(`relation`)
  })
})
