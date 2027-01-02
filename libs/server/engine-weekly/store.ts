/**
 * Postgres persistence for `weekly_messages` and `weekly_message_ideas`: reading prior idea
 * history, idempotently storing one week's message, and marking when its push went out.
 *
 * @module
 */
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { WeeklyCheckTimeProject, WeeklyShippedProject } from "@domain/engine"
import type { IdeaHistoryEntry, SelectedWeeklyIdea } from "./ideas.ts"
import type { WeekBounds } from "./window.ts"

/** Input passed to {@link storeWeeklyMessage}. */
export interface StoreWeeklyMessageInput {
  bounds: WeekBounds
  shipped: readonly WeeklyShippedProject[]
  checkTimes?: readonly WeeklyCheckTimeProject[]
  ideas: readonly SelectedWeeklyIdea[]
  now: Date
}

/** Result of {@link storeWeeklyMessage}. */
export interface StoreWeeklyMessageResult {
  id: string
  created: boolean
  pushedAt: Date | null
  shipped: readonly WeeklyShippedProject[]
  checkTimes: readonly WeeklyCheckTimeProject[]
  ideaCount: number
}

/**
 * Reads `check_times` from `weekly_messages` in the preceding 28 days (4 weeks) before
 * `weekStart`, newest week first.
 */
export async function readCheckTimeHistory(
  sql: postgres.Sql,
  weekStart: string,
): Promise<WeeklyCheckTimeProject[][]> {
  const rows = await sql<{ check_times: WeeklyCheckTimeProject[] }[]>`
    SELECT check_times
    FROM weekly_messages
    WHERE week_start < ${weekStart}::date
      AND week_start >= (${weekStart}::date - INTERVAL '28 days')
    ORDER BY week_start DESC
  `
  return rows.map((row) => Array.isArray(row.check_times) ? row.check_times : [])
}

/**
 * Reads idea history from `weekly_message_ideas` joined with `weekly_messages`, keyed by
 * lowercased issue ref. Failed approve syncs (`sync_status = 'failed'`) do not count as approved,
 * so the issue remains eligible.
 */
export async function readIdeaHistory(
  sql: postgres.Sql,
): Promise<Map<string, IdeaHistoryEntry>> {
  const rows = await sql<{
    issue_key: string
    last_offered_at: Date | null
    skip_until: Date | null
    approved: boolean
  }[]>`
    SELECT lower(i.issue) AS issue_key,
           MAX(m.created_at) AS last_offered_at,
           MAX(i.skip_until) FILTER (WHERE i.decision = 'skip') AS skip_until,
           COALESCE(BOOL_OR(
             i.decision = 'approve' AND COALESCE(i.sync_status, '') <> 'failed'
           ), FALSE) AS approved
    FROM weekly_message_ideas i
    JOIN weekly_messages m ON m.id = i.message_id
    GROUP BY lower(i.issue)
  `
  const history = new Map<string, IdeaHistoryEntry>()
  for (const row of rows) {
    history.set(row.issue_key, {
      lastOfferedAt: row.last_offered_at ? new Date(row.last_offered_at) : null,
      skipUntil: row.skip_until ? new Date(row.skip_until) : null,
      approved: row.approved,
    })
  }
  return history
}

/**
 * Stores a weekly message and its ideas in one transaction. Idempotent on `week_start`: if a row
 * already exists for that week, returns the existing row's `{ id, created: false, pushedAt,
 * shipped, checkTimes, ideaCount }` without inserting duplicate ideas.
 */
export async function storeWeeklyMessage(
  sql: postgres.Sql,
  input: StoreWeeklyMessageInput,
): Promise<StoreWeeklyMessageResult> {
  return await sql.begin(async (tx) => {
    const id = uuidV7()
    const checkTimes = input.checkTimes ?? []
    const shippedJson: postgres.JSONValue = JSON.parse(JSON.stringify(input.shipped))
    const checkTimesJson: postgres.JSONValue = JSON.parse(JSON.stringify(checkTimes))
    const inserted = await tx<{ id: string }[]>`
      INSERT INTO weekly_messages (
        id, week_start, week_end, since, until, shipped, check_times, created_at
      )
      VALUES (
        ${id},
        ${input.bounds.weekStart}::date,
        ${input.bounds.weekEnd}::date,
        ${input.bounds.since},
        ${input.bounds.until},
        ${tx.json(shippedJson)},
        ${tx.json(checkTimesJson)},
        ${input.now}
      )
      ON CONFLICT (week_start) DO NOTHING
      RETURNING id
    `
    if (inserted.length === 0) {
      const [existing] = await tx<{
        id: string
        pushed_at: Date | null
        shipped: WeeklyShippedProject[]
        check_times: WeeklyCheckTimeProject[]
        idea_count: number
      }[]>`
        SELECT m.id,
               m.pushed_at,
               m.shipped,
               m.check_times,
               (SELECT COUNT(*)::int FROM weekly_message_ideas i WHERE i.message_id = m.id) AS idea_count
        FROM weekly_messages m
        WHERE m.week_start = ${input.bounds.weekStart}::date
      `
      return {
        id: existing.id,
        created: false,
        pushedAt: existing.pushed_at ? new Date(existing.pushed_at) : null,
        shipped: existing.shipped,
        checkTimes: Array.isArray(existing.check_times) ? existing.check_times : [],
        ideaCount: existing.idea_count,
      }
    }

    for (const idea of input.ideas) {
      await tx`
        INSERT INTO weekly_message_ideas (
          id, message_id, position, issue, project, title, excerpt, url, priority
        )
        VALUES (
          ${uuidV7()},
          ${id},
          ${idea.position},
          ${idea.issue},
          ${idea.project},
          ${idea.title},
          ${idea.excerpt},
          ${idea.url},
          ${idea.priority}
        )
      `
    }

    return {
      id,
      created: true,
      pushedAt: null,
      shipped: input.shipped,
      checkTimes,
      ideaCount: input.ideas.length,
    }
  })
}

/** Records when the weekly push was sent, only if `pushed_at` is still `NULL`. */
export async function markWeeklyPushed(
  sql: postgres.Sql,
  id: string,
  at: Date,
): Promise<void> {
  await sql`
    UPDATE weekly_messages
    SET pushed_at = ${at}
    WHERE id = ${id}::uuid AND pushed_at IS NULL
  `
}
