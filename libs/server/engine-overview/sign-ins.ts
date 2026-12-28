/**
 * The accounts whose sign-in expired, as Now and the `needs_me` MCP tool list them.
 *
 * @module
 */
import type postgres from "postgres"
import type { SignInHold } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import {
  type GroupScope,
  inScope,
  type ProjectGroup,
  readAccountGroups,
  runGroup,
} from "@server/engine-settings/groups.ts"

/**
 * One row per account with a live sign-in hold at `now` from a job without an issue, by account,
 * of those `scope` sees: both the account and the run. `groups` is what `readProjectGroups` read.
 */
export async function readSignIns(
  sql: postgres.Sql,
  now: Date,
  scope: GroupScope,
  groups: ReadonlyMap<string, ProjectGroup>,
): Promise<SignInHold[]> {
  // The account is the hold's primary key. Recheck it outside the overview cache so an
  // expired hold, a successful new run or a change of account group removes the request.
  const holds = await sql<{
    id: string
    name: string
    cwd: string
    account: string
  }[]>`
    SELECT r.id, r.name, r.cwd, r.account
    FROM engine_account_holds h JOIN runs r ON r.id = h.run_id AND r.account = h.account
    WHERE h.sign_in AND h.until > ${now} AND r.issue IS NULL AND r.status = ${RunStatus.Limited}
      AND NOT EXISTS (SELECT 1 FROM runs newer WHERE newer.account = r.account
        AND newer.started_at > r.started_at AND newer.status = ${RunStatus.Done})
    ORDER BY r.account`
  if (!holds.length) return []
  const accounts = await readAccountGroups(sql)
  return holds.filter((row) =>
    inScope(scope, accounts.get(row.account)?.id ?? null) &&
    inScope(scope, runGroup({ ...row, issue: null }, groups, accounts))
  )
    .map(({ id, name, account }) => ({ id, name, account }))
}
