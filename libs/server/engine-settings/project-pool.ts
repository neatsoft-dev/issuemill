import type postgres from "postgres"
import {
  Provider,
  type ProviderPool,
  WEEK_MS,
  weeklyPace,
  type WeightedAccount,
} from "@domain/engine"
import { readAccountHolds } from "@server/engine-queue/own-settings.ts"
import { accountStop } from "@server/engine-queue/stops.ts"
import { QUOTA_GAP_MS, QUOTA_POOL_ALL } from "@server/engine-runs/quota-history.ts"
import { type QuotaPromotion, windowPromotions } from "@server/engine-runs/quota-promotions.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { readAccountPauses } from "./account-pause.ts"
import { readProjectGroups } from "./groups.ts"
import { codeProject } from "./install.ts"

/** The accounts of one live group, and those of them that may start runs now, by name. */
export interface GroupPool extends ProviderPool {
  group: string
  /** Every account of the group, with why it may start nothing now (`accountStop`), or `null`. */
  members: ReadonlyMap<string, string | null>
  /** Why no account of the group may start, or `null` when one may. */
  reason: string | null
}

/**
 * The pool of every live group at `now`, by group id, one with no account included. A member is
 * available when the host offers it and no hold or pause of it is in force. Its `starts` are its
 * new (not resumed) runs of the last 24 hours whose project the group owns now. Fresh weekly quota
 * readings, confirmed refills, trusted `promotions`, session limits, and active/recent runs across
 * subscription aliases enrich each available account with optional `pace`, `assigned`, and
 * `sessionLimited` fields.
 */
export async function readGroupPools(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
  promotions: readonly QuotaPromotion[] = [],
): Promise<Map<string, GroupPool>> {
  const rows = await sql<{
    group: string
    name: string
    /** `null`: the group has no account. */
    account: string | null
    /** `null`: the host has no sign-in for it. */
    provider: Provider | null
    weight: number
    subscription: string | null
  }[]>`
    SELECT g.id AS "group", g.name, a.account, e.provider, a.weight,
           COALESCE(e.quota_primary, e.account) AS subscription
      FROM groups g LEFT JOIN account_groups a ON a.group_id = g.id
      LEFT JOIN engine_accounts e ON e.account = a.account
     WHERE g.deleted_at IS NULL
     ORDER BY a.account`
  const held = await readAccountHolds(sql)
  const pauses = await readAccountPauses(sql, now)
  const owners = await readProjectGroups(sql)
  const since = new Date(now.getTime() - 86_400_000)
  const runs = await sql<{ account: string; issue: string | null; cwd: string }[]>`
    SELECT account, issue, cwd FROM runs
     WHERE resume_id IS NULL AND started_at BETWEEN ${since} AND ${now}`
  const starts = new Map<string, number>()
  for (const { account, issue, cwd } of runs) {
    const key = `${owners.get(codeProject(issue, cwd))?.group.id} ${account}`
    starts.set(key, (starts.get(key) ?? 0) + 1)
  }

  const latestRows = await sql<{
    provider: Provider
    subscription: string
    pool: string
    lastAt: Date
    percent: number
    resetsAt: Date | null
  }[]>`
    SELECT DISTINCT ON (provider, subscription, pool)
           provider, subscription, pool, last_at AS "lastAt", percent, resets_at AS "resetsAt"
      FROM engine_quota_history
     ORDER BY provider, subscription, pool, first_at DESC, tie_order DESC`
  const refillRows = await sql<{
    provider: Provider
    subscription: string
    pool: string
    firstAt: Date
    resetsAt: Date | null
  }[]>`
    SELECT DISTINCT ON (provider, subscription, pool)
           provider, subscription, pool, first_at AS "firstAt", resets_at AS "resetsAt"
      FROM engine_quota_history
     WHERE refill AND first_at <= ${now}
     ORDER BY provider, subscription, pool, first_at DESC, tie_order DESC`
  const usageRows = await sql<{
    account: string
    session: number
    sessionResetsAt: Date | null
    readAt: Date
  }[]>`
    SELECT account, session, session_resets_at AS "sessionResetsAt", read_at AS "readAt"
      FROM engine_usage`
  const freshSince = new Date(now.getTime() - QUOTA_GAP_MS)
  const activeRuns = await sql<{
    provider: Provider
    subscription: string
    status: number
    startedAt: Date
  }[]>`
    SELECT e.provider, COALESCE(e.quota_primary, e.account) AS subscription,
           r.status, r.started_at AS "startedAt"
      FROM runs r
      JOIN engine_accounts e ON e.account = r.account
     WHERE r.status = ${RunStatus.Running}
        OR (r.started_at >= ${freshSince} AND r.started_at <= ${now})`

  const scopeKey = (provider: Provider, subscription: string, pool: string) =>
    `${provider}:${subscription}:${pool}`
  const latestByScope = new Map(
    latestRows.map((r) => [scopeKey(r.provider, r.subscription, r.pool), r]),
  )
  const refillByScope = new Map(
    refillRows.map((r) => [scopeKey(r.provider, r.subscription, r.pool), r]),
  )
  const usageByAccount = new Map(usageRows.map((r) => [r.account, r]))
  const runsBySub = Map.groupBy(activeRuns, (r) => `${r.provider}:${r.subscription}`)
  const resolvePromos = windowPromotions(promotions, now)

  const pools = new Map<string, GroupPool>()
  for (const [group, entries] of Map.groupBy(rows, (row) => row.group)) {
    const members = new Map<string, string | null>()
    const available: WeightedAccount[] = []
    for (const { account, provider, weight, subscription } of entries) {
      if (account === null) continue
      const signedIn = provider !== null
      const stop = accountStop(
        account,
        signedIn,
        held.get(account),
        now,
        pauses.get(account),
      )
      members.set(account, stop)
      if (signedIn && stop === null) {
        const count = starts.get(`${group} ${account}`) ?? 0
        const entry: WeightedAccount = { account, provider, weight, starts: count }
        const sub = subscription ?? account
        const quotaPool = provider === Provider.Antigravity ? `gemini` : QUOTA_POOL_ALL
        const key = scopeKey(provider, sub, quotaPool)
        const latest = latestByScope.get(key)
        if (
          latest &&
          latest.lastAt <= now &&
          now.getTime() - latest.lastAt.getTime() <= QUOTA_GAP_MS &&
          latest.resetsAt !== null &&
          latest.resetsAt > now &&
          latest.resetsAt.getTime() - now.getTime() <= WEEK_MS
        ) {
          const refillRow = refillByScope.get(key)
          const refillAt = refillRow &&
              refillRow.firstAt <= latest.lastAt &&
              refillRow.firstAt.getTime() > latest.resetsAt.getTime() - WEEK_MS &&
              (refillRow.resetsAt === null ||
                refillRow.resetsAt.getTime() === latest.resetsAt.getTime())
            ? refillRow.firstAt
            : null
          const resolved = resolvePromos(
            { provider, subscription: sub, pool: quotaPool },
            latest.resetsAt,
            refillAt,
          )
          const pace = resolved === null
            ? 0
            : weeklyPace(latest.percent, latest.resetsAt, now, { refillAt, promotions: resolved })
          if (pace > 0) entry.pace = pace
          const subRuns = runsBySub.get(`${provider}:${sub}`) ?? []
          const assigned = subRuns.filter(
            (r) =>
              r.status === RunStatus.Running ||
              (r.startedAt >= latest.lastAt && r.startedAt <= now),
          ).length
          if (assigned > 0) entry.assigned = assigned
        }
        const usage = usageByAccount.get(account)
        if (
          usage &&
          usage.session >= 100 &&
          usage.sessionResetsAt !== null &&
          usage.sessionResetsAt > now &&
          usage.readAt <= now
        ) {
          entry.sessionLimited = true
        }
        available.push(entry)
      }
    }
    const reason = available.length > 0
      ? null
      : members.size > 0
      ? [...members.values()].join(`; `)
      : `Group ${entries[0].name} has no account`
    pools.set(group, { group, members, available, reason })
  }
  return pools
}
