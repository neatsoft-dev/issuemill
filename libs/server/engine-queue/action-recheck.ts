/**
 * The recovery sweep's recheck of the owner's visible requests (docs/engine-asks.md, "Inbox
 * triage"). A request's text is untrusted model output, so each rule accepts a few exact shapes
 * and anything else stays visible. It writes `waiting_triage` only: never an answer, an ask,
 * GitHub or a queue hold.
 */
import type postgres from "postgres"
import type { WaitingRow } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readWaiting, triageRequest } from "@server/engine-overview/waiting.ts"
import { readDeletedGroupStops } from "@server/engine-settings/groups.ts"
import { ownerRepo } from "@server/engine-settings/install.ts"
import type { GitHub, PrState } from "./github.ts"
import { QueueStatus } from "./queue.ts"

/** The longest request the rules read, in characters. */
const TEXT_MAX = 2_000

/** A pull request URL, `owner/repo#n` or `#n`, with the `PR ` before it. */
const REF =
  /(?:\bPR )?(?:https:\/\/github\.com\/([\w.-]{1,100}\/[\w.-]{1,100})\/pull\/(\d{1,9})(?![\w/#?-])|(?<![\w/.#-])([\w.-]{1,100}\/[\w.-]{1,100})?#(\d{1,9})(?![\w-]))/g
/** Stands for one {@link REF} while a sentence is matched. */
const MARK = `§`
const NAME = String.raw`\p{Lu}[\p{L}'-]{0,30}(?: \p{Lu}[\p{L}'-]{0,30})?`
const WHERE = String.raw`(?: (?:on|in|via) (?:chat|Slack|#[a-zA-Z][\w-]{0,60}(?: \(Slack\))?))?`
const MERGE = String.raw`(?:review and )?merge`
/** The whole sentences that only forward a pull request. */
const FORWARDS = [
  `(?:Send|Forward) ${MARK} to ${NAME}${WHERE}(?: for (?:him|her|them) to ${MERGE}(?: it)?)?`,
  `${MARK} is ready for ${NAME} to ${MERGE}`,
  `(?:Send|Forward|Share) (?:him|her|them) the link${WHERE}: ${MARK}`,
].map((shape) => new RegExp(`^${shape}$`, `u`))

const sentences = (text: string) =>
  text.split(/(?<=[.!?;])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

/**
 * The one pull request of `repo` that `text` only asks to forward, as `owner/repo#n`, or `null`.
 * Every sentence must be a forwarding shape, and all must name the same pull request.
 */
export function forwardedPr(text: string, repo: string): string | null {
  if (text.length > TEXT_MAX || text.includes(MARK)) return null
  const named = new Set<string>()
  const marked = text.replace(REF, (_, urlRepo, urlNumber, refRepo, refNumber) => {
    named.add(`${(urlRepo ?? refRepo ?? repo).toLowerCase()}#${urlNumber ?? refNumber}`)
    return MARK
  })
  const [pr, ...others] = named
  if (!pr || others.length || !pr.startsWith(`${repo.toLowerCase()}#`)) return null
  const only = sentences(marked).every((sentence) =>
    FORWARDS.some((shape) => shape.test(sentence.replace(/\.$/, ``)))
  )
  return only ? `${repo}#${pr.split(`#`)[1]}` : null
}

const FULL_REF = String.raw`(?:[\w.-]{1,100}/[\w.-]{1,100})?#\d{1,9}`
const BLOCKED_ON = new RegExp(
  `^${FULL_REF} cannot move until (${FULL_REF}) is done` +
    String.raw`(?:, and that needs (?:(?!\band\b|\bthen\b)[^.,;:!?\n])+)?\.?$`,
)
const TRACKED_IN = new RegExp(`^(?:This is )?(?:already )?[Tt]racked in (${FULL_REF})\\.$`)

/**
 * The issue `text` only points at, as `owner/repo#n` (`#n` is one of `repo`), or `null` when the
 * text is more than a pointer: a sentence after it, or "also" or "separately" anywhere.
 */
export function pointedIssue(text: string, repo: string): string | null {
  if (text.length > TEXT_MAX || /\b(?:also|separately)\b/i.test(text)) return null
  const whole = text.trim()
  const ref = BLOCKED_ON.exec(whole)?.[1] ??
    TRACKED_IN.exec(sentences(whole).at(-1) ?? ``)?.[1]
  if (!ref) return null
  return ref.startsWith(`#`) ? `${repo}${ref}` : ref
}

const OUTSIDER = String.raw`(?:maintainer|customer|workflow[- ]owner)`
/** Someone outside, with an optional word before and a name in brackets after. */
const WHO = String.raw`(?:an?|the) (?:\p{L}{1,30} )?${OUTSIDER}(?: \([^()]{1,200}\))?`
/** A first sentence that asks someone outside to approve, merge or apply. */
const HANDOFF = new RegExp(
  `^(?:Ask ${WHO}${WHERE} to (?:approve|merge|apply)` +
    String.raw`|(?:Post|Send|Forward) a (?:[\w-]{1,30} )?summary\b.* ` +
    `(?:for ${WHO} to (?:approve|merge|apply)|to request ${OUTSIDER} approval))\\b`,
  `u`,
)
/** How a later sentence that asks the owner for nothing of its own starts. */
const NOT_AN_ORDER =
  /^(?:(?:After|Once|When|If|Suggested|The|This|It|CI|PR)\b|(?:[\w.-]+\/[\w.-]+)?#\d)/
/** The owner, who is not a workflow owner. */
const OWNER = /(?<!workflow[- ])\bowner\b|\byou(?:rs?)?\b/i
/** A word for something only the owner holds or can do. */
const OWNER_ONLY =
  /(?<![a-z])(?:credentials?|passwords?|passphrase|keys?|secrets?|tokens?|sign(?:ing)?[\s-]?in|log(?:ging)?[\s-]?in|rotat(?:e|es|ing|ion)|pay(?:s|ing|ment|ments)?|invoices?|devices?|phones?|2fa|otp)(?![a-z])/i

/**
 * Whether `text` only asks someone outside to approve, merge or apply something: its first
 * sentence asks them, no later one is an order, and nothing outside quotes names the owner.
 */
export function outsideHandoff(text: string): boolean {
  if (text.length > TEXT_MAX) return false
  // A quoted message is what to send, not a step: it keeps only the end of its last sentence.
  const unquoted = text.replace(/"([^"]*)"/g, (_, quote) => `q${/[.!?]$/.exec(quote)?.[0] ?? ``}`)
  if (unquoted.includes(`"`) || OWNER.test(unquoted) || OWNER_ONLY.test(unquoted)) return false
  const [first, ...rest] = sentences(unquoted)
  return !!first && HANDOFF.test(first) && rest.every((sentence) => NOT_AN_ORDER.test(sentence))
}

/** What the rules need to know beside the row. */
export interface RecheckContext {
  /** The registered repository of a project, `owner/repo`. */
  repoOf: (project: string) => string
  stopped: ReadonlySet<string>
  /** Runs a queue item is blocked on, or may be once the run ends: the action stands for it. */
  blockedRuns: ReadonlySet<string>
  /** The visible, unanswered `manual` rows. */
  manual: readonly WaitingRow[]
  states: ReadonlyMap<string, PrState | Error>
}

/** What `waiting_triage` records for a row. */
export interface Disposition {
  disposition: `completed` | `deferred` | `repeated`
  reason: string
  whileStopped: boolean
  prerequisite: string | null
}

/** The text of an unanswered `action` or `blocked` row, or `null` for any other row. */
function requestText(row: WaitingRow): string | null {
  if (row.answer) return null
  if (row.kind === `blocked`) return row.reason
  // An action with more than its own line may ask for more, so it stays.
  return row.kind === `action` && !row.reason && !row.context ? row.title : null
}

/** The pull request whose merge would complete `row`, or `null`. */
export function completingPr(
  row: WaitingRow,
  { repoOf, blockedRuns }: Pick<RecheckContext, `repoOf` | `blockedRuns`>,
): string | null {
  const text = requestText(row)
  if (text === null || row.kind !== `action`) return null
  if (row.runId && blockedRuns.has(row.runId)) return null
  return forwardedPr(text, repoOf(row.project))
}

/** What the rules decide about `row`, or `null` to leave it visible. */
export function recheckRow(row: WaitingRow, context: RecheckContext): Disposition | null {
  const text = requestText(row)
  if (text === null) return null
  const pr = completingPr(row, context)
  if (pr && context.states.get(pr) === `merged`) {
    return {
      disposition: `completed`,
      reason: `${pr} merged`,
      whileStopped: false,
      prerequisite: null,
    }
  }
  if (context.stopped.has(row.project) && outsideHandoff(text)) {
    return {
      disposition: `deferred`,
      reason: `an outside handoff while ${row.project} is stopped`,
      whileStopped: true,
      prerequisite: null,
    }
  }
  const ref = pointedIssue(text, context.repoOf(row.project))?.toLowerCase()
  if (!ref) return null
  const [repo, number] = ref.split(`#`)
  const manual = context.manual.find((m) => {
    const issue = m.issue?.toLowerCase()
    // A renamed repository's issue carries its new name, a text the project's registered one.
    return issue === ref ||
      (issue?.split(`#`)[1] === number && context.repoOf(m.project).toLowerCase() === repo)
  })
  if (!manual?.url) return null
  return {
    disposition: `repeated`,
    reason: `covered by the manual issue ${manual.issue}`,
    whileStopped: false,
    prerequisite: manual.url,
  }
}

/** What a recheck reads and writes. */
export interface RecheckDeps {
  sql: postgres.Sql
  github: GitHub
  log: (line: string) => void
}

/**
 * Records a disposition for each visible request the rules recognise. Looks up only the pull
 * requests a forwarding request names; a failed lookup keeps the request. Never replaces a
 * person's unconditional disposition of the same request.
 */
export async function recheckActions({ sql, github, log }: RecheckDeps, signal: AbortSignal) {
  const { rows } = await readWaiting(sql)
  const added = await sql<{ name: string; repo: string | null }[]>`
    SELECT name, repo FROM projects_added`
  const repos = new Map(added.map(({ name, repo }) => [name, repo]))
  const repoOf = (project: string) => repos.get(project) ?? ownerRepo(project)
  const stops = await sql<{ project: string }[]>`SELECT project FROM project_stops`
  const deleted = await readDeletedGroupStops(sql)
  const runIds = rows.flatMap((row) => row.runId ? [row.runId] : [])
  const blocked = await sql<{ runId: string }[]>`
    SELECT run_id AS "runId" FROM queue_items
    WHERE status IN (${QueueStatus.Claimed}, ${QueueStatus.Blocked})
      AND run_id = ANY(${runIds}::uuid[])
    UNION SELECT run_id FROM engine_queue
    WHERE status = 'blocked' AND run_id = ANY(${runIds}::uuid[])`
  const blockedRuns = new Set(blocked.map((item) => item.runId))
  const prs = [...new Set(rows.flatMap((row) => completingPr(row, { repoOf, blockedRuns }) ?? []))]
  let states = new Map<string, PrState | Error>()
  if (prs.length) {
    try {
      states = await github.prStates(prs)
    } catch {
      log(`recovery: could not read ${prs.length} handed-off PR(s)`)
    }
  }
  const context: RecheckContext = {
    repoOf,
    stopped: new Set([...stops.map((stop) => stop.project), ...deleted.keys()]),
    blockedRuns,
    manual: rows.filter((row) => row.kind === `manual` && !row.answer),
    states,
  }
  let written = 0
  for (const row of rows) {
    if (signal.aborted) break
    const decided = recheckRow(row, context)
    if (!decided) continue
    const { key, request } = triageRequest(row)
    const { disposition, reason, whileStopped, prerequisite } = decided
    const result = await sql`
      INSERT INTO waiting_triage AS t
        (project, row_key, request, disposition, while_stopped, reason, prerequisite)
      VALUES (${row.project}, ${key}, ${sql.json(request)}, ${disposition}, ${whileStopped},
        ${reason}, ${prerequisite})
      ON CONFLICT (project, row_key) DO UPDATE SET request = excluded.request,
        disposition = excluded.disposition, while_stopped = excluded.while_stopped,
        reason = excluded.reason, prerequisite = excluded.prerequisite
      WHERE t.request <> excluded.request OR t.while_stopped OR t.prerequisite IS NOT NULL`
    written += result.count
  }
  await announceEngineChange(sql, written)
}
