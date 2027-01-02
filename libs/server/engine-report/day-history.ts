/**
 * Reads group-scoped calendar-day digest records back for the Day list and Day page endpoints.
 * Strictly filters every row, aggregate, and neighbour date to the viewer's {@link GroupScope}.
 *
 * @module
 */
import type postgres from "postgres"
import {
  DAILY_DIGEST_PAGE_SIZE,
  type DailyDigestList,
  type DailyDigestListRow,
  type DailyDigestPage,
  type DailyDigestPageGroup,
  type DailyDigestProject,
  type DailyDigestProvider,
  type DailyDigestRecord,
  type Provider,
} from "@domain/engine"
import type { GroupScope } from "@server/engine-settings/groups.ts"
import { calendarDayBounds } from "./day-window.ts"

interface StoredDayRow {
  engine_date: string | Date
  group_id: string
  window_start: Date
  window_end: Date
  record: DailyDigestRecord
}

function formatEngineDate(value: string | Date): string {
  return typeof value === `string` ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

function targetGroups(scope: GroupScope, group: string | null): string[] | null {
  if (group !== null) return scope.groups.has(group) ? [group] : null
  return [...scope.groups]
}

function aggregateProviders(records: readonly DailyDigestRecord[]): DailyDigestProvider[] {
  const byProvider = new Map<Provider, {
    connected: boolean
    spendMicros: number
    billedCashMicros: number | null
    pendingEstimateCount: number
    pendingEstimateMicros: number
    runCount: number
    closedIssueCount: number
    sharedCapAccounts: Set<string>
  }>()
  for (const record of records) {
    for (const p of record.providers) {
      const agg = byProvider.get(p.provider)
      if (!agg) {
        byProvider.set(p.provider, {
          connected: p.connected,
          spendMicros: p.spendMicros,
          billedCashMicros: p.billedCashMicros,
          pendingEstimateCount: p.pendingEstimateCount,
          pendingEstimateMicros: p.pendingEstimateMicros,
          runCount: p.runCount,
          closedIssueCount: p.closedIssueCount,
          sharedCapAccounts: new Set(p.sharedCapAccounts),
        })
        continue
      }
      agg.connected = agg.connected || p.connected
      agg.spendMicros += p.spendMicros
      agg.billedCashMicros = agg.billedCashMicros === null || p.billedCashMicros === null
        ? null
        : agg.billedCashMicros + p.billedCashMicros
      agg.pendingEstimateCount += p.pendingEstimateCount
      agg.pendingEstimateMicros += p.pendingEstimateMicros
      agg.runCount += p.runCount
      agg.closedIssueCount += p.closedIssueCount
      for (const acct of p.sharedCapAccounts) agg.sharedCapAccounts.add(acct)
    }
  }
  return [...byProvider.entries()]
    .sort(([a], [b]) => a - b)
    .map(([provider, agg]) => ({
      provider,
      connected: agg.connected,
      spendMicros: agg.spendMicros,
      billedCashMicros: agg.billedCashMicros,
      pendingEstimateCount: agg.pendingEstimateCount,
      pendingEstimateMicros: agg.pendingEstimateMicros,
      runCount: agg.runCount,
      closedIssueCount: agg.closedIssueCount,
      sharedCapAccounts: [...agg.sharedCapAccounts].sort(),
    }))
}

function aggregateProjects(records: readonly DailyDigestRecord[]): DailyDigestProject[] {
  const byProject = new Map<string, DailyDigestProject>()
  for (const record of records) {
    for (const proj of record.projects) {
      const agg = byProject.get(proj.project)
      if (!agg) {
        byProject.set(proj.project, {
          project: proj.project,
          closedCount: proj.closedCount,
          remainingCount: proj.remainingCount,
          runs: [...proj.runs],
        })
        continue
      }
      agg.closedCount += proj.closedCount
      agg.remainingCount = agg.remainingCount === null || proj.remainingCount === null
        ? null
        : agg.remainingCount + proj.remainingCount
      agg.runs.push(...proj.runs)
    }
  }
  return [...byProject.values()]
    .map((proj) => ({
      ...proj,
      runs: proj.runs.sort((a, b) =>
        a.endedAt.localeCompare(b.endedAt) || a.id.localeCompare(b.id)
      ),
    }))
    .sort((a, b) => a.project.localeCompare(b.project))
}

/**
 * Pure aggregation of one or more group records for a single `date` into a {@link DailyDigestPage}.
 */
export function buildDayPage(
  date: string,
  records: readonly DailyDigestRecord[],
  previousDate: string | null,
  nextDate: string | null,
): DailyDigestPage {
  if (records.length === 0) {
    const { start, end } = calendarDayBounds(date)
    return {
      date,
      windowStart: start.toISOString(),
      windowEnd: end.toISOString(),
      previousDate,
      nextDate,
      empty: true,
      spend: {
        spendMicros: 0,
        billedCashMicros: null,
        pendingEstimateCount: 0,
        pendingEstimateMicros: 0,
        limitUsd: 0,
        heldAt: null,
        previousDaySpendMicros: null,
      },
      providers: [],
      projects: [],
      groups: [],
    }
  }

  let spendMicros = 0
  let billedCashMicros: number | null = records[0].billedCashMicros
  let pendingEstimateCount = 0
  let pendingEstimateMicros = 0
  let limitUsd = 0
  let heldAt: string | null = null
  let hasPrev = false
  let prevSpend = 0
  const groups: DailyDigestPageGroup[] = []

  for (const r of records) {
    spendMicros += r.spendMicros
    billedCashMicros = billedCashMicros === null || r.billedCashMicros === null
      ? null
      : (records[0] === r ? r.billedCashMicros : billedCashMicros + r.billedCashMicros)
    pendingEstimateCount += r.pendingEstimateCount
    pendingEstimateMicros += r.pendingEstimateMicros
    limitUsd += r.limitUsd
    if (r.heldAt !== null && (heldAt === null || r.heldAt < heldAt)) heldAt = r.heldAt
    if (r.previousDaySpendMicros !== null) {
      hasPrev = true
      prevSpend += r.previousDaySpendMicros
    }
    groups.push({
      id: r.groupId,
      name: r.groupName,
      spendMicros: r.spendMicros,
      limitUsd: r.limitUsd,
      heldAt: r.heldAt,
    })
  }
  groups.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))

  const providers = aggregateProviders(records)
  const projects = aggregateProjects(records)

  return {
    date,
    windowStart: records[0].windowStart,
    windowEnd: records[0].windowEnd,
    previousDate,
    nextDate,
    empty: spendMicros === 0 && projects.length === 0,
    spend: {
      spendMicros,
      billedCashMicros,
      pendingEstimateCount,
      pendingEstimateMicros,
      limitUsd,
      heldAt,
      previousDaySpendMicros: hasPrev ? prevSpend : null,
    },
    providers,
    projects,
    groups,
  }
}

/**
 * Reads a page of stored calendar days for `scope` (optionally narrowed to `group`).
 * Returns `null` when `group` is outside `scope`.
 */
export async function readDayListFor(
  sql: postgres.Sql,
  scope: GroupScope,
  opts: { group: string | null; before: string | null },
): Promise<DailyDigestList | null> {
  const groups = targetGroups(scope, opts.group)
  if (groups === null) return null
  if (groups.length === 0) return { days: [], next: null }

  const beforeClause = opts.before === null ? sql`` : sql`AND engine_date < ${opts.before}::date`
  const dateRows = await sql<{ engine_date: string | Date }[]>`
    SELECT engine_date::text AS engine_date
      FROM daily_digests
     WHERE group_id = ANY(${groups}::uuid[])
       ${beforeClause}
     GROUP BY daily_digests.engine_date
     ORDER BY daily_digests.engine_date DESC
     LIMIT ${DAILY_DIGEST_PAGE_SIZE + 1}`

  if (dateRows.length === 0) return { days: [], next: null }
  const hasMore = dateRows.length > DAILY_DIGEST_PAGE_SIZE
  const pageDates = dateRows.slice(0, DAILY_DIGEST_PAGE_SIZE).map((r) =>
    formatEngineDate(r.engine_date)
  )

  const rows = await sql<StoredDayRow[]>`
    SELECT engine_date::text AS engine_date, group_id, window_start, window_end, record
      FROM daily_digests
     WHERE group_id = ANY(${groups}::uuid[])
       AND engine_date = ANY(${pageDates}::date[])
     ORDER BY daily_digests.engine_date DESC, group_id ASC`

  const byDate = new Map<string, StoredDayRow[]>()
  for (const r of rows) {
    const key = formatEngineDate(r.engine_date)
    const list = byDate.get(key) ?? []
    list.push(r)
    byDate.set(key, list)
  }

  const days: DailyDigestListRow[] = pageDates.flatMap((date) => {
    const list = byDate.get(date)
    if (!list || list.length === 0) return []
    let spendMicros = 0
    let billedCashMicros: number | null = list[0].record.billedCashMicros
    let pendingEstimateCount = 0
    let closedIssueCount = 0
    let runCount = 0
    for (const row of list) {
      const rec = row.record
      spendMicros += rec.spendMicros
      billedCashMicros = billedCashMicros === null || rec.billedCashMicros === null
        ? null
        : (row === list[0] ? rec.billedCashMicros : billedCashMicros + rec.billedCashMicros)
      pendingEstimateCount += rec.pendingEstimateCount
      for (const proj of rec.projects) closedIssueCount += proj.closedCount
      for (const prov of rec.providers) runCount += prov.runCount
    }
    return [{
      date,
      windowStart: list[0].window_start.toISOString(),
      windowEnd: list[0].window_end.toISOString(),
      spendMicros,
      billedCashMicros,
      pendingEstimateCount,
      closedIssueCount,
      runCount,
      groupCount: list.length,
    }]
  })

  return { days, next: hasMore ? days.at(-1)?.date ?? null : null }
}

/**
 * Reads one calendar day's page for `scope` (optionally narrowed to `group`).
 * Returns `null` when `group` is outside `scope`.
 */
export async function readDayPageFor(
  sql: postgres.Sql,
  date: string,
  scope: GroupScope,
  group: string | null,
): Promise<DailyDigestPage | null> {
  const groups = targetGroups(scope, group)
  if (groups === null) return null
  if (groups.length === 0) return buildDayPage(date, [], null, null)

  const [rows, prevRows, nextRows] = await Promise.all([
    sql<StoredDayRow[]>`
      SELECT engine_date::text AS engine_date, group_id, window_start, window_end, record
        FROM daily_digests
       WHERE engine_date = ${date}::date
         AND group_id = ANY(${groups}::uuid[])
       ORDER BY group_id ASC`,
    sql<{ engine_date: string | Date }[]>`
      SELECT MAX(engine_date)::text AS engine_date
        FROM daily_digests
       WHERE engine_date < ${date}::date
         AND group_id = ANY(${groups}::uuid[])`,
    sql<{ engine_date: string | Date }[]>`
      SELECT MIN(engine_date)::text AS engine_date
        FROM daily_digests
       WHERE engine_date > ${date}::date
         AND group_id = ANY(${groups}::uuid[])`,
  ])

  const prev = prevRows[0]?.engine_date ? formatEngineDate(prevRows[0].engine_date) : null
  const next = nextRows[0]?.engine_date ? formatEngineDate(nextRows[0].engine_date) : null
  return buildDayPage(date, rows.map((r) => r.record), prev, next)
}
