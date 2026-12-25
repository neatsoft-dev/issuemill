/** Host configuration and eligibility of group provider pools. */
import type postgres from "postgres"
import { AccountName, Provider, type ProviderPool } from "@domain/engine"
import { type } from "arktype"

export const GroupPools = type({
  "+": `reject`,
  group: type(`string.uuid`).pipe((id) => id.toLowerCase()),
  accounts: AccountName.array(),
  claude: AccountName,
}).narrow(({ accounts, claude }) =>
  accounts.includes(claude) && new Set(accounts).size === accounts.length
).array().narrow((pools) => new Set(pools.map((pool) => pool.group)).size === pools.length)

/**
 * Resolve configured pools for both the queue and the launcher. The database owns membership:
 * listing a name cannot grant access to an account outside the group. Only quota exhaustion or the
 * owner's pause of the account (`engine_account_pauses`) permits switching away from a primary,
 * never a failed login or a repeated failure hold.
 */
export async function readRunPools(
  sql: postgres.Sql | postgres.TransactionSql,
  settings: typeof GroupPools.infer | undefined,
  now: Date,
): Promise<Map<string, ProviderPool>> {
  const pools = new Map<string, ProviderPool>()
  if (!settings) return pools
  const rows = await sql<{
    account: string
    group: string
    provider: Provider | null
    /** Held or paused. */
    held: boolean
    failed: boolean
    signIn: boolean
  }[]>`
    SELECT a.account, a.group_id AS "group", e.provider,
           (h.account IS NOT NULL OR p.account IS NOT NULL) AS held,
           h.failures_wait_ms IS NOT NULL AS failed, h.sign_in IS TRUE AS "signIn"
      FROM account_groups a
      LEFT JOIN engine_accounts e ON e.account = a.account
      LEFT JOIN engine_account_holds h ON h.account = a.account AND h.until > ${now}
      LEFT JOIN engine_account_pauses p ON p.account = a.account
           AND (p.until IS NULL OR p.until > ${now})
     WHERE a.group_id = ANY(${settings.map((pool) => pool.group)}::uuid[])`
  const members = new Map(rows.map((row) => [row.account, row]))
  const byGroup = new Map(settings.map((config) => {
    const available = config.accounts.flatMap((account) => {
      const member = members.get(account)
      if (member?.group !== config.group || !member.provider || member.held) return []
      return [{ account, provider: member.provider }]
    })
    return [config.group, { ...config, available }] as const
  }))
  for (const row of rows) {
    const pool = byGroup.get(row.group)
    if (!pool) continue
    const eligible = row.provider && !row.signIn && !row.failed &&
      pool.accounts.includes(row.account)
    const reviewer = members.get(pool.claude)
    const claudeQuota = !row.signIn && reviewer?.group === row.group &&
      reviewer.provider === Provider.Claude && reviewer.held && !reviewer.failed && !reviewer.signIn
    pools.set(row.account, {
      claude: pool.claude,
      available: eligible ? pool.available : [],
      claudeQuota,
    })
  }
  return pools
}
