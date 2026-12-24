/**
 * The groups that stand still, as Now shows them (docs/engine-overview.md, "What it shows").
 *
 * @module
 */
import type postgres from "postgres"
import type { Standstill } from "@domain/engine"
import { projectOf } from "@server/engine-queue/refs.ts"
import { NoSlot, noSlotIn } from "@server/engine-queue/room.ts"
import { type RedFix, STANDSTILL_PUSH_MS } from "@server/engine-queue/standstill.ts"
import { liveProjects } from "@server/engine-queue/store.ts"
import { readProjectGroups } from "@server/engine-settings/groups.ts"

/**
 * Reads the open stretches at least {@link STANDSTILL_PUSH_MS} old at `now`, oldest first, each
 * with its newest cause and the red mains of its group's live projects, matched to projects as the
 * push matches them. A deleted group has no line. While no group stands still, only the first
 * query runs.
 */
export async function readStandstills(sql: postgres.Sql, now: Date): Promise<Standstill[]> {
  const stretches = await sql<
    { id: string; groupId: string; name: string; startedAt: Date; cause: string }[]
  >`
    SELECT s.id, g.id AS "groupId", g.name, s.started_at AS "startedAt", c.text AS cause
      FROM engine_standstills s
      JOIN groups g ON g.id = s.group_id AND g.deleted_at IS NULL
     CROSS JOIN LATERAL (
       SELECT text FROM engine_standstill_causes
        WHERE standstill_id = s.id ORDER BY began_at DESC, id DESC LIMIT 1
     ) c
     WHERE s.ended_at IS NULL AND s.started_at <= ${new Date(now.getTime() - STANDSTILL_PUSH_MS)}
     ORDER BY s.started_at, s.id`
  if (stretches.length === 0) return []
  const reds = await sql<RedFix[]>`SELECT repo, issue FROM tick_red_mains ORDER BY repo`
  const live = await liveProjects(sql)
  const groups = await readProjectGroups(sql)
  const redGroup = ({ repo }: RedFix) => {
    const project = projectOf(`${repo}#0`)
    return live.has(project) ? groups.get(project)?.group.id : undefined
  }
  return stretches.map(({ groupId, name, startedAt, ...stretch }) => ({
    ...stretch,
    group: { id: groupId, name },
    startedAt: startedAt.toISOString(),
    ceiling: noSlotIn(stretch.cause, null) === NoSlot.Ceiling,
    redMains: reds.filter((red) => redGroup(red) === groupId),
  }))
}
