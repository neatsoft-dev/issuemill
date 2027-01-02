/**
 * Answers to Now's "Needs you" rows (docs/engine-asks.md): answers to decisions and questions,
 * Mark done and Undo. They go into this instance's own `ask_answers`, never into the mirrored
 * `engine_asks` or `engine_queue`, and never into the old engine's file, so nothing reaches the
 * old engine before the handover. The tick reads the answer to a decision of the new engine's
 * own, removes `needs-decision` from its issue on GitHub, and queues its blocked item again
 * (`engine-queue/answered.ts`); it posts every answer on its issue (`engine-queue/answer-comments.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import {
  answerChoice,
  type AnswerInput,
  ASK_ANSWERED_EVENT,
  ASK_DONE_EVENT,
  ASK_UNDONE_EVENT,
  BLOCKED_REASON,
  projectOf,
  type WaitingAnswer,
} from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readProjectAliases } from "@server/engine-overview/project-aliases.ts"
import { issueScope } from "@server/engine-overview/project-scope.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import {
  type GroupScope,
  inScope,
  readProjectGroup,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"

/** Who answers: the signed-in operator and the request, for the audit row. */
export interface AnswerActor {
  userId: number
  requestId: string | null
}

/** What an answer came to: the stored answer, or why nothing changed. */
export type AnswerOutcome =
  | { outcome: `answered`; answer: WaitingAnswer }
  | { outcome: `not_waiting` | `answered_already` | `empty` | `option_invalid` }

/** What an Undo came to. */
export type UndoOutcome = `undone` | `not_found` | `undone_already`

/** The audit rows' `entity_type`; `entity_id` is the answer's id. */
export const ANSWER_ENTITY = `ask_answer`

/**
 * Stores `input`'s answer to the row it addresses when that row waits on the owner now, by the
 * rule {@link readWaiting} lists rows by, and has no live answer. In one transaction it writes the
 * answer, its `ask.answered` or `ask.done` audit row and a change notice that refreshes open
 * dashboards; every refusal writes nothing. Two answers to one row at once: the partial unique
 * index keeps one and the other comes to `answered_already`. A row of a project of a group
 * outside `scope` (docs/engine-projects.md, "Groups"; `null`, the host's, sees all) is
 * `not_waiting`, answered or not. An answer to an ask that a sync (`syncGithubAsks`) is changing
 * waits for it and is judged against the new row. An option may be named by its label only as Now,
 * a project's page or the run's page show it for `scope` ({@link issueScope}); a full label that
 * differs from the shown one is refused like any wrong label, so a guess of a hidden one learns
 * nothing. The full label is stored, and the answer returned has the shown one.
 */
export async function answerRow(
  sql: postgres.Sql,
  input: AnswerInput,
  actor: AnswerActor,
  scope: GroupScope | null,
): Promise<AnswerOutcome> {
  return await sql.begin((tx) => answerInTransaction(tx, input, actor, scope)) as AnswerOutcome
}

/** As answerRow, inside a transaction that already holds the caller's locks. */
export async function answerInTransaction(
  tx: postgres.TransactionSql,
  input: AnswerInput,
  actor: AnswerActor,
  scope: GroupScope | null,
): Promise<AnswerOutcome> {
  const db = tx as unknown as postgres.Sql
  const { askId, issue, since, option } = `askId` in input
    ? { askId: input.askId, issue: null, since: null, option: input.option }
    : { askId: null, issue: input.issue, since: input.since, option: undefined }
  // Its own statement, so the read below is newer than a sync it waited for.
  if (askId !== null) await db`SELECT 1 FROM asks WHERE id = ${askId} FOR UPDATE`
  const aliases = await readProjectAliases(db)
  const { rows } = await readWaiting(db, null, undefined, aliases)
  const row = rows.find((row) =>
    askId !== null
      ? row.askId === askId
      : row.askId === null && row.issue === issue && row.since === since
  )
  if (!row) return { outcome: `not_waiting` }
  // Before the answered check, so a writer outside the group learns nothing of the row.
  if (!inScope(scope, await readProjectGroup(db, aliases.ownerOf(row.project)))) {
    return { outcome: `not_waiting` }
  }
  if (row.answer !== null) return { outcome: `answered_already` }
  // The row's options, validated by readWaiting, are the ones the decision dock offered.
  const options = row.options.map((choice) => choice.label)
  const posted = `optionLabel` in input ? input.optionLabel : undefined
  const full = option === undefined ? undefined : options[option]
  let shown = full
  if (scope !== null && full !== undefined) {
    const groups = await readProjectGroups(db)
    const names = aliases.knownNames(await readProjectNames(db, aliases))
    shown = issueScope(scope, groups, names, row.project, aliases.ownerOf).cutLabels(options)[
      option!
    ]
  }
  if (full !== undefined && posted !== undefined && posted !== shown) {
    return { outcome: `option_invalid` }
  }
  const label = posted === shown ? full : posted
  const choice = answerChoice(row.kind, options, option, input.note ?? null, label)
  if (choice === `empty` || choice === `option_invalid`) return { outcome: choice }
  const id = uuidV7()
  // The item's own reason, so the Mark done still finds it after the carry-over dates the block
  // anew (`SAME_BLOCK` in `engine-queue/answered.ts`); the screen's fallback is no reason.
  const blockedReason = askId === null && row.reason !== BLOCKED_REASON ? row.reason : null
  const [stored] = await db<{ at: Date }[]>`
      INSERT INTO ask_answers (
        id, ask_id, issue, blocked_since, blocked_reason, kind, option_index, option_label, note,
        answered_by
      ) VALUES (
        ${id}, ${askId}, ${issue}, ${since}, ${blockedReason}, ${choice.kind},
        ${choice.optionIndex}, ${choice.optionLabel}, ${choice.note}, ${actor.userId}
      )
      ON CONFLICT DO NOTHING
      RETURNING answered_at AS at`
  if (!stored) return { outcome: `answered_already` }
  await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${choice.kind === `answer` ? ASK_ANSWERED_EVENT : ASK_DONE_EVENT}, ${actor.userId},
        ${actor.requestId}, ${ANSWER_ENTITY}, ${id},
        ${
    db.json({
      askId,
      issue,
      since,
      kind: row.kind,
      option: choice.optionLabel,
      noteLength: choice.note?.length ?? 0,
    })
  }
      )`
  await announceEngineChange(db, 1)
  return {
    outcome: `answered`,
    answer: {
      id,
      kind: choice.kind,
      option: shown ?? null,
      note: choice.note,
      at: stored.at.toISOString(),
    },
  }
}

/**
 * Undo: takes back the live answer `id` by setting its `undone_at`, so its row waits unanswered
 * again, in one transaction with its `ask.undone` audit row and a change notice. An id no answer
 * has is `not_found`; one undone already, one the tick has posted on GitHub (`commented_at`, as
 * the comment is public by then), a Mark done the tick has applied (`applied_at`, as its item has
 * moved on), or one whose own ask is closed because the tick applied it or `closeStaleDecisions`
 * found its item moved on, is `undone_already`; neither writes anything. An answer on a project of
 * a group outside `scope` (docs/engine-projects.md, "Groups"; `null`, the host's, sees all) is
 * `not_found` too, undone or not, and writes nothing; an answer whose ask is gone counts as of no
 * group.
 */
export async function undoAnswer(
  sql: postgres.Sql,
  id: string,
  actor: AnswerActor,
  scope: GroupScope | null,
): Promise<UndoOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Its own statement: it waits for a tick applying or posting this answer, so the update
    // below takes a newer snapshot and sees the ask closed or the answer commented or applied. It
    // reads the project readWaiting listed the answer's row under: its ask's, else its item's.
    const [owner] = await db<
      { project: string | null; askId: string | null; issue: string | null }[]
    >`
      SELECT COALESCE(
          (SELECT a.project FROM asks a WHERE a.id = ans.ask_id),
          (SELECT e.project FROM engine_asks e WHERE e.id = ans.ask_id),
          (SELECT q.project FROM queue_items q WHERE ans.ask_id IS NULL AND q.issue = ans.issue)
        ) AS project, ans.ask_id AS "askId", ans.issue
      FROM ask_answers ans WHERE ans.id = ${id} FOR UPDATE OF ans`
    if (!owner) return `not_found`
    // A blocked item of the old engine's queue: its project is its issue's repository.
    const project = owner.project ?? (owner.askId === null ? projectOf(owner.issue, ``, ``) : null)
    const group = project === null
      ? null
      : await readProjectGroup(db, (await readProjectAliases(db)).ownerOf(project))
    // Before the update, so a writer outside the group learns nothing of whether it is undone.
    if (!inScope(scope, group)) return `not_found`
    const [undone] = await db<{ askId: string | null; issue: string | null; since: Date | null }[]>`
      UPDATE ask_answers ans SET undone_at = now()
      WHERE ans.id = ${id} AND ans.undone_at IS NULL AND ans.commented_at IS NULL AND ans.applied_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM asks a WHERE a.id = ans.ask_id AND a.closed_at IS NOT NULL)
      RETURNING ans.ask_id AS "askId", ans.issue, ans.blocked_since AS since`
    if (!undone) {
      const [known] = await db`SELECT 1 FROM ask_answers WHERE id = ${id}`
      return known ? `undone_already` : `not_found`
    }
    await db`
      INSERT INTO audit_events (
        event_kind, actor_user_id, request_id, entity_type, entity_id, details
      ) VALUES (
        ${ASK_UNDONE_EVENT}, ${actor.userId}, ${actor.requestId}, ${ANSWER_ENTITY}, ${id},
        ${
      db.json({
        askId: undone.askId,
        issue: undone.issue,
        since: undone.since?.toISOString() ?? null,
      })
    }
      )`
    await announceEngineChange(db, 1)
    return `undone`
  }) as UndoOutcome
}
