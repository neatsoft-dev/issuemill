import type postgres from "postgres"
import { RunPlace } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import type { Runner } from "@server/engine-runs/runner.ts"
import { claimParked } from "./store.ts"

type Target = { parked: string } | { key: string }

/** Confirm or release only the original reservation, even if another start replaced it. */
async function settle(
  sql: postgres.Sql | postgres.TransactionSql,
  parked: boolean,
  id: string,
  started: boolean,
) {
  const table = sql(parked ? `tick_parked_events` : `recovery_claims`)
  if (started) await sql`UPDATE ${table} SET pending_run_id = NULL WHERE pending_run_id = ${id}`
  else await sql`DELETE FROM ${table} WHERE pending_run_id = ${id}`
}

/**
 * Share a dedicated session across overlapping launches, including ones past the room deadline.
 * No open transaction while waiting for the host. The session disappears with the dispatcher.
 * Null means another launcher won. A throw or an uncertain answer leaves the reservation pending.
 */
export function launchClaims(
  sql: postgres.Sql,
  locks: { reserve(): Promise<postgres.ReservedSql> },
  runner: Runner,
) {
  const active = new Set<string>()
  let session: { connection: Promise<postgres.ReservedSql>; users: number } | undefined
  async function launchClaim(
    target: Target,
    id: string,
    at: Date,
    start: () => Promise<boolean | undefined>,
  ): Promise<boolean | null> {
    const current = session ??= { connection: locks.reserve(), users: 0 }
    current.users++
    active.add(id)
    let lock: postgres.ReservedSql | undefined
    try {
      try {
        lock = await current.connection
        await lock`SELECT pg_advisory_lock(hashtextextended(${id}, 0))`
      } catch (error) {
        // A disconnected session cannot serve another launch while an earlier one is still active.
        if (current === session) session = undefined
        throw error
      }
      try {
        const won = `parked` in target
          ? await claimParked(sql, target.parked, id, at, true)
          : (await sql`INSERT INTO recovery_claims (key, at, pending_run_id)
            VALUES (${target.key}, ${at}, ${id}) ON CONFLICT DO NOTHING RETURNING key`).length > 0
        if (!won) return null
        const started = await start()
        if (started !== undefined) await settle(sql, `parked` in target, id, started)
        return started ?? true
      } finally {
        await lock`SELECT pg_advisory_unlock(hashtextextended(${id}, 0))`
      }
    } finally {
      active.delete(id)
      if (!--current.users) {
        if (current === session) session = undefined
        lock?.release()
      }
    }
  }
  return { launchClaim, reconcileLaunches: () => reconcileLaunches(sql, active, runner) }
}

/**
 * Skip active launches. Read runs in a fresh statement after taking the lock, so a run committed
 * during the scan counts too. An interrupted pass leaves every unsettled id for the next pass.
 */
async function reconcileLaunches(sql: postgres.Sql, active: Set<string>, runner: Runner) {
  const pending = await sql<{ id: string; parked: boolean }[]>`
    SELECT pending_run_id AS id, true AS parked FROM tick_parked_events WHERE pending_run_id IS NOT NULL
    UNION ALL SELECT pending_run_id, false FROM recovery_claims WHERE pending_run_id IS NOT NULL`
  for (const { id, parked } of pending) {
    if (active.has(id)) continue
    await sql.begin(async (tx) => {
      const [row] = await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${id}, 0)) AS locked`
      if (!row.locked) return
      const table = tx(parked ? `tick_parked_events` : `recovery_claims`)
      const [claim] = await tx`SELECT 1 FROM ${table} WHERE pending_run_id = ${id} FOR UPDATE`
      if (!claim) return
      // Serialize with the lifecycle's Start event even if the launcher's session disconnected.
      const [run] = await tx`SELECT status, worker_node, place,
        result IS NOT NULL OR events_offset > 0 AS worked
        FROM runs WHERE id = ${id} FOR UPDATE`
      if (!run) return await settle(tx, parked, id, false)
      // activeRuns may already have closed a missing unit before this pass.
      if (
        !run.worked && [RunStatus.Running, RunStatus.Failed, RunStatus.Stopped].includes(run.status)
      ) {
        const [start] = await tx`SELECT 1 FROM run_events
          WHERE run_id = ${id} AND kind = ${RunEventKind.Start}`
        if (!start) {
          // Another machine's or cloud run's unit is not here, so this host cannot tell: the claim stays pending.
          if (run.worker_node || run.place !== RunPlace.Local) return
          const state = await runner.status(id)
          if (!state) return
          if (!state.alive) {
            const closed = await tx`UPDATE runs SET status = ${RunStatus.Stopped}, ended_at = now()
              WHERE id = ${id} AND status = ${RunStatus.Running}`
            await announceEngineChange(tx, closed.count)
            return await settle(tx, parked, id, false)
          }
        }
      }
      await settle(tx, parked, id, true)
    })
  }
}
