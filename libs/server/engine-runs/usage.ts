/**
 * The writer of an account's row of `engine_usage`: its runs' `rate_limit_event` readings and the
 * dispatcher's weekly fallback and confirmed refills (docs/queue-dispatch.md, "Accounts").
 *
 * @module
 */
import type postgres from "postgres"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { QUOTA_POOL_ALL, QuotaSource, recordQuota } from "./quota-history.ts"

/** One window of a reading: percent used, and when it resets, `null` when the source says not. */
export interface UsageWindow {
  percent: number
  resetsAt: Date | null
}

/** A reading of one account; a window the source left out is `null`. */
export interface UsageReading {
  session: UsageWindow | null
  weekly: UsageWindow | null
}

/**
 * Stores `reading`, taken at `at`, as `account`'s row, also over a row dated ahead of the clock.
 * A poll can replace a future date only if it saw that date before making the request.
 * A window the reading leaves out keeps the stored one while that has not reset by `at`, and reads
 * 0 after; a window without a reset time keeps the stored reset time while it lies after `at`.
 * A confirmed refill can lower weekly usage at the same reset and clears an omitted session
 * even before it expires. A reading taken since the refill request began wins the race.
 * `weekly_read_at` dates the weekly value alone. Keeping the value keeps its original time.
 *
 * `at` is when the reading was read, not when the provider reported it: newer events carry
 * `written_at`, older ones no time, and nothing here reads it. So a late-read reading is told apart
 * by its windows: outside a refill usage only grows. An ordinary reading leaves the row
 * untouched, when a window it carries with a reset time resets before the stored one, or at the
 * same time with a lower percent. An equal reading is saved, so `read_at` stays fresh. A saved
 * reading announces the change (`announceEngineChange`), at the commit when `sql` is a transaction;
 * a rejected one announces nothing. Returns whether the row was written.
 *
 * An offered account's weekly reading must also pass the shared quota history's ordering
 * checks. A rejection rolls back the whole reading, leaving the caller's transaction usable.
 */
export async function saveUsage(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  reading: UsageReading,
  at: Date,
  source: QuotaSource,
  refillStartedAt?: Date,
  previous?: Date | null,
): Promise<boolean> {
  const write = (tx: postgres.TransactionSql) =>
    writeUsage(tx, account, reading, at, source, refillStartedAt, previous)
  return await (`savepoint` in sql ? sql.savepoint(write) : sql.begin(write)) as boolean
}

/** {@link saveUsage} inside its transaction. */
async function writeUsage(
  sql: postgres.TransactionSql,
  account: string,
  reading: UsageReading,
  at: Date,
  source: QuotaSource,
  refillStartedAt?: Date,
  previous?: Date | null,
): Promise<boolean> {
  const { session, weekly } = reading
  const fresh = refillStartedAt
    ? sql`u.read_at < ${refillStartedAt}`
    : source === QuotaSource.Ping || source === QuotaSource.PlanRead
    ? sql`(u.read_at <= excluded.read_at OR u.read_at = ${previous ?? null})`
    : sql`TRUE`
  const keepSession = refillStartedAt && !session
    ? sql`FALSE`
    : sql`u.session_resets_at > excluded.read_at`
  const sessionPercent = sql`${session?.percent ?? null}::int4`
  const weeklyPercent = sql`${weekly?.percent ?? null}::int4`
  const sessionReset = sql`${session?.resetsAt ?? null}::timestamptz`
  const weeklyReset = sql`${weekly?.resetsAt ?? null}::timestamptz`
  const saved = await sql`
    INSERT INTO engine_usage AS u
      (account, session, weekly, session_resets_at, weekly_resets_at, read_at, weekly_read_at)
    VALUES (${account}, COALESCE(${sessionPercent}, 0), COALESCE(${weeklyPercent}, 0),
      ${sessionReset}, ${weeklyReset}, ${at}, ${weekly ? at : null})
    ON CONFLICT (account) DO UPDATE SET
      session = COALESCE(${sessionPercent},
        CASE WHEN ${keepSession} THEN u.session END, 0),
      session_resets_at = COALESCE(${sessionReset},
        CASE WHEN ${keepSession} THEN u.session_resets_at END),
      weekly = COALESCE(${weeklyPercent},
        CASE WHEN u.weekly_resets_at > excluded.read_at THEN u.weekly END, 0),
      weekly_resets_at = COALESCE(${weeklyReset},
        CASE WHEN u.weekly_resets_at > excluded.read_at THEN u.weekly_resets_at END),
      weekly_read_at = COALESCE(excluded.weekly_read_at,
        CASE WHEN u.weekly_resets_at > excluded.read_at THEN u.weekly_read_at END),
      read_at = excluded.read_at
    WHERE ${fresh} AND NOT (
      excluded.session_resets_at IS NOT NULL AND u.session_resets_at IS NOT NULL AND (
        u.session_resets_at > excluded.session_resets_at OR
        (u.session_resets_at = excluded.session_resets_at AND u.session > excluded.session))
      OR excluded.weekly_resets_at IS NOT NULL AND u.weekly_resets_at IS NOT NULL AND (
        u.weekly_resets_at > excluded.weekly_resets_at OR
        (${!refillStartedAt} AND u.weekly_resets_at = excluded.weekly_resets_at
          AND u.weekly > excluded.weekly)))`
  // The history's lock comes after the usage row's, so aliases of one timeline cannot deadlock.
  if (saved.count === 1 && weekly) {
    const accepted = await recordQuota(sql, {
      account,
      pool: QUOTA_POOL_ALL,
      percent: weekly.percent,
      resetsAt: weekly.resetsAt,
      at,
      source,
      refill: refillStartedAt !== undefined,
    })
    if (!accepted) {
      await sql.rollback()
      return false
    }
  }
  await announceEngineChange(sql, saved.count)
  return saved.count === 1
}
