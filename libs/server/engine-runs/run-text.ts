/**
 * Who may read a run's text (docs/engine-run-page.md): its result, its timeline and its page. The
 * run of a chat holds the chat's answer and the digest's summary run holds every group's work, so
 * their text is narrower than the run's group, which decides the rest: the Runs list, the counts
 * and Spend keep such a run.
 *
 * @module
 */
import type postgres from "postgres"
import { SUMMARY_NAME } from "@server/engine-report/+lib.ts"
import {
  type GroupScope,
  readRunScope,
  type RunOwner,
  seesEveryGroup,
} from "@server/engine-settings/groups.ts"

/** Every chat run's name. */
export const CHAT_NAME = `chat`

/** What decides who may read a run's text, beside the chat it answers. */
export interface RunTextOwner extends RunOwner {
  id: string
  name: string
}

/**
 * Whether person `viewerId`, who sees `scope`, may read a run's text; `scope` `null` is the host,
 * who reads every run's. The run's group must be in `scope` (`readRunScope`), and:
 *
 * - the digest's summary run needs every group, as the digest does (`seesEveryGroup`);
 * - the run of a chat about no run opens for the chat's starter only;
 * - the run of a chat about a run opens for those who may read the text of that run.
 *
 * A turn's runs are its first attempt (the turn's own id), the one linked to it and its retry. A
 * chat run no turn names, as the middle attempt of two retries, opens for nobody but the host, as
 * does that of a chat about no run once its starter is deleted, and any chat's run without a
 * `viewerId`.
 */
export async function readRunTextScope(
  sql: postgres.Sql,
  scope: GroupScope | null,
  viewerId?: number,
  ownerOf: (name: string) => string = (name) => name,
): Promise<(run: RunTextOwner) => boolean> {
  if (scope === null) return () => true
  const inGroup = await readRunScope(sql, scope, ownerOf)
  const everyGroup = await seesEveryGroup(sql, scope)
  const turns = await sql<
    ({
      turnId: string
      runId: string | null
      retryId: string | null
      userId: number | null
      /** The run the chat is about; `null` for none. */
      aboutId: string | null
    } & Omit<RunTextOwner, `id`>)[]
  >`
    SELECT t.id AS "turnId", t.run_id AS "runId", t.retry_id AS "retryId", c.user_id AS "userId",
      c.run_id AS "aboutId", r.name, r.issue, r.cwd, r.account
    FROM chat_turns t JOIN chats c ON c.id = t.chat_id LEFT JOIN runs r ON r.id = c.run_id`
  const chats = new Map<string | null, typeof turns[number]>()
  for (const turn of turns) {
    for (const id of [turn.turnId, turn.runId, turn.retryId]) chats.set(id, turn)
  }
  return (run) => {
    // A chat may ask about another chat's run; a loop of them is odd data and opens for nobody.
    const passed = new Set<string>()
    let current = run
    while (!passed.has(current.id)) {
      passed.add(current.id)
      if (!inGroup(current) || (current.name === SUMMARY_NAME && !everyGroup)) return false
      const chat = chats.get(current.id)
      if (!chat) return current.name !== CHAT_NAME
      if (viewerId === undefined) return false
      if (chat.aboutId === null) return chat.userId === viewerId
      current = { ...chat, id: chat.aboutId }
    }
    return false
  }
}
