/**
 * The recheck of a Codex account a usage limit holds: its provider may give the allowance back
 * before the reset the hold waits for, so the dispatcher reads the plan limits again and lifts the
 * hold when they prove a refill (docs/queue-dispatch.md, "A refusal at the usage limit").
 *
 * @module
 */
import type postgres from "postgres"
import {
  codexRefillAllowed,
  holdRefilled,
  LIMIT_HOLD_MS,
  type PlanLimits,
  Provider,
  WEEKLY_FULL,
} from "@domain/engine"
import { readAccountPauses } from "@server/engine-settings/account-pause.ts"
import { readGroupPauses } from "@server/engine-settings/group-pause.ts"
import type { RateLimitsRead } from "@server/engine-runs/+lib.ts"
import { saveProviderUsage, saveUsage, type UsageReading } from "@server/engine-runs/usage.ts"
import { QUOTA_POOL_ALL, QuotaSource } from "@server/engine-runs/quota-history.ts"
import { USAGE_READ_EVERY_MS, USAGE_RETRIES, USAGE_RETRY_MS } from "./usage-reader.ts"
import { DiagnosticError, failureCategory } from "./failure.ts"

/** How long one account waits between two reads, whatever the first one gave. */
export const HOLD_RECHECK_EVERY_MS = 10 * 60 * 1000

interface PlanAccount {
  account: string
  subscription: string
}

interface DueAccount extends PlanAccount {
  previous: Date | null
}

/** A hold as read before the limits were: what {@link HoldStore.lift} must still find. */
export interface HeldAccount extends PlanAccount {
  until: Date
  runId: string
  createdAt: Date
}

/** What the recheck needs from the database. */
export interface HoldStore {
  due(now: Date): Promise<DueAccount[]>
  save(
    target: DueAccount,
    source: string,
    reading: UsageReading,
    at: Date,
    limits?: PlanLimits,
  ): Promise<boolean>
  /**
   * The Codex accounts a limit refusal holds past `now` and past an hour from its start (a shorter
   * hold names no window and soon ends), without an owner's pause, the oldest hold first.
   */
  candidates(now: Date): Promise<HeldAccount[]>
  /** Stores the refill and removes the matching hold together, or returns false for stale data. */
  lift(hold: HeldAccount, reading: UsageReading, startedAt: Date): Promise<boolean>
}

/** The {@link HoldStore} on `sql`. */
export function holdStore(sql: postgres.Sql): HoldStore {
  return {
    due: (now) => {
      const cutoff = new Date(now.getTime() - USAGE_READ_EVERY_MS)
      return sql<DueAccount[]>`
      SELECT DISTINCT ON (COALESCE(a.quota_primary, a.account))
        a.account, COALESCE(a.quota_primary, a.account) AS subscription, u.read_at AS previous
      FROM engine_accounts a JOIN account_groups m ON m.account = a.account
      LEFT JOIN engine_usage u ON u.account = a.account
      LEFT JOIN LATERAL (
        SELECT last_at, resets_at FROM engine_quota_history
        WHERE provider = a.provider AND subscription = COALESCE(a.quota_primary, a.account)
          AND pool = ${QUOTA_POOL_ALL} ORDER BY first_at DESC LIMIT 1
      ) h ON TRUE
      WHERE a.provider = ${Provider.Codex} AND m.group_id IN (SELECT p.group_id FROM queue_projects q
            JOIN project_accounts p USING (project)
            JOIN groups g ON g.id = p.group_id AND g.deleted_at IS NULL
           WHERE NOT q.shadow)
        AND NOT EXISTS (SELECT FROM engine_account_pauses WHERE account = a.account
          AND (until IS NULL OR until > ${now}))
        AND NOT EXISTS (SELECT FROM engine_group_pauses WHERE group_id = m.group_id
          AND (until IS NULL OR until > ${now}))
        AND NOT EXISTS (SELECT FROM engine_account_holds WHERE account = a.account
          AND until > ${now} AND (sign_in OR failures_wait_ms IS NOT NULL))
        AND (COALESCE(h.last_at, u.weekly_read_at) IS NULL
          OR COALESCE(h.last_at, u.weekly_read_at) <= ${cutoff}
          OR COALESCE(h.last_at, u.weekly_read_at) > ${now}
          OR CASE WHEN h.last_at IS NULL THEN u.weekly_resets_at ELSE h.resets_at END <= ${now})
      ORDER BY COALESCE(a.quota_primary, a.account), a.account`
    },
    save: (target, source, reading, at, limits) =>
      saveProviderUsage(sql, target.account, reading, at, QuotaSource.PlanRead, {
        previous: target.previous,
        provider: Provider.Codex,
        subscription: target.subscription,
        sources: [target.account, source],
        allowRefill: limits !== undefined && codexRefillAllowed(limits) &&
          (reading.weekly?.percent ?? WEEKLY_FULL) < WEEKLY_FULL,
      }),
    candidates: async (now) => {
      const rows = await sql<(HeldAccount & { groupId: string | null })[]>`
        SELECT h.account, COALESCE(a.quota_primary, a.account) AS subscription,
          h.until, h.run_id AS "runId", h.created_at AS "createdAt", m.group_id AS "groupId"
          FROM engine_account_holds h
          JOIN engine_accounts a ON a.account = h.account AND a.provider = ${Provider.Codex}
          LEFT JOIN account_groups m ON m.account = h.account
         WHERE h.until > ${now} AND h.failures_wait_ms IS NULL AND NOT h.sign_in
           AND h.until > h.created_at + ${LIMIT_HOLD_MS}::int4 * interval '1 millisecond'
         ORDER BY h.created_at, h.account`
      const paused = await readAccountPauses(sql, now)
      const pausedGroups = await readGroupPauses(sql, now)
      return rows
        .filter((row) =>
          !paused.has(row.account) && !(row.groupId && pausedGroups.has(row.groupId))
        )
        .map(({ groupId: _, ...row }) => row)
    },
    lift: (hold, reading, startedAt) =>
      sql.begin(async (tx) => {
        const [current] = await tx`
          SELECT h.account FROM engine_account_holds h JOIN engine_accounts a USING (account)
           WHERE h.account = ${hold.account} AND until = ${hold.until}
             AND a.provider = ${Provider.Codex} AND COALESCE(a.quota_primary, a.account) = ${hold.subscription}
             AND run_id IS NOT DISTINCT FROM ${hold.runId} AND created_at = ${hold.createdAt}
             AND failures_wait_ms IS NULL AND NOT sign_in
          FOR UPDATE OF h FOR SHARE OF a`
        const saved = current &&
          await saveUsage(tx, hold.account, reading, startedAt, QuotaSource.PlanRead, startedAt)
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
 * Read due live subscriptions and recheck one hold, longest waiting first. Read the held login
 * first and only once, including on failure. Unknown aliases can share a token, so reads run
 * serially and overlapping polls join the same promise. Only a committed lift requests a pass.
 */
export function holdRecheck(deps: HoldRecheckDeps): () => Promise<boolean> {
  const attempts = new Map<string, number>()
  const retries = new Map<string, { at: number; failures: number }>()
  const poll = async () => {
    const now = deps.now().getTime()
    const last = ({ account }: HeldAccount) => attempts.get(account) ?? 0
    const [hold] = (await deps.store.candidates(new Date(now)))
      .filter((held) => {
        const age = now - last(held)
        // A time ahead of the clock counts as old.
        return age < 0 || age >= HOLD_RECHECK_EVERY_MS
      })
      .sort((a, b) => last(a) - last(b))
    const due = new Map<string, DueAccount>()
    for (const target of await deps.store.due(new Date(now))) {
      const retry = retries.get(target.subscription)
      if (retry) {
        const wait = retry.failures % (USAGE_RETRIES + 1) ? USAGE_RETRY_MS : USAGE_READ_EVERY_MS
        if (now >= retry.at && now - retry.at < wait) continue
      }
      due.set(target.subscription, target)
    }
    let lifted = false
    let failed: DiagnosticError | undefined
    const reads: PlanAccount[] = hold ? [hold] : []
    for (const target of due.values()) {
      if (target.subscription !== hold?.subscription) reads.push(target)
    }
    for (const source of reads) {
      const { account, subscription } = source
      const target = due.get(subscription)
      const startedAt = deps.now()
      if (source === hold) attempts.set(account, startedAt.getTime())
      if (target) {
        retries.set(subscription, {
          at: startedAt.getTime(),
          failures: (retries.get(subscription)?.failures ?? 0) + 1,
        })
      }
      try {
        const read = await deps.read(account)
        if (!read.success) throw new DiagnosticError(read.error)
        const { limits, reading } = read.output
        const end = deps.now()
        if (!reading.weekly?.resetsAt || reading.weekly.resetsAt <= end) continue
        if (source === hold && holdRefilled(limits, hold.until, end)) {
          // An ordinary save first would count as competing evidence against this refill.
          if (!await deps.store.lift(hold, reading, startedAt)) continue
          lifted = true
          deps.log(
            `dispatcher: ${account}: Codex refilled its allowance; its hold until ` +
              `${hold.until.toISOString()} is lifted`,
          )
        } else if (target) {
          const session = reading.session?.resetsAt && reading.session.resetsAt > end
            ? reading.session
            : null
          if (
            !await deps.store.save(
              target,
              account,
              { session, weekly: reading.weekly },
              startedAt,
              limits,
            )
          ) continue
        } else continue
        retries.delete(subscription)
      } catch (error) {
        const message = `${account}: ${failureCategory(error)}`
        if (source === hold) failed = new DiagnosticError(message)
        else deps.log(`dispatcher: Codex usage not refreshed: ${message}`)
      }
    }
    if (failed) throw failed
    return lifted
  }
  let pending: Promise<boolean> | undefined
  return () =>
    pending ??= poll().finally(() => {
      pending = undefined
    })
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
