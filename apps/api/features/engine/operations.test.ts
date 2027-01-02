import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CommandBus } from "@spy4x/platform/cqrs"
import { createIdempotencyMiddleware, MemoryIdempotencyStore } from "@spy4x/server/idempotency"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import {
  type AnswerInput,
  CHAT_IMAGE_MESSAGES,
  ChatContext,
  ENGINE_CHANGED_MESSAGES,
  ENGINE_ERROR_MESSAGES,
  type EngineFixedCode,
  type GroupScope,
  inScope,
  type LoadLimits,
  type Priorities,
  type ProjectCheck,
  type RunStop,
  type WaitingAnswer,
  type WeeklyDecision,
  type WeeklyIdea,
  type WorkstationCpu,
} from "@domain/engine"
import { canSteerEngine, UserMFAStatus, UserRole } from "@domain/identity"
import { ApiTokenError } from "@domain/api-tokens"
import type { ChatQuestion } from "@server/engine-runs/+lib.ts"
import { buildAuthData } from "../../_testing/fake-auth.ts"
import { apiError } from "../../_testing/api-error.ts"
import { fakeEngineDependencies, noKeptPages } from "../../_testing/fake-engine-dependencies.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  WEB_APP_URL,
} from "../../_testing/mutation-requests.ts"
import {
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
} from "../../cqrs/commands.ts"
import { createSessionGate } from "../../cqrs/session-gate.ts"
import { createCallRoute } from "../../routes/call.ts"
import { toRequestError } from "../../services/realtime.ts"
import {
  createEngineAccountGroupHandler,
  createEngineAccountPauseSetHandler,
  createEngineAnswerHandler,
  createEngineAnswerUndoHandler,
  createEngineCeilingSetHandler,
  createEngineChatRetryHandler,
  createEngineChatSendHandler,
  createEngineGroupLimitHandler,
  createEngineGroupPauseSetHandler,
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
  createEngineWeeklyIdeaAnswerHandler,
  createEngineWeeklyIdeaUndoHandler,
  createEngineWorkstationCpuRetryHandler,
  createEngineWorkstationCpuSetHandler,
} from "./handlers.ts"
import { createEngineOperations, engineOperationsOnBuses } from "./operations.ts"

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
/** A running run of {@link OTHER_GROUP}, and a chat about it. */
const THEIR_RUN = `01a1cc62-8ac8-75b4-ba95-0229c4530c03`
const THEIR_CHAT = `01a1cc62-8ac8-75b4-ba95-0229c4530e04`
/** An ask of a project of {@link OTHER_GROUP}, and an answer on such a project. */
const THEIR_ASK = `01a1cc62-8ac8-75b4-ba95-0229c4530a06`
const THEIR_ANSWER = `01a1cc62-8ac8-75b4-ba95-0229c4530b02`
/** The group the caller is a member of, which owns `personal`, `neatsoft` and `seed`. */
const OWN_GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
/** A group the caller is not a member of, which owns `outsider` and the project `theirs`. */
const OTHER_GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d02`
/** A second group of the caller's, which owns `spare` and no project. */
const SPARE_GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d03`
const GRACEFUL: RunStop = {
  askedAt: NOW.toISOString(),
  deadline: `2026-11-12T10:10:00.000Z`,
  now: false,
}
const MESSAGE_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
const CHAT_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530e01`
const BUSY_CHAT = `01a1cc62-8ac8-75b4-ba95-0229c4530e02`
const UNKNOWN_CHAT = `01a1cc62-8ac8-75b4-ba95-0229c4530e03`
const IMAGE_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530e04`
const UNKNOWN_IMAGE = `01a1cc62-8ac8-75b4-ba95-0229c4530e05`
const TURN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530e11`
/** Turns a retry meets: one it retries, one not its chat's last or answered `done`, one with no ended run. */
const INVALID_TURN = `01a1cc62-8ac8-75b4-ba95-0229c4530e12`
const BUSY_TURN = `01a1cc62-8ac8-75b4-ba95-0229c4530e13`
const THEIR_TURN = `01a1cc62-8ac8-75b4-ba95-0229c4530e14`
const RETRY_OUTCOMES: Record<string, `retried` | `invalid` | `busy`> = {
  [TURN_ID]: `retried`,
  [INVALID_TURN]: `invalid`,
  [BUSY_TURN]: `busy`,
  [THEIR_TURN]: `retried`,
}
const IDEA_ID = `01a1cc62-8ac8-75b4-ba95-0229c4531001`
/** An idea whose other answer was given already. */
const ANSWERED_IDEA = `01a1cc62-8ac8-75b4-ba95-0229c4531002`
const IDEA: WeeklyIdea = {
  id: IDEA_ID,
  position: 0,
  issue: `spy4x/seed#7`,
  project: `seed`,
  title: `Add a dark theme`,
  excerpt: `People read at night.`,
  url: `https://github.com/spy4x/seed/issues/7`,
  priority: `p4-low`,
  decision: null,
  decidedAt: null,
  skipUntil: null,
  syncStatus: null,
  syncAction: null,
  syncError: null,
  syncedAt: null,
}
/** What the weekly store answers for `id`, its idea changed by `over`. */
const weeklyOutcome = (id: string, over: Partial<WeeklyIdea>) =>
  id === GONE
    ? { outcome: `not_found` as const }
    : id === ANSWERED_IDEA
    ? { outcome: `answered` as const }
    : { outcome: `saved` as const, idea: { ...IDEA, ...over } }
const TEST_PUSH_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530f01`
const STOP_NOW: RunStop = { askedAt: NOW.toISOString(), deadline: null, now: true }

type Audit = { userId: number; requestId: string | null }

/** What the fake registry answers per name; any other name is free to add. */
const STATES: Record<string, Exclude<ProjectCheck, `free`>> = {
  seed: `exists`,
  ghost: `no_checkout`,
}
/** Today's spend of a group the fake store answers, in micro-dollars. */
const TODAY_MICROS = 12_500_000
/** The CPU limit the fake store starts with. */
const CPU = { selection: `automatic`, focus: 100, normal: 100, away: 100 } as const
const FOCUS = { ...CPU, selection: `focus`, focus: 12.25 } as const
const LIMITS: LoadLimits = { pressure: 40 }
/** The priorities the fake store starts with: two projects, the old engine's defaults. */
const PRIORITIES: Priorities = {
  order: [`seed`, `shop`],
  weights: { seed: 1, shop: 1 },
  waitHours: 6,
}

/**
 * The engine operations as the API serves them: `POST /api/call/<name>` over a command bus with
 * the session gate and the idempotency middleware, the real handlers, and stores in memory that
 * behave as Postgres's do: a row answered once is answered already, an answer undone once is
 * undone already, a run asked to stop answers the pending stop again, a name added once exists,
 * and a lead limit (`seed` at 2) or the CPU limit ({@link LIMITS}) set to the
 * value now writes nothing.
 */
function harness(role: UserRole | null = UserRole.ADMIN, failing = false, signedIn = true) {
  const answers: [AnswerInput, Audit][] = []
  const undos: [string, Audit][] = []
  const stops: [string, boolean, Audit, Date][] = []
  const messages: [string, string, Audit, Date][] = []
  const chats: [ChatQuestion, Audit, Date][] = []
  const retries: [string, Audit][] = []
  const answered = new Set<string>()
  const undone = new Set<string>()
  const pending = new Map<string, RunStop>()
  const adds: [string, string, Audit][] = []
  const accountSets: [string, string, string, Audit][] = []
  const accounts = new Map([[`seed`, `personal`], [`theirs`, `outsider`]])
  const offered = new Set([`personal`, `neatsoft`, `outsider`, `spare`, `loose`])
  // `loose` is on the host and in no group yet.
  const accountGroups = new Map([
    [`personal`, OWN_GROUP],
    [`neatsoft`, OWN_GROUP],
    [`outsider`, OTHER_GROUP],
    [`spare`, SPARE_GROUP],
  ])
  const projectGroups = new Map([[`seed`, OWN_GROUP], [`theirs`, OTHER_GROUP]])
  const groupSets: unknown[][] = []
  const sets: [string, number, number, Audit][] = []
  const groupLimitSets: [string, number, number, Audit, Date][] = []
  const groupLimits = new Map([[OWN_GROUP, 300], [SPARE_GROUP, 0], [OTHER_GROUP, 50]])
  type Seen = { reason: string; until: Date | null } | null
  const differs = (active: Seen, seen: Seen) =>
    active?.reason !== seen?.reason || active?.until?.getTime() !== seen?.until?.getTime()
  const pauseSets: [string | null, Seen, Audit, Date | null, Date][] = []
  const accountPauses = new Map<string, { reason: string; until: Date | null }>()
  const groupPauses = new Map<string, { reason: string; until: Date | null }>()
  const liveSets: [string, boolean, Audit][] = []
  const checkSets: [string, { required: string[]; withoutCi: boolean }, Audit][] = []
  const stopSets: [string, string | null, string | null, Audit][] = []
  const stopped = new Map<string, string>()
  const reviewSets: [string, boolean, Audit][] = []
  const reviewed = new Set<string>()
  const ceilingSets: [number, number, Audit][] = []
  const testPushes: [Audit, Date][] = []
  const weeklyAnswers: unknown[][] = []
  const cpuSets: [WorkstationCpu, WorkstationCpu, Audit][] = []
  const cpuRetries: [WorkstationCpu, Audit][] = []
  const loadLimitSets: [LoadLimits, LoadLimits, Audit][] = []
  const prioritySets: [Priorities, Priorities, Audit, GroupScope, Date][] = []
  const registered = new Set(Object.keys(STATES))
  const limits = new Map([[`seed`, 2], [`theirs`, 1]])
  const live = new Set<string>()
  let pause: Seen = null
  let ceiling = 0
  let loadLimits: LoadLimits = LIMITS
  let priorities: Priorities = PRIORITIES
  const bus = new CommandBus()
  bus.use(createSessionGate([]))
  bus.use(createIdempotencyMiddleware({ store: new MemoryIdempotencyStore({}) }))
  const dependencies = fakeEngineDependencies({
    roleOf: () => Promise.resolve(role),
    now: () => NOW,
    scopeOf: () =>
      Promise.resolve({
        groups: new Set([OWN_GROUP, SPARE_GROUP]),
        unassigned: canSteerEngine(role),
      }),
    projectGroupOf: (name: string) => Promise.resolve(projectGroups.get(name) ?? null),
    setAccountGroup: (
      account: string,
      group: string,
      expected: string | null,
      actor: Audit,
      scope: GroupScope,
    ) => {
      groupSets.push([`account`, account, group, expected, actor])
      const previous = accountGroups.get(account) ?? null
      if (!offered.has(account) && previous === null) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      if (!inScope(scope, previous) || !inScope(scope, group)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      const change = { account, group, previous }
      if (previous === group) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (previous !== expected) {
        return Promise.resolve({ outcome: `changed` as const, current: previous })
      }
      if ([...accounts.values()].includes(account)) {
        return Promise.resolve({ outcome: `in_use` as const })
      }
      accountGroups.set(account, group)
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setProjectGroup: (
      name: string,
      group: string,
      account: string,
      expected: string | null,
      actor: Audit,
      scope: GroupScope,
    ) => {
      groupSets.push([`project`, name, group, account, expected, actor])
      if (!limits.has(name)) return Promise.resolve({ outcome: `not_found` as const })
      if (!inScope(scope, group)) return Promise.resolve({ outcome: `group_not_found` as const })
      const previous = projectGroups.get(name) ?? null
      const change = { name, group, account, previous, previousAccount: accounts.get(name) ?? null }
      if (previous !== expected) {
        return Promise.resolve({ outcome: `changed` as const, current: previous })
      }
      if (accountGroups.get(account) !== group) {
        return Promise.resolve({ outcome: `other_group` as const })
      }
      projectGroups.set(name, group)
      accounts.set(name, account)
      return Promise.resolve({ outcome: `set` as const, change })
    },
    answer: (input: AnswerInput, actor: Audit, scope: GroupScope) => {
      answers.push([input, actor])
      if (failing) return Promise.reject(new Error(`relation does not exist`))
      if (!(`askId` in input)) {
        return Promise.resolve({ outcome: `answered` as const, answer: stored(`done`) })
      }
      if (input.askId === THEIR_ASK && !inScope(scope, OTHER_GROUP)) {
        return Promise.resolve({ outcome: `not_waiting` as const })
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
    undoAnswer: (id: string, actor: Audit, scope: GroupScope) => {
      undos.push([id, actor])
      if (id === THEIR_ANSWER && inScope(scope, OTHER_GROUP)) {
        return Promise.resolve(`undone` as const)
      }
      if (id !== ANSWER_ID) return Promise.resolve(`not_found` as const)
      if (undone.has(id)) return Promise.resolve(`undone_already` as const)
      undone.add(id)
      return Promise.resolve(`undone` as const)
    },
    stopRun: (id: string, now: boolean, actor: Audit, scope: GroupScope, at: Date) => {
      stops.push([id, now, actor, at])
      if (id === THEIR_RUN && !inScope(scope, OTHER_GROUP)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      if (id === ENDED_RUN) return Promise.resolve({ outcome: `ended` as const })
      if (id !== RUN_ID && id !== THEIR_RUN) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      const stop = pending.get(id) ?? (now ? STOP_NOW : GRACEFUL)
      pending.set(id, stop)
      return Promise.resolve({ outcome: `asked` as const, stop })
    },
    messageRun: (id: string, text: string, actor: Audit, scope: GroupScope, at: Date) => {
      messages.push([id, text, actor, at])
      if (id === THEIR_RUN && !inScope(scope, OTHER_GROUP)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      if (id === ENDED_RUN) return Promise.resolve({ outcome: `ended` as const })
      if (id !== RUN_ID && id !== THEIR_RUN) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      return Promise.resolve({ outcome: `sent` as const, messageId: MESSAGE_ID })
    },
    sendChat: (question: ChatQuestion, actor: Audit, scope: GroupScope, at: Date) => {
      chats.push([question, actor, at])
      if (question.imageId === UNKNOWN_IMAGE || question.imageId === ``) {
        return Promise.resolve({ outcome: `image_not_found` as const })
      }
      const sent = { outcome: `sent` as const, chatId: question.chatId ?? CHAT_ID, turnId: TURN_ID }
      if (!inScope(scope, OTHER_GROUP)) {
        if (question.chatId === THEIR_CHAT) {
          return Promise.resolve({ outcome: `chat_not_found` as const })
        }
        if (question.chatId === null && question.runId === THEIR_RUN) {
          return Promise.resolve({ outcome: `run_not_found` as const })
        }
      }
      if (question.chatId === THEIR_CHAT || question.runId === THEIR_RUN) {
        return Promise.resolve(sent)
      }
      if (question.chatId === null) {
        if (question.runId !== null && question.runId !== RUN_ID) {
          return Promise.resolve({ outcome: `run_not_found` as const })
        }
        return Promise.resolve(sent)
      }
      if (question.chatId === BUSY_CHAT) return Promise.resolve({ outcome: `busy` as const })
      if (question.chatId !== CHAT_ID) {
        return Promise.resolve({ outcome: `chat_not_found` as const })
      }
      if (question.runId !== null && question.runId !== RUN_ID) {
        return Promise.resolve({ outcome: `run_mismatch` as const })
      }
      return Promise.resolve(sent)
    },
    retryChat: (turnId: string, actor: Audit, scope: GroupScope) => {
      retries.push([turnId, actor])
      if (turnId === THEIR_TURN && !inScope(scope, OTHER_GROUP)) {
        return Promise.resolve({ outcome: `chat_not_found` as const })
      }
      const outcome = RETRY_OUTCOMES[turnId]
      if (outcome === undefined) return Promise.resolve({ outcome: `chat_not_found` as const })
      return Promise.resolve(
        outcome === `retried`
          ? { outcome, chatId: CHAT_ID, turnId }
          : { outcome } as { outcome: `invalid` | `busy` },
      )
    },
    addProject: (name: string, account: string, actor: Audit) => {
      adds.push([name, account, actor])
      if (registered.has(name)) return Promise.resolve(STATES[name] ?? `exists`)
      if (!offered.has(account)) return Promise.resolve(`not_offered` as const)
      if (!accountGroups.has(account)) return Promise.resolve(`no_group` as const)
      registered.add(name)
      return Promise.resolve(`added` as const)
    },
    setLeadLimit: (name: string, value: number, expected: number, actor: Audit) => {
      sets.push([name, value, expected, actor])
      const current = limits.get(name)
      if (current === undefined) return Promise.resolve({ outcome: `not_found` as const })
      const change = { name, leadLimit: value, previous: current, running: 3 }
      if (value === current) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      limits.set(name, value)
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setGroupLimit: (
      group: string,
      value: number,
      expected: number,
      actor: Audit,
      scope: GroupScope,
      at: Date,
    ) => {
      if (!scope.groups.has(group) || !groupLimits.has(group)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      const current = groupLimits.get(group)!
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      const change = { group, limitUsd: value, previous: current, todayMicros: TODAY_MICROS }
      if (value === current) return Promise.resolve({ outcome: `unchanged` as const, change })
      groupLimitSets.push([group, value, expected, actor, at])
      groupLimits.set(group, value)
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setPause: (
      value: string | null,
      expected: Seen,
      actor: Audit,
      until: Date | null,
      at: Date,
    ) => {
      pauseSets.push([value, expected, actor, until, at])
      const current = pause?.reason ?? null
      if (differs(pause, expected)) {
        return Promise.resolve({ outcome: `changed` as const, current })
      }
      pause = value === null ? null : { reason: value, until }
      const change = { reason: value, previous: current, until: until?.toISOString() ?? null }
      const outcome = value === current ? `unchanged` as const : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setAccountPause: (
      account: string,
      value: string | null,
      expected: Seen,
      _actor: Audit,
      until: Date | null,
      _at: Date,
      scope: GroupScope,
    ) => {
      const group = accountGroups.get(account) ?? null
      if (!inScope(scope, group)) return Promise.resolve({ outcome: `not_found` as const })
      const active = accountPauses.get(account)
      if (!group && !active && !offered.has(account)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      const current = active?.reason ?? null
      if (differs(active ?? null, expected)) {
        return Promise.resolve({ outcome: `changed` as const, current })
      }
      const nextUntil = value === null ? null : until
      if (value === null) accountPauses.delete(account)
      else accountPauses.set(account, { reason: value, until: nextUntil })
      const change = { reason: value, previous: current, until: nextUntil?.toISOString() ?? null }
      const outcome =
        value === current && (active?.until?.getTime() ?? null) === (nextUntil?.getTime() ?? null)
          ? `unchanged` as const
          : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setGroupPause: (
      group: string,
      value: string | null,
      expected: Seen,
      _actor: Audit,
      until: Date | null,
      _at: Date,
      scope: GroupScope,
    ) => {
      if (!inScope(scope, group) || (group !== OWN_GROUP && group !== SPARE_GROUP)) {
        return Promise.resolve({ outcome: `not_found` as const })
      }
      const active = groupPauses.get(group)
      const current = active?.reason ?? null
      if (differs(active ?? null, expected)) {
        return Promise.resolve({ outcome: `changed` as const, current })
      }
      const nextUntil = value === null ? null : until
      if (value === null) groupPauses.delete(group)
      else groupPauses.set(group, { reason: value, until: nextUntil })
      const change = { reason: value, previous: current, until: nextUntil?.toISOString() ?? null }
      const outcome =
        value === current && (active?.until?.getTime() ?? null) === (nextUntil?.getTime() ?? null)
          ? `unchanged` as const
          : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setProjectLive: (name: string, value: boolean, actor: Audit) => {
      liveSets.push([name, value, actor])
      if (!limits.has(name)) return Promise.resolve({ outcome: `not_found` as const })
      const change = { name, live: value, previous: live.has(name) }
      if (value) live.add(name)
      else live.delete(name)
      const outcome = value === change.previous ? `unchanged` as const : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setProjectChecks: (
      name: string,
      rule: { required: string[]; withoutCi: boolean; merging?: boolean },
      actor: Audit,
    ) => {
      checkSets.push([name, rule, actor])
      if (!limits.has(name)) return Promise.resolve({ outcome: `not_found` as const })
      const previous = { required: [], withoutCi: false, merging: false }
      const change = { name, merging: false, ...rule, previous }
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setProjectStop: (
      name: string,
      value: string | null,
      expected: string | null,
      actor: Audit,
    ) => {
      stopSets.push([name, value, expected, actor])
      if (!limits.has(name)) return Promise.resolve({ outcome: `not_found` as const })
      const current = stopped.get(name) ?? null
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      if (value === null) stopped.delete(name)
      else stopped.set(name, value)
      const change = { name, reason: value, previous: current }
      const outcome = value === current ? `unchanged` as const : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setProjectReview: (name: string, on: boolean, actor: Audit) => {
      reviewSets.push([name, on, actor])
      if (!limits.has(name)) return Promise.resolve({ outcome: `not_found` as const })
      const change = { name, on, previous: reviewed.has(name) }
      if (on) reviewed.add(name)
      else reviewed.delete(name)
      const outcome = on === change.previous ? `unchanged` as const : `set` as const
      return Promise.resolve({ outcome, change })
    },
    setProjectAccount: (name: string, value: string, expected: string, actor: Audit) => {
      accountSets.push([name, value, expected, actor])
      const current = accounts.get(name)
      if (current === undefined) return Promise.resolve({ outcome: `not_found` as const })
      const change = { name, account: value, previous: current }
      if (value === current) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      if (!offered.has(value)) return Promise.resolve({ outcome: `not_offered` as const })
      if (accountGroups.get(value) !== projectGroups.get(name)) {
        return Promise.resolve({ outcome: `other_group` as const })
      }
      accounts.set(name, value)
      return Promise.resolve({ outcome: `set` as const, change })
    },
    requestTestPush: (actor: Audit, at: Date) => {
      testPushes.push([actor, at])
      return Promise.resolve({
        id: TEST_PUSH_ID,
        requestedAt: at.toISOString(),
        doneAt: null,
        sent: null,
        detail: null,
      })
    },
    answerWeeklyIdea: (
      id: string,
      decision: WeeklyDecision,
      actor: Audit,
      scope: GroupScope,
      at: Date,
    ) => {
      weeklyAnswers.push([id, decision, actor, scope, at])
      return Promise.resolve(weeklyOutcome(id, { decision, decidedAt: at.toISOString() }))
    },
    undoWeeklyIdea: (id: string, actor: Audit, scope: GroupScope) => {
      weeklyAnswers.push([id, `undo`, actor, scope])
      return Promise.resolve(weeklyOutcome(id, {}))
    },
    setCeiling: (value: number, expected: number, actor: Audit) => {
      ceilingSets.push([value, expected, actor])
      const current = ceiling
      const change = { ceiling: value, previous: current }
      if (value === current) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      ceiling = value
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setWorkstationCpu: (settings: WorkstationCpu, previous: WorkstationCpu, actor: Audit) => {
      cpuSets.push([settings, previous, actor])
      return Promise.resolve({ outcome: `set` as const, change: { settings, previous } })
    },
    retryWorkstationCpu: (expected: WorkstationCpu, actor: Audit) => {
      cpuRetries.push([expected, actor])
      return Promise.resolve({
        outcome: `retried` as const,
        result: { settings: expected, generation: 2 },
      })
    },
    setLoadLimits: (value: LoadLimits, expected: LoadLimits, actor: Audit) => {
      loadLimitSets.push([value, expected, actor])
      const current = loadLimits
      const change = { limits: value, previous: current }
      const same = (a: LoadLimits, b: LoadLimits) => JSON.stringify(a) === JSON.stringify(b)
      if (same(value, current)) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (!same(current, expected)) {
        return Promise.resolve({ outcome: `changed` as const, current })
      }
      loadLimits = value
      return Promise.resolve({ outcome: `set` as const, change })
    },
    setPriorities: (
      value: Priorities,
      expected: Priorities,
      actor: Audit,
      scope: GroupScope,
      at: Date,
    ) => {
      prioritySets.push([value, expected, actor, scope, at])
      const current = priorities
      const change = { priorities: value, previous: current }
      const same = (a: Priorities, b: Priorities) => JSON.stringify(a) === JSON.stringify(b)
      if (same(value, current)) return Promise.resolve({ outcome: `unchanged` as const, change })
      if (value.order.length !== current.order.length) {
        return Promise.resolve({ outcome: `invalid` as const })
      }
      if (!same(current, expected)) {
        return Promise.resolve({ outcome: `changed` as const, current })
      }
      priorities = value
      return Promise.resolve({ outcome: `set` as const, change })
    },
  })
  bus.register(EngineAnswerCommand, createEngineAnswerHandler(dependencies))
  bus.register(EngineAnswerUndoCommand, createEngineAnswerUndoHandler(dependencies))
  bus.register(EngineRunStopCommand, createEngineRunStopHandler(dependencies))
  bus.register(EngineRunMessageCommand, createEngineRunMessageHandler(dependencies))
  bus.register(EngineChatSendCommand, createEngineChatSendHandler(dependencies))
  bus.register(EngineChatRetryCommand, createEngineChatRetryHandler(dependencies))
  bus.register(EngineProjectAddCommand, createEngineProjectAddHandler(dependencies))
  bus.register(EngineProjectLeadLimitCommand, createEngineProjectLeadLimitHandler(dependencies))
  bus.register(EngineGroupLimitCommand, createEngineGroupLimitHandler(dependencies))
  bus.register(
    EngineGroupPauseSetCommand,
    createEngineGroupPauseSetHandler(dependencies),
  )
  bus.register(EnginePauseSetCommand, createEnginePauseSetHandler(dependencies))
  bus.register(
    EngineAccountPauseSetCommand,
    createEngineAccountPauseSetHandler(dependencies),
  )
  bus.register(EngineProjectLiveCommand, createEngineProjectLiveHandler(dependencies))
  bus.register(EngineProjectChecksCommand, createEngineProjectChecksHandler(dependencies))
  bus.register(EngineProjectStopCommand, createEngineProjectStopHandler(dependencies))
  bus.register(EngineProjectReviewCommand, createEngineProjectReviewHandler(dependencies))
  bus.register(EngineProjectAccountCommand, createEngineProjectAccountHandler(dependencies))
  bus.register(EngineAccountGroupCommand, createEngineAccountGroupHandler(dependencies))
  bus.register(EngineProjectGroupCommand, createEngineProjectGroupHandler(dependencies))
  bus.register(EngineCeilingSetCommand, createEngineCeilingSetHandler(dependencies))
  bus.register(EngineLoadLimitsSetCommand, createEngineLoadLimitsSetHandler(dependencies))
  bus.register(EngineWorkstationCpuSetCommand, createEngineWorkstationCpuSetHandler(dependencies))
  bus.register(
    EngineWorkstationCpuRetryCommand,
    createEngineWorkstationCpuRetryHandler(dependencies),
  )
  bus.register(EnginePrioritiesSetCommand, createEnginePrioritiesSetHandler(dependencies))
  bus.register(EnginePushTestCommand, createEnginePushTestHandler(dependencies))
  bus.register(EngineWeeklyIdeaAnswerCommand, createEngineWeeklyIdeaAnswerHandler(dependencies))
  bus.register(EngineWeeklyIdeaUndoCommand, createEngineWeeklyIdeaUndoHandler(dependencies))
  const logged: unknown[][] = []
  const route = createCallRoute({
    operations: engineOperationsOnBuses({ commandBus: bus, keptPages: noKeptPages }),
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
  return {
    app,
    bus,
    call,
    answers,
    undos,
    stops,
    messages,
    chats,
    retries,
    adds,
    sets,
    groupLimitSets,
    pauseSets,
    liveSets,
    checkSets,
    stopSets,
    reviewSets,
    accountSets,
    groupSets,
    ceilingSets,
    loadLimitSets,
    prioritySets,
    testPushes,
    weeklyAnswers,
    logged,
    writes: () => [
      testPushes,
      weeklyAnswers,
      answers,
      undos,
      stops,
      messages,
      chats,
      retries,
      adds,
      sets,
      pauseSets,
      liveSets,
      checkSets,
      stopSets,
      reviewSets,
      accountSets,
      ceilingSets,
      loadLimitSets,
      cpuSets,
      cpuRetries,
      prioritySets,
      groupSets,
      groupLimitSets,
    ],
  }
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

const refused = (status: number, code: EngineFixedCode) => ({
  status,
  reason: code,
  message: ENGINE_ERROR_MESSAGES[code],
})

describe(`engine operations`, () => {
  it(`declares every engine write as a command`, () => {
    const operations = createEngineOperations({
      answer: () => Promise.reject(new Error(`not sent`)),
      undoAnswer: () => Promise.reject(new Error(`not sent`)),
      stopRun: () => Promise.reject(new Error(`not sent`)),
      messageRun: () => Promise.reject(new Error(`not sent`)),
      retryChat: () => Promise.reject(new Error(`not sent`)),
      sendChat: () => Promise.reject(new Error(`not sent`)),
      addProject: () => Promise.reject(new Error(`not sent`)),
      setLeadLimit: () => Promise.reject(new Error(`not sent`)),
      setGroupLimit: () => Promise.reject(new Error(`not sent`)),
      setPause: () => Promise.reject(new Error(`not sent`)),
      setAccountPause: () => Promise.reject(new Error(`not sent`)),
      setGroupPause: () => Promise.reject(new Error(`not sent`)),
      setProjectLive: () => Promise.reject(new Error(`not sent`)),
      setProjectChecks: () => Promise.reject(new Error(`not sent`)),
      setProjectStop: () => Promise.reject(new Error(`not sent`)),
      setProjectReview: () => Promise.reject(new Error(`not sent`)),
      setProjectAccount: () => Promise.reject(new Error(`not sent`)),
      setAccountGroup: () => Promise.reject(new Error(`not sent`)),
      setProjectGroup: () => Promise.reject(new Error(`not sent`)),
      setCeiling: () => Promise.reject(new Error(`not sent`)),
      setLoadLimits: () => Promise.reject(new Error(`not sent`)),
      setWorkstationCpu: () => Promise.reject(new Error(`not sent`)),
      retryWorkstationCpu: () => Promise.reject(new Error(`not sent`)),
      setPriorities: () => Promise.reject(new Error(`not sent`)),
      requestTestPush: () => Promise.reject(new Error(`not sent`)),
      answerWeeklyIdea: () => Promise.reject(new Error(`not sent`)),
      undoWeeklyIdea: () => Promise.reject(new Error(`not sent`)),
    })
    expect(Object.entries(operations).map(([name, { kind }]) => [name, kind])).toEqual([
      [`engine.answer`, `command`],
      [`engine.answer.undo`, `command`],
      [`engine.run.stop`, `command`],
      [`engine.run.message`, `command`],
      [`engine.chat.send`, `command`],
      [`engine.chat.retry`, `command`],
      [`engine.project.add`, `command`],
      [`engine.project.lead-limit`, `command`],
      [`engine.pause.set`, `command`],
      [`engine.account_pause.set`, `command`],
      [`engine.group_pause.set`, `command`],
      [`engine.project.live`, `command`],
      [`engine.project.checks`, `command`],
      [`engine.project.stop`, `command`],
      [`engine.project.review`, `command`],
      [`engine.project.account`, `command`],
      [`engine.account.group`, `command`],
      [`engine.project.group`, `command`],
      [`engine.group.limit`, `command`],
      [`engine.ceiling.set`, `command`],
      [`engine.load_limits.set`, `command`],
      [`engine.workstation_cpu.set`, `command`],
      [`engine.workstation_cpu.retry`, `command`],
      [`engine.priorities.set`, `command`],
      [`engine.push.test`, `command`],
      [`engine.weekly_idea.answer`, `command`],
      [`engine.weekly_idea.undo`, `command`],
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

  it(`sends a running run a message, trimmed, as of now, and answers its event id`, async () => {
    const { call, messages } = harness()
    const response = await call(
      `engine.run.message`,
      json({ id: RUN_ID, text: `  Skip the docs. ` }),
    )
    expect(await response.json()).toEqual({ result: { id: RUN_ID, messageId: MESSAGE_ID } })
    expect(messages.map(([id, text, , at]) => [id, text, at])).toEqual([[
      RUN_ID,
      `Skip the docs.`,
      NOW,
    ]])
    expect(messages[0][2].userId).toBe(USER)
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

  it(`sends a message once per key: the same key replays it, a new key sends a second`, async () => {
    const { call, messages } = harness()
    const body = json({ id: RUN_ID, text: `Skip the docs.` })
    const first = await (await call(`engine.run.message`, body, `retry-m`)).json()
    const again = await (await call(`engine.run.message`, body, `retry-m`)).json()

    expect(again).toEqual(first)
    expect(messages).toHaveLength(1)
    expect((await call(`engine.run.message`, body, `retry-n`)).status).toBe(200)
    expect(messages).toHaveLength(2)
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
  [`engine.run.message`, json({ id: RUN_ID, text: `Skip the docs.` })],
  [`engine.chat.send`, json({ runId: RUN_ID, text: `Why did it stop?` })],
  [`engine.chat.retry`, json({ turnId: TURN_ID })],
  [`engine.project.add`, json({ name: `shop`, account: `neatsoft` })],
  [`engine.project.lead-limit`, json({ name: `seed`, value: 5, expected: 2 })],
  [`engine.pause.set`, json({ value: `away`, expected: null })],
  [`engine.project.live`, json({ name: `seed`, live: true })],
  [`engine.project.checks`, json({ name: `seed`, required: [`ci`], withoutCi: false })],
  [`engine.project.stop`, json({ name: `seed`, value: `broken CI`, expected: null })],
  [`engine.project.review`, json({ name: `seed`, on: true })],
  [`engine.project.account`, json({ name: `seed`, value: `neatsoft`, expected: `personal` })],
  [`engine.account.group`, json({ account: `loose`, group: OWN_GROUP, expected: null })],
  [
    `engine.project.group`,
    json({ name: `seed`, group: SPARE_GROUP, account: `spare`, expected: OWN_GROUP }),
  ],
  [`engine.group.limit`, json({ group: OWN_GROUP, value: 120, expected: 300 })],
  [`engine.ceiling.set`, json({ value: 2, expected: 0 })],
  [`engine.workstation_cpu.set`, json({ value: FOCUS, expected: CPU })],
  [`engine.workstation_cpu.retry`, json({ expected: CPU })],
  [`engine.load_limits.set`, json({ value: { ...LIMITS, pressure: 60 }, expected: LIMITS })],
  [`engine.priorities.set`, json({ value: { ...PRIORITIES, waitHours: 0 }, expected: PRIORITIES })],
  [`engine.push.test`, json({})],
  [`engine.weekly_idea.answer`, json({ id: IDEA_ID, decision: `approve` })],
  [`engine.weekly_idea.undo`, json({ id: IDEA_ID })],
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

  it(`hands the option's label the page showed to the answer store`, async () => {
    const { call, answers } = harness()
    await call(`engine.answer`, json({ askId: ASK, option: 1, optionLabel: `B. Wait` }))
    expect(answers.map(([input]) => input)).toEqual([
      { askId: ASK, option: 1, optionLabel: `B. Wait` },
    ])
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
      json({ askId: ASK, option: 0, optionLabel: `x`.repeat(201) }),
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

  it(`answers a message to an unknown run or no UUID 404, and to an ended run 409 RUN_ENDED`, async () => {
    const { call, messages } = harness()
    for (const id of [UNKNOWN_RUN, `42`]) {
      const response = await call(`engine.run.message`, json({ id, text: `hi` }))
      expect(response.status, id).toBe(404)
    }
    const ended = await call(`engine.run.message`, json({ id: ENDED_RUN, text: `hi` }))
    expect(await refusal(ended)).toMatchObject(refused(409, `RUN_ENDED`))
    expect(messages.map(([id]) => id)).toEqual([UNKNOWN_RUN, ENDED_RUN])
  })

  it(`answers 400 MESSAGE_INVALID for any payload that is no message, sending nothing`, async () => {
    const { call, messages } = harness()
    const bodies = [
      `null`,
      `"text"`,
      `{}`,
      json({ text: `hi` }),
      json({ id: RUN_ID }),
      json({ id: RUN_ID, text: `` }),
      json({ id: RUN_ID, text: ` \n\t ` }),
      json({ id: RUN_ID, text: `x`.repeat(2001) }),
      json({ id: RUN_ID, text: 42 }),
      json({ id: RUN_ID, text: `a\u0000b` }),
      json({ id: RUN_ID, text: `hi`, extra: 1 }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.run.message`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `MESSAGE_INVALID`))
    }
    expect(messages).toEqual([])
    expect((await call(`engine.run.message`, json({ id: RUN_ID, text: `x`.repeat(2000) }))).status)
      .toBe(200)
  })

  it(`asks a chat question, trimmed, as of now, and answers the chat's and the turn's ids`, async () => {
    const { call, chats } = harness()
    const response = await call(
      `engine.chat.send`,
      json({ runId: RUN_ID.toUpperCase(), text: `  Why did it stop?\n` }),
    )
    expect(await response.json()).toEqual({ result: { chatId: CHAT_ID, turnId: TURN_ID } })
    expect(chats.map(([question, , at]) => [question, at])).toEqual([[
      {
        chatId: null,
        runId: RUN_ID,
        context: ChatContext.Run,
        imageId: null,
        text: `Why did it stop?`,
      },
      NOW,
    ]])
    expect(chats[0][1].userId).toBe(USER)
    const general = await call(`engine.chat.send`, json({ text: `What failed today?` }))
    expect(general.status).toBe(200)
    expect(chats[1][0]).toEqual({
      chatId: null,
      runId: null,
      context: ChatContext.None,
      imageId: null,
      text: `What failed today?`,
    })
    const followUp = await call(`engine.chat.send`, json({ chatId: CHAT_ID, text: `And then?` }))
    expect(await followUp.json()).toEqual({ result: { chatId: CHAT_ID, turnId: TURN_ID } })
    expect(chats[2][0]).toEqual({
      chatId: CHAT_ID,
      runId: null,
      context: null,
      imageId: null,
      text: `And then?`,
    })
  })

  it(`hands a chat question's image id to the store lowercased`, async () => {
    const { call, chats } = harness()
    const response = await call(
      `engine.chat.send`,
      json({ imageId: IMAGE_ID.toUpperCase(), text: `What is this?` }),
    )
    expect(response.status).toBe(200)
    expect(chats.map(([question]) => question.imageId)).toEqual([IMAGE_ID])
  })

  it(`answers 404 CHAT_IMAGE_NOT_FOUND for an image the store refuses, and hands it an empty id for one that is no UUID`, async () => {
    const { call, chats } = harness()
    const refusedImage = await call(
      `engine.chat.send`,
      json({ imageId: UNKNOWN_IMAGE, text: `hi` }),
    )
    expect(await refusal(refusedImage)).toMatchObject({
      ...refused(404, `CHAT_IMAGE_NOT_FOUND`),
      message: CHAT_IMAGE_MESSAGES.CHAT_IMAGE_NOT_FOUND,
    })
    expect(chats.length).toBe(1)
    for (const imageId of [`42`, 7, null, { toString: 1 }]) {
      const response = await call(`engine.chat.send`, json({ imageId, text: `hi` }))
      expect(await refusal(response), JSON.stringify(imageId)).toMatchObject(
        refused(404, `CHAT_IMAGE_NOT_FOUND`),
      )
    }
    expect(chats.map(([question]) => question.imageId)).toEqual([UNKNOWN_IMAGE, ``, ``, ``, ``])
  })

  it(`gives a new chat the context its run and its context name, and a follow-up only the one it names`, async () => {
    const { call, chats } = harness()
    const bodies: [Record<string, unknown>, ChatContext | null][] = [
      [{ context: `none` }, ChatContext.None],
      [{ context: `recent` }, ChatContext.Recent],
      [{ runId: RUN_ID }, ChatContext.Run],
      [{ runId: RUN_ID, context: `run` }, ChatContext.Run],
      [{ chatId: CHAT_ID, context: `recent` }, ChatContext.Recent],
      [{ chatId: CHAT_ID }, null],
    ]
    for (const [body] of bodies) {
      expect((await call(`engine.chat.send`, json({ ...body, text: `hi` }))).status).toBe(200)
    }
    expect(chats.map(([question]) => question.context)).toEqual(
      bodies.map(([, context]) => context),
    )
  })

  it(`answers 400 CHAT_INVALID for a new chat whose context fits no run, recording nothing`, async () => {
    const { call, chats } = harness()
    for (
      const body of [{ context: `run` }, { runId: RUN_ID, context: `none` }, {
        runId: RUN_ID,
        context: `recent`,
      }]
    ) {
      expect(await refusal(await call(`engine.chat.send`, json({ ...body, text: `hi` }))))
        .toMatchObject(refused(400, `CHAT_INVALID`))
    }
    expect(chats).toEqual([])
  })

  it(`answers 400 CHAT_INVALID for a context that is no name of one, recording nothing`, async () => {
    const { call, chats } = harness()
    for (const context of [`other`, 1, `None`, null, ``]) {
      expect(await refusal(await call(`engine.chat.send`, json({ context, text: `hi` }))))
        .toMatchObject(refused(400, `CHAT_INVALID`))
    }
    expect(chats).toEqual([])
  })

  it(`answers 400 CHAT_INVALID for any payload that is no chat question, recording nothing`, async () => {
    const { call, chats } = harness()
    const bodies = [
      `null`,
      `"text"`,
      `[]`,
      `{}`,
      json({ runId: RUN_ID }),
      json({ runId: RUN_ID, text: `` }),
      json({ runId: RUN_ID, text: ` \n\t ` }),
      json({ runId: RUN_ID, text: `x`.repeat(4001) }),
      json({ runId: RUN_ID, text: ` ${`x`.repeat(4001)} ` }),
      json({ runId: RUN_ID, text: 42 }),
      json({ runId: RUN_ID, text: `a\u0000b` }),
      json({ runId: RUN_ID, text: `hi`, extra: 1 }),
      json({ chatId: CHAT_ID, runId: `42`, text: `hi` }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.chat.send`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `CHAT_INVALID`))
    }
    expect(chats).toEqual([])
  })

  it(`accepts a chat question of exactly 4000 characters after the trim`, async () => {
    const { call, chats } = harness()
    const text = `x`.repeat(4000)
    const response = await call(`engine.chat.send`, json({ text: `  ${text}  ` }))
    expect(response.status).toBe(200)
    expect(chats.map(([question]) => question.text)).toEqual([text])
  })

  it(`answers each refusal of the chat store with its own status, reason and message`, async () => {
    const { call } = harness()
    const cases = [
      [{ chatId: UNKNOWN_CHAT, text: `hi` }, 404, `CHAT_NOT_FOUND`],
      [{ chatId: CHAT_ID, runId: ENDED_RUN, text: `hi` }, 400, `CHAT_INVALID`],
      [{ chatId: BUSY_CHAT, text: `hi` }, 409, `CHAT_BUSY`],
    ] as const
    for (const [body, status, code] of cases) {
      expect(await refusal(await call(`engine.chat.send`, json(body))), code)
        .toMatchObject(refused(status, code))
    }
    const run = await refusal(
      await call(`engine.chat.send`, json({ runId: UNKNOWN_RUN, text: `hi` })),
    )
    expect(run).toMatchObject({ status: 404, message: ENGINE_ERROR_MESSAGES.RUN_NOT_FOUND })
  })

  it(`answers a chat id or a new chat's run id that is no UUID 404, recording nothing`, async () => {
    const { call, chats } = harness()
    const chat = await refusal(await call(`engine.chat.send`, json({ chatId: `42`, text: `hi` })))
    expect(chat).toMatchObject(refused(404, `CHAT_NOT_FOUND`))
    const run = await call(`engine.chat.send`, json({ runId: `42`, text: `hi` }))
    expect(run.status).toBe(404)
    expect(chats).toEqual([])
  })

  it(`retries a chat turn, lowercased, and answers the chat's and the turn's ids`, async () => {
    const { call, retries } = harness()
    const response = await call(`engine.chat.retry`, json({ turnId: TURN_ID.toUpperCase() }))
    expect(await response.json()).toEqual({ result: { chatId: CHAT_ID, turnId: TURN_ID } })
    expect(retries.map(([turnId]) => turnId)).toEqual([TURN_ID])
    expect(retries[0][1].userId).toBe(USER)
  })

  it(`answers each refusal of a chat retry with its own status and reason, recording only what reached the store`, async () => {
    const { call, retries } = harness()
    const cases = [
      [json({ turnId: INVALID_TURN }), 400, `CHAT_INVALID`],
      [json({ turnId: BUSY_TURN }), 409, `CHAT_BUSY`],
      [json({ turnId: UNKNOWN_CHAT }), 404, `CHAT_NOT_FOUND`],
      [json({ turnId: `42` }), 404, `CHAT_NOT_FOUND`],
      [json({}), 400, `CHAT_INVALID`],
      [json({ turnId: TURN_ID, extra: 1 }), 400, `CHAT_INVALID`],
      [`"text"`, 400, `CHAT_INVALID`],
    ] as const
    for (const [body, status, code] of cases) {
      expect(await refusal(await call(`engine.chat.retry`, body)), body)
        .toMatchObject(refused(status, code))
    }
    expect(retries.map(([turnId]) => turnId)).toEqual([INVALID_TURN, BUSY_TURN, UNKNOWN_CHAT])
  })

  it(`answers 500 when the store fails, and hides why`, async () => {
    const { call, logged } = harness(UserRole.ADMIN, true)
    const response = await call(`engine.answer`, json({ askId: ASK, option: 0 }))
    expect(response.status).toBe(500)
    expect((await apiError(response)).message).toBe(`internal error`)
    expect(JSON.stringify(logged.map((entry) => entry.map(String)))).toContain(`relation`)
  })
})

const limit = (name: unknown, value: unknown, expected: unknown) => json({ name, value, expected })

describe(`engine settings operations`, () => {
  it(`answers the configured repository after adding a renamed checkout`, async () => {
    const vars: Record<string, string> = {
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/code`,
      ENGINE_CHECKOUTS: `team/ShopApp=shop-app`,
    }
    setInstall(readInstall({ get: (key) => vars[key] }))
    try {
      const { call } = harness()
      const response = await call(
        `engine.project.add`,
        json({ name: `ShopApp`, account: `neatsoft` }),
      )
      expect(await response.json()).toEqual({
        result: { name: `ShopApp`, repo: `team/ShopApp`, account: `neatsoft` },
      })
    } finally {
      setInstall(TEST_INSTALL)
    }
  })

  it(`adds a free name and answers its repository, with the call's id on the audit row`, async () => {
    const { call, adds } = harness()
    const response = await call(
      `engine.project.add`,
      json({ name: `shop`, account: `neatsoft` }),
    )

    expect(await response.json()).toEqual({
      result: { name: `shop`, repo: `acme/shop`, account: `neatsoft` },
    })
    expect(adds.map(([name, account, actor]) => [name, account, actor.userId])).toEqual([
      [`shop`, `neatsoft`, USER],
    ])
    expect(adds[0][2].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`sets a lead limit and answers the new, the previous and the running`, async () => {
    const { call, sets } = harness()
    const response = await call(`engine.project.lead-limit`, limit(`seed`, 5, 2))

    expect(await response.json()).toEqual({
      result: { name: `seed`, leadLimit: 5, previous: 2, running: 3 },
    })
    expect(sets.map(([name, value, expected]) => [name, value, expected])).toEqual([
      [`seed`, 5, 2],
    ])
  })

  it(`undoes a lead limit with the same call, the two numbers swapped`, async () => {
    const { call } = harness()
    await call(`engine.project.lead-limit`, limit(`seed`, 0, 2))
    expect(await (await call(`engine.project.lead-limit`, limit(`seed`, 2, 0))).json()).toEqual({
      result: { name: `seed`, leadLimit: 2, previous: 0, running: 3 },
    })
  })

  it(`answers a lead limit equal to the limit now as unchanged, whatever expected says`, async () => {
    const { call } = harness()
    const response = await call(`engine.project.lead-limit`, limit(`seed`, 2, 7))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      result: { name: `seed`, leadLimit: 2, previous: 2, running: 3 },
    })
  })
})

describe(`a retried engine settings call`, () => {
  it(`adds a project once: the same key replays the first answer, a new key is PROJECT_EXISTS`, async () => {
    const { call, adds } = harness()
    const body = json({ name: `shop`, account: `personal` })
    const first = await (await call(`engine.project.add`, body, `retry-5`)).json()
    const again = await (await call(`engine.project.add`, body, `retry-5`)).json()

    expect(again).toEqual(first)
    expect(adds).toHaveLength(1)
    expect(await refusal(await call(`engine.project.add`, body))).toMatchObject(
      refused(409, `PROJECT_EXISTS`),
    )
  })

  it(`sets a lead limit once: the same key replays the first change`, async () => {
    const { call, sets } = harness()
    const body = limit(`seed`, 5, 2)
    const first = await (await call(`engine.project.lead-limit`, body, `retry-6`)).json()
    const again = await (await call(`engine.project.lead-limit`, body, `retry-6`)).json()

    expect(again).toEqual(first)
    expect(first.result.previous).toBe(2)
    expect(sets).toHaveLength(1)
  })
})

describe(`engine settings refusals over POST /api/call`, () => {
  it(`answers 409 PROJECT_EXISTS and 400 PROJECT_NO_CHECKOUT with their own words`, async () => {
    const { call } = harness()
    expect(
      await refusal(await call(`engine.project.add`, json({ name: `seed`, account: `personal` }))),
    ).toMatchObject(
      refused(409, `PROJECT_EXISTS`),
    )
    expect(
      await refusal(await call(`engine.project.add`, json({ name: `ghost`, account: `personal` }))),
    ).toMatchObject(
      refused(400, `PROJECT_NO_CHECKOUT`),
    )
  })

  it(`answers 400 PROJECT_NAME_INVALID for any payload that is not one repository name, adding nothing`, async () => {
    const { call, adds } = harness()
    const bodies = [
      `null`,
      `"shop"`,
      `{}`,
      json({ name: `..`, account: `personal` }),
      json({ name: `acme/shop`, account: `personal` }),
      json({ name: `-rf`, account: `personal` }),
      json({ name: `a`.repeat(101), account: `personal` }),
      json({ name: `shop`, account: `personal`, owner: `someone` }),
      json({ name: `..`, account: `../x` }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.add`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `PROJECT_NAME_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.PROJECT_NAME_INVALID).toBe(
      `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`,
    )
    expect(adds).toEqual([])
  })

  it(`answers 400 ACCOUNT_INVALID to an add whose name is fine but whose account is missing or no profile name, adding nothing`, async () => {
    const { call, adds } = harness()
    const bodies = [
      json({ name: `shop` }),
      json({ name: `shop`, account: `` }),
      json({ name: `shop`, account: `../personal` }),
      json({ name: `shop`, account: `-rf` }),
      json({ name: `shop`, account: `NeatSoft` }),
      json({ name: `shop`, account: 7 }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.add`, body)), body)
        .toMatchObject(refused(400, `ACCOUNT_INVALID`))
    }
    expect(adds).toEqual([])
  })

  it(`answers 400 ACCOUNT_NOT_SIGNED_IN to an add on an account with no sign-in on the host`, async () => {
    const { call } = harness()
    const body = json({ name: `shop`, account: `client` })
    expect(await refusal(await call(`engine.project.add`, body))).toMatchObject(
      refused(400, `ACCOUNT_NOT_SIGNED_IN`),
    )
  })

  it(`answers 409 LEAD_LIMIT_CHANGED with the limit now in its words and details`, async () => {
    const { call, sets } = harness()
    const response = await call(`engine.project.lead-limit`, limit(`seed`, 5, 4))

    expect(await refusal(response)).toMatchObject({
      status: 409,
      reason: `LEAD_LIMIT_CHANGED`,
      message: `The lead limit changed since you opened this page. It's now 2. Nothing was saved.`,
      details: { code: `LEAD_LIMIT_CHANGED`, current: 2 },
    })
    expect(ENGINE_CHANGED_MESSAGES.LEAD_LIMIT_CHANGED(2)).toBe(
      `The lead limit changed since you opened this page. It's now 2. Nothing was saved.`,
    )
    expect(sets).toHaveLength(1)
  })

  it(`answers 400 LEAD_LIMIT_INVALID for any payload that is no whole number from 0 to 10, setting nothing`, async () => {
    const { call, sets } = harness()
    const bodies = [
      limit(`seed`, -1, 2),
      limit(`seed`, 11, 2),
      limit(`seed`, 2.5, 2),
      limit(`seed`, `3`, 2),
      limit(`seed`, null, 2),
      json({ name: `seed`, expected: 2 }),
      json({ name: `seed`, value: 3 }),
      limit(`seed`, 3, -1),
      limit(`seed`, 3, 1.5),
      limit(`seed`, 3, `2`),
      json({ name: `seed`, value: 3, expected: 2, project: `other` }),
      `null`,
      `"seed"`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.lead-limit`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `LEAD_LIMIT_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.LEAD_LIMIT_INVALID).toBe(
      `Choose a whole number from 0 to 10. Nothing was saved.`,
    )
    expect(sets).toEqual([])
  })

  it(`accepts the lead limit bounds 0 and 10, and an expected limit above 10`, async () => {
    const { call } = harness()
    expect((await call(`engine.project.lead-limit`, limit(`seed`, 10, 2))).status).toBe(200)
    expect((await call(`engine.project.lead-limit`, limit(`seed`, 0, 10))).status).toBe(200)
    // A page showing a mirrored 12 reaches the store, which answers that it is not 12.
    expect((await call(`engine.project.lead-limit`, limit(`seed`, 3, 12))).status).toBe(409)
  })

  it(`answers 404 to a project without a page, and to a name no project may have, with no reason, asking the store only for a valid name`, async () => {
    const { call, sets } = harness()
    for (const name of [`ghost`, `a b`, `a`.repeat(101), `../seed`, 42, null, undefined]) {
      const response = await call(`engine.project.lead-limit`, limit(name, 3, 0))
      expect(response.status, String(name)).toBe(404)
      const error = await apiError(response)
      expect(error, String(name)).toMatchObject({
        code: `not_found`,
        message: ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      })
      expect(error.reason).toBeUndefined()
    }
    expect(sets.map(([name]) => name)).toEqual([`ghost`])
  })
})

const pauseBody = (value: unknown, expected: unknown) => json({ value, expected })

describe(`engine.project.account over POST /api/call`, () => {
  const account = (name: unknown, value: unknown, expected: unknown) =>
    json({ name, value, expected })

  it(`sets a project's account and answers the new and the previous, with the call's id on the audit row`, async () => {
    const { call, accountSets } = harness()
    const response = await call(`engine.project.account`, account(`seed`, `neatsoft`, `personal`))

    expect(await response.json()).toEqual({
      result: { name: `seed`, account: `neatsoft`, previous: `personal` },
    })
    expect(accountSets[0].slice(0, 3)).toEqual([`seed`, `neatsoft`, `personal`])
    expect(accountSets[0][3].userId).toBe(USER)
    expect(accountSets[0][3].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`sets an account once: the same key replays the first change`, async () => {
    const { call, accountSets } = harness()
    const body = account(`seed`, `neatsoft`, `personal`)
    const first = await (await call(`engine.project.account`, body, `retry-acc`)).json()
    const again = await (await call(`engine.project.account`, body, `retry-acc`)).json()

    expect(again).toEqual(first)
    expect(accountSets).toHaveLength(1)
  })

  it(`answers 409 ACCOUNT_CHANGED with the account now in its words and details`, async () => {
    const { call } = harness()
    const response = await call(`engine.project.account`, account(`seed`, `neatsoft`, `other`))

    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `ACCOUNT_CHANGED`,
      message: ENGINE_CHANGED_MESSAGES.ACCOUNT_CHANGED(`personal`),
      details: { current: `personal` },
    })
  })

  it(`answers 400 ACCOUNT_NOT_SIGNED_IN to an account with no sign-in on the host, setting nothing`, async () => {
    const { call } = harness()
    const response = await call(`engine.project.account`, account(`seed`, `client`, `personal`))
    expect(await refusal(response)).toMatchObject(refused(400, `ACCOUNT_NOT_SIGNED_IN`))
  })

  it(`answers 400 ACCOUNT_INVALID for any value that is no profile name, asking nothing`, async () => {
    const { call, accountSets } = harness()
    const bodies = [
      `null`,
      account(`seed`, `../neatsoft`, `personal`),
      account(`seed`, `Neat`, `personal`),
      account(`seed`, `-x`, `personal`),
      account(`seed`, `a`.repeat(41), `personal`),
      account(`seed`, null, `personal`),
      account(`seed`, `neatsoft`, null),
      json({ name: `seed`, value: `neatsoft`, expected: `personal`, token: `x` }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.account`, body)), body)
        .toMatchObject(refused(400, `ACCOUNT_INVALID`))
    }
    expect(accountSets).toEqual([])
  })

  it(`answers 404 to a project without a page, and to a name no project may have`, async () => {
    const { call, accountSets } = harness()
    for (const name of [`ghost`, `../seed`]) {
      const response = await call(`engine.project.account`, account(name, `neatsoft`, `personal`))
      expect(response.status, name).toBe(404)
    }
    expect(accountSets.map(([name]) => name)).toEqual([`ghost`])
  })
})

describe(`groups own accounts and projects over POST /api/call`, () => {
  const accountGroup = (account: unknown, group: unknown, expected: unknown) =>
    json({ account, group, expected })
  const projectGroup = (name: string, group: string, account: string, expected: string | null) =>
    json({ name, group, account, expected })

  it(`refuses with 400 ACCOUNT_OTHER_GROUP to put a project on another group's account`, async () => {
    const { call } = harness()
    const response = await call(
      `engine.project.account`,
      json({ name: `seed`, value: `spare`, expected: `personal` }),
    )
    expect(await refusal(response)).toMatchObject(refused(400, `ACCOUNT_OTHER_GROUP`))
  })

  it(`answers 404 PROJECT_NOT_FOUND to every project write on a group the caller is not in, writing nothing`, async () => {
    const bodies = [
      [`engine.project.lead-limit`, json({ name: `theirs`, value: 2, expected: 1 })],
      [`engine.project.live`, json({ name: `theirs`, live: true })],
      [`engine.project.checks`, json({ name: `theirs`, required: [], withoutCi: true })],
      [`engine.project.stop`, json({ name: `theirs`, value: `x`, expected: null })],
      [`engine.project.review`, json({ name: `theirs`, on: true })],
      [`engine.project.account`, json({ name: `theirs`, value: `outsider`, expected: `outsider` })],
      [`engine.project.group`, projectGroup(`theirs`, OWN_GROUP, `personal`, OTHER_GROUP)],
    ] as const
    for (const [name, body] of bodies) {
      const { call, writes } = harness()
      // As for a project with no page: the same answer, so a guess learns nothing.
      expect(await refusal(await call(name, body)), name).toEqual({
        status: 404,
        code: `not_found`,
        details: { code: `PROJECT_NOT_FOUND` },
        message: ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      })
      expect(writes().flat(), name).toEqual([])
    }
  })

  it(`answers 404 to a stop, a message or a chat about a run of a group the caller is not in, with the caller's scope`, async () => {
    const bodies = [
      [`engine.run.stop`, json({ id: THEIR_RUN, now: true }), `RUN_NOT_FOUND`],
      [`engine.run.message`, json({ id: THEIR_RUN, text: `hi` }), `RUN_NOT_FOUND`],
      [`engine.chat.send`, json({ runId: THEIR_RUN, text: `hi` }), `RUN_NOT_FOUND`],
      [`engine.chat.send`, json({ chatId: THEIR_CHAT, text: `hi` }), `CHAT_NOT_FOUND`],
      [`engine.chat.retry`, json({ turnId: THEIR_TURN }), `CHAT_NOT_FOUND`],
      [
        `engine.chat.send`,
        json({ chatId: THEIR_CHAT, runId: THEIR_RUN, text: `hi` }),
        `CHAT_NOT_FOUND`,
      ],
    ] as const
    for (const [name, body, code] of bodies) {
      const { call } = harness()
      // As for a run that does not exist: the same answer, so a guess learns nothing.
      const error = await refusal(await call(name, body))
      expect(error, body).toMatchObject({ status: 404, message: ENGINE_ERROR_MESSAGES[code] })
    }
  })

  it(`refuses an answer or an Undo on a project of a group the caller is not in, with the caller's scope`, async () => {
    const bodies = [
      [`engine.answer`, json({ askId: THEIR_ASK }), 409, `ASK_NOT_WAITING`],
      [`engine.answer.undo`, json({ id: THEIR_ANSWER }), 404, `ANSWER_NOT_FOUND`],
    ] as const
    for (const [name, body, status, code] of bodies) {
      const { call } = harness()
      // As for a row that waits no more or an answer that does not exist, so a guess learns nothing.
      const error = await refusal(await call(name, body))
      expect(error, body).toMatchObject({ status, message: ENGINE_ERROR_MESSAGES[code] })
    }
  })

  it(`assigns an account no group owns to one of the caller's groups`, async () => {
    const { call, groupSets } = harness()
    const response = await call(`engine.account.group`, accountGroup(`loose`, OWN_GROUP, null))
    expect(await response.json()).toEqual({
      result: { account: `loose`, group: OWN_GROUP, previous: null },
    })
    expect(groupSets).toHaveLength(1)
  })

  it(`refuses with 409 ACCOUNT_IN_USE to move an account a project runs on`, async () => {
    const { call } = harness()
    const response = await call(
      `engine.account.group`,
      accountGroup(`personal`, SPARE_GROUP, OWN_GROUP),
    )
    expect(await refusal(response)).toMatchObject(refused(409, `ACCOUNT_IN_USE`))
  })

  it(`answers 409 GROUP_CHANGED with the group now when it is not the one expected`, async () => {
    const { call } = harness()
    const response = await call(
      `engine.account.group`,
      accountGroup(`loose`, OWN_GROUP, SPARE_GROUP),
    )
    expect(response.status).toBe(409)
    expect(await apiError(response)).toMatchObject({
      reason: `GROUP_CHANGED`,
      message: ENGINE_CHANGED_MESSAGES.GROUP_CHANGED(null),
      details: { current: null },
    })
  })

  it(`answers 404 GROUP_NOT_FOUND to a move into or out of a group the caller is not in`, async () => {
    const { call } = harness()
    for (
      const body of [
        accountGroup(`outsider`, OWN_GROUP, OTHER_GROUP),
        accountGroup(`loose`, OTHER_GROUP, null),
      ]
    ) {
      expect(await refusal(await call(`engine.account.group`, body)), body)
        .toMatchObject(refused(404, `GROUP_NOT_FOUND`))
    }
  })

  it(`answers 400 GROUP_INVALID to a group body with no group id or another key, asking nothing`, async () => {
    const { call, groupSets } = harness()
    const bodies = [
      `null`,
      accountGroup(`loose`, `personal`, null),
      accountGroup(`../x`, OWN_GROUP, null),
      json({ account: `loose`, group: OWN_GROUP, expected: null, owner: 1 }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.account.group`, body)), body)
        .toMatchObject(refused(400, `GROUP_INVALID`))
    }
    expect(groupSets).toEqual([])
  })

  it(`moves a project to another of the caller's groups onto that group's account`, async () => {
    const { call } = harness()
    const response = await call(
      `engine.project.group`,
      projectGroup(`seed`, SPARE_GROUP, `spare`, OWN_GROUP),
    )
    expect(await response.json()).toEqual({
      result: {
        name: `seed`,
        group: SPARE_GROUP,
        account: `spare`,
        previous: OWN_GROUP,
        previousAccount: `personal`,
      },
    })
  })

  it(`refuses with 400 ACCOUNT_OTHER_GROUP to move a project onto an account outside the target group`, async () => {
    const { call } = harness()
    const response = await call(
      `engine.project.group`,
      projectGroup(`seed`, SPARE_GROUP, `neatsoft`, OWN_GROUP),
    )
    expect(await refusal(response)).toMatchObject(refused(400, `ACCOUNT_OTHER_GROUP`))
  })

  it(`answers 400 ACCOUNT_NO_GROUP to an add on an account no group owns`, async () => {
    const { call } = harness()
    const response = await call(`engine.project.add`, json({ name: `shop`, account: `loose` }))
    expect(await refusal(response)).toMatchObject(refused(400, `ACCOUNT_NO_GROUP`))
  })
})

describe(`engine.group.limit over POST /api/call`, () => {
  const groupLimit = (group: unknown, value: unknown, expected: unknown) =>
    json({ group, value, expected })

  it(`sets one of the caller's groups' daily limit, read as of now, and answers the change`, async () => {
    const { call, groupLimitSets } = harness()
    const response = await call(`engine.group.limit`, groupLimit(OWN_GROUP, 120, 300))

    expect(await response.json()).toEqual({
      result: { group: OWN_GROUP, limitUsd: 120, previous: 300, todayMicros: TODAY_MICROS },
    })
    expect(groupLimitSets.map(([group, value, expected, , at]) => [group, value, expected, at]))
      .toEqual([[OWN_GROUP, 120, 300, NOW]])
  })

  it(`sets a group limit of 3000 and of the largest whole number the database holds`, async () => {
    const { call, groupLimitSets } = harness()
    let expected = 300
    for (const value of [3000, 2147483647]) {
      expect((await call(`engine.group.limit`, groupLimit(OWN_GROUP, value, expected))).status)
        .toBe(200)
      expected = value
    }
    expect(groupLimitSets.map(([, value]) => value)).toEqual([3000, 2147483647])
  })

  it(`undoes a group limit with the same call, the two numbers swapped`, async () => {
    const { call } = harness()
    await call(`engine.group.limit`, groupLimit(SPARE_GROUP, 40, 0))
    expect(await (await call(`engine.group.limit`, groupLimit(SPARE_GROUP, 0, 40))).json())
      .toEqual({
        result: { group: SPARE_GROUP, limitUsd: 0, previous: 40, todayMicros: TODAY_MICROS },
      })
  })

  it(`sets a group limit once: the same key replays the first change`, async () => {
    const { call, groupLimitSets } = harness()
    const body = groupLimit(OWN_GROUP, 120, 300)
    const first = await (await call(`engine.group.limit`, body, `retry-group-limit`)).json()
    const again = await (await call(`engine.group.limit`, body, `retry-group-limit`)).json()

    expect(again).toEqual(first)
    expect(groupLimitSets).toHaveLength(1)
  })

  it(`answers 404 GROUP_NOT_FOUND to a group the caller is not in, writing nothing`, async () => {
    const { call, groupLimitSets } = harness()
    const response = await call(`engine.group.limit`, groupLimit(OTHER_GROUP, 500, 50))
    expect(await refusal(response)).toMatchObject(refused(404, `GROUP_NOT_FOUND`))
    expect(groupLimitSets).toEqual([])
  })

  it(`answers 409 GROUP_LIMIT_CHANGED with the limit now in its words and details`, async () => {
    const { call } = harness()
    const response = await call(`engine.group.limit`, groupLimit(OWN_GROUP, 120, 200))

    expect(await refusal(response)).toMatchObject({
      status: 409,
      reason: `GROUP_LIMIT_CHANGED`,
      message:
        `The group's daily limit changed since you opened this page. It's now $300. Nothing was saved.`,
      details: { code: `GROUP_LIMIT_CHANGED`, current: 300 },
    })
  })

  it(`answers 400 GROUP_LIMIT_INVALID to a body with no group id or no whole number of dollars of 0 or more, setting nothing`, async () => {
    const { call, groupLimitSets } = harness()
    const bodies = [
      groupLimit(OWN_GROUP, -1, 300),
      groupLimit(OWN_GROUP, 2147483648, 300),
      groupLimit(OWN_GROUP, 1.5, 300),
      groupLimit(OWN_GROUP, `150`, 300),
      groupLimit(OWN_GROUP, 150, -1),
      groupLimit(`seed`, 150, 300),
      json({ value: 150, expected: 300 }),
      json({ group: OWN_GROUP, value: 150, expected: 300, project: `seed` }),
      `null`,
      `[]`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.group.limit`, body)), body)
        .toMatchObject(refused(400, `GROUP_LIMIT_INVALID`))
    }
    expect(groupLimitSets).toEqual([])
  })
})

describe(`engine.pause.set over POST /api/call`, () => {
  it(`pauses with the reason trimmed and resumes on null, with the call's id on the audit row`, async () => {
    const { call, pauseSets } = harness()

    const paused = await call(`engine.pause.set`, pauseBody(`  away  `, null))
    expect(paused.status).toBe(200)
    expect(await paused.json()).toEqual({ result: { reason: `away`, previous: null, until: null } })
    const resumed = await call(`engine.pause.set`, pauseBody(null, `away`))
    expect(await resumed.json()).toEqual({
      result: { reason: null, previous: `away`, until: null },
    })

    expect(pauseSets.map(([value, expected]) => [value, expected])).toEqual([
      [`away`, null],
      [null, { reason: `away`, until: null }],
    ])
    expect(pauseSets[0][2].userId).toBe(USER)
    expect(pauseSets[0][2].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`sets the pause once: the same key replays the first change`, async () => {
    const { call, pauseSets } = harness()
    const body = pauseBody(`away`, null)
    const first = await (await call(`engine.pause.set`, body, `retry-8`)).json()
    const again = await (await call(`engine.pause.set`, body, `retry-8`)).json()

    expect(again).toEqual(first)
    expect(pauseSets).toHaveLength(1)
  })

  it(`answers 409 PAUSE_CHANGED with the reason now in its words and details`, async () => {
    const { call } = harness()
    await call(`engine.pause.set`, pauseBody(`away`, null))

    expect(await refusal(await call(`engine.pause.set`, pauseBody(`back`, null)))).toMatchObject({
      status: 409,
      reason: `PAUSE_CHANGED`,
      message:
        `The pause changed since you opened this page. It's now paused for "away". Nothing was saved.`,
      details: { code: `PAUSE_CHANGED`, current: `away` },
    })
  })

  it(`answers 409 PAUSE_CHANGED with null when the engine is not paused any more, and says it runs`, async () => {
    const { call } = harness()

    expect(await refusal(await call(`engine.pause.set`, pauseBody(null, `away`)))).toMatchObject({
      status: 409,
      reason: `PAUSE_CHANGED`,
      message:
        `The pause changed since you opened this page. The engine is running now. Nothing was saved.`,
      details: { code: `PAUSE_CHANGED`, current: null },
    })
    expect(ENGINE_CHANGED_MESSAGES.PAUSE_CHANGED(null)).toContain(`The engine is running now.`)
  })

  it(`answers 400 PAUSE_INVALID for any payload that is no reason or null, setting nothing`, async () => {
    const { call, pauseSets } = harness()
    const bodies = [
      pauseBody(``, null),
      pauseBody(`   `, null),
      pauseBody(`x`.repeat(301), null),
      pauseBody(5, null),
      pauseBody(`a\0b`, null),
      pauseBody(`a\ud800b`, null),
      pauseBody(`away`, 5),
      json({ expected: null }),
      json({ value: `away` }),
      json({ value: `away`, expected: null, project: `seed` }),
      `null`,
      `"away"`,
      `[]`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.pause.set`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `PAUSE_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.PAUSE_INVALID).toBe(
      `Write a reason of 1 to 300 characters, and an end time within the next 366 days or none, ` +
        `or resume. Nothing was saved.`,
    )
    expect(pauseSets).toEqual([])
  })

  it(`accepts a reason of 300 characters after the trim`, async () => {
    const { call, pauseSets } = harness()
    const reason = `x`.repeat(300)

    expect((await call(`engine.pause.set`, pauseBody(`  ${reason}  `, null))).status).toBe(200)
    expect(pauseSets.map(([value]) => value)).toEqual([reason])
  })

  it(`answers 400 PAUSE_INVALID for an end that is no zoned time, not ahead, too far or on a resume`, async () => {
    const { call, pauseSets } = harness()
    const day = 86_400_000
    const ends = [
      `2026-11-13T10:00:00`,
      `2026-11-13`,
      `2026-11-13 10:00:00Z`,
      `2026-02-30T10:00:00Z`,
      `2026-11-13T24:00:00Z`,
      `tomorrow`,
      5,
      NOW.toISOString(),
      new Date(NOW.getTime() - 1).toISOString(),
      new Date(NOW.getTime() + 366 * day + 1).toISOString(),
    ]
    for (const until of ends) {
      const body = json({ value: `away`, expected: null, until })
      expect(await refusal(await call(`engine.pause.set`, body)), String(until))
        .toMatchObject(refused(400, `PAUSE_INVALID`))
    }
    const resume = json({ value: null, expected: null, until: `2026-11-13T10:00:00Z` })
    expect(await refusal(await call(`engine.pause.set`, resume)))
      .toMatchObject(refused(400, `PAUSE_INVALID`))
    expect(pauseSets).toEqual([])
  })

  // spy4x/issuemill#2222
  it(`passes the reason and the end the caller saw as one pause, a passed end included`, async () => {
    const { call, pauseSets } = harness()
    const seen = `2026-11-01T17:00:00+07:00`

    await call(`engine.pause.set`, json({ value: `b`, expected: `a`, expectedUntil: seen }))
    await call(`engine.pause.set`, json({ value: `b`, expected: `a` }))

    expect(pauseSets.map(([, expected]) => expected)).toEqual([
      { reason: `a`, until: new Date(seen) },
      { reason: `a`, until: null },
    ])
  })

  it(`answers 400 PAUSE_INVALID for an expected end without an expected reason or with no zone`, async () => {
    const { call, pauseSets } = harness()
    const end = `2026-11-13T10:00:00Z`
    for (
      const body of [
        json({ value: `away`, expected: null, expectedUntil: end }),
        json({ value: null, expected: null, expectedUntil: end }),
        json({ value: `away`, expected: `a`, expectedUntil: `2026-11-13T10:00:00` }),
      ]
    ) {
      expect(await refusal(await call(`engine.pause.set`, body)), body)
        .toMatchObject(refused(400, `PAUSE_INVALID`))
      const account = JSON.stringify({ account: `personal`, ...JSON.parse(body) })
      expect(await refusal(await call(`engine.account_pause.set`, account)), account)
        .toMatchObject(refused(400, `PAUSE_INVALID`))
    }
    expect(pauseSets).toEqual([])
  })

  it(`passes an end with an offset as its instant, up to 366 days ahead, with the server's clock`, async () => {
    const { call, pauseSets } = harness()
    const last = new Date(NOW.getTime() + 366 * 86_400_000).toISOString()

    const paused = await call(
      `engine.pause.set`,
      json({ value: `away`, expected: null, until: `2026-11-12T17:00:00.001+07:00` }),
    )
    expect(await paused.json()).toEqual({
      result: { reason: `away`, previous: null, until: `2026-11-12T10:00:00.001Z` },
    })
    await call(
      `engine.pause.set`,
      json({
        value: `away`,
        expected: `away`,
        expectedUntil: `2026-11-12T10:00:00.001Z`,
        until: last,
      }),
    )
    await call(
      `engine.pause.set`,
      json({ value: `away`, expected: `away`, expectedUntil: last, until: null }),
    )
    expect(pauseSets.map(([, , , until, at]) => [until?.toISOString() ?? null, at])).toEqual([
      [`2026-11-12T10:00:00.001Z`, NOW],
      [last, NOW],
      [null, NOW],
    ])
  })
})

describe(`engine.project.live over POST /api/call`, () => {
  it(`turns Live on and off for a project, with the call's id on the audit row`, async () => {
    const { call, liveSets } = harness()

    const on = await call(`engine.project.live`, json({ name: `seed`, live: true }))
    expect(await on.json()).toEqual({ result: { name: `seed`, live: true, previous: false } })
    const off = await call(`engine.project.live`, json({ name: `seed`, live: false }))
    expect(await off.json()).toEqual({ result: { name: `seed`, live: false, previous: true } })

    expect(liveSets.map(([name, live]) => [name, live])).toEqual([[`seed`, true], [`seed`, false]])
    expect(liveSets[0][2].userId).toBe(USER)
    expect(liveSets[0][2].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`answers 200 when the project is in that state already`, async () => {
    const { call } = harness()
    const body = json({ name: `seed`, live: false })
    expect(await (await call(`engine.project.live`, body)).json()).toEqual({
      result: { name: `seed`, live: false, previous: false },
    })
  })

  it(`answers 404 to a project without a page, and to a name no project may have, asking the store only for a valid name`, async () => {
    const { call, liveSets } = harness()
    for (const name of [`ghost`, `a/b`, 5, undefined]) {
      const response = await call(`engine.project.live`, json({ name, live: true }))
      expect(response.status, String(name)).toBe(404)
      expect(await apiError(response), String(name)).toMatchObject({
        code: `not_found`,
        message: ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      })
    }
    expect(liveSets.map(([name]) => name)).toEqual([`ghost`])
  })

  it(`answers 400 PROJECT_LIVE_INVALID for a payload that is no { name, live }, setting nothing`, async () => {
    const { call, liveSets } = harness()
    const bodies = [
      json({ name: `seed`, live: `yes` }),
      json({ name: `seed`, live: 1 }),
      json({ name: `seed` }),
      json({ name: `seed`, live: true, shadow: false }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.live`, body)), body)
        .toMatchObject({
          ...refused(400, `PROJECT_LIVE_INVALID`),
          message: `Turn Live on or off. Nothing was saved.`,
        })
    }
    expect(liveSets).toEqual([])
  })
})

describe(`engine.project.checks over POST /api/call`, () => {
  it(`sets a project's required checks and its merge without CI, with the call's id on the audit row`, async () => {
    const { call, checkSets } = harness()
    const body = json({ name: `seed`, required: [`ci/woodpecker/pr/ci`], withoutCi: false })

    expect(await (await call(`engine.project.checks`, body)).json()).toEqual({
      result: {
        name: `seed`,
        required: [`ci/woodpecker/pr/ci`],
        withoutCi: false,
        merging: false,
        previous: { required: [], withoutCi: false, merging: false },
      },
    })
    expect(checkSets.map(([name, rule]) => [name, rule])).toEqual([
      [`seed`, { required: [`ci/woodpecker/pr/ci`], withoutCi: false }],
    ])
    expect(Object.keys(checkSets[0][1])).not.toContain(`merging`)
    expect(checkSets[0][2].userId).toBe(USER)
    expect(checkSets[0][2].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`switches a project's merge on green when the payload names it`, async () => {
    const { call, checkSets } = harness()
    const body = json({ name: `seed`, required: [], withoutCi: false, merging: true })
    expect((await call(`engine.project.checks`, body)).status).toBe(200)
    expect(checkSets.map(([name, rule]) => [name, rule])).toEqual([
      [`seed`, { required: [], withoutCi: false, merging: true }],
    ])
  })

  it(`answers 404 to a project without a page, and to a name no project may have, asking the store only for a valid name`, async () => {
    const { call, checkSets } = harness()
    for (const name of [`ghost`, `a/b`, 5]) {
      const response = await call(
        `engine.project.checks`,
        json({ name, required: [], withoutCi: true }),
      )
      expect(response.status, String(name)).toBe(404)
    }
    expect(checkSets.map(([name]) => name)).toEqual([`ghost`])
  })

  it(`answers 400 PROJECT_CHECKS_INVALID for a payload that is no { name, required, withoutCi }, setting nothing`, async () => {
    const { call, checkSets } = harness()
    const bodies = [
      json({ name: `seed`, required: `ci`, withoutCi: false }),
      json({ name: `seed`, required: [``], withoutCi: false }),
      json({ name: `seed`, required: [` ci`], withoutCi: false }),
      json({ name: `seed`, required: [`a\nb`], withoutCi: false }),
      json({ name: `seed`, required: [`x`.repeat(201)], withoutCi: false }),
      json({
        name: `seed`,
        required: Array.from({ length: 21 }, (_, i) => `c${i}`),
        withoutCi: false,
      }),
      json({ name: `seed`, required: [], withoutCi: `yes` }),
      json({ name: `seed`, required: [], withoutCi: false, merging: `on` }),
      json({ name: `seed`, required: [] }),
      json({ name: `seed`, required: [], withoutCi: true, live: true }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.checks`, body)), body)
        .toMatchObject(refused(400, `PROJECT_CHECKS_INVALID`))
    }
    expect(checkSets).toEqual([])
  })
})

describe(`engine.project.review over POST /api/call`, () => {
  it(`turns a project's daily review on and off, with the call's id on the audit row`, async () => {
    const { call, reviewSets } = harness()

    const on = await call(`engine.project.review`, json({ name: `seed`, on: true }))
    expect(await on.json()).toEqual({ result: { name: `seed`, on: true, previous: false } })
    const off = await call(`engine.project.review`, json({ name: `seed`, on: false }))
    expect(await off.json()).toEqual({ result: { name: `seed`, on: false, previous: true } })

    expect(reviewSets.map(([name, on]) => [name, on])).toEqual([[`seed`, true], [`seed`, false]])
    expect(reviewSets[0][2].userId).toBe(USER)
    expect(reviewSets[0][2].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`answers 200 when the review is in that state already`, async () => {
    const { call } = harness()
    const body = json({ name: `seed`, on: false })
    expect(await (await call(`engine.project.review`, body)).json()).toEqual({
      result: { name: `seed`, on: false, previous: false },
    })
  })

  it(`answers 404 to a project without a page, and to a name no project may have, asking the store only for a valid name`, async () => {
    const { call, reviewSets } = harness()
    for (const name of [`ghost`, `a/b`, 5, undefined]) {
      const response = await call(`engine.project.review`, json({ name, on: true }))
      expect(response.status, String(name)).toBe(404)
      expect(await apiError(response), String(name)).toMatchObject({
        code: `not_found`,
        message: ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      })
    }
    expect(reviewSets.map(([name]) => name)).toEqual([`ghost`])
  })

  it(`answers 400 PROJECT_REVIEW_INVALID for a payload that is no { name, on }, setting nothing`, async () => {
    const { call, reviewSets } = harness()
    const bodies = [
      json({ name: `seed`, on: `yes` }),
      json({ name: `seed`, on: 1 }),
      json({ name: `seed` }),
      json({ name: `seed`, on: true, live: false }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.review`, body)), body)
        .toMatchObject(refused(400, `PROJECT_REVIEW_INVALID`))
    }
    expect(reviewSets).toEqual([])
    expect(ENGINE_ERROR_MESSAGES.PROJECT_REVIEW_INVALID).toBe(
      `Turn the daily review on or off. Nothing was saved.`,
    )
  })
})

const stopBody = (value: unknown, expected: unknown) => json({ name: `seed`, value, expected })

describe(`engine.project.stop over POST /api/call`, () => {
  it(`stops a project with the reason trimmed and clears it on null, with the call's id on the audit row`, async () => {
    const { call, stopSets } = harness()

    const on = await call(`engine.project.stop`, stopBody(`  broken CI  `, null))
    expect(on.status).toBe(200)
    expect(await on.json()).toEqual({
      result: { name: `seed`, reason: `broken CI`, previous: null },
    })
    const off = await call(`engine.project.stop`, stopBody(null, `broken CI`))
    expect(await off.json()).toEqual({
      result: { name: `seed`, reason: null, previous: `broken CI` },
    })

    expect(stopSets.map(([name, value, expected]) => [name, value, expected])).toEqual([
      [`seed`, `broken CI`, null],
      [`seed`, null, `broken CI`],
    ])
    expect(stopSets[0][3].userId).toBe(USER)
    expect(stopSets[0][3].requestId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it(`stops a project once: the same key replays the first change`, async () => {
    const { call, stopSets } = harness()
    const body = stopBody(`broken CI`, null)
    const first = await (await call(`engine.project.stop`, body, `retry-9`)).json()
    const again = await (await call(`engine.project.stop`, body, `retry-9`)).json()

    expect(again).toEqual(first)
    expect(stopSets).toHaveLength(1)
  })

  it(`answers 409 PROJECT_STOP_CHANGED with the reason now in its words and details`, async () => {
    const { call } = harness()
    await call(`engine.project.stop`, stopBody(`broken CI`, null))

    const stale = await call(`engine.project.stop`, stopBody(`other`, null))
    expect(await refusal(stale)).toMatchObject({
      status: 409,
      reason: `PROJECT_STOP_CHANGED`,
      message:
        `The stop changed since you opened this page. It's now stopped for "broken CI". Nothing was saved.`,
      details: { code: `PROJECT_STOP_CHANGED`, current: `broken CI` },
    })
  })

  it(`answers 409 PROJECT_STOP_CHANGED with null when the project is not stopped, and says so`, async () => {
    const { call } = harness()

    const stale = await call(`engine.project.stop`, stopBody(`broken CI`, `x`))
    expect(await refusal(stale)).toMatchObject({
      status: 409,
      reason: `PROJECT_STOP_CHANGED`,
      message:
        `The stop changed since you opened this page. The project is not stopped now. Nothing was saved.`,
      details: { code: `PROJECT_STOP_CHANGED`, current: null },
    })
  })

  it(`answers 404 to a project without a page, and to a name no project may have, asking the store only for a valid name`, async () => {
    const { call, stopSets } = harness()
    for (const name of [`ghost`, `a/b`, 5, undefined]) {
      const body = json({ name, value: `broken CI`, expected: null })
      const response = await call(`engine.project.stop`, body)
      expect(response.status, String(name)).toBe(404)
      expect(await apiError(response), String(name)).toMatchObject({
        code: `not_found`,
        message: ENGINE_ERROR_MESSAGES.PROJECT_NOT_FOUND,
      })
    }
    expect(stopSets.map(([name]) => name)).toEqual([`ghost`])
  })

  it(`answers 400 PROJECT_STOP_INVALID for any payload that is no { name, value, expected }, setting nothing`, async () => {
    const { call, stopSets } = harness()
    const bodies = [
      stopBody(``, null),
      stopBody(`   `, null),
      stopBody(`x`.repeat(301), null),
      stopBody(5, null),
      stopBody(`a\0b`, null),
      stopBody(`a\ud800b`, null),
      stopBody(`broken CI`, 5),
      json({ name: `seed`, expected: null }),
      json({ name: `seed`, value: `broken CI` }),
      json({ name: `seed`, value: `broken CI`, expected: null, until: null }),
      `null`,
      `"seed"`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.project.stop`, body)), body.slice(0, 40))
        .toMatchObject(refused(400, `PROJECT_STOP_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.PROJECT_STOP_INVALID).toBe(
      `Write a reason of 1 to 300 characters, or clear the stop. Nothing was saved.`,
    )
    expect(stopSets).toEqual([])
  })

  it(`accepts a reason of 300 characters after the trim`, async () => {
    const { call, stopSets } = harness()
    const reason = `x`.repeat(300)

    expect((await call(`engine.project.stop`, stopBody(`  ${reason}  `, null))).status).toBe(200)
    expect(stopSets.map(([, value]) => value)).toEqual([reason])
  })
})

const ceilingBody = (value: unknown, expected: unknown) => json({ value, expected })

describe(`engine.ceiling.set over POST /api/call`, () => {
  it(`sets the ceiling and answers it with the one before`, async () => {
    const { call, ceilingSets } = harness()
    const response = await call(`engine.ceiling.set`, ceilingBody(3, 0))
    expect(await response.json()).toEqual({ result: { ceiling: 3, previous: 0 } })
    expect(ceilingSets.map(([value, expected]) => [value, expected])).toEqual([[3, 0]])
    expect(ceilingSets[0][2].userId).toBe(USER)
  })

  it(`answers 409 CEILING_CHANGED with the ceiling now in its words and details`, async () => {
    const { call } = harness()
    await call(`engine.ceiling.set`, ceilingBody(3, 0))

    expect(await refusal(await call(`engine.ceiling.set`, ceilingBody(5, 0)))).toMatchObject({
      status: 409,
      reason: `CEILING_CHANGED`,
      message:
        `The lead ceiling changed since you opened this page. It's now 3. Nothing was saved.`,
      details: { code: `CEILING_CHANGED`, current: 3 },
    })
  })

  it(`answers 400 CEILING_INVALID for any payload that is no CeilingBody, setting nothing`, async () => {
    const { call, ceilingSets } = harness()
    const bodies = [
      ceilingBody(-1, 0),
      ceilingBody(100, 0),
      ceilingBody(1.5, 0),
      ceilingBody(`2`, 0),
      ceilingBody(2, null),
      ceilingBody(2, -1),
      json({ value: 2 }),
      json({ value: 2, expected: 0, project: `seed` }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.ceiling.set`, body)), body)
        .toMatchObject(refused(400, `CEILING_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.CEILING_INVALID).toBe(
      `Choose a whole number from 0 to 99, where 0 is no ceiling. Nothing was saved.`,
    )
    expect(ceilingSets).toEqual([])
  })

  it(`accepts the bounds 0 and 99`, async () => {
    const { call } = harness()
    expect((await call(`engine.ceiling.set`, ceilingBody(99, 0))).status).toBe(200)
    expect((await call(`engine.ceiling.set`, ceilingBody(0, 99))).status).toBe(200)
  })
})

const limitsBody = (value: unknown, expected: unknown = LIMITS) => json({ value, expected })
const BUSIER: LoadLimits = { pressure: 60 }

describe(`engine.workstation_cpu.set over POST /api/call`, () => {
  it(`rejects missing, invalid and extra settings before writing`, async () => {
    const { call, writes } = harness()
    const valid = { value: FOCUS, expected: CPU }
    for (
      const body of [
        { value: FOCUS },
        { expected: CPU },
        { ...valid, groupId: 1 },
        { ...valid, command: `stop` },
        { ...valid, value: { ...FOCUS, unit: `host` } },
        { ...valid, expected: { ...CPU, groupId: 1 } },
        { ...valid, value: { ...FOCUS, focus: 0 } },
        { ...valid, expected: { ...CPU, normal: 101 } },
        { ...valid, value: { ...FOCUS, selection: `pause` } },
        { ...valid, expected: { ...CPU, pressure: 40 } },
      ]
    ) {
      expect(await refusal(await call(`engine.workstation_cpu.set`, json(body))), json(body))
        .toMatchObject(refused(400, `WORKSTATION_CPU_INVALID`))
    }
    expect(writes().flat()).toEqual([])
  })
})

describe(`engine.workstation_cpu.retry over POST /api/call`, () => {
  it(`rejects missing, invalid and extra keys before writing`, async () => {
    const { call, writes } = harness()
    for (
      const body of [
        {},
        { expected: { ...CPU, focus: 0 } },
        { expected: CPU, command: `systemctl` },
        { expected: CPU, unit: `app-issuemill.slice` },
        { expected: CPU, slice: `other.slice` },
        { expected: CPU, value: FOCUS },
        { expected: { ...CPU, extra: true } },
      ]
    ) {
      expect(await refusal(await call(`engine.workstation_cpu.retry`, json(body))), json(body))
        .toMatchObject(refused(400, `WORKSTATION_CPU_INVALID`))
    }
    expect(writes().flat()).toEqual([])
  })
})

describe(`engine.load_limits.set over POST /api/call`, () => {
  it(`sets the CPU limit and answers it with the one before`, async () => {
    const { call, loadLimitSets } = harness()
    const response = await call(`engine.load_limits.set`, limitsBody(BUSIER))
    expect(await response.json()).toEqual({ result: { limits: BUSIER, previous: LIMITS } })
    expect(loadLimitSets.map(([value, expected]) => [value, expected])).toEqual([[BUSIER, LIMITS]])
    expect(loadLimitSets[0][2].userId).toBe(USER)
  })

  it(`answers 409 LOAD_LIMITS_CHANGED with the limit now in its details`, async () => {
    const { call } = harness()
    await call(`engine.load_limits.set`, limitsBody(BUSIER))

    const stale = limitsBody({ pressure: 5 })
    expect(await refusal(await call(`engine.load_limits.set`, stale))).toMatchObject({
      status: 409,
      reason: `LOAD_LIMITS_CHANGED`,
      message: `The CPU limit changed since you opened this page. It's now 60. Nothing was saved.`,
      details: { code: `LOAD_LIMITS_CHANGED`, current: BUSIER },
    })
  })

  it(`answers 400 LOAD_LIMITS_INVALID for any payload that is no LoadLimitsBody, setting nothing`, async () => {
    const { call, loadLimitSets } = harness()
    const bodies = [
      limitsBody({ pressure: 101 }),
      limitsBody({ pressure: -1 }),
      limitsBody({ pressure: 1.5 }),
      limitsBody({ pressure: `40` }),
      limitsBody({}),
      limitsBody({ ...LIMITS, project: `seed` }),
      limitsBody({ ...LIMITS, ci: 4 }),
      limitsBody(BUSIER, { pressure: -1 }),
      limitsBody(BUSIER, { pressure: 0.5 }),
      limitsBody(BUSIER, {}),
      limitsBody(BUSIER, { ...LIMITS, extra: 1 }),
      limitsBody(BUSIER, null),
      json({ value: BUSIER }),
      json({ value: BUSIER, expected: LIMITS, project: `seed` }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.load_limits.set`, body)), body)
        .toMatchObject(refused(400, `LOAD_LIMITS_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.LOAD_LIMITS_INVALID).toBe(
      `Choose a whole CPU pressure from 0 to 100, where 0 is off. Nothing was saved.`,
    )
    expect(loadLimitSets).toEqual([])
  })

  it(`accepts the bounds 0 and 100`, async () => {
    const { call } = harness()
    const top = { pressure: 100 }
    const off = { pressure: 0 }
    expect((await call(`engine.load_limits.set`, limitsBody(top))).status).toBe(200)
    expect((await call(`engine.load_limits.set`, limitsBody(off, top))).status).toBe(200)
  })
})

const prioritiesBody = (value: unknown, expected: unknown = PRIORITIES) => json({ value, expected })
const REORDERED: Priorities = {
  order: [`shop`, `seed`],
  weights: { seed: 0, shop: 10 },
  waitHours: 48,
}

describe(`engine.priorities.set over POST /api/call`, () => {
  it(`sets the priorities at the clock's time and answers them with the ones before`, async () => {
    const { call, prioritySets } = harness()
    const response = await call(`engine.priorities.set`, prioritiesBody(REORDERED))
    expect(await response.json()).toEqual({
      result: { priorities: REORDERED, previous: PRIORITIES },
    })
    expect(
      prioritySets.map((
        [value, expected, actor, _scope, at],
      ) => [value, expected, actor.userId, at]),
    ).toEqual([[REORDERED, PRIORITIES, USER, NOW]])
  })

  it(`sets the priorities within the writer's group scope`, async () => {
    const { call, prioritySets } = harness()
    expect((await call(`engine.priorities.set`, prioritiesBody(REORDERED))).status).toBe(200)
    expect(prioritySets.map(([, , , scope]) => scope)).toEqual([
      { groups: new Set([OWN_GROUP, SPARE_GROUP]), unassigned: true },
    ])
  })

  it(`answers 409 PRIORITIES_CHANGED with the priorities now in its details`, async () => {
    const { call } = harness()
    await call(`engine.priorities.set`, prioritiesBody(REORDERED))

    const stale = prioritiesBody({ ...PRIORITIES, waitHours: 0 })
    expect(await refusal(await call(`engine.priorities.set`, stale))).toMatchObject({
      status: 409,
      reason: `PRIORITIES_CHANGED`,
      message: `The priorities changed since you opened this page. Nothing was saved.`,
      details: { code: `PRIORITIES_CHANGED`, current: REORDERED },
    })
  })

  it(`answers 400 PRIORITIES_INVALID for any payload that is no PrioritiesBody, setting nothing`, async () => {
    const { call, prioritySets } = harness()
    const { waitHours: _, ...missing } = PRIORITIES
    const weights = (seed: unknown) => ({ ...PRIORITIES, weights: { seed, shop: 1 } })
    const bodies = [
      prioritiesBody(weights(11)),
      prioritiesBody(weights(-1)),
      prioritiesBody(weights(1.5)),
      prioritiesBody(weights(`1`)),
      prioritiesBody({ ...PRIORITIES, waitHours: 49 }),
      prioritiesBody({ ...PRIORITIES, waitHours: -1 }),
      prioritiesBody({ ...PRIORITIES, mode: `share` }),
      prioritiesBody({ ...PRIORITIES, order: [`seed`, `../etc`] }),
      prioritiesBody({ ...PRIORITIES, focus: [`seed`] }),
      prioritiesBody(missing),
      prioritiesBody({ ...PRIORITIES, extra: 1 }),
      prioritiesBody(REORDERED, { ...PRIORITIES, waitHours: -1 }),
      prioritiesBody(REORDERED, missing),
      prioritiesBody(REORDERED, null),
      json({ value: REORDERED }),
      json({ value: REORDERED, expected: PRIORITIES, project: `seed` }),
      `null`,
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.priorities.set`, body)), body)
        .toMatchObject(refused(400, `PRIORITIES_INVALID`))
    }
    expect(ENGINE_ERROR_MESSAGES.PRIORITIES_INVALID).toBe(
      `List every project once, each with a whole weight from 0 to 10, and choose a longest wait from 0 to 48 hours. Nothing was saved.`,
    )
    expect(prioritySets).toEqual([])
  })

  it(`answers 400 PRIORITIES_INVALID when the store finds the order does not fit the projects`, async () => {
    const { call } = harness()
    const short = prioritiesBody({ ...PRIORITIES, order: [`seed`] })
    expect(await refusal(await call(`engine.priorities.set`, short)))
      .toMatchObject(refused(400, `PRIORITIES_INVALID`))
  })
})

describe(`engine.weekly_idea over POST /api/call`, () => {
  it(`hands the decision, the caller and their scope to the store, and answers the idea`, async () => {
    const { call, weeklyAnswers } = harness()
    const body = json({ id: IDEA_ID, decision: `approve` })
    const response = await call(`engine.weekly_idea.answer`, body)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      result: { ...IDEA, decision: `approve`, decidedAt: NOW.toISOString() },
    })
    expect(weeklyAnswers).toEqual([[
      IDEA_ID,
      `approve`,
      { userId: USER, requestId: expect.any(String) },
      expect.anything(),
      NOW,
    ]])
  })

  it(`takes an answer back and answers the idea unanswered`, async () => {
    const { call, weeklyAnswers } = harness()
    const response = await call(`engine.weekly_idea.undo`, json({ id: IDEA_ID }))

    expect(await response.json()).toEqual({ result: IDEA })
    expect(weeklyAnswers.map(([id, action]) => [id, action])).toEqual([[IDEA_ID, `undo`]])
  })

  it(`answers 400 WEEKLY_IDEA_INVALID for a payload that is no answer, and writes nothing`, async () => {
    const { call, weeklyAnswers } = harness()
    const bodies = [
      `null`,
      json({ id: IDEA_ID }),
      json({ id: `1`, decision: `approve` }),
      json({ id: IDEA_ID, decision: `undo` }),
      json({ id: IDEA_ID, decision: `skip`, until: `2099-01-01` }),
    ]
    for (const body of bodies) {
      expect(await refusal(await call(`engine.weekly_idea.answer`, body)), body)
        .toMatchObject(refused(400, `WEEKLY_IDEA_INVALID`))
    }
    expect(weeklyAnswers).toEqual([])
  })

  it(`answers 404 for an idea that is not there, or an Undo of no UUID`, async () => {
    const { call } = harness()
    const answer = json({ id: GONE, decision: `skip` })
    expect(await refusal(await call(`engine.weekly_idea.answer`, answer)))
      .toMatchObject(refused(404, `WEEKLY_IDEA_NOT_FOUND`))
    for (const body of [json({ id: GONE }), json({ id: `1` }), `null`]) {
      expect(await refusal(await call(`engine.weekly_idea.undo`, body)), body)
        .toMatchObject(refused(404, `WEEKLY_IDEA_NOT_FOUND`))
    }
  })

  it(`answers 409 WEEKLY_IDEA_ANSWERED when the idea has the other answer`, async () => {
    const { call } = harness()
    const body = json({ id: ANSWERED_IDEA, decision: `skip` })
    expect(await refusal(await call(`engine.weekly_idea.answer`, body)))
      .toMatchObject(refused(409, `WEEKLY_IDEA_ANSWERED`))
  })
})

describe(`engine.push.test over POST /api/call`, () => {
  it(`records a test push request by the caller at the clock's time and answers it`, async () => {
    const { call, testPushes } = harness()
    const response = await call(`engine.push.test`, json({}))
    expect(await response.json()).toEqual({
      result: {
        id: TEST_PUSH_ID,
        requestedAt: NOW.toISOString(),
        doneAt: null,
        sent: null,
        detail: null,
      },
    })
    expect(testPushes.map(([actor, at]) => [actor.userId, at])).toEqual([[USER, NOW]])
  })

  it(`records once per idempotency key: the same key replays the first answer`, async () => {
    const { call, testPushes } = harness()
    const first = await (await call(`engine.push.test`, json({}), `push-1`)).json()
    const again = await (await call(`engine.push.test`, json({}), `push-1`)).json()
    expect(again).toEqual(first)
    expect(testPushes).toHaveLength(1)
  })

  it(`answers 400 PUSH_TEST_INVALID for any payload but an empty object, asking nothing`, async () => {
    const { call, testPushes } = harness()
    for (const body of [json({ topic: `other` }), `null`, `[]`, `"go"`]) {
      expect(await refusal(await call(`engine.push.test`, body)), body)
        .toMatchObject(refused(400, `PUSH_TEST_INVALID`))
    }
    expect(testPushes).toEqual([])
  })
})

describe(`engine.account_pause.set over POST /api/call`, () => {
  // spy4x/issuemill#2222
  it(`resumes a timed pause only for the caller that saw its end`, async () => {
    const { call } = harness()
    const until = `2026-11-12T12:00:00.000Z`
    const account = `personal`
    await call(`engine.account_pause.set`, json({ account, value: `a`, expected: null, until }))
    const resume = { account, value: null, expected: `a` }

    expect(await refusal(await call(`engine.account_pause.set`, json(resume))))
      .toMatchObject({ status: 409, reason: `PAUSE_CHANGED` })
    const seen = json({ ...resume, expectedUntil: until })
    expect((await call(`engine.account_pause.set`, seen)).status).toBe(200)
  })

  it(`pauses and resumes an in-scope account, trims the reason, and replays idempotent retries`, async () => {
    const { call } = harness()
    const until = `2026-11-12T12:00:00.000Z`
    const body = json({ account: `personal`, value: `  Manual work  `, expected: null, until })
    const first = await call(`engine.account_pause.set`, body, `acct-pause-1`)
    expect(first.status).toBe(200)
    const firstJson = await first.json()
    expect(firstJson).toEqual({
      result: { reason: `Manual work`, previous: null, until },
    })
    const replay = await (await call(`engine.account_pause.set`, body, `acct-pause-1`)).json()
    expect(replay).toEqual(firstJson)

    const resumed = await call(
      `engine.account_pause.set`,
      json({ account: `personal`, value: null, expected: `Manual work`, expectedUntil: until }),
    )
    expect(await resumed.json()).toEqual({
      result: { reason: null, previous: `Manual work`, until: null },
    })
  })

  it(`answers 409 PAUSE_CHANGED on mismatch, 404 GROUP_NOT_FOUND out of scope, 400 PAUSE_INVALID on bad input, and 403 ENGINE_ADMIN_ONLY for non-admins`, async () => {
    const { call } = harness()
    await call(
      `engine.account_pause.set`,
      json({ account: `personal`, value: `away`, expected: null }),
    )
    expect(
      await refusal(
        await call(
          `engine.account_pause.set`,
          json({ account: `personal`, value: `other`, expected: null }),
        ),
      ),
    ).toMatchObject({ status: 409, code: `conflict`, reason: `PAUSE_CHANGED` })

    expect(
      await refusal(
        await call(
          `engine.account_pause.set`,
          json({ account: `outsider`, value: `x`, expected: null }),
        ),
      ),
    ).toMatchObject(refused(404, `GROUP_NOT_FOUND`))

    for (
      const bad of [
        json({ account: `BAD!`, value: `x`, expected: null }),
        json({ account: `personal`, value: `   `, expected: null }),
        json({ account: `personal`, value: null, expected: null, until: NOW.toISOString() }),
        json({ account: `personal`, value: `x`, expected: null, until: NOW.toISOString() }),
      ]
    ) {
      expect(await refusal(await call(`engine.account_pause.set`, bad)), bad)
        .toMatchObject(refused(400, `PAUSE_INVALID`))
    }

    const op = harness(UserRole.OPERATOR)
    expect(
      await refusal(
        await op.call(
          `engine.account_pause.set`,
          json({ account: `personal`, value: `x`, expected: null }),
        ),
      ),
    ).toMatchObject(refused(403, `ENGINE_ADMIN_ONLY`))
  })
})

describe(`engine.group_pause.set over POST /api/call`, () => {
  it(`pauses, replays idempotent retries, rejects stale changes, and resumes an in-scope group`, async () => {
    const { call } = harness()
    const until = `2026-11-12T12:00:00.000Z`
    const body = json({ group: OWN_GROUP, value: `  Evening break  `, expected: null, until })
    const first = await call(`engine.group_pause.set`, body, `grp-pause-1`)
    expect(first.status).toBe(200)
    const firstJson = await first.json()
    expect(firstJson).toEqual({
      result: { reason: `Evening break`, previous: null, until },
    })
    const replay = await (await call(`engine.group_pause.set`, body, `grp-pause-1`)).json()
    expect(replay).toEqual(firstJson)

    expect(
      await refusal(
        await call(
          `engine.group_pause.set`,
          json({ group: OWN_GROUP, value: null, expected: `Evening break` }),
        ),
      ),
    ).toMatchObject({ status: 409, code: `conflict`, reason: `PAUSE_CHANGED` })

    const resumed = await call(
      `engine.group_pause.set`,
      json({ group: OWN_GROUP, value: null, expected: `Evening break`, expectedUntil: until }),
    )
    expect(await resumed.json()).toEqual({
      result: { reason: null, previous: `Evening break`, until: null },
    })
  })

  it(`answers 404 out of scope, 400 PAUSE_INVALID on bad input, and 403 ENGINE_ADMIN_ONLY for non-admins`, async () => {
    const { call } = harness()
    expect(
      await refusal(
        await call(
          `engine.group_pause.set`,
          json({ group: OTHER_GROUP, value: `x`, expected: null }),
        ),
      ),
    ).toMatchObject(refused(404, `GROUP_NOT_FOUND`))

    for (
      const bad of [
        json({ group: `not-a-uuid`, value: `x`, expected: null }),
        json({ group: OWN_GROUP, value: `   `, expected: null }),
        json({ group: OWN_GROUP, value: null, expected: null, until: NOW.toISOString() }),
        json({ group: OWN_GROUP, value: `x`, expected: null, until: NOW.toISOString() }),
        json({ group: OWN_GROUP, value: `x`, expected: null, expectedUntil: NOW.toISOString() }),
        json({ group: OWN_GROUP, value: `x`, expected: null, extra: true }),
      ]
    ) {
      expect(await refusal(await call(`engine.group_pause.set`, bad)), bad)
        .toMatchObject(refused(400, `PAUSE_INVALID`))
    }

    const op = harness(UserRole.OPERATOR)
    expect(
      await refusal(
        await op.call(
          `engine.group_pause.set`,
          json({ group: OWN_GROUP, value: `x`, expected: null }),
        ),
      ),
    ).toMatchObject(refused(403, `ENGINE_ADMIN_ONLY`))
  })
})
