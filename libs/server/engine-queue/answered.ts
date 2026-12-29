/**
 * Answered decisions (docs/queue-answers.md, "Answered decisions"): the owner's live answer to the
 * decision a blocked run asked queues its item again, with the question and the answer in the
 * handoff the next run reads. The wording is the old engine's (`src/asks.ts`).
 * Marked done (docs/queue-review.md, "Marked done"): the owner's live Mark done of a blocked item
 * or of a run's action queues that item again the same way.
 * Answered session asks (docs/queue-review.md, "Answered session asks"): an `engine:ask` ask or a
 * run's injection report, which no run waits on, closes once its answer is settled on GitHub.
 *
 * @module
 */
import type postgres from "postgres"
import { waitsOnOwner } from "@server/engine-asks/ask.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { CARRIED_PREFIX } from "./carry-over.ts"
import { IN_PROGRESS } from "./close-out.ts"
import type { GitHub } from "./github.ts"
import { hasLabel } from "./plan.ts"
import { QueueStatus } from "./queue.ts"
import { TEXT_MAX } from "./refs.ts"

/** What separates the old handoff from the decision's section. */
const SEPARATOR = `\n\n`

/** The label that keeps the plan away from an issue until the owner has answered. */
export const NEEDS_DECISION = `needs-decision`

/** The most characters of a `gh` error a line carries. */
export const ERROR_MAX = 300

/** The owner's answer as stored: the picked option, the note, or both. */
export function composeAnswer(option: string | null, note: string | null): string {
  return [option ? `Picked "${option}".` : ``, note?.trim() ?? ``].filter(Boolean).join(`\n\n`)
}

/** `text` as a Markdown block quote, line by line. */
export const quote = (text: string) =>
  text.split(`\n`).map((line) => `> ${line}`.trimEnd()).join(`\n`)

/** The handoff section an answer adds for the next run. */
export function decisionSection(question: string, answer: string): string {
  return [`## The owner's decision`, `Question:`, quote(question), `Answer:`, quote(answer)]
    .join(`\n\n`)
}

/**
 * `handoff` followed by `section`, at most {@link TEXT_MAX} long. The answer must reach the next
 * run whole, so only the old handoff is ever shortened; a section is far shorter than the cap,
 * since a question, an option's label and a note each have a limit of their own.
 */
export function handoffWith(handoff: string | null, section: string): string {
  if (!handoff?.trim()) return section
  const room = TEXT_MAX - section.length - SEPARATOR.length
  return `${handoff.slice(0, room)}${SEPARATOR}${section}`
}

/** A live answer to an open decision whose item is still blocked on the run that asked it. */
interface AnsweredDecision {
  askId: string
  question: string
  issue: string
  runId: string
  handoff: string | null
  option: string | null
  note: string | null
}

/**
 * Open decisions or questions still waiting on this issue. The current answer counts while
 * posting or applying it. Other answers must be past Undo. A GitHub mirror only reflects the label.
 */
export const pendingDecisions = (
  sql: postgres.Sql | postgres.TransactionSql,
  issue: string | postgres.PendingQuery<postgres.Row[]>,
  answerId: string | postgres.PendingQuery<postgres.Row[]>,
) =>
  sql`
    SELECT 1 FROM (
      SELECT id, issue, kind, source, closed_at FROM asks
      UNION ALL SELECT id, issue, kind, source, closed_at FROM engine_asks
    ) o
    WHERE lower(o.issue) = lower(${issue}) AND o.closed_at IS NULL
      AND o.kind IN ('decision', 'question') AND o.source NOT LIKE 'github:question:%'
      AND NOT EXISTS (
        SELECT 1 FROM ask_answers WHERE ask_id = o.id AND undone_at IS NULL
          AND (id = ${answerId} OR commented_at IS NOT NULL OR applied_at IS NOT NULL)
      )`

/** A blocked run's live answers, once no other decision on the issue needs an answer. */
const liveAnswers = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`
    FROM ask_answers ans
    JOIN asks a ON a.id = ans.ask_id
    JOIN queue_items q ON q.run_id = a.run_id
    WHERE ans.undone_at IS NULL AND ans.kind = 'answer'
      AND a.closed_at IS NULL AND a.kind = 'decision' AND a.source = 'run:' || a.run_id::text
      AND q.status = ${QueueStatus.Blocked}
      AND NOT EXISTS (${pendingDecisions(sql, sql`q.issue`, sql`ans.id`)})`

/** What {@link readyAnswers} found: the issues to apply, and one line per issue that must wait. */
export interface ReadyAnswers {
  ready: Set<string>
  lines: string[]
}

/**
 * "The same block", for a Mark done of a blocked item (`ans`) and the item (`q`) it is joined to:
 * the item's `blocked_at` is the time the owner saw, or the answer stored a reason and the item has
 * it, as it is or as the carry-over writes it (`fromOldQueue`), which covers an answer that holds
 * another time of the same block: one stored before `blocked_at`, or given on the old queue's row
 * before the carry-over. An item blocked again for another reason is a new block. Now's
 * `sameReason` (`engine-overview/waiting.ts`) matches by the same rule; change them together.
 */
const SAME_BLOCK = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`(q.blocked_at = ans.blocked_since OR (ans.blocked_reason IS NOT NULL
    AND q.reason IN (ans.blocked_reason, ${CARRIED_PREFIX}::text || 'blocked: ' || ans.blocked_reason)))`

/**
 * The issues whose blocked item a live Mark done would queue again ({@link applyDone}), and whether
 * that item names no run.
 */
const doneIssues = (sql: postgres.Sql) =>
  sql<{ issue: string; noRun: boolean }[]>`
    SELECT q.issue, q.run_id IS NULL AS "noRun" FROM ask_answers ans
    JOIN queue_items q ON q.issue = ans.issue AND q.status = ${QueueStatus.Blocked}
      AND ${SAME_BLOCK(sql)}
    WHERE ans.kind = 'done' AND ans.ask_id IS NULL
      AND ans.undone_at IS NULL AND ans.applied_at IS NULL
    UNION
    SELECT q.issue, false FROM ask_answers ans
    JOIN asks a ON a.id = ans.ask_id
    JOIN queue_items q ON q.run_id = a.run_id AND q.status = ${QueueStatus.Blocked}
    WHERE ans.kind = 'done' AND ans.undone_at IS NULL AND ans.applied_at IS NULL
      AND a.closed_at IS NULL AND a.kind = 'action' AND a.source = 'run:' || a.run_id::text
    ORDER BY issue`

/**
 * The blocked items a run's live evidence ({@link applyEvidence}) would queue again: the issue's
 * item is blocked with the reason the run saw, and does not wait on the owner's answer, which no
 * run's evidence replaces. `updated_at` is no key, since the tick moves it.
 */
const EVIDENCE_MATCH = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`
    FROM queue_evidence ev
    JOIN queue_items q ON lower(q.issue) = lower(ev.issue) AND q.status = ${QueueStatus.Blocked}
      AND q.reason IS NOT DISTINCT FROM ev.reason
    WHERE ev.applied_at IS NULL AND NOT ${waitsOnOwner(sql)}`

/**
 * Takes `needs-decision` off each issue with no decision left pending after a live answer,
 * or a live Mark done or evidence that
 * would queue its item again, because the plan refuses an issue that carries it. A Mark done of an item that names
 * no run also takes `in-progress` off: no run the engine knows of claims that issue, the owner's
 * Mark done releases it, and no later pass then drops the item for that label; so does recorded
 * evidence. Runs outside the
 * tick's transactions, so no row lock is held during a `gh` call. An issue GitHub fails on is left
 * out, so its item stays blocked and the next pass tries again.
 */
export async function readyAnswers(sql: postgres.Sql, github: GitHub): Promise<ReadyAnswers> {
  const decided = await sql<{ issue: string }[]>`
    SELECT DISTINCT q.issue ${liveAnswers(sql)} ORDER BY q.issue`
  const kinds = new Map(decided.map(({ issue }) => [issue, `decision`]))
  const released = new Set<string>()
  for (const { issue, noRun } of await doneIssues(sql)) {
    if (!kinds.has(issue)) kinds.set(issue, `done`)
    if (noRun) released.add(issue)
  }
  for (
    const { issue, noRun } of await sql<{ issue: string; noRun: boolean }[]>`
    SELECT DISTINCT q.issue, q.run_id IS NULL AS "noRun" ${EVIDENCE_MATCH(sql)} ORDER BY q.issue`
  ) {
    if (!kinds.has(issue)) kinds.set(issue, `evidence`)
    if (noRun) released.add(issue)
  }
  const ready = new Set<string>()
  const lines: string[] = []
  for (const [issue, kind] of kinds) {
    try {
      const view = await github.viewIssue(issue)
      // `gh` may refuse to remove a label the repository does not have.
      if (hasLabel(view, NEEDS_DECISION)) await github.removeLabel(issue, NEEDS_DECISION)
      if (released.has(issue) && hasLabel(view, IN_PROGRESS)) {
        await github.removeLabel(issue, IN_PROGRESS)
      }
      ready.add(issue)
    } catch (error) {
      const why = (error as Error).message.replace(/\s+/g, ` `).slice(0, ERROR_MAX)
      lines.push(`${kind} answer waits: ${issue}: ${why}`)
    }
  }
  return { ready, lines }
}

/**
 * Queues again each item of a `ready` issue ({@link readyAnswers}) blocked on a run whose own
 * decision has a live answer, at rank 0 with its `attempts` and `run_id` kept, and closes that ask.
 * An answer that arrived after that read waits for the next pass. The `run_id` tells the tick that
 * the lead's `in-progress` label, still on the issue, is this item's own claim. Answers one line per
 * item. The rows stay locked until the start writes commit, so an Undo either lands first, which
 * leaves the item blocked, or waits and finds the ask closed. A second call finds no open ask and
 * changes nothing.
 */
export async function applyAnswers(
  tx: postgres.TransactionSql,
  now: Date,
  ready: ReadonlySet<string>,
): Promise<string[]> {
  if (ready.size === 0) return []
  const answered = await tx<AnsweredDecision[]>`
    SELECT a.id AS "askId", a.question, q.issue, q.run_id AS "runId", q.handoff,
      ans.option_label AS "option", ans.note
    ${liveAnswers(tx)} AND q.issue = ANY(${[...ready]}::text[])
    ORDER BY a.created_at, a.id
    FOR UPDATE OF ans, a, q`
  const lines: string[] = []
  for (const row of answered) {
    const answer = composeAnswer(row.option, row.note)
    const handoff = handoffWith(row.handoff, decisionSection(row.question, answer))
    const { count } = await tx`
      UPDATE queue_items SET status = ${QueueStatus.Queued}, rank = 0, reason = NULL,
        waits_on = '{}', lease_until = NULL, handoff = ${handoff}, updated_at = ${now}
      WHERE issue = ${row.issue} AND status = ${QueueStatus.Blocked} AND run_id = ${row.runId}`
    if (count === 0) continue
    await tx`
      UPDATE asks SET answer = ${answer}, answered_at = ${now}, closed_at = ${now}
      WHERE id = ${row.askId}`
    lines.push(`decision answered: ${row.issue}`)
  }
  await announceEngineChange(tx, lines.length)
  return lines
}

/** The handoff section a Mark done adds: what was asked and the note, each only when there is one. */
export function doneSection(asked: string | null, note: string | null): string {
  return [
    `## The owner marked this done`,
    ...(asked?.trim() ? [`What was asked:`, quote(asked)] : []),
    ...(note?.trim() ? [`Note:`, quote(note)] : []),
  ].join(`\n\n`)
}

/** What a run's action ask's `answer` holds once the owner has marked it done. */
export const doneAnswer = (note: string | null) =>
  [`Marked done.`, note?.trim() ?? ``].filter(Boolean).join(`\n\n`)

/** A live Mark done of a blocked item that is still the same block ({@link SAME_BLOCK}). */
interface DoneItem {
  answerId: string
  issue: string
  reason: string | null
  handoff: string | null
  note: string | null
}

/** A live Mark done of a run's open action ask. */
interface DoneAction {
  answerId: string
  askId: string
  issue: string | null
  question: string
  runId: string
  note: string | null
}

/**
 * Queues `issue`'s blocked item again as an answered decision's is, at rank 0 with `attempts` and
 * `run_id` kept, and `section` after its `handoff`. Answers whether a row changed.
 */
export async function requeue(
  tx: postgres.TransactionSql,
  now: Date,
  issue: string,
  handoff: string | null,
  section: string,
): Promise<boolean> {
  const { count } = await tx`
    UPDATE queue_items SET status = ${QueueStatus.Queued}, rank = 0, reason = NULL,
      waits_on = '{}', lease_until = NULL, handoff = ${handoffWith(handoff, section)},
      updated_at = ${now}
    WHERE issue = ${issue} AND status = ${QueueStatus.Blocked}`
  return count > 0
}

/**
 * Applies the owner's live Mark done answers (docs/queue-review.md, "Marked done"). One to a
 * blocked item queues that item again when it is still the same block ({@link SAME_BLOCK}), at
 * rank 0 with its `attempts` and `run_id` kept and the done section in its handoff, and sets
 * `applied_at` of every live answer to that block, so an item is queued once; one to a run's
 * open action ask closes the ask and queues the item blocked on that run, if any, the same way.
 * Either sets the answer's `applied_at`. Only an item of a `ready` issue ({@link readyAnswers})
 * is queued: an answer whose item's issue is not ready waits for the next pass. A Mark done whose
 * item is no longer the same block stays live and changes nothing; one to any other ask is
 * not this function's. The answer and ask rows stay locked until the start writes commit, so
 * an Undo either lands first, which changes nothing here, or waits and finds the answer applied. A
 * second call finds nothing live and changes nothing. Answers one line per applied item or action.
 */
export async function applyDone(
  tx: postgres.TransactionSql,
  now: Date,
  ready: ReadonlySet<string>,
): Promise<string[]> {
  const lines: string[] = []
  const items = await tx<DoneItem[]>`
    SELECT ans.id AS "answerId", q.issue, q.reason, q.handoff, ans.note
    FROM ask_answers ans
    JOIN queue_items q ON q.issue = ans.issue AND q.status = ${QueueStatus.Blocked}
      AND ${SAME_BLOCK(tx)}
    WHERE ans.kind = 'done' AND ans.ask_id IS NULL
      AND ans.undone_at IS NULL AND ans.applied_at IS NULL
      AND q.issue = ANY(${[...ready]}::text[])
    ORDER BY ans.answered_at, ans.id
    FOR UPDATE OF ans, q`
  const queued = new Set<string>()
  for (const row of items) {
    if (queued.has(row.issue)) continue
    if (!await requeue(tx, now, row.issue, row.handoff, doneSection(row.reason, row.note))) continue
    queued.add(row.issue)
    // Every answer to this block, not only the first, so none is left live to release a later one.
    const ids = items.filter(({ issue }) => issue === row.issue).map(({ answerId }) => answerId)
    await tx`UPDATE ask_answers SET applied_at = ${now} WHERE id = ANY(${ids}::uuid[])`
    lines.push(`done applied: ${row.issue}`)
  }
  const actions = await tx<DoneAction[]>`
    SELECT ans.id AS "answerId", a.id AS "askId", a.issue, a.question, a.run_id AS "runId",
      ans.note
    FROM ask_answers ans
    JOIN asks a ON a.id = ans.ask_id
    WHERE ans.kind = 'done' AND ans.undone_at IS NULL AND ans.applied_at IS NULL
      AND a.closed_at IS NULL AND a.kind = 'action' AND a.source = 'run:' || a.run_id::text
    ORDER BY ans.answered_at, ans.id
    FOR UPDATE OF ans, a`
  for (const row of actions) {
    const blocked = await tx<{ issue: string; handoff: string | null }[]>`
      SELECT issue, handoff FROM queue_items
      WHERE run_id = ${row.runId} AND status = ${QueueStatus.Blocked}
      ORDER BY issue
      FOR UPDATE`
    // An action with no blocked item needs no GitHub step, so it is always ready.
    if (blocked.some((item) => !ready.has(item.issue))) continue
    await tx`
      UPDATE asks SET answer = ${doneAnswer(row.note)}, answered_at = ${now}, closed_at = ${now}
      WHERE id = ${row.askId}`
    await tx`UPDATE ask_answers SET applied_at = ${now} WHERE id = ${row.answerId}`
    const section = doneSection(row.question, row.note)
    for (const item of blocked) await requeue(tx, now, item.issue, item.handoff, section)
    lines.push(`done applied: ${row.issue ?? `ask ${row.askId}`}`)
  }
  await announceEngineChange(tx, lines.length)
  return lines
}

/** The handoff section recorded evidence adds: what the run saw and what was blocked, if known. */
export function evidenceSection(runId: string, evidence: string, asked: string | null): string {
  return [
    `## Another run recorded this as done`,
    `Run ${runId} recorded:`,
    quote(evidence),
    ...(asked?.trim() ? [`What was blocked:`, quote(asked)] : []),
    `Check that it holds and take the next step; never repeat the action.`,
  ].join(`\n\n`)
}

/** A run's live evidence for a blocked item that still has the reason it saw. */
interface EvidenceRow {
  id: string
  issue: string
  runId: string
  itemRun: string | null
  reason: string | null
  evidence: string
  handoff: string | null
}

/**
 * Applies the live evidence runs recorded for blocked items (docs/queue-review.md, "Recorded
 * evidence"): an item of a `ready` issue ({@link readyAnswers}) that is still blocked with the
 * reason the run saw is queued again, at rank 0 with its `attempts` and `run_id` kept and the
 * evidence section in its handoff. The open action asks of the run it names close, and the evidence
 * is marked applied. An item blocked again with another reason, no longer blocked, or whose run
 * waits on the owner's answer keeps its evidence unapplied and changes nothing. At most one live
 * row exists for a block (the unique index), so no second row meets an item already queued. The
 * rows stay locked until the start writes commit. A second call finds nothing live and changes
 * nothing. Answers one line per applied row.
 */
export async function applyEvidence(
  tx: postgres.TransactionSql,
  now: Date,
  ready: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await tx<EvidenceRow[]>`
    SELECT ev.id, q.issue, ev.run_id AS "runId", q.run_id AS "itemRun", q.reason, ev.evidence,
      q.handoff
    ${EVIDENCE_MATCH(tx)} AND q.issue = ANY(${[...ready]}::text[])
    ORDER BY ev.created_at, ev.id
    FOR UPDATE OF ev, q`
  const lines: string[] = []
  for (const row of rows) {
    const section = evidenceSection(row.runId, row.evidence, row.reason)
    if (!await requeue(tx, now, row.issue, row.handoff, section)) continue
    if (row.itemRun) {
      await tx`
        UPDATE asks SET answer = ${`Done by run ${row.runId}.\n\n${row.evidence}`},
          answered_at = ${now}, closed_at = ${now}
        WHERE run_id = ${row.itemRun} AND closed_at IS NULL AND kind = 'action'
          AND source = 'run:' || run_id::text`
    }
    await tx`UPDATE queue_evidence SET applied_at = ${now} WHERE id = ${row.id}`
    lines.push(`evidence applied: ${row.issue}`)
  }
  await announceEngineChange(tx, lines.length)
  return lines
}

/** A live answer to an open ask that {@link closeSessionAsks} closes. */
interface SessionAnswer {
  answerId: string
  askId: string
  issue: string | null
  kind: string
  option: string | null
  note: string | null
}

/**
 * Closes each open ask raised by `engine:ask` (source `ask:…`) and each
 * run's open injection report whose live answer is settled on GitHub (docs/queue-review.md,
 * "Answered session asks"): `commented_at` is set, or nothing will ever post or file the answer,
 * because the ask has no issue and is `outside` or `injection` or has a blank note. The ask keeps
 * the answer's text, as an answered decision does; a Mark done also sets the answer's `applied_at`.
 * No queue item and no GitHub issue is touched. The rows stay locked until the start writes commit,
 * so an Undo either lands first, which leaves the ask open, or waits and finds the ask closed. A
 * second call finds no open ask and changes nothing. Answers one line per closed ask.
 */
export async function closeSessionAsks(tx: postgres.TransactionSql, now: Date): Promise<string[]> {
  const rows = await tx<SessionAnswer[]>`
    SELECT ans.id AS "answerId", a.id AS "askId", a.issue, ans.kind, ans.option_label AS "option",
      ans.note
    FROM ask_answers ans
    JOIN asks a ON a.id = ans.ask_id
    WHERE a.closed_at IS NULL AND ans.undone_at IS NULL
      AND (a.source LIKE 'ask:%'
        OR (a.kind = 'injection' AND a.source = 'run:' || a.run_id::text))
      AND (ans.commented_at IS NOT NULL
        OR (a.issue IS NULL AND (a.kind IN ('outside', 'injection')
          OR btrim(COALESCE(ans.note, ''), ' ' || chr(9) || chr(10) || chr(13)) = '')))
    ORDER BY ans.answered_at, ans.id
    FOR UPDATE OF ans, a`
  const lines: string[] = []
  for (const row of rows) {
    const done = row.kind === `done`
    const answer = done ? doneAnswer(row.note) : composeAnswer(row.option, row.note)
    await tx`
      UPDATE asks SET answer = ${answer}, answered_at = ${now}, closed_at = ${now}
      WHERE id = ${row.askId} AND closed_at IS NULL`
    if (done) await tx`UPDATE ask_answers SET applied_at = ${now} WHERE id = ${row.answerId}`
    lines.push(`session ask closed: ${row.issue ?? `ask ${row.askId}`}`)
  }
  await announceEngineChange(tx, lines.length)
  return lines
}
