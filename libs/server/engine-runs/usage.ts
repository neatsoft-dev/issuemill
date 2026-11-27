/**
 * The writer of an account's row of `engine_usage`: its runs' `rate_limit_event` readings and the
 * dispatcher's weekly fallback (docs/engine-queue.md, "Accounts").
 *
 * @module
 */
import type postgres from "postgres"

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
 * Stores `reading`, taken at `at`, as `account`'s row; the last write wins, so a row dated ahead
 * of the clock is replaced too. A window the reading leaves out keeps the stored one while that
 * has not reset by `at`, and reads 0 after; a window without a reset time keeps the stored reset
 * time while it lies after `at`.
 */
export async function saveUsage(
  sql: postgres.Sql,
  account: string,
  reading: UsageReading,
  at: Date,
): Promise<void> {
  const { session, weekly } = reading
  const sessionPercent = sql`${session?.percent ?? null}::int4`
  const weeklyPercent = sql`${weekly?.percent ?? null}::int4`
  const sessionReset = sql`${session?.resetsAt ?? null}::timestamptz`
  const weeklyReset = sql`${weekly?.resetsAt ?? null}::timestamptz`
  await sql`
    INSERT INTO engine_usage AS u
      (account, session, weekly, session_resets_at, weekly_resets_at, read_at)
    VALUES (${account}, COALESCE(${sessionPercent}, 0), COALESCE(${weeklyPercent}, 0),
      ${sessionReset}, ${weeklyReset}, ${at})
    ON CONFLICT (account) DO UPDATE SET
      session = COALESCE(${sessionPercent},
        CASE WHEN u.session_resets_at > excluded.read_at THEN u.session END, 0),
      session_resets_at = COALESCE(${sessionReset},
        CASE WHEN u.session_resets_at > excluded.read_at THEN u.session_resets_at END),
      weekly = COALESCE(${weeklyPercent},
        CASE WHEN u.weekly_resets_at > excluded.read_at THEN u.weekly END, 0),
      weekly_resets_at = COALESCE(${weeklyReset},
        CASE WHEN u.weekly_resets_at > excluded.read_at THEN u.weekly_resets_at END),
      read_at = excluded.read_at`
}
