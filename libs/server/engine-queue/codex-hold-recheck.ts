/**
 * The recheck of a Codex account a usage limit holds: its provider may give the allowance back
 * before the reset the hold waits for, so the dispatcher reads the plan limits again and lifts the
 * hold when they prove a refill (docs/queue-dispatch.md, "A refusal at the usage limit").
 *
 * @module
 */
import type postgres from "postgres"
import { holdRefilled, LIMIT_HOLD_MS, Provider } from "@domain/engine"
import { readAccountPauses } from "@server/engine-settings/account-pause.ts"
import type { RateLimitsRead } from "@server/engine-runs/+lib.ts"
import { saveUsage, type UsageReading } from "@server/engine-runs/usage.ts"
import { QuotaSource } from "@server/engine-runs/quota-history.ts"
import { DiagnosticError, failureCategory } from "./failure.ts"

/** How long one account waits between two reads, whatever the first one gave. */
export const HOLD_RECHECK_EVERY_MS = 10 * 60 * 1000

/** A hold as read before the limits were: what {@link HoldStore.lift} must still find. */
export interface HeldAccount {
  account: string
  until: Date
  runId: string
  createdAt: Date
}

/** What the recheck needs from the database. */
export interface HoldStore {
  /**
   * The Codex accounts a limit refusal holds past `now` and past an hour from its start (a shorter
   * hold names no window and soon ends), without an owner's pause, the oldest hold first.
   */
  candidates(now: Date): Promise<HeldAccount[]>
  /** Stores the refill and removes the matching hold together, or returns false for stale data. */
  lift(hold: HeldAccount, reading: UsageReading, startedAt: Date, readAt: Date): Promise<boolean>
}

/** The {@link HoldStore} on `sql`. */
export function holdStore(sql: postgres.Sql): HoldStore {
  return {
    candidates: async (now) => {
      const rows = await sql<HeldAccount[]>`
        SELECT h.account, h.until, h.run_id AS "runId", h.created_at AS "createdAt"
          FROM engine_account_holds h
          JOIN engine_accounts a ON a.account = h.account AND a.provider = ${Provider.Codex}
         WHERE h.until > ${now} AND h.failures_wait_ms IS NULL AND NOT h.sign_in
           AND h.until > h.created_at + ${LIMIT_HOLD_MS}::int4 * interval '1 millisecond'
         ORDER BY h.created_at, h.account`
      const paused = await readAccountPauses(sql, now)
      return rows.filter((row) => !paused.has(row.account))
    },
    lift: (hold, reading, startedAt, readAt) =>
      sql.begin(async (tx) => {
        const [current] = await tx`
          SELECT account FROM engine_account_holds
           WHERE account = ${hold.account} AND until = ${hold.until}
             AND run_id IS NOT DISTINCT FROM ${hold.runId} AND created_at = ${hold.createdAt}
             AND failures_wait_ms IS NULL AND NOT sign_in
          FOR UPDATE`
        const saved = current &&
          await saveUsage(tx, hold.account, reading, readAt, QuotaSource.PlanRead, startedAt)
        if (!saved) return false
        await tx`DELETE FROM engine_account_holds WHERE account = ${hold.account}`
        return true
      }),
  }
}

/** What {@link holdRecheck} runs on. */
export interface HoldRecheckDeps {
  /** Reads `account`'s plan limits (`readRateLimits`). */
  read(account: string): Promise<RateLimitsRead>
  store: HoldStore
  now(): Date
  /** Writes one line to the dispatcher's log. */
  log(line: string): void
}

/**
 * A function to call on every poll: reads the limits of at most one held account, the longest
 * waiting of those not tried for {@link HOLD_RECHECK_EVERY_MS}, and lifts its hold when they prove
 * a refill. One a poll, since several names can be one login, whose token refresh must not race.
 * Returns true only after lifting a hold. Rejects with the account and reason on a failed read.
 */
export function holdRecheck(deps: HoldRecheckDeps): () => Promise<boolean> {
  const attempts = new Map<string, number>()
  return async () => {
    const now = deps.now().getTime()
    const last = ({ account }: HeldAccount) => attempts.get(account) ?? 0
    const [hold] = (await deps.store.candidates(new Date(now)))
      .filter((held) => {
        const age = now - last(held)
        // A time ahead of the clock counts as old.
        return age < 0 || age >= HOLD_RECHECK_EVERY_MS
      })
      .sort((a, b) => last(a) - last(b))
    if (!hold) return false
    attempts.set(hold.account, now)
    try {
      const read = await deps.read(hold.account)
      if (!read.success) throw new DiagnosticError(read.error)
      const readAt = deps.now()
      if (!holdRefilled(read.output.limits, hold.until, readAt)) return false
      if (!await deps.store.lift(hold, read.output.reading, new Date(now), readAt)) return false
      deps.log(
        `dispatcher: ${hold.account}: Codex refilled its allowance; its hold until ` +
          `${hold.until.toISOString()} is lifted`,
      )
      return true
    } catch (error) {
      throw new DiagnosticError(`${hold.account}: ${failureCategory(error)}`)
    }
  }
}

/**
 * `poll`, then `recheck` whether or not `poll` failed. A failed recheck is one line in the log;
 * `poll`'s own failure passes on after reporting any lift to the dispatcher.
 */
export function recheckedPoll(
  poll: () => Promise<void>,
  recheck: () => Promise<boolean>,
  log: (line: string) => void,
): (lifted: () => void) => Promise<void> {
  return async (lifted) => {
    try {
      await poll()
    } finally {
      try {
        if (await recheck()) lifted()
      } catch (error) {
        log(`dispatcher: Codex hold not rechecked: ${failureCategory(error)}`)
      }
    }
  }
}
