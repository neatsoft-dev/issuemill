/**
 * The stored weekly messages read back for their pages (docs/weekly-message.md): a page of the
 * list, newest week first, and one message with its ideas and neighbours. A message holds every
 * group's work, so each read answers as if nothing were stored to one who does not see every group.
 *
 * @module
 */
import type postgres from "postgres"
import {
  WEEKLY_PAGE_SIZE,
  type WeeklyCheckTimeProject,
  type WeeklyIdea,
  type WeeklyMessageList,
  type WeeklyMessagePage,
  type WeeklyMessageRow,
  type WeeklyShippedProject,
} from "@domain/engine"
import { type GroupScope, seesEveryGroup } from "@server/engine-settings/groups.ts"

/** The columns of a {@link WeeklyMessageRow}, of `weekly_messages m`. */
const ROW = (sql: postgres.Sql) =>
  sql`m.id, m.week_start::text AS "weekStart", m.week_end::text AS "weekEnd",
    (SELECT COALESCE(SUM(jsonb_array_length(p->'features') + (p->>'otherCount')::int), 0)::int
      FROM jsonb_array_elements(m.shipped) p) AS "shippedCount",
    (SELECT COUNT(*)::int FROM weekly_message_ideas i WHERE i.message_id = m.id) AS "ideaCount",
    (SELECT COUNT(*)::int FROM weekly_message_ideas i
      WHERE i.message_id = m.id AND i.decision IS NULL) AS "openCount"`

/** One `weekly_message_ideas` row as the driver answers {@link ideaColumns}. */
export type WeeklyIdeaRecord =
  & Omit<WeeklyIdea, `decidedAt` | `skipUntil` | `syncedAt`>
  & { decidedAt: Date | null; skipUntil: Date | null; syncedAt: Date | null }

/** The columns of a {@link WeeklyIdeaRecord}, of `weekly_message_ideas`. */
export const ideaColumns = (sql: postgres.Sql) =>
  sql`id, position, issue, project, title, excerpt, url, priority, decision,
    decided_at AS "decidedAt", skip_until AS "skipUntil", sync_status AS "syncStatus",
    sync_action AS "syncAction", sync_error AS "syncError", synced_at AS "syncedAt"`

/** A stored idea as the page shows it, its times as ISO strings. */
export const weeklyIdea = (record: WeeklyIdeaRecord): WeeklyIdea => ({
  ...record,
  decidedAt: record.decidedAt?.toISOString() ?? null,
  skipUntil: record.skipUntil?.toISOString() ?? null,
  syncedAt: record.syncedAt?.toISOString() ?? null,
})

/**
 * One page of the list for a viewer of `scope`: the {@link WEEKLY_PAGE_SIZE} newest weeks, or with
 * `before` the ones older than that message. Answers `null` when `before` names no message.
 */
export async function readWeeklyListFor(
  sql: postgres.Sql,
  before: string | null,
  scope: GroupScope,
): Promise<WeeklyMessageList | null> {
  if (!await seesEveryGroup(sql, scope)) {
    return before === null ? { messages: [], next: null } : null
  }
  if (before !== null) {
    const [known] = await sql`SELECT 1 FROM weekly_messages WHERE id = ${before}`
    if (!known) return null
  }
  const older = before === null
    ? sql``
    : sql`WHERE m.week_start < (SELECT week_start FROM weekly_messages WHERE id = ${before})`
  const rows = await sql<WeeklyMessageRow[]>`
    SELECT ${ROW(sql)} FROM weekly_messages m ${older}
    ORDER BY m.week_start DESC
    LIMIT ${WEEKLY_PAGE_SIZE + 1}`
  const messages = rows.slice(0, WEEKLY_PAGE_SIZE)
  return { messages, next: rows.length > WEEKLY_PAGE_SIZE ? messages.at(-1)!.id : null }
}

/** One message's page for a viewer of `scope`; `null` when there is none, or they may not see it. */
export async function readWeeklyPageFor(
  sql: postgres.Sql,
  id: string,
  scope: GroupScope,
): Promise<WeeklyMessagePage | null> {
  if (!await seesEveryGroup(sql, scope)) return null
  const [found] = await sql<
    (WeeklyMessageRow & {
      shipped: WeeklyShippedProject[]
      checkTimes: WeeklyCheckTimeProject[] | null
    })[]
  >`
    SELECT ${ROW(sql)}, m.shipped, m.check_times AS "checkTimes" FROM weekly_messages m
    WHERE m.id = ${id}`
  if (!found) return null
  const ideas = await sql<WeeklyIdeaRecord[]>`
    SELECT ${ideaColumns(sql)} FROM weekly_message_ideas
    WHERE message_id = ${id} ORDER BY position`
  const [older] = await sql<{ id: string; weekStart: string }[]>`
    SELECT id, week_start::text AS "weekStart" FROM weekly_messages
    WHERE week_start < ${found.weekStart}::date ORDER BY week_start DESC LIMIT 1`
  const [newer] = await sql<{ id: string; weekStart: string }[]>`
    SELECT id, week_start::text AS "weekStart" FROM weekly_messages
    WHERE week_start > ${found.weekStart}::date ORDER BY week_start ASC LIMIT 1`
  return {
    ...found,
    checkTimes: Array.isArray(found.checkTimes) ? found.checkTimes : [],
    ideas: ideas.map(weeklyIdea),
    previousId: older?.id ?? null,
    previousWeekStart: older?.weekStart ?? null,
    nextId: newer?.id ?? null,
    nextWeekStart: newer?.weekStart ?? null,
  }
}
