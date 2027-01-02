import type postgres from "postgres"
import {
  WORKSTATION_CPU_RETRY_EVENT,
  WORKSTATION_CPU_SET_EVENT,
  WorkstationCpu,
  type WorkstationCpuChange,
  type WorkstationCpuReadback,
  type WorkstationCpuRetryResult,
  type WorkstationCpuStatus,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import type { ProjectActor } from "./add-project.ts"

export type { WorkstationCpuStatus }

interface State {
  settings: WorkstationCpu
  lastPercent: number | null
  /** Whether anyone ever saved the settings; until then the capacity is left as it is. */
  configured: boolean
  /** Monotonic request counter incremented on every save or retry. */
  generation: number
}

/** Read the instance policy, generation and the last applied budget from the same snapshot. */
export async function readWorkstationCpu(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<State> {
  const [row] = await sql<(WorkstationCpu & Omit<State, `settings`>)[]>`
    SELECT selection, focus, normal, away, last_percent AS "lastPercent",
      updated_by IS NOT NULL AS configured, generation
    FROM engine_workstation_cpu`
  if (!row) {
    return {
      settings: { selection: `automatic`, focus: 100, normal: 100, away: 100 },
      lastPercent: null,
      configured: false,
      generation: 0,
    }
  }
  const { lastPercent, configured, generation, ...settings } = row
  return { settings, lastPercent, configured, generation: Number(generation) }
}

export type SetWorkstationCpuOutcome =
  | { outcome: `set` | `unchanged`; change: WorkstationCpuChange }
  | { outcome: `changed`; current: WorkstationCpu }

export type RetryWorkstationCpuOutcome =
  | { outcome: `retried`; result: WorkstationCpuRetryResult }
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
      INSERT INTO engine_workstation_cpu (selection, focus, normal, away, updated_by, generation)
      VALUES (${settings.selection}, ${settings.focus}, ${settings.normal}, ${settings.away},
        ${actor.userId}, 1)
      ON CONFLICT (id) DO UPDATE SET selection = EXCLUDED.selection, focus = EXCLUDED.focus,
        normal = EXCLUDED.normal, away = EXCLUDED.away, updated_by = EXCLUDED.updated_by,
        updated_at = now(), generation = engine_workstation_cpu.generation + 1`
    await tx`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (${WORKSTATION_CPU_SET_EVENT}, ${actor.userId}, ${actor.requestId}, 'engine',
        ${tx.json({ old: current, new: settings })})`
    await announceEngineChange(tx, 1)
    return { outcome: `set`, change }
  })
}

/**
 * Request a fresh controller check without changing the saved policy, `configured`, `last_percent`,
 * `updated_by` or `updated_at`.
 */
export async function retryWorkstationCpu(
  sql: postgres.Sql,
  expected: WorkstationCpu,
  actor: ProjectActor,
): Promise<RetryWorkstationCpuOutcome> {
  const original = { ...WorkstationCpu.assert(expected) }
  return await sql.begin<RetryWorkstationCpuOutcome>(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4900272)`
    const { settings: current } = await readWorkstationCpu(tx)
    if (!same(original, current)) return { outcome: `changed`, current }
    const [row] = await tx<{ generation: string | number }[]>`
      INSERT INTO engine_workstation_cpu (generation) VALUES (1)
      ON CONFLICT (id) DO UPDATE SET generation = engine_workstation_cpu.generation + 1
      RETURNING generation`
    const generation = Number(row.generation)
    await tx`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (${WORKSTATION_CPU_RETRY_EVENT}, ${actor.userId}, ${actor.requestId}, 'engine',
        ${tx.json({ settings: current, generation })})`
    await announceEngineChange(tx, 1)
    return { outcome: `retried`, result: { settings: current, generation } }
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
  const { mode, reason, onlineCpus, targetPercent, actualCpus, error, observedGeneration } = status
  await sql.begin(async (tx) => {
    const changed = await tx`
      INSERT INTO engine_workstation_cpu_status AS old
        (mode, reason, online_cpus, target_percent, actual_cpus, error, observed_generation,
          checked_at)
      VALUES (${mode}, ${reason}, ${onlineCpus}, ${targetPercent}, ${actualCpus}, ${error},
        ${observedGeneration}, ${now})
      ON CONFLICT (id) DO UPDATE SET mode = EXCLUDED.mode, reason = EXCLUDED.reason,
        online_cpus = EXCLUDED.online_cpus, target_percent = EXCLUDED.target_percent,
        actual_cpus = EXCLUDED.actual_cpus, error = EXCLUDED.error,
        observed_generation = EXCLUDED.observed_generation, checked_at = EXCLUDED.checked_at
      WHERE old.observed_generation <= EXCLUDED.observed_generation
        AND (old.mode, old.reason, old.online_cpus, old.target_percent, old.actual_cpus, old.error,
          old.observed_generation)
        IS DISTINCT FROM (EXCLUDED.mode, EXCLUDED.reason, EXCLUDED.online_cpus,
          EXCLUDED.target_percent, EXCLUDED.actual_cpus, EXCLUDED.error, EXCLUDED.observed_generation)
      RETURNING id`
    if (changed.length) return await announceEngineChange(tx, 1)
    await tx`
      UPDATE engine_workstation_cpu_status SET checked_at = ${now}
      WHERE observed_generation <= ${observedGeneration}
        AND checked_at <= ${new Date(now.getTime() - 60_000)}`
  })
}

/** The last stored check, or `null` before the dispatcher's first. */
export async function readWorkstationCpuStatus(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<(WorkstationCpuStatus & { checkedAt: Date }) | null> {
  const [row] = await sql<(WorkstationCpuStatus & { checkedAt: Date })[]>`
    SELECT mode, reason, online_cpus AS "onlineCpus", target_percent AS "targetPercent",
      actual_cpus AS "actualCpus", error, observed_generation AS "observedGeneration",
      checked_at AS "checkedAt"
    FROM engine_workstation_cpu_status`
  return row ? { ...row, observedGeneration: Number(row.observedGeneration) } : null
}

/** Read the saved policy, its generation and the last stored check for API and CLI readback. */
export async function readWorkstationCpuReadback(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<WorkstationCpuReadback> {
  const { settings, configured, generation } = await readWorkstationCpu(sql)
  const cpu = await readWorkstationCpuStatus(sql)
  return {
    settings,
    configured,
    generation,
    status: cpu && { ...cpu, checkedAt: cpu.checkedAt.toISOString() },
  }
}
