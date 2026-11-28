import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/answers.ts"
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
import { setBudget } from "@server/engine-settings/budget.ts"
import { setLeadLimit } from "@server/engine-settings/lead-limit.ts"
import { setPause } from "@server/engine-settings/pause.ts"
import { setProjectLive } from "@server/engine-settings/live.ts"
import { setProjectStop } from "@server/engine-settings/stop.ts"
import { setCeiling } from "@server/engine-settings/ceiling.ts"
import { setLoadLimits } from "@server/engine-settings/load-limits.ts"
import { setPriorities } from "@server/engine-settings/priorities.ts"
import type { EngineHandlerDependencies } from "../features/engine/handlers.ts"
import { sql } from "../services/db.ts"

/**
 * What the engine's write handlers run on: the person's role read live from `users` (never from a
 * cache, since it decides who may steer the engine), the person's groups read live the same way,
 * and the answers, stop, message and settings stores.
 */
export const engineDependencies: EngineHandlerDependencies = {
  roleOf: (userId) => liveUserRole(sql, userId),
  answer: (input, actor) => answerRow(sql, input, actor),
  undoAnswer: (id, actor) => undoAnswer(sql, id, actor),
  stopRun: (id, now, actor, at) => askStop(sql, id, now, actor, at),
  messageRun: (id, text, actor, at) => sendMessage(sql, id, text, actor, at),
  scopeOf: async (userId) => readGroupScope(sql, userId, await liveUserRole(sql, userId)),
  projectGroupOf: async (name) => (await readProjectGroups(sql)).get(name)?.group.id ?? null,
  addProject: (name, account, actor, scope) => addProject(sql, name, account, actor, scope),
  setLeadLimit: (name, value, expected, actor) => setLeadLimit(sql, name, value, expected, actor),
  setBudget: (value, expected, actor, at) => setBudget(sql, value, expected, actor, at),
  setGroupLimit: (group, value, expected, actor, scope, at) =>
    setGroupLimit(sql, group, value, expected, actor, scope, at),
  setPause: (value, expected, actor, until, at) => setPause(sql, value, expected, actor, until, at),
  setProjectLive: (name, live, actor) => setProjectLive(sql, name, live, actor),
  setProjectStop: (name, value, expected, actor) =>
    setProjectStop(sql, name, value, expected, actor),
  setProjectAccount: (name, value, expected, actor, scope) =>
    setProjectAccount(sql, name, value, expected, actor, scope),
  setAccountGroup: (account, group, expected, actor, scope) =>
    setAccountGroup(sql, account, group, expected, actor, scope),
  setProjectGroup: (name, group, account, expected, actor, scope) =>
    setProjectGroup(sql, name, group, account, expected, actor, scope),
  setCeiling: (value, expected, actor) => setCeiling(sql, value, expected, actor),
  setLoadLimits: (value, expected, actor) => setLoadLimits(sql, value, expected, actor),
  setPriorities: (value, expected, actor, now) => setPriorities(sql, value, expected, actor, now),
}
