/**
 * The check before a live project's issue starts as new work (docs/queue-pass.md, step 7): an
 * agent that removed `manual` or `needs-decision` did not free the issue, only the owner can, so
 * the queue skips it until the owner comments (spy4x/ringmaster#606). The owner and agents share
 * the account `ENGINE_OWNER`, so the label event alone cannot tell them apart: an agent comments
 * `<!-- agent -->` when it relabels, and the owner's click in GitHub leaves no such comment.
 *
 * @module
 */
import type postgres from "postgres"
import {
  type AskRecord,
  askWaitingRow,
  isApprovalDecision,
  readWaiting,
  triageRequest,
} from "@server/engine-overview/waiting.ts"
import { asIs, type Canon } from "./aliases.ts"
import type { GitHub, HistoryEntry, MergeView } from "./github.ts"
import { install } from "@server/engine-settings/install.ts"

/** The label only the owner works. */
export const MANUAL = `manual`

/** The labels only the owner may lift. */
export const OWNER_LABELS = [MANUAL, `needs-decision`]

/** Whether recovery may work on an issue or a PR: the owner's, open, with no owner label. */
export const mayWorkOn = (
  { author, state, labels }: Pick<MergeView, `author` | `state` | `labels`>,
) =>
  author?.login === install().owner && state === `OPEN` &&
  // A PR view may come without labels, and then it is skipped too.
  labels?.some(({ name }) => OWNER_LABELS.includes(name)) === false

/** An open ask holding a PR or issue. */
export interface OpenAsk {
  id: string
  issue: string
  kind: string
  question: string
}

interface OpenAskRow extends AskRecord {
  issue: string
  disposition: string | null
  triageRequest: unknown
  prerequisite: string | null
}

/**
 * The oldest open ask on one of `refs` (canonicalized with `canon`, case-insensitive) that is
 * still visible in the owner panel (`waiting_triage` does not hide it as `repeated`/`completed`),
 * or `null`.
 */
export async function openAsk(
  sql: postgres.Sql | postgres.TransactionSql,
  refs: readonly string[],
  canon: Canon = asIs,
): Promise<OpenAsk | null> {
  if (refs.length === 0) return null
  const wanted = new Set(refs.map((ref) => canon(ref).toLowerCase()))
  const rows = await sql<OpenAskRow[]>`
    SELECT a.id, a.project, a.issue, a.run_id AS "runId", a.kind, a.question, a.options, a.context,
      a.url, a.source, a.created_at AS "createdAt",
      t.disposition, t.request AS "triageRequest", t.prerequisite
    FROM asks a
    LEFT JOIN waiting_triage t
      ON t.project = a.project AND t.row_key = 'ask:' || a.id::text
    WHERE a.issue IS NOT NULL
      AND a.closed_at IS NULL
      AND a.answered_at IS NULL
      AND a.kind IN ('action','decision','manual','question')
    ORDER BY a.created_at, a.id`
  const manualUrlsByProject = new Map<string, Set<string>>()
  for (const row of rows) {
    if (!wanted.has(canon(row.issue).toLowerCase())) continue
    const found: OpenAsk = { id: row.id, issue: row.issue, kind: row.kind, question: row.question }
    if (row.disposition !== `repeated` && row.disposition !== `completed`) return found
    const waitingRow = askWaitingRow(row)
    if (!waitingRow || isApprovalDecision(waitingRow)) return found
    if (JSON.stringify(triageRequest(waitingRow).request) !== JSON.stringify(row.triageRequest)) {
      return found
    }
    if (row.prerequisite !== null) {
      let manualUrls = manualUrlsByProject.get(row.project)
      if (!manualUrls) {
        const waiting = await readWaiting(sql as postgres.Sql, row.project)
        manualUrls = new Set(
          waiting.rows.flatMap((r) => r.kind === `manual` && !r.answer && r.url ? [r.url] : []),
        )
        manualUrlsByProject.set(row.project, manualUrls)
      }
      if (!manualUrls.has(row.prerequisite)) return found
    }
  }
  return null
}

/** Whether an open ask on one of `refs`, in any case, waits on the owner. */
export const hasOpenAsk = async (
  sql: postgres.Sql | postgres.TransactionSql,
  refs: readonly string[],
) =>
  (await sql`SELECT 1 FROM asks WHERE lower(issue) = ANY(${
    refs.map((ref) => ref.toLowerCase())
  }::text[])
    AND closed_at IS NULL AND answered_at IS NULL AND kind IN ('action','decision','manual','question')
    LIMIT 1`).length > 0

/** How close to the label's removal an agent's comment must be to count as its relabel. */
export const AGENT_WINDOW_MS = 10 * 60_000

/** How a held issue's reason begins. */
export const AGENT_REMOVED = `an agent removed`

/** What {@link ownerHold} found: the skip's reason and the pass's line, each or neither. */
export interface HoldCheck {
  /** Why the item is skipped, or `null` when it may start. */
  reason: string | null
  /** The pass's line for a failed read, or `null`. */
  line: string | null
}

/** The mark of an answer the owner gave on the panel, which the engine posts for him (`answerMarker`). */
const OWNER_ANSWER = `<!-- owner-answer `

/**
 * Whether `entry` is the owner's own words: by `ENGINE_OWNER`, written by hand without the agent marker,
 * or his answer from the panel, which the engine posts behind that marker before it removes
 * `needs-decision` (answer-comments.ts).
 */
const byOwner = (entry: Extract<HistoryEntry, { kind: `comment` }>) =>
  entry.author === install().owner &&
  (!entry.body.trimStart().startsWith(`<!-- agent -->`) || entry.body.includes(OWNER_ANSWER))

/**
 * The reason to hold an issue with this history, or `null`. The newest removal of an owner label
 * holds it when an `<!-- agent -->` comment by `ENGINE_OWNER` came within {@link AGENT_WINDOW_MS} of it,
 * and no comment of the owner's came after it. The owner's answer from the panel also frees it
 * when it came within that window before the removal, since the engine posts it just before it
 * removes `needs-decision`.
 */
export function heldReason(history: readonly HistoryEntry[]): string | null {
  const removed = history.findLast((entry) =>
    entry.kind === `unlabeled` && OWNER_LABELS.includes(entry.label)
  )
  if (removed?.kind !== `unlabeled`) return null
  const at = Date.parse(removed.at)
  const comments = history.flatMap((entry) => entry.kind === `comment` ? [entry] : [])
  const byAgent = comments.some((entry) =>
    entry.author === install().owner && !byOwner(entry) &&
    Math.abs(Date.parse(entry.at) - at) <= AGENT_WINDOW_MS
  )
  if (!byAgent) return null
  const answered = (entry: (typeof comments)[number]) =>
    entry.body.includes(OWNER_ANSWER) && Math.abs(Date.parse(entry.at) - at) <= AGENT_WINDOW_MS
  if (comments.some((entry) => byOwner(entry) && (Date.parse(entry.at) > at || answered(entry)))) {
    return null
  }
  return `${AGENT_REMOVED} \`${removed.label}\` on ${removed.at}; held until the owner comments`
}

/**
 * Reads `issue`'s label history and tells whether to hold it. A failed read fails open: no reason,
 * so the item starts as it did before this check, and a line for the pass's output.
 */
export async function ownerHold(
  github: Pick<GitHub, `labelHistory`>,
  issue: string,
): Promise<HoldCheck> {
  try {
    return { reason: heldReason(await github.labelHistory(issue)), line: null }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { reason: null, line: `label history of ${issue} not read: ${why.slice(0, 300)}` }
  }
}
