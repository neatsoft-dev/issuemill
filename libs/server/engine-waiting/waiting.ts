/**
 * The tick's GitHub read for "Waiting on you" (docs/engine-waiting.md), ported from the old
 * engine's `checkWaiting` (`src/waiting.ts`) and its mirror into asks (`src/asks.ts`). It reads
 * each repository at most every {@link WAITING_EVERY_MS} into `waiting`, mirrors the rows into
 * `asks` and closes the run decisions whose item moved on. It never throws: every failure becomes
 * a line of {@link WaitingOutcome.errors}. Nothing here writes to GitHub.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DETAIL_MAX, LABEL_MAX } from "@domain/engine"
// The asks entry point loads answers.ts, which imports this module through settings and gate-sweep.
import { clipQuestion } from "@server/engine-asks/ask.ts"
import {
  type GitHub,
  readRepos,
  WAITING_ISSUES_LIMIT,
  WAITING_PULLS_LIMIT,
  type WaitingPull,
} from "@server/engine-queue/github.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readProjectChecks } from "@server/engine-settings/checks.ts"
import { install, ownerRepo } from "@server/engine-settings/install.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import {
  CI_APPROVAL,
  classify,
  HEAD_APPROVAL,
  refOfUrl,
  REVIEW_QUESTION,
  type WaitingItem,
} from "./classify.ts"

/** The tick reads GitHub at most this often. */
export const WAITING_EVERY_MS = 10 * 60_000

/** The longest error kept for a repository, in characters. */
const ERROR_MAX = 300

/** What the read needs: the tick's own deps. */
export interface WaitingDeps {
  sql: postgres.Sql
  github: GitHub
}

/** What one call did, for the tick's output. */
export interface WaitingOutcome {
  /** Whether it read GitHub: false when the last read is under 10 minutes old or still running. */
  read: boolean
  /** The repositories whose read succeeded, a cut list included. */
  repos: number
  /** The items those reads found waiting. */
  rows: number
  /** GitHub asks opened, opened again or given new options or reason. */
  opened: number
  /** GitHub asks closed: their item left, or its project is no longer read. */
  closed: number
  /**
   * Run decisions and actions closed because their item moved on ({@link closeStaleDecisions}),
   * and red-CI actions closed because their PR left the open list ({@link closeGoneRedActions}).
   */
  stale: number
  /** One line per cut list pair, failed read or failed step. */
  errors: string[]
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * The read, then {@link closeStaleDecisions}, as of `now`. The read is skipped when the newest
 * `waiting_checks.checked_at` is under {@link WAITING_EVERY_MS} old, or while another call holds
 * its session lock. Each repository's read writes the rows that differ, mirrors them into `asks` and
 * records its check time and any cut list, in one transaction; a failed read records its error and
 * keeps its old rows. Rows, checks and open GitHub asks of repositories no longer read go. A call that changed
 * rows sends one `engine_change` hint at the end, after every write committed; an unchanged re-read
 * or a new check time alone sends none. Never throws.
 */
export async function checkWaiting(deps: WaitingDeps, now: Date): Promise<WaitingOutcome> {
  const out: WaitingOutcome = {
    read: false,
    repos: 0,
    rows: 0,
    opened: 0,
    closed: 0,
    stale: 0,
    errors: [],
  }
  const total = { changed: 0 }
  let lock: postgres.ReservedSql | undefined
  try {
    // A session lock on a connection of its own: it is held across the GitHub calls, outside any
    // transaction, so two overlapping ticks never read GitHub twice.
    lock = await deps.sql.reserve()
    const [{ locked }] = await lock<{ locked: boolean }[]>`
      SELECT pg_try_advisory_lock(hashtext('engine-waiting:' || current_schema())) AS locked`
    if (locked) {
      try {
        await readAll(deps, now, out, total)
      } finally {
        await lock`SELECT pg_advisory_unlock(hashtext('engine-waiting:' || current_schema()))`
      }
    }
  } catch (error) {
    out.errors.push(`waiting: ${message(error)}`)
  } finally {
    lock?.release()
  }
  try {
    const stale = await closeStaleDecisions(deps.sql, now)
    out.stale += stale
    total.changed += stale
  } catch (error) {
    out.errors.push(`waiting: could not close stale decisions: ${message(error)}`)
  }
  try {
    await announceEngineChange(deps.sql, total.changed)
  } catch (error) {
    out.errors.push(`waiting: could not announce the change: ${message(error)}`)
  }
  return out
}

/**
 * Read queue projects first, then added projects and tooling repositories. An added project's
 * full repository takes precedence because asks are grouped by project name alone.
 */
async function waitingRepos(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ project: string; repo: string | null }[]>`
    SELECT coalesce(q.project, a.name) AS project, a.repo
    FROM queue_projects q FULL JOIN projects_added a ON a.name = q.project
    ORDER BY q.project NULLS LAST, a.name`
  const repos = rows.map(({ project, repo }) => repo ?? ownerRepo(project))
  return [...new Set([...repos, ...install().toolingRepos])]
}

const projectOf = (repo: string) => repo.split(`/`)[1]

/** The gated read of every repository, counted into `out`; throws on a database failure. */
async function readAll(
  deps: WaitingDeps,
  now: Date,
  out: WaitingOutcome,
  total: { changed: number },
): Promise<void> {
  const { sql, github } = deps
  const [{ last }] = await sql<{ last: Date | null }[]>`
    SELECT MAX(checked_at) AS last FROM waiting_checks`
  if (last && now.getTime() - last.getTime() < WAITING_EVERY_MS) return
  out.read = true
  const repos = await waitingRepos(sql)
  const reads = readRepos(repos, async (repo) => ({
    issues: await github.waitingIssues(repo),
    pulls: await github.waitingPulls(repo),
  }))
  for await (const [repo, result] of reads) {
    const project = projectOf(repo)
    try {
      if (result.status === `rejected`) throw result.reason
      const { issues, pulls } = result.value
      const lists = []
      if (issues.length > WAITING_ISSUES_LIMIT) lists.push(`issues`)
      if (pulls.length > WAITING_PULLS_LIMIT) lists.push(`pull requests`)
      const cut = lists.length ? `cut ${lists.join(` and `)}` : null
      // The extra PR only signals truncation. Recheck known missing PRs by number, including
      // those whose only remaining record is an old ask. A failed read leaves the project intact.
      const visible = pulls.slice(0, WAITING_PULLS_LIMIT)
      if (pulls.length > WAITING_PULLS_LIMIT) {
        const known = await sql<{ url: string }[]>`
          SELECT url FROM waiting WHERE project = ${project}
          UNION SELECT url FROM asks WHERE project = ${project} AND closed_at IS NULL
            AND source LIKE 'github:%'
          UNION SELECT 'https://github.com/' || replace(h.pr, '#', '/pull/')
            FROM ci_red_heads h JOIN asks a ON a.issue = h.item
            WHERE a.project = ${project} AND a.closed_at IS NULL AND a.kind = 'action'`
        const listed = new Set(visible.map((pr) => pr.url))
        for (const { url } of known) {
          if (!url?.startsWith(`https://github.com/${repo}/pull/`) || listed.has(url)) continue
          const ref = refOfUrl(url)
          if (!ref) continue
          const pr = await github.waitingPull(ref)
          if (pr.url !== url || !pr.state) throw new Error(`incomplete PR read for ${ref}`)
          if (pr.state === `OPEN`) visible.push(pr)
        }
      }
      const rows = classify(
        project,
        issues.slice(0, WAITING_ISSUES_LIMIT),
        visible,
        now.getTime(),
        await readProjectChecks(sql, project),
      )
      // A question asked again has a new label time. Read here, as no `gh` call runs inside the
      // transaction, and only for an answered ask.
      for (const row of rows) {
        const label = ASK_LABELS[row.kind]
        if (!label || !(await newestAsk(sql, row))?.answeredAt) continue
        const since = await github.labelledSince(refOfUrl(row.url)!, label)
        row.asked = new Date(since).toISOString()
      }
      const synced = await sql.begin(async (tx) => {
        const changed = await saveWaiting(tx, project, rows)
        const complete = issues.length <= WAITING_ISSUES_LIMIT
        const synced = await syncGithubAsks(tx, project, rows, now, complete)
        const gone = await closeGoneRedActions(
          tx,
          repo,
          visible,
          now,
          pulls.length > WAITING_PULLS_LIMIT,
        )
        const check = await saveCheck(tx, repo, now, cut)
        return { ...synced, gone, changed: changed + check }
      })
      total.changed += synced.opened + synced.closed + synced.gone + synced.changed
      if (cut) out.errors.push(`waiting: ${repo}: ${cut}`)
      out.opened += synced.opened
      out.closed += synced.closed
      out.stale += synced.gone
      out.repos++
      out.rows += rows.length
    } catch (error) {
      const text = message(error).slice(0, ERROR_MAX)
      total.changed += await saveCheck(sql, repo, now, text)
      out.errors.push(`waiting: could not read ${repo}: ${text}`)
    }
  }
  const projects = repos.map(projectOf)
  total.changed += (await sql`DELETE FROM waiting WHERE project <> ALL(${projects}::text[])`).count
  total.changed += (await sql`DELETE FROM waiting_checks WHERE repo <> ALL(${repos}::text[])`).count
  const closed = await closeGithubAsksOutside(sql, projects, now)
  out.closed += closed
  total.changed += closed
}

/** A `waiting` row without its project, as a read writes it. */
interface WaitingRow {
  kind: string
  title: string
  url: string
  reason: string
  author: string
  since: Date
}

const rowKey = (row: WaitingRow) =>
  JSON.stringify([row.kind, row.title, row.url, row.reason, row.author, row.since.getTime()])

/**
 * Makes `project`'s `waiting` rows those of `items`, the first one of each URL. A row that stays the
 * same in every column is not written. A second save of the project waits until the first one's
 * transaction ends, so it compares against what that one wrote. Answers how many rows it deleted and
 * inserted.
 */
async function saveWaiting(
  tx: postgres.TransactionSql,
  project: string,
  items: readonly WaitingItem[],
): Promise<number> {
  // `checkWaiting`'s session lock is lost with its connection, while the save goes on.
  await tx`SELECT pg_advisory_xact_lock(
    hashtext('engine-waiting-save:' || current_schema() || ':' || ${project}))`
  const wanted = new Map<string, WaitingRow>()
  for (const { kind, title, url, reason, author, since } of items) {
    if (wanted.has(url)) continue
    wanted.set(url, { kind, title, url, reason, author, since: new Date(since) })
  }
  const before = await tx<WaitingRow[]>`
    SELECT kind, title, url, reason, author, since FROM waiting WHERE project = ${project}`
  const gone: string[] = []
  for (const row of before) {
    const now = wanted.get(row.url)
    if (now && rowKey(now) === rowKey(row)) wanted.delete(row.url)
    else gone.push(row.url)
  }
  if (gone.length) {
    await tx`DELETE FROM waiting WHERE project = ${project} AND url = ANY(${gone}::text[])`
  }
  for (const row of wanted.values()) await tx`INSERT INTO waiting ${tx({ project, ...row })}`
  return gone.length + wanted.size
}

/**
 * Stores `repo`'s check. Answers 1 when its `error` changed (a missing row has none) and 0 when
 * only its time did: the page reads the error, a new time alone is no news.
 */
async function saveCheck(
  sql: postgres.Sql | postgres.TransactionSql,
  repo: string,
  now: Date,
  error: string | null,
): Promise<number> {
  const [{ changed }] = await sql<{ changed: boolean }[]>`
    WITH old AS (SELECT error FROM waiting_checks WHERE repo = ${repo}),
    saved AS (
      INSERT INTO waiting_checks (repo, checked_at, error)
      VALUES (${repo}, ${now}, ${error}::text)
      ON CONFLICT (repo) DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error
      RETURNING 1)
    SELECT (SELECT error FROM old) IS DISTINCT FROM ${error}::text AS changed FROM saved`
  return changed ? 1 : 0
}

/** A row's options, each label and detail cut to what an ask's option holds. */
const optionsOf = (row: WaitingItem) =>
  row.options.map((option) => ({
    label: option.label.slice(0, LABEL_MAX),
    detail: option.detail.slice(0, DETAIL_MAX),
  }))

/** An ask's context: what the issue's body asks ({@link WaitingItem.text}), then the reason line. */
export const contextOf = (row: WaitingItem): string =>
  row.text === `` ? row.reason : `${row.text}\n\n${row.reason}`

/** The label that makes an issue's row of each kind, whose time tells a new question apart. */
const ASK_LABELS: Partial<Record<WaitingItem[`kind`], string>> = {
  question: `needs-decision`,
  manual: `manual`,
}

const sourceOf = (row: WaitingItem) => `github:${row.kind}:${row.url}`

const questionOf = (row: WaitingItem) =>
  clipQuestion(
    row.kind === `gate-failed` || row.kind === `no-green-check` ? row.reason : row.title,
  )

/**
 * The newest ask of `row`'s item, kind and question, whichever episode it is (a source that is
 * `github:<kind>:<url>` or starts with that and `@`), and when the owner answered it, `null` while
 * he has not. An undone answer is no answer.
 */
async function newestAsk(sql: postgres.Sql | postgres.TransactionSql, row: WaitingItem) {
  const base = sourceOf(row)
  const [ask] = await sql<{ source: string; answeredAt: Date | null }[]>`
    SELECT a.source, coalesce(
      (SELECT w.answered_at FROM ask_answers w WHERE w.ask_id = a.id AND w.undone_at IS NULL
        ORDER BY w.answered_at DESC LIMIT 1), a.answered_at) AS "answeredAt"
    FROM asks a
    WHERE a.kind = ${row.kind} AND a.question = ${questionOf(row)}
      AND (a.source = ${base} OR starts_with(a.source, ${`${base}@`}))
    ORDER BY a.id DESC LIMIT 1`
  return ask
}

/**
 * Mirror `project`'s current GitHub rows into `asks`, as the old engine's `syncGithubAsks` does:
 * a new row opens an ask sourced `github:<kind>:<url>`, one that went and came back while
 * unanswered opens again. A row asked ({@link WaitingItem.asked}) after the owner answered the
 * newest such ask opens a new one, sourced `github:<kind>:<url>@<asked time>`. A GitHub PR ask
 * missing from `rows` closes; an issue's ask closes only when `complete`, meaning the issue list
 * was not cut.
 * An unanswered ask takes the row's current options and context. An ask the owner answered stays
 * as it is: one answered on GitHub (`answered_at`) or on Now (a live, not undone `ask_answers`
 * row) neither opens again nor takes new options or context. An ask that would stay as it is is
 * neither written nor locked, so a second identical read writes nothing. Answers how many asks it
 * opened or changed, and how many it closed.
 *
 * `sql` is a transaction: an ask that would change stays locked until it ends, and `answerRow`
 * takes the same lock, so an answer lands before the change or is judged against it. An ask it did
 * not lock it never updates: after an Undo that lands meanwhile, the next read does. The caller
 * lets one sync of a project run at a time ({@link saveWaiting}'s lock).
 */
export async function syncGithubAsks(
  sql: postgres.TransactionSql,
  project: string,
  rows: readonly WaitingItem[],
  at: Date,
  complete: boolean,
): Promise<{ opened: number; closed: number }> {
  const keep = new Set<string>()
  let opened = 0
  for (const row of rows) {
    if (
      (row.kind === `no-green-check` && !row.reason.startsWith(CI_APPROVAL) &&
        !row.reason.startsWith(HEAD_APPROVAL)) ||
      (row.kind === `gate-failed` && !row.reason.startsWith(REVIEW_QUESTION))
    ) continue
    const newest = await newestAsk(sql, row)
    const again = newest?.answeredAt && row.asked && Date.parse(row.asked) > +newest.answeredAt
    const source = again ? `${sourceOf(row)}@${row.asked}` : newest?.source ?? sourceOf(row)
    const question = questionOf(row)
    keep.add(`${source}\n${question}`)
    const options = sql.json(optionsOf(row))
    const context = contextOf(row)
    // Only an ask locked here is updated. Under READ COMMITTED a statement that waited for a row
    // lock still reads other tables as they were before the wait, so it can miss an answer
    // committed meanwhile: the update below is a new statement and sees it.
    const [changing] = await sql<{ id: string }[]>`SELECT a.id FROM asks a
      WHERE a.source = ${source} AND a.kind = ${row.kind} AND a.question = ${question}
        AND a.answered_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM ask_answers w WHERE w.ask_id = a.id AND w.undone_at IS NULL)
        AND (a.closed_at IS NOT NULL OR a.options <> ${options}::jsonb
          OR a.context <> ${context}::text)
      FOR UPDATE OF a`
    // `DO NOTHING` neither writes nor locks an ask that is there already.
    const written = changing
      ? await sql`UPDATE asks SET closed_at = NULL, options = ${options}, context = ${context}
          WHERE id = ${changing.id} AND NOT EXISTS
            (SELECT 1 FROM ask_answers w WHERE w.ask_id = asks.id AND w.undone_at IS NULL)
          RETURNING id`
      : await sql`INSERT INTO asks
          (id, project, issue, run_id, source, kind, question, options, context, url, created_at)
        VALUES (${uuidV7()}, ${project}, ${refOfUrl(row.url)}, NULL, ${source}, ${row.kind},
          ${question}, ${options}, ${context}, ${row.url}, ${new Date(row.since)})
        ON CONFLICT (source, kind, question) DO NOTHING
        RETURNING id`
    opened += written.length
  }
  const open = await sql<{ id: string; source: string; question: string }[]>`
    SELECT id, source, question FROM asks
     WHERE project = ${project} AND source LIKE 'github:%' AND closed_at IS NULL
       AND (${complete} OR url LIKE 'https://github.com/%/pull/%')`
  const gone = open.filter((ask) => !keep.has(`${ask.source}\n${ask.question}`)).map((a) => a.id)
  if (gone.length === 0) return { opened, closed: 0 }
  const closed = await sql`UPDATE asks SET closed_at = ${at}
    WHERE id = ANY(${gone}::uuid[]) AND closed_at IS NULL RETURNING id`
  return { opened, closed: closed.length }
}

/**
 * Closes the open actions of `repo`'s red-CI lead runs (spy4x/issuemill#1498) whose item has red
 * heads, none of which is a PR in `pulls`, the repository's open list: each PR merged or closed.
 * At or above {@link WAITING_PULLS_LIMIT} it conservatively closes nothing. A run without
 * a `ci_red_heads` row for its item, an old row without `item` included, stays open. Answers how
 * many it closed.
 */
export async function closeGoneRedActions(
  sql: postgres.Sql | postgres.TransactionSql,
  repo: string,
  pulls: readonly WaitingPull[],
  at: Date,
  rechecked = false,
): Promise<number> {
  if (!rechecked && pulls.length >= WAITING_PULLS_LIMIT) return 0
  const open = pulls.map((pull) => `${repo}#${pull.number}`)
  const closed = await sql`UPDATE asks SET closed_at = ${at}
    WHERE kind = 'action' AND closed_at IS NULL AND starts_with(issue, ${`${repo}#`})
      AND EXISTS (SELECT 1 FROM runs r
        WHERE asks.source = 'run:' || r.id AND r.cause = 'red-ci'
          AND EXISTS (SELECT 1 FROM ci_red_heads h WHERE h.item = r.issue)
          AND NOT EXISTS (SELECT 1 FROM ci_red_heads h
            WHERE h.item = r.issue AND h.pr = ANY(${open}::text[])))
    RETURNING id`
  return closed.length
}

/** Closes the open GitHub asks of every project not in `projects`: the tick no longer reads them. */
export async function closeGithubAsksOutside(
  sql: postgres.Sql,
  projects: readonly string[],
  at: Date,
): Promise<number> {
  const closed = await sql`UPDATE asks SET closed_at = ${at}
    WHERE source LIKE 'github:%' AND closed_at IS NULL
      AND project <> ALL(${[...projects]}::text[]) RETURNING id`
  return closed.length
}

/**
 * Closes every open decision a run returned (sourced `run:<id>`) whose item moved on: its issue
 * has no `queue_items` row, or only a dropped or done one. The old engine closed a decision once
 * its queue item was no longer `blocked` on that run; here an item still queued, waiting, claimed
 * or blocked is the closest sign the answer can still steer it, because a decision does not record
 * which run's block it answers.
 *
 * An action (the run's `needs_owner`) is a to-do that can outlive its item, so it closes only when
 * its issue has no row or only a dropped one, or when the run ended blocked and either the item
 * moved on since (the block was lifted another way) or a later run of the same issue ended with an
 * answer (done, parked, waiting, or blocked with its own open action or decision). An action of a
 * run that ended done stays open.
 *
 * A red CI lead can start without a queue item. Its missing row says nothing about whether the
 * owner has acted on the red PR, so every action of a red-CI run stays open then.
 * {@link closeGoneRedActions} closes them once their PR left the open list.
 *
 * An ask that names no issue stays open: nothing tells when it moved on. Answers how many it
 * closed.
 */
export async function closeStaleDecisions(sql: postgres.Sql, at: Date): Promise<number> {
  const closed = await sql`UPDATE asks SET closed_at = ${at}
    WHERE kind IN ('decision', 'action') AND source LIKE 'run:%' AND closed_at IS NULL
      AND issue IS NOT NULL
      AND NOT (kind = 'action'
        AND EXISTS (SELECT 1 FROM runs r WHERE asks.source = 'run:' || r.id AND r.cause = 'red-ci')
        AND NOT EXISTS (SELECT 1 FROM queue_items q WHERE q.issue = asks.issue))
      AND (
        (NOT EXISTS (SELECT 1 FROM queue_items q
          WHERE q.issue = asks.issue
            AND q.status NOT IN (${QueueStatus.Dropped}, ${QueueStatus.Done}))
          AND (kind = 'decision'
            OR NOT EXISTS (SELECT 1 FROM queue_items q
              WHERE q.issue = asks.issue AND q.status <> ${QueueStatus.Dropped})
            OR EXISTS (SELECT 1 FROM runs r
              WHERE asks.source = 'run:' || r.id AND r.status = ${RunStatus.Blocked})))
        OR (kind = 'action'
          AND EXISTS (SELECT 1 FROM runs r
            WHERE asks.source = 'run:' || r.id AND r.status = ${RunStatus.Blocked}
              AND EXISTS (SELECT 1 FROM runs r2
                WHERE r2.issue = asks.issue
                  AND (r2.started_at > r.started_at
                    OR (r2.started_at = r.started_at AND r2.id > r.id))
                  AND r2.status IN (${RunStatus.Done}, ${RunStatus.Parked},
                    ${RunStatus.Blocked}, ${RunStatus.Waiting})
                  AND (r2.status <> ${RunStatus.Blocked}
                    OR EXISTS (SELECT 1 FROM asks a2
                      WHERE a2.source = 'run:' || r2.id
                        AND a2.kind IN ('action', 'decision')
                        AND a2.closed_at IS NULL)))))
      )
    RETURNING id`
  return closed.length
}
