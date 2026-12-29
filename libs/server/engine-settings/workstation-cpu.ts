import type postgres from "postgres"
import { WorkstationCpu } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import type { ProjectActor } from "./add-project.ts"

interface State {
  settings: WorkstationCpu
  lastPercent: number | null
}

/** Read the instance policy and the last applied budget from the same snapshot. */
export async function readWorkstationCpu(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<State> {
  const [row] = await sql<(WorkstationCpu & { lastPercent: number | null })[]>`
    SELECT selection, focus, normal, away, last_percent AS "lastPercent" FROM engine_workstation_cpu`
  if (!row) {
    return {
      settings: { selection: `automatic`, focus: 100, normal: 100, away: 100 },
      lastPercent: null,
    }
  }
  const { lastPercent, ...settings } = row
  return { settings, lastPercent }
}

type Outcome =
  | { outcome: `set` | `unchanged`; change: { previous: WorkstationCpu; settings: WorkstationCpu } }
  | { outcome: `changed`; current: WorkstationCpu }

function same(a: WorkstationCpu, b: WorkstationCpu) {
  return a.selection === b.selection && a.focus === b.focus && a.normal === b.normal &&
    a.away === b.away
}

/** Serialize edits even before the first row exists. Never change the applied budget on an edit. */
export async function setWorkstationCpu(
  sql: postgres.Sql,
  value: WorkstationCpu,
  expected: WorkstationCpu,
  actor: ProjectActor,
): Promise<Outcome> {
  const settings = { ...WorkstationCpu.assert(value) }
  const original = { ...WorkstationCpu.assert(expected) }
  return await sql.begin<Outcome>(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4900272)`
    const { settings: current } = await readWorkstationCpu(tx)
    const change = { previous: current, settings }
    if (same(settings, current)) return { outcome: `unchanged`, change }
    if (!same(original, current)) return { outcome: `changed`, current }
    await tx`
      INSERT INTO engine_workstation_cpu (selection, focus, normal, away, updated_by)
      VALUES (${settings.selection}, ${settings.focus}, ${settings.normal}, ${settings.away}, ${actor.userId})
      ON CONFLICT (id) DO UPDATE SET selection = EXCLUDED.selection, focus = EXCLUDED.focus,
        normal = EXCLUDED.normal, away = EXCLUDED.away, updated_by = EXCLUDED.updated_by, updated_at = now()`
    await tx`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES ('engine.workstation_cpu_set', ${actor.userId}, ${actor.requestId}, 'engine',
        ${tx.json({ old: current, new: settings })})`
    await announceEngineChange(tx, 1)
    return { outcome: `set`, change }
  })
}

/** Record a successful application without overwriting a concurrent preference change. */
export async function recordWorkstationCpu(sql: postgres.Sql, percent: number): Promise<void> {
  if (!WorkstationCpu.get(`normal`).allows(percent)) throw new RangeError(`Invalid CPU percentage`)
  await sql`
    INSERT INTO engine_workstation_cpu (last_percent) VALUES (${percent})
    ON CONFLICT (id) DO UPDATE SET last_percent = EXCLUDED.last_percent
    WHERE engine_workstation_cpu.last_percent IS DISTINCT FROM EXCLUDED.last_percent`
}
