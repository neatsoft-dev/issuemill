import type postgres from "postgres"
import {
  accountOf,
  type AccountUsage,
  accountWeek,
  DEFAULT_ACCOUNT,
  failureHold,
  limitHold,
  signInHold,
} from "@domain/engine"
import { ownUsage, readAccountHolds } from "@server/engine-queue/+lib.ts"
import { readAccountProviders, readProjectAccounts } from "@server/engine-settings/account.ts"
import { readAccountPauses } from "@server/engine-settings/account-pause.ts"
import { type GroupScope, inScope, readAccountGroups } from "@server/engine-settings/groups.ts"
import { accountStats, readAccountMerged, readAccountRuns } from "./account-stats.ts"
import { EMPTY_PROJECT_ALIASES, type ProjectAliases } from "./project-aliases.ts"

/**
 * Every account that a project of `names` runs on, that the host has a sign-in for or that
 * a group owns, by name, that `scope` sees (`null`: all), each with its group, its projects in the
 * order of `names` and its usage reading at `now`, shown as information. A reading 15 minutes old
 * or more, or dated ahead ({@link ownUsage}), is none, so the page never shows an old reading as
 * current. `personal` is always listed,
 * since a run of no project signs in as it. Each comes with the hold in force at
 * `now`, if any, and its runs, merged PRs and spend today and in 7 days ({@link accountStats}),
 * read for every account at once in two queries (runs, merged PRs), and its weekly window from the
 * stored reading of any age ({@link accountWeek}), as the ranking reads it. Names only: no token is
 * read here.
 */
export async function readAccountUsage(
  db: postgres.Sql,
  names: readonly string[],
  now: Date,
  scope: GroupScope | null = null,
  aliases: ProjectAliases = EMPTY_PROJECT_ALIASES,
): Promise<AccountUsage[]> {
  const accounts = await readProjectAccounts(db)
  const groups = await readAccountGroups(db)
  const providers = await readAccountProviders(db)
  const offered = new Set(providers.keys())
  // Aliased, so the row reads the same on a connection that turns names to camel case.
  const usage = new Map(
    (await db<
      {
        account: string
        session: number
        weekly: number
        readAt: Date
        weeklyReadAt: Date | null
        sessionResetsAt: Date | null
        weeklyResetsAt: Date | null
      }[]
    >`
      SELECT account, session, weekly, read_at AS "readAt",
        weekly_read_at AS "weeklyReadAt",
        session_resets_at AS "sessionResetsAt", weekly_resets_at AS "weeklyResetsAt"
        FROM engine_usage`)
      .map((row) => [row.account, row]),
  )
  const holds = await readAccountHolds(db)
  const pauses = await readAccountPauses(db, now)
  const used = names.flatMap((project) => accountOf(accounts, project) ?? [])
  const all = new Set([DEFAULT_ACCOUNT, ...offered, ...used, ...groups.keys(), ...pauses.keys()])
  const seen = [...all].filter((name) => inScope(scope, groups.get(name)?.id ?? null))
  const runs = await readAccountRuns(db, now)
  const stats = accountStats(
    seen,
    runs,
    accounts,
    await readAccountMerged(db, now),
    aliases.ownerOf,
  )
  return seen.sort().map((name) => {
    const row = usage.get(name)
    const fresh = row && ownUsage({
      session: row.session,
      weekly: row.weekly,
      read_at: row.readAt,
      session_resets_at: row.sessionResetsAt,
      weekly_resets_at: row.weeklyResetsAt,
    }, now)
    const held = holds.get(name)
    const hold = held && held.until > now
      ? { until: held.until.toISOString(), failures: held.failures, signIn: held.signIn }
      : null
    const paused = pauses.get(name)
    return {
      name,
      signedIn: offered.has(name),
      ...(providers.has(name) ? { provider: providers.get(name)! } : {}),
      group: groups.get(name) ?? null,
      projects: names.filter((project) => accountOf(accounts, project) === name),
      usage: row && fresh
        ? {
          ...fresh,
          readAt: row.readAt.toISOString(),
          weeklyReadAt: row.weeklyReadAt?.toISOString() ?? null,
        }
        : null,
      hold: hold && {
        ...hold,
        reason: (hold.signIn ? signInHold : hold.failures ? failureHold : limitHold)(
          name,
          hold.until,
        ),
      },
      pause: paused ? { reason: paused.reason, until: paused.until?.toISOString() ?? null } : null,
      stats: stats.get(name)!,
      week: row ? accountWeek(row.weekly, row.weeklyResetsAt, now) : null,
    }
  })
}
