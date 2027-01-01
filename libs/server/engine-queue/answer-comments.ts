/**
 * Answers posted on GitHub (docs/queue-answers.md, "Answers posted on GitHub"): each live answer to
 * Now's "Needs you" goes once, as a comment, on the issue it is about, so the issue keeps the
 * owner's choice. The wording is the old engine's `answerComment` (`src/asks.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { composeAnswer, ERROR_MAX, NEEDS_DECISION, pendingDecisions, quote } from "./answered.ts"
import type { GitHub } from "./github.ts"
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
   * commented for true or an issue needing cleanup. Returns false without posting when the answer is
   * gone. A throw from `post` leaves it unmarked and is thrown again.
   */
  locked(id: string, post: () => Promise<boolean | string>): Promise<boolean>
  /** One issue per outstanding label, including posts from earlier passes. */
  pendingLabels(): Promise<string[]>
  /** Recheck under lock. Returning false defers cleanup until another pass. */
  cleanup(issue: string, remove: (open: boolean) => Promise<boolean>): Promise<void>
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
 * an answer to a decision or a question takes `needs-decision` off the issue unless an open decision
 * or question has no answer or its answer can still be undone. Only label cleanup retries after
 * publication commits.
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
    const failure = `could not post the owner's answer on ${answer.issue}`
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
        if (!posted) {
          const body = answerComment(answer)
          if (!await scan(body)) {
            lines.push(`${failure}: the secret scan refused it`)
            return false
          }
          await github.commentIssue(answer.issue, body)
        }
        if (
          answer.kind === `answer` && answer.ask && DECIDED_KINDS.includes(answer.ask.kind) &&
          hasLabel(view, NEEDS_DECISION)
        ) {
          return answer.issue
        }
        return true
      })
    } catch (error) {
      lines.push(`${failure}: ${why(error)}`)
    }
  }
  let issues: string[]
  try {
    issues = await store.pendingLabels()
  } catch (error) {
    return [...lines, `could not read pending labels: ${why(error)}`]
  }
  for (const issue of issues) {
    try {
      await store.cleanup(issue, async (open) => {
        if (open) return false
        const view = await github.viewIssue(issue)
        if (view.author.login === install().owner && hasLabel(view, NEEDS_DECISION)) {
          await github.removeLabel(issue, NEEDS_DECISION)
        }
        return true
      })
    } catch (error) {
      lines.push(`could not remove ${NEEDS_DECISION} from ${issue}: ${why(error)}`)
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
      const mark = await post()
      if (mark) {
        await tx`UPDATE ask_answers SET commented_at = now(),
          pending_decision_issue = ${typeof mark === `string` ? mark : null} WHERE id = ${id}`
      }
      return true
    }) as boolean
  },
  async pendingLabels() {
    const rows = await sql<{ issue: string }[]>`
      SELECT min(pending_decision_issue) AS issue FROM ask_answers
      WHERE pending_decision_issue IS NOT NULL GROUP BY lower(pending_decision_issue)`
    return rows.map(({ issue }) => issue)
  },
  async cleanup(issue, remove) {
    await sql.begin(async (tx) => {
      const rows = await tx<{ id: string; answered_at: Date }[]>`
        SELECT id, answered_at FROM ask_answers WHERE lower(pending_decision_issue) = lower(${issue})
        ORDER BY answered_at DESC, id FOR UPDATE`
      if (!rows.length) return
      // syncGithubAsks appends the UTC label time only when a question is asked again.
      // Retire obsolete cleanup so even a later Mark done cannot remove the new label.
      const [renewed] = await tx`
        SELECT 1 FROM asks WHERE lower(issue) = lower(${issue}) AND closed_at IS NULL
          AND kind = 'question' AND source LIKE 'github:question:%@%'
          AND split_part(source, '@', -1) > ${rows[0].answered_at.toISOString()}
        LIMIT 1`
      if (!renewed) {
        const [open] = await tx`${pendingDecisions(tx, issue, rows[0].id)} LIMIT 1`
        if (!await remove(Boolean(open))) return
      }
      await tx`UPDATE ask_answers SET pending_decision_issue = NULL
        WHERE id IN ${tx(rows.map(({ id }) => id))}`
    })
  },
})
