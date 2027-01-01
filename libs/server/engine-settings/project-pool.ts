import type postgres from "postgres"
import type { Provider, ProviderPool } from "@domain/engine"
import { readProjectGroups } from "./groups.ts"
import { codeProject } from "./install.ts"

/** The accounts of one live group that may start runs now, by name. */
export interface GroupPool extends ProviderPool {
  group: string
}

/**
 * The pool of every live group at `now`, under each of its member accounts. A member is available
 * when the host offers it and no hold or pause of it is in force. Its `starts` are its new
 * (not resumed) runs of the last 24 hours whose project the group owns now. A group none of whose
 * accounts the host offers has no pool, so its projects stay on their own account.
 */
export async function readGroupPools(
  sql: postgres.Sql | postgres.TransactionSql,
  now: Date,
): Promise<Map<string, GroupPool>> {
  const members = await sql<{
    account: string
    group: string
    /** `null`: the host has no sign-in for it. */
    provider: Provider | null
    weight: number
    free: boolean
  }[]>`
    SELECT a.account, a.group_id AS "group", e.provider, a.weight,
       NOT EXISTS (SELECT 1 FROM engine_account_holds h
         WHERE h.account = a.account AND h.until > ${now})
       AND NOT EXISTS (SELECT 1 FROM engine_account_pauses p
         WHERE p.account = a.account AND (p.until IS NULL OR p.until > ${now})) AS free
      FROM account_groups a JOIN groups g ON g.id = a.group_id AND g.deleted_at IS NULL
      LEFT JOIN engine_accounts e ON e.account = a.account
     ORDER BY a.account`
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
  const offered = Map.groupBy(
    members.flatMap(({ provider, ...m }) => provider === null ? [] : [{ ...m, provider }]),
    (m) => m.group,
  )
  const pools = new Map<string, GroupPool>()
  for (const [group, entries] of offered) {
    const available = entries.filter((m) => m.free).map(({ account, provider, weight }) => (
      { account, provider, weight, starts: starts.get(`${group} ${account}`) ?? 0 }
    ))
    for (const m of members) if (m.group === group) pools.set(m.account, { group, available })
  }
  return pools
}
