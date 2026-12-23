/**
 * The Spend page's read (docs/spend-page.md), from the mirrored `engine_*` tables and `v_*` views,
 * through the overview's own readers.
 *
 * @module
 */
import type postgres from "postgres"
import type { DateRange } from "@spy4x/time/date"
import { currentPeriod, PeriodUnit } from "@spy4x/time/period"
import { addDays, isoDateInTz, zonedDateTime } from "@spy4x/time/tz"
import { type EngineSpend, rangeDays } from "@domain/engine"
import {
  type GroupScope,
  inScope,
  readHeldGroups,
  readLimitsSum,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import { engineTimeZone, slugProject } from "@server/engine-settings/install.ts"
import { readLastImport } from "./banner.ts"
import { projectDailySeries, readDailyIn, readSessionSpend } from "./daily.ts"
import { localDayBounds } from "./days.ts"
import { projectKpis, readKpis, readTodayMicros } from "./kpis.ts"
import { projectScope } from "./project-scope.ts"
import { readProjectNames } from "./projects.ts"
import { readNewRunFacts, readRunFacts } from "./runs.ts"
import { readSlowStepsIn } from "./slow-steps.ts"
import { projectSpend, readSlugSpendIn } from "./spend.ts"
import type { Span } from "./since.ts"
import { readTimeLostIn } from "./time-lost.ts"

/** How far back the key figures of a project look: 30 × 24 hours ({@link projectKpis}). */
const MONTH_MS = 30 * 24 * 60 * 60 * 1000

/** The engine month that holds `now`, from its 1st to its last day. */
export function currentMonth(now: Date, tz = engineTimeZone()): DateRange {
  const { from, to } = currentPeriod(PeriodUnit.Month, { now, timeZone: tz })
  return { from, to }
}

/**
 * The days of `range` the page charts: none after today's engine day, since nothing was spent
 * there yet, and none at all for a range that starts after today.
 */
export function shownDays(range: DateRange, now: Date, tz = engineTimeZone()): string[] {
  const today = isoDateInTz(now, tz)
  if (range.from > today) return []
  return rangeDays({ from: range.from, to: range.to < today ? range.to : today })
}

/** From the first instant of the first of `days` to the first instant after the last. */
export function daysSpan(days: readonly string[], tz = engineTimeZone()): Span {
  return {
    since: zonedDateTime(days[0], `00:00`, tz),
    until: zonedDateTime(addDays(days.at(-1)!, 1, tz), `00:00`, tz),
  }
}

/**
 * Everything the Spend page shows, in one read-only snapshot so its numbers agree with each other
 * even while a mirror pass commits: today, the group limits' sum and the key figures as of `now`, and the
 * range sections over `asked`, or over the current engine month when it is `null`. The range has
 * at most 62 days (the route checks it), so every read is bounded.
 *
 * Only what `scope` sees is shown (docs/spend-page.md, "Who sees what"): the rows of the projects
 * of its groups, the held groups and the limits' sum of its groups, and "Time lost" only when it
 * sees every group and no group. A scope that sees every project's group and no group, or the
 * host's `null`, gets the engine's figures. Any other gets today, the key figures and the daily
 * chart of its projects alone, by a project page's rules: today and the key figures from the runs
 * that started in the last 30 × 24 hours (merged: the distinct issues of runs that ended `done`),
 * and each day's spend from the sessions that started on it.
 */
export async function readEngineSpend(
  sql: postgres.Sql,
  now: Date,
  asked: DateRange | null,
  scope: GroupScope | null = null,
): Promise<EngineSpend> {
  const range = asked ?? currentMonth(now)
  const days = shownDays(range, now)
  return await sql.begin(`isolation level repeatable read read only`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const { sees, seesAll } = projectScope(
      scope,
      scope === null ? new Map() : await readProjectGroups(db),
    )
    const since = new Date(now.getTime() - MONTH_MS)
    const runs = seesAll
      ? []
      : [...await readRunFacts(db, since), ...await readNewRunFacts(db, since)]
        .filter((run) => sees(run.project))
    const { start, end } = localDayBounds(now)
    const todayMicros = seesAll ? await readTodayMicros(db, now) : runs
      .filter((run) => run.startedAt >= start.toISOString() && run.startedAt < end.toISOString())
      .reduce((sum, run) => sum + run.costMicros, 0)
    const lastImport = await readLastImport(db)
    const [{ anyRun }] = await db<{ anyRun: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM engine_runs) OR EXISTS (SELECT 1 FROM runs) AS "anyRun"`
    const span = days.length === 0 ? null : daysSpan(days)
    const known = span === null ? [] : await readProjectNames(db)
    const slugs = span === null ? [] : await readSlugSpendIn(db, span)
    return {
      now: now.toISOString(),
      timeZone: engineTimeZone(),
      range,
      empty: !anyRun && lastImport === null,
      todayMicros,
      limitsUsd: await readLimitsSum(db, scope),
      held: (await readHeldGroups(db, now)).filter((group) => inScope(scope, group.id)),
      lastImport,
      kpis: seesAll ? await readKpis(db, now) : projectKpis(runs, now),
      daily: seesAll || span === null
        ? await readDailyIn(db, days)
        : projectDailySeries(days, await readSessionSpend(db, span), sees, known),
      byProject: projectSpend(slugs.filter((row) => sees(slugProject(row.project, known))), known),
      slowSteps: span === null
        ? []
        : (await readSlowStepsIn(db, span, known)).filter((step) => sees(step.project)),
      timeLost: span === null || !seesAll ? [] : await readTimeLostIn(db, span),
    }
  })
}
