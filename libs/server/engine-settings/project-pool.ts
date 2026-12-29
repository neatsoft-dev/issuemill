import type postgres from "postgres"
import { Provider, RunMode } from "@domain/engine"
import { readProjectGroups } from "./groups.ts"
import { codeProject } from "./install.ts"

/**
 * Read the compatible members of a project's live group and their new starts over the last day.
 * Pass only outstanding reservations for new runs. Once a run is stored its row wins.
 */
export async function readProjectPool(
  sql: postgres.Sql | postgres.TransactionSql,
  project: string,
  mode: RunMode,
  now: Date,
  pending: readonly { id: string; project: string; account: string }[] = [],
) {
  const owners = await readProjectGroups(sql)
  const group = owners.get(project)?.group.id
  if (!group) return { available: [], reason: `The project has no active group.` }

  const claudeOnly = mode === RunMode.Read || mode === RunMode.Plan
  const members = await sql<{ account: string; provider: Provider; weight: number }[]>`
    SELECT a.account, e.provider, a.weight FROM account_groups a
      JOIN engine_accounts e USING (account)
     WHERE a.group_id = ${group}
       AND (NOT ${claudeOnly} OR e.provider = ${Provider.Claude})
       AND NOT EXISTS (SELECT 1 FROM engine_account_holds h
         WHERE h.account = a.account AND h.until > ${now})
       AND NOT EXISTS (SELECT 1 FROM engine_account_pauses p
         WHERE p.account = a.account AND (p.until IS NULL OR p.until > ${now}))
     ORDER BY a.account`
  if (!members.length) {
    return { available: [], reason: `No compatible account is available in the group.` }
  }

  const reservations = new Map(pending.map((r) => [r.id.toLowerCase(), r]))
  const since = new Date(now.getTime() - 86_400_000)
  const recent = sql`resume_id IS NULL AND started_at BETWEEN ${since} AND ${now}`
  const rows = await sql<
    { id: string; account: string; issue: string | null; cwd: string; recent: boolean }[]
  >`
    SELECT id, account, issue, cwd, (${recent}) AS recent FROM runs
     WHERE (account = ANY(${members.map((m) => m.account)}::text[]) AND ${recent})
        OR id = ANY(${[...reservations.keys()]}::uuid[])`
  const starts = new Map<string, number>()
  function count(project: string, account: string) {
    if (owners.get(project)?.group.id === group) {
      starts.set(account, (starts.get(account) ?? 0) + 1)
    }
  }
  for (const row of rows) {
    reservations.delete(row.id)
    if (row.recent) count(codeProject(row.issue, row.cwd), row.account)
  }
  for (const r of reservations.values()) count(r.project, r.account)
  return {
    available: members.map((m) => ({ ...m, starts: starts.get(m.account) ?? 0 })),
    reason: null,
  }
}
