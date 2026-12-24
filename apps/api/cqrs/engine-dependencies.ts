import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/+lib.ts"
import { requestTestPush } from "@server/engine-pushes/+lib.ts"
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
import { setAccountPause } from "@server/engine-settings/account-pause.ts"
import { setPause } from "@server/engine-settings/pause.ts"
import { setProjectLive } from "@server/engine-settings/live.ts"
import { setProjectChecks } from "@server/engine-settings/checks.ts"
import { setProjectStop } from "@server/engine-settings/stop.ts"
import { setProjectReview } from "@server/engine-settings/review.ts"
import { setCeiling } from "@server/engine-settings/ceiling.ts"
import { setLoadLimits } from "@server/engine-settings/load-limits.ts"
import { setPriorities } from "@server/engine-settings/priorities.ts"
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
  messageRun: (id, text, actor, scope, at) => sendMessage(sql, id, text, actor, scope, at),
  projectGroupOf: async (name) => (await readProjectGroups(sql)).get(name)?.group.id ?? null,
  requestTestPush: (actor, at) => requestTestPush(sql, actor, at),
  retryChat: (turnId, actor, scope) => retryChat(sql, turnId, actor, scope),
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
  setLeadLimit: (name, value, expected, actor) => setLeadLimit(sql, name, value, expected, actor),
  setLoadLimits: (value, expected, actor) => setLoadLimits(sql, value, expected, actor),
  setPause: (value, expected, actor, until, at) => setPause(sql, value, expected, actor, until, at),
  setPriorities: (value, expected, actor, scope, now) =>
    setPriorities(sql, value, expected, actor, scope, now),
  setProjectAccount: (name, value, expected, actor, scope) =>
    setProjectAccount(sql, name, value, expected, actor, scope),
  setProjectChecks: (name, rule, actor) => setProjectChecks(sql, name, rule, actor),
  setProjectGroup: (name, group, account, expected, actor, scope) =>
    setProjectGroup(sql, name, group, account, expected, actor, scope),
  setProjectLive: (name, live, actor) => setProjectLive(sql, name, live, actor),
  setProjectReview: (name, on, actor) => setProjectReview(sql, { name, on }, actor),
  setProjectStop: (name, value, expected, actor) =>
    setProjectStop(sql, name, value, expected, actor),
  stopRun: (id, now, actor, scope, at) => askStop(sql, id, now, actor, scope, at),
  undoAnswer: (id, actor, scope) => undoAnswer(sql, id, actor, scope),
}
