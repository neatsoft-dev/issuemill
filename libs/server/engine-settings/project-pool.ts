import type postgres from "postgres"
import type { Provider, ProviderPool } from "@domain/engine"
import { readAccountHolds } from "@server/engine-queue/own-settings.ts"
import { accountStop } from "@server/engine-queue/stops.ts"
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
 * new (not resumed) runs of the last 24 hours whose project the group owns now.
 */
export async function readGroupPools(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, GroupPool>> {
  const rows = await sql<{
    group: string
    name: string
    /** `null`: the group has no account. */
    account: string | null
    /** `null`: the host has no sign-in for it. */
    provider: Provider | null
    weight: number
  }[]>`
    SELECT g.id AS "group", g.name, a.account, e.provider, a.weight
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
  const pools = new Map<string, GroupPool>()
  for (const [group, entries] of Map.groupBy(rows, (row) => row.group)) {
    const members = new Map<string, string | null>()
    const available = []
    for (const { account, provider, weight } of entries) {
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
        available.push({ account, provider, weight, starts: count })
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
