import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/+lib.ts"
import { requestTestPush } from "@server/engine-pushes/+lib.ts"
import { askStop, retryChat, sendChat, sendMessage } from "@server/engine-runs/+lib.ts"
import {
  addProject,
  readGroupScope,
  readProjectGroups,
  retryWorkstationCpu,
  setAccountGroup,
  setAccountPause,
  setCeiling,
  setGroupLimit,
  setGroupPause,
  setLeadLimit,
  setLoadLimits,
  setPause,
  setPriorities,
  setProjectAccount,
  setProjectChecks,
  setProjectGroup,
  setProjectLive,
  setProjectReview,
  setProjectStop,
  setWorkstationCpu,
} from "@server/engine-settings/+lib.ts"
import { answerWeeklyIdea, undoWeeklyIdea } from "@server/engine-weekly/answers.ts"
import type { EngineHandlerDependencies } from "../features/engine/handlers.ts"
import { sql } from "../services/db.ts"

/**
 * What the engine's write handlers run on: the person's role read live from `users` (never from a
 * cache, since it decides who may steer the engine), the person's groups read live the same way,
 * and the answers, stop, message, chat and settings stores.
 */
export const engineDependencies: EngineHandlerDependencies = {
  addProject: (name, account, actor, scope) => addProject(sql, name, account, actor, scope),
  answer: (input, actor, scope) => answerRow(sql, input, actor, scope),
  answerWeeklyIdea: (id, decision, actor, scope, at) =>
    answerWeeklyIdea(sql, id, decision, actor, scope, at),
  messageRun: (id, text, actor, scope, at) => sendMessage(sql, id, text, actor, scope, at),
  projectGroupOf: async (name) => (await readProjectGroups(sql)).get(name)?.group.id ?? null,
  requestTestPush: (actor, at) => requestTestPush(sql, actor, at),
  retryChat: (turnId, actor, scope) => retryChat(sql, turnId, actor, scope),
  retryWorkstationCpu: (expected, actor) => retryWorkstationCpu(sql, expected, actor),
  roleOf: (userId) => liveUserRole(sql, userId),
  scopeOf: async (userId) => readGroupScope(sql, userId, await liveUserRole(sql, userId)),
  sendChat: (question, actor, scope, at) => sendChat(sql, question, actor, scope, at),
  setAccountGroup: (account, group, expected, actor, scope) =>
    setAccountGroup(sql, account, group, expected, actor, scope),
  setAccountPause: (account, value, expected, actor, until, at, scope) =>
    setAccountPause(sql, account, value, expected, actor, until, at, scope),
  setCeiling: (value, expected, actor) => setCeiling(sql, value, expected, actor),
  setGroupLimit: (group, value, expected, actor, scope, at) =>
    setGroupLimit(sql, group, value, expected, actor, scope, at),
  setGroupPause: (group, value, expected, actor, until, at, scope) =>
    setGroupPause(sql, group, value, expected, actor, until, at, scope),
  setLeadLimit: (name, value, expected, actor) => setLeadLimit(sql, name, value, expected, actor),
  setLoadLimits: (value, expected, actor) => setLoadLimits(sql, value, expected, actor),
  setPause: (value, expected, actor, until, at) => setPause(sql, value, expected, actor, until, at),
  setPriorities: (value, expected, actor, scope) =>
    setPriorities(sql, value, expected, actor, scope),
  setProjectAccount: (name, value, expected, actor, scope) =>
    setProjectAccount(sql, name, value, expected, actor, scope),
  setProjectChecks: (name, rule, actor) => setProjectChecks(sql, name, rule, actor),
  setProjectGroup: (name, group, account, expected, actor, scope) =>
    setProjectGroup(sql, name, group, account, expected, actor, scope),
  setProjectLive: (name, live, actor) => setProjectLive(sql, name, live, actor),
  setProjectReview: (name, on, actor) => setProjectReview(sql, { name, on }, actor),
  setProjectStop: (name, value, expected, actor) =>
    setProjectStop(sql, name, value, expected, actor),
  setWorkstationCpu: (value, expected, actor) => setWorkstationCpu(sql, value, expected, actor),
  stopRun: (id, now, actor, scope, at) => askStop(sql, id, now, actor, scope, at),
  undoAnswer: (id, actor, scope) => undoAnswer(sql, id, actor, scope),
  undoWeeklyIdea: (id, actor, scope) => undoWeeklyIdea(sql, id, actor, scope),
}
