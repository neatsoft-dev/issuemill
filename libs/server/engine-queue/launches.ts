import type postgres from "postgres"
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
  return { launchClaim, reconcileLaunches: () => reconcileLaunches(sql, active) }
}

/**
 * Skip active launches. Read runs in a fresh statement after taking the lock, so a run committed
 * during the scan counts too. An interrupted pass leaves every unsettled id for the next pass.
 */
async function reconcileLaunches(sql: postgres.Sql, active: Set<string>) {
  const pending = await sql<{ id: string; parked: boolean }[]>`
    SELECT pending_run_id AS id, true AS parked FROM tick_parked_events WHERE pending_run_id IS NOT NULL
    UNION ALL SELECT pending_run_id, false FROM recovery_claims WHERE pending_run_id IS NOT NULL`
  for (const { id, parked } of pending) {
    if (active.has(id)) continue
    await sql.begin(async (tx) => {
      const [row] = await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${id}, 0)) AS locked`
      if (!row.locked) return
      const runs = await tx`SELECT 1 FROM runs WHERE id = ${id}`
      await settle(tx, parked, id, runs.length > 0)
    })
  }
}
