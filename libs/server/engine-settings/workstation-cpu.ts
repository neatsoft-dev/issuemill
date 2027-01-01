import type postgres from "postgres"
import { WorkstationCpu, type WorkstationCpuChange, type WorkstationMode } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import type { ProjectActor } from "./add-project.ts"

interface State {
  settings: WorkstationCpu
  lastPercent: number | null
  /** Whether anyone ever saved the settings; until then the capacity is left as it is. */
  configured: boolean
}

/** What the dispatcher's last check of the budget found (`engine_workstation_cpu_status`). */
export interface WorkstationCpuStatus {
  mode: WorkstationMode[`mode`]
  reason: WorkstationMode[`reason`]
  onlineCpus: number | null
  targetPercent: number | null
  /** CPUs in force, the online count without a quota; `null` when unknown. */
  actualCpus: number | null
  error: string | null
}

/** Read the instance policy and the last applied budget from the same snapshot. */
export async function readWorkstationCpu(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<State> {
  const [row] = await sql<(WorkstationCpu & Omit<State, `settings`>)[]>`
    SELECT selection, focus, normal, away, last_percent AS "lastPercent",
      updated_by IS NOT NULL AS configured
    FROM engine_workstation_cpu`
  if (!row) {
    return {
      settings: { selection: `automatic`, focus: 100, normal: 100, away: 100 },
      lastPercent: null,
      configured: false,
    }
  }
  const { lastPercent, configured, ...settings } = row
  return { settings, lastPercent, configured }
}

export type SetWorkstationCpuOutcome =
  | { outcome: `set` | `unchanged`; change: WorkstationCpuChange }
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
): Promise<SetWorkstationCpuOutcome> {
  const settings = { ...WorkstationCpu.assert(value) }
  const original = { ...WorkstationCpu.assert(expected) }
  return await sql.begin<SetWorkstationCpuOutcome>(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4900272)`
    const { settings: current, configured } = await readWorkstationCpu(tx)
    const change = { previous: current, settings }
    if (configured && same(settings, current)) return { outcome: `unchanged`, change }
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

/**
 * Store what a check found and announce it when anything but its time changed. An unchanged status
 * only has its time renewed, once a minute, so an open page is not told every few seconds.
 */
export async function writeWorkstationCpuStatus(
  sql: postgres.Sql,
  status: WorkstationCpuStatus,
  now: Date,
): Promise<void> {
  const { mode, reason, onlineCpus, targetPercent, actualCpus, error } = status
  await sql.begin(async (tx) => {
    const changed = await tx`
      INSERT INTO engine_workstation_cpu_status AS old
        (mode, reason, online_cpus, target_percent, actual_cpus, error, checked_at)
      VALUES (${mode}, ${reason}, ${onlineCpus}, ${targetPercent}, ${actualCpus}, ${error}, ${now})
      ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, reason = EXCLUDED.reason,
        online_cpus = EXCLUDED.online_cpus, target_percent = EXCLUDED.target_percent,
        actual_cpus = EXCLUDED.actual_cpus, error = EXCLUDED.error, checked_at = EXCLUDED.checked_at
      WHERE (old.mode, old.reason, old.online_cpus, old.target_percent, old.actual_cpus, old.error)
        IS DISTINCT FROM (EXCLUDED.mode, EXCLUDED.reason, EXCLUDED.online_cpus,
          EXCLUDED.target_percent, EXCLUDED.actual_cpus, EXCLUDED.error)
      RETURNING id`
    if (changed.length) return await announceEngineChange(tx, 1)
    await tx`
      UPDATE engine_workstation_cpu_status SET checked_at = ${now}
      WHERE checked_at <= ${new Date(now.getTime() - 60_000)}`
  })
}

/** The last stored check, or `null` before the dispatcher's first. */
export async function readWorkstationCpuStatus(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<(WorkstationCpuStatus & { checkedAt: Date }) | null> {
  const [row] = await sql<(WorkstationCpuStatus & { checkedAt: Date })[]>`
    SELECT mode, reason, online_cpus AS "onlineCpus", target_percent AS "targetPercent",
      actual_cpus AS "actualCpus", error, checked_at AS "checkedAt"
    FROM engine_workstation_cpu_status`
  return row ?? null
}
