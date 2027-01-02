/**
 * Every registered project's standing for the ranking (`rank.ts`), read from both engines' lead
 * and planning runs. Read only.
 *
 * @module
 */
import type postgres from "postgres"
import { accountOf, isRepo, type Priorities, weeklyPace } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { issuemillRepo } from "@server/engine-settings/install.ts"
import { runProject, SLOT_MODES } from "./mirror.ts"
import { isOwnRun } from "./own-cap.ts"
import { type Ranking, type Standing, WINDOW_HOURS } from "./rank.ts"

/** The repository name of an `owner/repo#n` issue, as `runProject` reads it. */
const ISSUE_REPO = `^[\\w.-]+/([\\w.-]+)#\\d+$`
/** The full `owner/repo` of an `owner/repo#n` issue, for counting Issuemill's own starts. */
const ISSUE_OWNER_REPO = `^([\\w.-]+/[\\w.-]+)#\\d+$`

/** One group of slot runs, before its project is resolved. */
interface UsageRow {
  /** The project column, else the issue's repository name, else `null`. */
  key: string | null
  /** The working folder, only when `key` is `null`. */
  cwd: string | null
  /** The issue's `owner/repo`, or `null` when it has no `owner/repo#n` reference. */
  issueRepo: string | null
  hours: number
  lastStart: Date | null
  running: number
  started: number
}

/**
 * The ranking at `now` for `priorities`: each project in the order with its position and weight,
 * and from the lead and planning runs ({@link SLOT_MODES}) of both engines, the mirror's
 * `engine_runs` and the own `runs` (a run in both counts once, as the mirror's), its run hours
 * (each run's overlap with the last {@link WINDOW_HOURS} hours, a running run up to `now`), its
 * newest start and its runs running now. A run's project is the old engine's `runProject`. Its
 * pace is the `weeklyPace` of its account in `accounts` (project to account) from that account's
 * `engine_usage` row, 0 without an account or a row.
 */
export async function readRanking(
  tx: postgres.Sql | postgres.TransactionSql,
  priorities: Priorities,
  now: Date,
  accounts: ReadonlyMap<string, string>,
): Promise<Ranking> {
  const since = new Date(now.getTime() - WINDOW_HOURS * 3600_000)
  const modes = `{${SLOT_MODES.join(`,`)}}`
  const rows = await tx<UsageRow[]>`
    WITH slot AS (
      SELECT COALESCE(project, substring(issue FROM ${ISSUE_REPO}::text)) AS key, cwd, issue,
             started_at, ended_at, status = 'running' AS running
        FROM engine_runs WHERE mode = ANY(${modes}::int4[])
      UNION ALL
      SELECT substring(issue FROM ${ISSUE_REPO}::text), cwd, issue, started_at, ended_at,
             status = ${RunStatus.Running}
        FROM runs o WHERE mode = ANY(${modes}::int4[])
         AND NOT EXISTS (SELECT 1 FROM engine_runs r WHERE r.id = o.id))
    SELECT key, CASE WHEN key IS NULL THEN cwd END AS cwd,
           substring(issue FROM ${ISSUE_OWNER_REPO}::text) AS "issueRepo",
           COALESCE(SUM(GREATEST(0, EXTRACT(EPOCH FROM
             LEAST(COALESCE(ended_at, ${now}), ${now}) - GREATEST(started_at, ${since}))))
             FILTER (WHERE COALESCE(ended_at, ${now}) > ${since}), 0)::float8 / 3600 AS hours,
           MAX(started_at) AS "lastStart", (COUNT(*) FILTER (WHERE running))::int AS running,
           (COUNT(*) FILTER (WHERE started_at >= ${since} AND started_at <= ${now}))::int AS started
      FROM slot GROUP BY 1, 2, 3`
  const usage = new Map<
    string,
    Omit<Standing, `name` | `position` | `weight` | `pace`>
  >()
  let own = 0
  let total = 0
  for (const row of rows) {
    const name = runProject(row.key, null, row.cwd ?? ``)
    const seen = usage.get(name) ?? { runHours: 0, lastStart: null, running: 0 }
    const start = row.lastStart?.getTime() ?? null
    usage.set(name, {
      runHours: seen.runHours + row.hours,
      lastStart: seen.lastStart === null || (start !== null && start > seen.lastStart)
        ? start
        : seen.lastStart,
      running: seen.running + row.running,
    })
    total += row.started
    if (row.issueRepo !== null ? isRepo(row.issueRepo, issuemillRepo()) : isOwnRun(null, name)) {
      own += row.started
    }
  }
  const paces = new Map(
    (await tx<{ account: string; weekly: number; weeklyResetsAt: Date | null }[]>`
      SELECT account, weekly, weekly_resets_at AS "weeklyResetsAt" FROM engine_usage`)
      .map((row) => [row.account, weeklyPace(row.weekly, row.weeklyResetsAt, now)]),
  )
  const paceOf = (name: string) => {
    const account = accountOf(accounts, name)
    return account === null ? 0 : paces.get(account) ?? 0
  }
  return {
    policy: { waitHours: priorities.waitHours },
    standings: priorities.order.map((name, position) => ({
      name,
      position,
      weight: priorities.weights[name],
      pace: paceOf(name),
      ...usage.get(name) ?? { runHours: 0, lastStart: null, running: 0 },
    })),
    starts: { own, total },
  }
}
