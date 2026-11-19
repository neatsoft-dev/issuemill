/**
 * Answered decisions (docs/engine-queue.md, "Answered decisions"): the owner's live answer to the
 * decision a blocked run asked queues its item again, with the question and the answer in the
 * handoff the next run reads. The wording is the old engine's (`src/asks.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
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

/** The live answers to open decisions whose item is still blocked on the run that asked. */
const liveAnswers = (sql: postgres.Sql) =>
  sql`
    FROM ask_answers ans
    JOIN asks a ON a.id = ans.ask_id
    JOIN queue_items q ON q.run_id = a.run_id
    WHERE ans.undone_at IS NULL AND ans.kind = 'answer'
      AND a.closed_at IS NULL AND a.kind = 'decision' AND a.source = 'run:' || a.run_id::text
      AND q.status = ${QueueStatus.Blocked}`

/** What {@link readyAnswers} found: the issues to apply, and one line per issue that must wait. */
export interface ReadyAnswers {
  ready: Set<string>
  lines: string[]
}

/**
 * Takes `needs-decision` off each issue with a live answer, because the plan refuses an issue that
 * carries it. Runs outside the tick's transaction, so no row lock is held during a `gh` call. An
 * issue GitHub fails on is left out, so its item stays blocked and the next pass tries again.
 */
export async function readyAnswers(sql: postgres.Sql, github: GitHub): Promise<ReadyAnswers> {
  const rows = await sql<{ issue: string }[]>`
    SELECT DISTINCT q.issue ${liveAnswers(sql)} ORDER BY q.issue`
  const ready = new Set<string>()
  const lines: string[] = []
  for (const { issue } of rows) {
    try {
      const view = await github.viewIssue(issue)
      // `gh` may refuse to remove a label the repository does not have.
      if (hasLabel(view, NEEDS_DECISION)) await github.removeLabel(issue, NEEDS_DECISION)
      ready.add(issue)
    } catch (error) {
      const why = (error as Error).message.replace(/\s+/g, ` `).slice(0, ERROR_MAX)
      lines.push(`decision answer waits: ${issue}: ${why}`)
    }
  }
  return { ready, lines }
}

/**
 * Queues again each item of a `ready` issue ({@link readyAnswers}) blocked on a run whose own
 * decision has a live answer, at rank 0 with its `attempts` and `run_id` kept, and closes that ask.
 * An answer that arrived after that read waits for the next pass. The `run_id` tells the tick that
 * the lead's `in-progress` label, still on the issue, is this item's own claim. Answers one line per
 * item. The rows stay locked until the tick commits, so an Undo either lands first, which fails this
 * pass, or waits and finds the ask closed. A second call finds no open ask and changes nothing.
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
