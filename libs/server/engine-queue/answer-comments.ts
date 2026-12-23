/**
 * Answers posted on GitHub (docs/engine-queue.md, "Answers posted on GitHub"): each live answer to
 * Now's "Needs you" goes once, as a comment, on the issue it is about, so the issue keeps the
 * owner's choice. The wording is the old engine's `answerComment` (`src/asks.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { composeAnswer, ERROR_MAX, NEEDS_DECISION, quote } from "./answered.ts"
import type { GitHub, IssueView } from "./github.ts"
import { hasLabel } from "./plan.ts"
import { install } from "@server/engine-settings/install.ts"

/**
 * The ask kinds whose answer is never posted: a comment would quote a stranger's text (`outside`)
 * or an injected one (`injection`) as the owner's words.
 */
const UNPOSTED_KINDS: readonly string[] = [`outside`, `injection`]

/** The ask kinds whose answer settles the issue's `needs-decision`. */
const DECIDED_KINDS: readonly string[] = [`decision`, `question`]

/** A live answer not posted yet, with the issue it goes to. */
export interface PendingAnswer {
  id: string
  kind: `answer` | `done`
  option: string | null
  note: string | null
  /** The ask it answers, in `asks` or the mirrored `engine_asks`; `null` for a blocked item. */
  ask: { id: string; kind: string; question: string } | null
  issue: string
}

/** What the pass needs from the database. */
export interface CommentStore {
  /** The live answers not commented yet whose issue is known, oldest first. */
  pending(): Promise<PendingAnswer[]>
  /**
   * Runs `post` while answer `id` is locked and still live and not commented, and marks it
   * commented when `post` answers true. Answers false, without calling `post`, when the answer is
   * gone. A throw from `post` leaves it unmarked and is thrown again.
   */
  locked(id: string, post: () => Promise<boolean>): Promise<boolean>
  /**
   * Whether an open `decision` or `question` ask other than `askId` names `issue`, leaving out a
   * GitHub question's mirror (source `github:question:…`), which only mirrors the label.
   */
  otherOpenDecision(issue: string, askId: string): Promise<boolean>
}

/** The marker that tells a posted answer's comment apart, so a crash after a post never repeats it. */
export const answerMarker = (id: string) => `<!-- owner-answer ${id} -->`

/** The comment that records `answer` on GitHub: `<!-- agent -->` first, the owner's words quoted. */
export function answerComment(answer: PendingAnswer): string {
  const text = composeAnswer(answer.option, answer.note)
  return [
    `<!-- agent -->`,
    answer.kind === `answer`
      ? `The owner answered this question on the run dashboard.`
      : `The owner marked this done on the run dashboard.`,
    ...(answer.ask ? [quote(answer.ask.question)] : []),
    ...(text ? [answer.kind === `answer` ? `Answer:` : `Note:`, quote(text)] : []),
    answerMarker(answer.id),
  ].join(`\n\n`) + `\n`
}

/** `error`'s message on one line, at most {@link ERROR_MAX} characters. */
export const why = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ` `).slice(0, ERROR_MAX)

/**
 * Posts each of `store`'s pending answers on its issue, one locked transaction each, and answers
 * one line per answer that went wrong or stays unposted. Never throws: an answer GitHub or the
 * scan fails on stays unmarked and is tried again on the next pass. An `outside` or `injection`
 * ask's answer and one on an issue someone else opened are marked without a comment. After a post,
 * an answer to a decision or a question takes `needs-decision` off the issue unless another open
 * decision names it; a failed removal is a line and is not tried again.
 */
export async function postAnswers(
  store: CommentStore,
  github: GitHub,
  scan: SecretScan,
): Promise<string[]> {
  const lines: string[] = []
  let pending: PendingAnswer[]
  try {
    pending = await store.pending()
  } catch (error) {
    return [`could not read the owner's answers: ${why(error)}`]
  }
  for (const answer of pending) {
    // The view a post or a found marker read, for the label; none when nothing went out.
    const seen: { view?: IssueView } = {}
    try {
      await store.locked(answer.id, async () => {
        if (answer.ask && UNPOSTED_KINDS.includes(answer.ask.kind)) return true
        const view = await github.viewIssue(answer.issue)
        if (view.author.login !== install().owner) {
          lines.push(`left the owner's answer unposted: ${answer.issue} is not the owner's`)
          return true
        }
        const marker = answerMarker(answer.id)
        const posted = view.comments.some((comment) =>
          comment.author?.login === install().owner && comment.body.includes(marker)
        )
        if (posted) {
          seen.view = view
          return true
        }
        const body = answerComment(answer)
        if (!await scan(body)) {
          lines.push(
            `could not post the owner's answer on ${answer.issue}: the secret scan refused it`,
          )
          return false
        }
        await github.commentIssue(answer.issue, body)
        seen.view = view
        return true
      })
    } catch (error) {
      lines.push(`could not post the owner's answer on ${answer.issue}: ${why(error)}`)
      continue
    }
    const decided = answer.kind === `answer` && answer.ask &&
      DECIDED_KINDS.includes(answer.ask.kind)
    if (!seen.view || !decided || !hasLabel(seen.view, NEEDS_DECISION)) continue
    try {
      if (await store.otherOpenDecision(answer.issue, answer.ask!.id)) continue
      await github.removeLabel(answer.issue, NEEDS_DECISION)
    } catch (error) {
      lines.push(`could not remove ${NEEDS_DECISION} from ${answer.issue}: ${why(error)}`)
    }
  }
  return lines
}

/** A pending answer as {@link sqlCommentStore} reads it. */
interface PendingRow {
  id: string
  kind: `answer` | `done`
  option: string | null
  note: string | null
  askId: string | null
  askKind: string | null
  question: string | null
  issue: string
}

/** {@link CommentStore} on Postgres: `ask_answers`, with the asks of `asks` and `engine_asks`. */
export const sqlCommentStore = (sql: postgres.Sql): CommentStore => ({
  async pending() {
    // An ask is in this instance's `asks`, else in the mirror; both ids are UUID version 7.
    const rows = await sql<PendingRow[]>`
      SELECT ans.id, ans.kind, ans.option_label AS option, ans.note,
        COALESCE(a.id, e.id) AS "askId", COALESCE(a.kind, e.kind) AS "askKind",
        COALESCE(a.question, e.question) AS question,
        CASE WHEN ans.ask_id IS NULL THEN ans.issue ELSE COALESCE(a.issue, e.issue) END AS issue
      FROM ask_answers ans
      LEFT JOIN asks a ON a.id = ans.ask_id
      LEFT JOIN engine_asks e ON e.id = ans.ask_id AND a.id IS NULL
      WHERE ans.undone_at IS NULL AND ans.commented_at IS NULL
        AND (CASE WHEN ans.ask_id IS NULL THEN ans.issue ELSE COALESCE(a.issue, e.issue) END)
          IS NOT NULL
      ORDER BY ans.answered_at, ans.id`
    return rows.map(({ askId, askKind, question, ...row }) => ({
      ...row,
      ask: askId ? { id: askId, kind: askKind!, question: question! } : null,
    }))
  },
  async locked(id, post) {
    return await sql.begin(async (tx) => {
      const [row] = await tx`
        SELECT 1 FROM ask_answers
        WHERE id = ${id} AND undone_at IS NULL AND commented_at IS NULL
        FOR UPDATE`
      if (!row) return false
      if (await post()) await tx`UPDATE ask_answers SET commented_at = now() WHERE id = ${id}`
      return true
    }) as boolean
  },
  async otherOpenDecision(issue, askId) {
    const [row] = await sql`
      SELECT 1 FROM (
        SELECT id, issue, kind, source, closed_at FROM asks
        UNION ALL SELECT id, issue, kind, source, closed_at FROM engine_asks
      ) o
      WHERE o.issue = ${issue} AND o.id <> ${askId} AND o.closed_at IS NULL
        AND o.kind IN ('decision', 'question') AND o.source NOT LIKE 'github:question:%'
      LIMIT 1`
    return Boolean(row)
  },
})
