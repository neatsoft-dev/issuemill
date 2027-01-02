import type postgres from "postgres"
import {
  type AnswerKind,
  BLOCKED_REASON,
  type EngineWaiting,
  projectOf,
  type WaitingAnswer,
  type WaitingFailure,
  type WaitingRow,
} from "@domain/engine"
import { CARRIED_PREFIX, fromOldQueue } from "@server/engine-queue/carry-over.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { readDeletedGroupStops } from "@server/engine-settings/groups.ts"
import { isoTime } from "./days.ts"
import { choicesOf, decisionOf } from "./json.ts"
import { EMPTY_PROJECT_ALIASES, type ProjectAliases } from "./project-aliases.ts"

interface Triage {
  project: string
  key: string
  request: unknown
  deferred?: boolean
  whileStopped: boolean
  prerequisite?: string | null
}

/** The key and the exact request `waiting_triage` holds a row's disposition under. */
export function triageRequest(row: WaitingRow) {
  const { kind, issue, runId, title, reason, context, options } = row
  const choices = options.map(({ label, detail }) => [label, detail])
  return {
    key: row.ask ? `ask:${row.askId}` : `blocked:${issue}`,
    request: [kind, issue, runId, title, reason, context, choices],
  }
}

/** An open ask as read. */
export interface AskRecord {
  id: string
  project: string
  issue: string | null
  runId: string | null
  kind: string
  question: string
  options: unknown
  context: string
  url: string | null
  /** Who recorded it (`run:<id>`, `ask:…`, `github:…`, a bare run id in the old mirror). */
  source: string
  createdAt: Date
}

/** A blocked queue item as read. */
export interface BlockedRecord {
  issue: string
  title: string
  reason: string | null
  runId: string | null
  /** When its block began: `queue_items.blocked_at`, or `engine_queue.updated_at`. */
  blockedAt: Date
}

/** An ask push the old engine sent, as read from `engine_pushes`. */
export interface PushRecord {
  runId: string
  at: Date
}

/** A live answer (not undone) of this instance's `ask_answers`, as read. */
export interface AnswerRecord {
  id: string
  askId: string | null
  issue: string | null
  blockedSince: Date | null
  blockedReason: string | null
  kind: AnswerKind
  option: string | null
  note: string | null
  at: Date
  commentedAt?: Date | null
  appliedAt?: Date | null
}

/** The key a row and its answer share: the ask's id, or a blocked item's issue and since. */
export const rowKey = (askId: string | null, issue: string | null, since: Date | null): string =>
  askId !== null ? `ask:${askId}` : `blocked:${issue}@${since?.toISOString()}`

/**
 * Whether `answer`, a blocked item's, was given to the block `item` is in: the same issue, and the
 * reason the owner saw is the item's reason now or the carry-over's form of it, so an answer that
 * holds another time of the same block (stored before `blocked_at`, or given on the old queue's row)
 * stays in place. {@link readAnswers} reads by reason only answers the tick has not applied, so a
 * block after an applied Mark done waits unanswered. The tick's Mark done (`SAME_BLOCK` in
 * `engine-queue/answered.ts`) matches by the same rule; change them together.
 */
const sameReason = (answer: AnswerRecord, item: BlockedRecord): boolean =>
  answer.askId === null && answer.issue === item.issue && answer.blockedReason !== null &&
  (item.reason === answer.blockedReason ||
    item.reason === fromOldQueue({ status: `blocked`, reason: answer.blockedReason }))

/**
 * The live answers (not undone) of `asks`, by their ids, and of `blocked`, by each item's issue
 * and the `blockedAt` it was blocked at, or the reason it has ({@link sameReason}); no query when
 * both are empty. Only this instance's `ask_answers`, never the mirrored tables: the old engine
 * must not see an answer.
 */
export async function readAnswers(
  sql: postgres.Sql,
  asks: readonly { id: string }[],
  blocked: readonly { issue: string; blockedAt: Date; reason: string | null }[],
): Promise<AnswerRecord[]> {
  if (asks.length === 0 && blocked.length === 0) return []
  const askIds = asks.map((ask) => ask.id)
  const issues = blocked.map((item) => item.issue)
  const sinces = blocked.map((item) => item.blockedAt.toISOString())
  const reasons = blocked.map((item) => item.reason)
  return await sql<AnswerRecord[]>`
    SELECT id, ask_id AS "askId", issue, blocked_since AS "blockedSince",
      blocked_reason AS "blockedReason", kind, option_label AS "option", note,
      answered_at AS "at", commented_at AS "commentedAt", applied_at AS "appliedAt"
    FROM ask_answers ans
    WHERE undone_at IS NULL AND (ask_id = ANY(${askIds}::uuid[])
      OR EXISTS (
        SELECT FROM unnest(
          ${issues}::text[], ${sinces}::timestamptz[], ${reasons}::text[]
        ) AS b(issue, since, reason)
        WHERE b.issue = ans.issue AND (b.since = ans.blocked_since
          OR ans.applied_at IS NULL AND b.reason IN (
            ans.blocked_reason, ${CARRIED_PREFIX}::text || 'blocked: ' || ans.blocked_reason))))`
}

/**
 * When the first push of `pushes` for `runId` went out at or after `since`, or `null`: a push
 * before the row appeared was about an earlier ask of the same run.
 */
export function firstPushAt(
  pushes: readonly PushRecord[],
  runId: string | null,
  since: Date,
): string | null {
  let first: Date | null = null
  for (const push of pushes) {
    if (push.runId !== runId || push.at < since) continue
    if (first === null || push.at < first) first = push.at
  }
  return isoTime(first)
}

/** A `WaitingRow` built from an open ask, or `null` for an invalid decision. */
export function askWaitingRow(
  ask: AskRecord,
  pushedAt: string | null = null,
  answer: WaitingAnswer | null = null,
): WaitingRow | null {
  const decision = ask.kind === `decision`
    ? decisionOf(ask.question, ask.options, ask.context)
    : null
  if (ask.kind === `decision` && decision === null) return null
  // A GitHub question's options, parsed from its issue body, are offered as a decision's are.
  const choices = decision?.options ?? (ask.kind === `question` ? choicesOf(ask.options) : [])
  return {
    project: ask.project,
    kind: ask.kind,
    title: ask.question,
    url: ask.url,
    issue: ask.issue,
    runId: ask.runId,
    reason: decision ? `` : ask.context,
    options: choices,
    context: decision?.context ?? ``,
    since: ask.createdAt.toISOString(),
    ask: true,
    pushedAt,
    askId: ask.id,
    answer,
  }
}

/** Whether a waiting row is a decision whose first option approves something. */
export const isApprovalDecision = (row: Pick<WaitingRow, `kind` | `options`>): boolean =>
  row.kind === `decision` && /^approve\b/i.test(row.options[0]?.label ?? ``)

/**
 * Owner requests without agent failures, triaged requests or copies of the same step,
 * oldest first; asks come before blocked items of the same moment. A decision whose options are
 * not valid is left out. A blocked item is left out when its run has an own decision or action
 * listed; an `engine:ask` one (source `ask:`) does not stand for it. Of the same unanswered action
 * twice, the kept copy is an own action of a run holding a blocked item, else any own action, else
 * the oldest. Each row carries its first ask push ({@link firstPushAt}) and its live
 * answer from `answers`: an ask's by its id, a blocked item's by its issue and the `since` it was
 * blocked at or the reason it was blocked with ({@link sameReason}), so an item blocked again later
 * for another reason waits unanswered. Answered rows drop once `commentedAt` or `appliedAt` is set,
 * keeping `outside` rows and rows still holding a blocked item until `appliedAt` is set.
 */
export function waitingRows(
  asks: readonly AskRecord[],
  blocked: readonly BlockedRecord[],
  pushes: readonly PushRecord[] = [],
  answers: readonly AnswerRecord[] = [],
  triage: readonly Triage[] = [],
  stopped: ReadonlySet<string> = new Set(),
  ownerOf: (name: string) => string = (name) => name,
): WaitingRow[] {
  const shown = (answer: AnswerRecord | undefined): WaitingAnswer | null =>
    answer
      ? {
        id: answer.id,
        kind: answer.kind,
        option: answer.option,
        note: answer.note,
        at: answer.at.toISOString(),
      }
      : null
  const live = new Map(answers.map((answer) => [
    rowKey(answer.askId, answer.issue, answer.blockedSince),
    answer,
  ]))
  const rows: WaitingRow[] = []
  const matched = new Map<WaitingRow, AnswerRecord>()
  const asked = new Set<string>()
  // Asks raised with `engine:ask`: they stand for no blocked item and lose to an own copy.
  const raised = new Set<string>()
  for (const ask of asks) {
    const answer = live.get(rowKey(ask.id, null, null))
    const row = askWaitingRow(ask, firstPushAt(pushes, ask.runId, ask.createdAt), shown(answer))
    if (!row) continue
    if (ask.source.startsWith(`ask:`)) raised.add(ask.id)
    else if (ask.runId && (ask.kind === `decision` || ask.kind === `action`)) asked.add(ask.runId)
    if (answer) matched.set(row, answer)
    rows.push(row)
  }
  for (const item of blocked) {
    if (item.runId !== null && asked.has(item.runId)) continue
    const answer = live.get(rowKey(null, item.issue, item.blockedAt)) ??
      answers.find((entry) => sameReason(entry, item))
    const row: WaitingRow = {
      project: ownerOf(projectOf(item.issue, ``, ``)),
      kind: `blocked`,
      title: item.title,
      url: null,
      issue: item.issue,
      runId: item.runId,
      reason: item.reason ?? BLOCKED_REASON,
      options: [],
      context: ``,
      since: item.blockedAt.toISOString(),
      ask: false,
      pushedAt: firstPushAt(pushes, item.runId, item.blockedAt),
      askId: null,
      answer: shown(answer),
    }
    if (answer) matched.set(row, answer)
    rows.push(row)
  }
  const holding = new Set(blocked.map((item) => item.runId))
  // Drop answered rows once the tick has used their answer (after matching, before dedup).
  const open = rows.filter((row) => {
    const answer = matched.get(row)
    if (!answer || row.kind === `outside`) return true
    const holds = !row.ask ||
      (!raised.has(row.askId!) && row.runId !== null && holding.has(row.runId))
    return holds ? answer.appliedAt == null : answer.commentedAt == null && answer.appliedAt == null
  })
  const hidden = new Map(triage.map(({ project, key, request, ...disposition }) => [
    JSON.stringify([project, key, request]),
    disposition,
  ]))
  // Rows hidden only while the manual issue at this URL is listed with them.
  const behind = new Map<WaitingRow, string>()
  const triaged = open.filter((row) => {
    const { project, kind, title, reason } = row
    if (row.answer || kind === `outside`) return true
    if (kind === `gate-failed`) {
      return title.startsWith(`Which change should resolve the repeated review finding`)
    }
    if (kind === `no-green-check`) {
      return title.startsWith(`Approve the CI run for `) || title.startsWith(`Get approval for `)
    }
    const approval = isApprovalDecision(row)
    if (stopped.has(project) && !approval) {
      if (kind === `action` && /^The dispatcher (queued|resumed)\b/.test(title)) return false
      if (kind === `decision` && title.startsWith(`Should the background lead build `)) return false
    }
    if (kind === `blocked` && /^(failed|timeout|budget|turns): no answer$/.test(reason)) {
      return false
    }
    const { key, request } = triageRequest(row)
    const match = hidden.get(JSON.stringify([project, key, request]))
    if (!match) return true
    const keep = match.whileStopped ? !stopped.has(project) : approval && !match.deferred
    if (keep || !match.prerequisite) return keep
    behind.set(row, match.prerequisite)
    return true
  })
  const manualUrls = new Set(
    triaged.flatMap((row) => row.kind === `manual` && !row.answer && row.url ? [row.url] : []),
  )
  const candidates = triaged.filter((row) => !manualUrls.has(behind.get(row) ?? ``))
  // A manual issue is the stable copy. Two runs may ask for exactly the same action.
  const step = ({ project, issue, title }: WaitingRow) => JSON.stringify([project, issue, title])
  const manual = new Map(
    candidates.filter((row) => row.kind === `manual`).map((row) => [step(row), row.reason]),
  )
  // Of the same action twice, the copy whose Mark done releases the issue: an own action of a run
  // that holds a blocked item, then any own action, then an `engine:ask` one.
  const rank = (row: WaitingRow) =>
    raised.has(row.askId!) ? 0 : row.runId && holding.has(row.runId) ? 2 : 1
  const actionKey = (row: WaitingRow) => JSON.stringify([step(row), row.reason])
  const actions = new Map<string, WaitingRow>()
  for (const row of candidates) {
    if (row.answer || !row.issue || row.kind !== `action`) continue
    const kept = actions.get(actionKey(row))
    if (!kept || rank(row) > rank(kept)) actions.set(actionKey(row), row)
  }
  return candidates.filter((row) => {
    if (row.answer || !row.issue || (row.kind !== `action` && row.kind !== `blocked`)) return true
    const reason = manual.get(step(row))
    if (
      reason !== undefined &&
      (!row.reason || row.reason === BLOCKED_REASON || row.reason === reason)
    ) {
      return false
    }
    return row.kind === `blocked` || actions.get(actionKey(row)) === row
  }).sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
}

/**
 * What waits on the owner, of `project` when given, and how fresh the engine's last GitHub check
 * of those repositories is; when `sees` is given, of the projects it lets through only, the
 * check's time included. An ask is open while it is not closed, except a run's decision whose
 * queue item is no longer blocked by that run: the old engine closes those on its next tick and
 * hides them until then. The old engine is switched off, so its GitHub asks are left out: the new
 * engine's own open GitHub asks (sourced `github:`) stand for them, and its `waiting_checks` say
 * how fresh they are. Of its other asks, a run's open action is listed, so the
 * owner can mark it done, and a run's open decision only while its item is blocked on that run.
 * Injection reports are never listed on "Needs you". An
 * open ask raised by `engine:ask`, inside a run (sourced `ask:<run id>`) or outside one
 * (`ask:session:<ask id>`, older rows `ask:session`), is listed too. A mirrored ask whose id is also in
 * `asks` is read from `asks` only, which holds the answer the tick applies: it shows once, and not
 * at all while its `asks` row is closed or filtered out. Blocked items of a
 * live project (a `queue_projects` row not in shadow) come from the new engine's `queue_items`
 * (status blocked); those of any other project from the old engine's frozen `engine_queue`, never
 * both. A project's asks are those of its `project` column, its blocked items those of its
 * `queue_items` project or of its old issues' repository, and its checks those of a repository
 * with its name; another project's ask never hides this project's blocked item.
 */
export async function readWaiting(
  sql: postgres.Sql,
  project: string | null = null,
  sees?: (project: string) => boolean,
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<EngineWaiting> {
  const target = project === null ? null : aliases.ownerOf(project)
  const mine = (name: string) => {
    const owner = aliases.ownerOf(name)
    return (target === null || owner === target) && (sees === undefined || sees(owner))
  }
  const mirrored = await sql<AskRecord[]>`
    SELECT a.id, a.project, a.issue, a.run_id AS "runId", a.kind, a.question, a.options, a.context, a.url,
      a.source, a.created_at AS "createdAt"
    FROM engine_asks a
    WHERE a.closed_at IS NULL AND a.source NOT LIKE 'github:%' AND a.kind <> 'injection'
      AND NOT EXISTS (SELECT 1 FROM asks o WHERE o.id = a.id)
      AND NOT (a.kind = 'decision' AND a.source = a.run_id::text
      AND NOT EXISTS (SELECT 1 FROM engine_queue q WHERE q.issue = a.issue
        AND q.run_id = a.run_id AND q.status = 'blocked'))
    ORDER BY a.created_at, a.id`
  const own = await sql<AskRecord[]>`
    SELECT a.id, a.project, a.issue, a.run_id AS "runId", a.kind, a.question, a.options, a.context, a.url,
      a.source, a.created_at AS "createdAt"
    FROM asks a
    WHERE a.closed_at IS NULL AND a.kind <> 'injection'
      AND (a.source LIKE 'github:%' OR a.source LIKE 'ask:%'
      OR (a.kind = 'action' AND a.source = 'run:' || a.run_id::text)
      OR (a.kind = 'decision' AND a.source = 'run:' || a.run_id::text
        AND EXISTS (SELECT 1 FROM queue_items q WHERE q.run_id = a.run_id
          AND q.status = ${QueueStatus.Blocked})))
    ORDER BY a.created_at, a.id`
  const asks = [...mirrored, ...own]
    .filter((row) => mine(row.project))
    .map((row) => ({ ...row, project: aliases.ownerOf(row.project) }))
  const projects = await sql<{ project: string; live: boolean; stopped: boolean }[]>`
    SELECT project, shadow IS FALSE AS live, s.project IS NOT NULL AS stopped
    FROM queue_projects FULL JOIN project_stops s USING (project)`
  const live = new Set(projects.filter((p) => p.live).map((p) => p.project))
  const stopped = new Set(projects.filter((p) => p.stopped).map((p) => p.project))
  for (const project of (await readDeletedGroupStops(sql)).keys()) stopped.add(project)
  // A live project's blocked items come from the new engine's queue only, any other project's
  // from the old engine's frozen one only.
  const blocked = await sql<(BlockedRecord & { project: string; own: boolean })[]>`
    SELECT issue, title, reason, run_id AS "runId", blocked_at AS "blockedAt", project, TRUE AS own
    FROM queue_items WHERE status = ${QueueStatus.Blocked}
    UNION ALL
    SELECT issue, title, reason, run_id, updated_at, '', FALSE
    FROM engine_queue WHERE status = 'blocked'
    ORDER BY "blockedAt", issue`
    .then((rows) =>
      rows.flatMap(({ project: column, own, ...row }) => {
        const name = aliases.ownerOf(own ? column : projectOf(row.issue, ``, ``))
        return live.has(name) === own && mine(name) ? [row] : []
      })
    )
  const checks = await sql<{ repo: string; checkedAt: Date; error: string | null }[]>`
    SELECT repo, checked_at AS "checkedAt", error FROM waiting_checks ORDER BY repo`
    .then((rows) => rows.filter((row) => mine(row.repo.split(`/`)[1] ?? ``)))
  const runIds = [...new Set([...asks, ...blocked].flatMap((row) => row.runId ? [row.runId] : []))]
  // The old engine writes `ask` for a push that says a decision waits on the owner.
  const pushes = runIds.length === 0 ? [] : await sql<PushRecord[]>`
    SELECT run_id AS "runId", at FROM engine_pushes
    WHERE kind = 'ask' AND run_id = ANY(${runIds}::uuid[])`
  const answers = await readAnswers(sql, asks, blocked)
  const keys = [...asks.map((a) => `ask:${a.id}`), ...blocked.map((b) => `blocked:${b.issue}`)]
  const triage = keys.length === 0 ? [] : await sql<Triage[]>`
    SELECT project, row_key AS key, request, disposition = 'deferred' AS deferred,
           while_stopped AS "whileStopped", prerequisite
    FROM waiting_triage WHERE row_key = ANY(${keys}::text[])`
  const failures: WaitingFailure[] = checks.flatMap((row) =>
    row.error ? [{ repo: row.repo, at: row.checkedAt.toISOString(), error: row.error }] : []
  )
  const newest = checks.reduce<Date | null>(
    (max, row) => max === null || row.checkedAt > max ? row.checkedAt : max,
    null,
  )
  return {
    rows: waitingRows(asks, blocked, pushes, answers, triage, stopped, aliases.ownerOf),
    checkedAt: isoTime(newest),
    failures,
  }
}
