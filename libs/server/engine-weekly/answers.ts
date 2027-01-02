/**
 * The owner's answers to a weekly message's ideas (docs/weekly-message.md, "The answers"): Approve,
 * Skip and Undo, each stored on the idea's row. GitHub's labels change later, when the dispatcher
 * drains the rows whose `sync_status` is `pending` (`@server/engine-queue/weekly-ideas.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import {
  WEEKLY_IDEA_ANSWERED_EVENT,
  WEEKLY_IDEA_UNDONE_EVENT,
  WEEKLY_SKIP_DAYS,
  type WeeklyDecision,
  type WeeklyIdea,
  type WeeklySyncAction,
} from "@domain/engine"
import type { AnswerActor } from "@server/engine-asks/+lib.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { type GroupScope, seesEveryGroup } from "@server/engine-settings/groups.ts"
import { ideaColumns, weeklyIdea, type WeeklyIdeaRecord } from "./history.ts"

/** What an answer or Undo came to: the idea as stored now, or why nothing changed. */
export type WeeklyAnswerOutcome =
  | { outcome: `saved` | `unchanged`; idea: WeeklyIdea }
  | { outcome: `not_found` | `answered` }

/** The audit rows' `entity_type`; `entity_id` is the idea's id. */
export const WEEKLY_IDEA_ENTITY = `weekly_idea`

const DAY_MS = 24 * 60 * 60 * 1000

/** What a change stores on an idea, and its audit row. */
interface IdeaChange {
  event: string
  /** The decision the audit row names: the new one, or the one taken back. */
  audited: WeeklyDecision | null
  decision: WeeklyDecision | null
  decidedAt: Date | null
  skipUntil: Date | null
  /** The label change GitHub owes from now on; `null` keeps what the row says. */
  sync: WeeklySyncAction | null
}

/**
 * Whether GitHub may hold an Approve's labels, in full or in part, that no longer count: an
 * approval, a change that waits, or one that failed, since a failed one may have added its label.
 */
const owesRestore = (idea: WeeklyIdeaRecord): boolean =>
  idea.decision === `approve` || idea.syncStatus === `pending` || idea.syncStatus === `failed`

/**
 * Runs `decide` on idea `id`, locked, and stores the change it answers in one transaction with the
 * audit row and a change notice that refreshes open pages. An idea is `not_found` to one who does
 * not see every group, as its message is.
 */
async function changeIdea(
  sql: postgres.Sql,
  id: string,
  actor: AnswerActor,
  scope: GroupScope,
  decide: (idea: WeeklyIdeaRecord) => IdeaChange | `unchanged` | `answered`,
): Promise<WeeklyAnswerOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    if (!await seesEveryGroup(db, scope)) return { outcome: `not_found` }
    const [idea] = await db<WeeklyIdeaRecord[]>`
      SELECT ${ideaColumns(db)} FROM weekly_message_ideas WHERE id = ${id} FOR UPDATE`
    if (!idea) return { outcome: `not_found` }
    const change = decide(idea)
    if (change === `answered`) return { outcome: `answered` }
    if (change === `unchanged`) return { outcome: `unchanged`, idea: weeklyIdea(idea) }
    const sync = change.sync === null
      ? db``
      : db`, sync_status = 'pending', sync_action = ${change.sync}, sync_error = NULL,
          synced_at = NULL`
    const [stored] = await db<WeeklyIdeaRecord[]>`
      UPDATE weekly_message_ideas
      SET decision = ${change.decision}, decided_at = ${change.decidedAt},
        decided_by = ${change.decision === null ? null : actor.userId},
        skip_until = ${change.skipUntil}${sync}
      WHERE id = ${id}
      RETURNING ${ideaColumns(db)}`
    await db`
      INSERT INTO audit_events
        (event_kind, actor_user_id, request_id, entity_type, entity_id, details)
      VALUES (${change.event}, ${actor.userId}, ${actor.requestId}, ${WEEKLY_IDEA_ENTITY}, ${id},
        ${db.json({ issue: idea.issue, decision: change.audited })})`
    await announceEngineChange(db, 1)
    return { outcome: `saved`, idea: weeklyIdea(stored) }
  }) as WeeklyAnswerOutcome
}

/**
 * Approves or skips idea `id` at `at`. Approve asks GitHub for the `p3-medium` label; Skip hides
 * the idea for {@link WEEKLY_SKIP_DAYS} days, and takes back any label an earlier Approve may have
 * left. The same answer again is `unchanged` and writes nothing, so a retry is safe; an idea with
 * the other answer is `answered`, and has to be undone first.
 */
export async function answerWeeklyIdea(
  sql: postgres.Sql,
  id: string,
  decision: WeeklyDecision,
  actor: AnswerActor,
  scope: GroupScope,
  at: Date,
): Promise<WeeklyAnswerOutcome> {
  return await changeIdea(sql, id, actor, scope, (idea) => {
    if (idea.decision !== null) return idea.decision === decision ? `unchanged` : `answered`
    const approve = decision === `approve`
    return {
      event: WEEKLY_IDEA_ANSWERED_EVENT,
      audited: decision,
      decision,
      decidedAt: at,
      skipUntil: approve ? null : new Date(at.getTime() + WEEKLY_SKIP_DAYS * DAY_MS),
      sync: approve ? `approve` : owesRestore(idea) ? `undo_approve` : null,
    }
  })
}

/**
 * Takes the answer of idea `id` back, so it is unanswered again; after an Approve, GitHub gets the
 * old priority label back. An Undo whose label change failed may be asked again. An idea with no
 * answer and no failed change is `unchanged`, so a retry is safe.
 */
export async function undoWeeklyIdea(
  sql: postgres.Sql,
  id: string,
  actor: AnswerActor,
  scope: GroupScope,
): Promise<WeeklyAnswerOutcome> {
  return await changeIdea(sql, id, actor, scope, (idea) => {
    if (idea.decision === null && idea.syncStatus !== `failed`) return `unchanged`
    return {
      event: WEEKLY_IDEA_UNDONE_EVENT,
      audited: idea.decision,
      decision: null,
      decidedAt: null,
      skipUntil: null,
      sync: owesRestore(idea) ? `undo_approve` : null,
    }
  })
}
