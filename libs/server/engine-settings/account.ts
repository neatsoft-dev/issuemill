/**
 * The accounts on offer (`engine_accounts`), the profiles whose token file the dispatcher last
 * found on the host. Only names live here: the token stays in its file on the host.
 *
 * @module
 */
import type postgres from "postgres"
import { type OfferedAccount, Provider } from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"

/** The lock key for replacing offered accounts. */
const ACCOUNT_LOCK = 4_900_358

/** The accounts on offer, by name: the profiles with a non-empty token file on the host. */
export async function readOfferedAccounts(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ account: string }[]>`
    SELECT account FROM engine_accounts ORDER BY account`
  return rows.map((row) => row.account)
}

/** The coding agent of each account on offer, by name (docs/engine-providers.md). */
export async function readAccountProviders(sql: postgres.Sql): Promise<Map<string, Provider>> {
  const rows = await sql<{ account: string; provider: number }[]>`
    SELECT account, provider FROM engine_accounts`
  return new Map(rows.map((row) => [row.account, row.provider as Provider]))
}

/** The coding agent `account` signs in to: its offered row's, else Claude Code. */
export async function readAccountProvider(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
): Promise<Provider> {
  const [row] = await sql<{ provider: number }[]>`
    SELECT provider FROM engine_accounts WHERE account = ${account}`
  return (row?.provider ?? Provider.Claude) as Provider
}

/** An account signed in on the host, with what only the host can tell about it. */
export interface HostAccount extends OfferedAccount {
  /** Within this provider, aliases use the primary account's quota. Others use their own. */
  quotaPrimary?: string
}

/**
 * Replaces the accounts on offer with `accounts` when the set, a provider or a quota mapping
 * differs, in one transaction with a change notice so open pages show it; the same set writes
 * nothing. Run by the
 * dispatcher on the host, the only process that can see the sign-in files. Each name must be an
 * `AccountName` and appear once (`accountsRecorder` drops a name under two providers).
 */
export async function saveOfferedAccounts(
  sql: postgres.Sql,
  accounts: readonly HostAccount[],
  now: Date,
): Promise<boolean> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    await db`SELECT pg_advisory_xact_lock(${ACCOUNT_LOCK})`
    const key = (a: { account: string; provider: number; quota_primary: string | null }) =>
      `${a.account}:${a.provider}:${a.quota_primary ?? ``}`
    const before = (await db<{ account: string; provider: number; primary: string | null }[]>`
      SELECT account, provider, quota_primary AS "primary" FROM engine_accounts`)
      .map(({ primary, ...row }) => key({ ...row, quota_primary: primary })).sort()
    const after = [...new Map(accounts.map((a) => [a.account, a]))]
      .map(([account, a]) => ({
        account,
        provider: a.provider,
        quota_primary: a.quotaPrimary ?? null,
      }))
      .sort((a, b) => a.account < b.account ? -1 : 1)
    // Both sides sorted by key: `agy-one:` sorts before `agy:`, unlike the names.
    if (before.join(`\n`) === after.map(key).sort().join(`\n`)) return false
    const names = after.map((a) => a.account)
    await db`DELETE FROM engine_accounts WHERE NOT (account = ANY(${names}::text[]))`
    if (after.length > 0) {
      await db`
        INSERT INTO engine_accounts ${db(after.map((a) => ({ ...a, seen_at: now })))}
        ON CONFLICT (account) DO UPDATE SET provider = EXCLUDED.provider,
          quota_primary = EXCLUDED.quota_primary`
    }
    await announceEngineChange(db, 1)
    return true
  }) as boolean
}
