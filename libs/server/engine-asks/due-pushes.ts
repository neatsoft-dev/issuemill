/**
 * The decision pushes that are still owed (docs/engine-asks.md, "The push").
 *
 * @module
 */
import type postgres from "postgres"
import type { EnvReader } from "@spy4x/platform/server/process"
import { type Pusher, pushTarget, safeDetail } from "@server/engine-pushes/+lib.ts"
import { answerLink, PUSH_RETRY_MS, pushAsk } from "./ask.ts"

/** What sending the owed pushes needs. */
export interface DuePushDeps {
  sql: postgres.Sql
  push: Pusher
  env: EnvReader
  /** The account tokens file's text; throws when it cannot be read. */
  readAccounts(): Promise<string>
  now(): Date
  log(line: string): void
}

/**
 * Pushes every open, unanswered decision whose push is due, oldest first, on a dispatcher poll.
 * Without a safe push target it does nothing and the asks stay owed. The first push that does not
 * go out ends the poll, so an ntfy outage costs one send budget a poll, not one an ask. Fails
 * open: it never throws.
 */
export async function pushDueAsks(deps: DuePushDeps): Promise<void> {
  try {
    const accounts = await deps.readAccounts().catch(() => null)
    const target = pushTarget(deps.env, accounts)
    if (!target.ok) return
    const secrets = target.target.token ? [target.target.token] : []
    const link = answerLink(deps.env)
    for (;;) {
      const ask = await claimDue(deps.sql, deps.now())
      if (!ask) return
      const outcome = await pushAsk(deps.sql, deps.push, ask, link, ask.run_id)
      if (outcome.sent) continue
      deps.log(
        `dispatcher: decision push not sent, tried again in ${PUSH_RETRY_MS / 60_000} minutes: ${
          safeDetail(outcome.detail, secrets)
        }`,
      )
      return
    }
  } catch (error) {
    deps.log(`dispatcher: due decision pushes not read: ${(error as Error).message}`)
  }
}

/**
 * Takes the oldest ask due at `at` and puts its due time {@link PUSH_RETRY_MS} later, in one
 * statement, so of two dispatchers only one gets it. An answer counts from the moment it is in
 * `ask_answers`, before a tick copies it to `asks`.
 */
async function claimDue(sql: postgres.Sql, at: Date) {
  const due = sql`push_due_at <= ${at} AND closed_at IS NULL AND answered_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM ask_answers ans
      WHERE ans.ask_id = asks.id AND ans.undone_at IS NULL)`
  const [ask] = await sql<
    { id: string; project: string; question: string; run_id: string | null }[]
  >`
    UPDATE asks SET push_due_at = ${new Date(at.getTime() + PUSH_RETRY_MS)}
    WHERE id = (
        SELECT id FROM asks WHERE ${due} ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) AND ${due}
    RETURNING id, project, question, run_id`
  return ask
}
