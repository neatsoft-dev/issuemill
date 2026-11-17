import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerRow, undoAnswer } from "@server/engine-asks/answers.ts"
import { askStop } from "@server/engine-runs/stop-request.ts"
import type { EngineHandlerDependencies } from "../features/engine/handlers.ts"
import { sql } from "../services/db.ts"

/**
 * What the engine's write handlers run on: the person's role read live from `users` (never from a
 * cache, since it decides who may steer the engine), and the answers and stop stores.
 */
export const engineDependencies: EngineHandlerDependencies = {
  roleOf: (userId) => liveUserRole(sql, userId),
  answer: (input, actor) => answerRow(sql, input, actor),
  undoAnswer: (id, actor) => undoAnswer(sql, id, actor),
  stopRun: (id, now, actor, at) => askStop(sql, id, now, actor, at),
}
