/**
 * Builds and stores group-scoped structured daily digest records (`daily_digests`)
 * without invoking any AI model call or push notification.
 *
 * @module
 */
import type postgres from "postgres"
import {
  type DailyDigestProject,
  type DailyDigestProvider,
  type DailyDigestRecord,
  type DailyDigestRun,
  type GroupRef,
  Provider,
  RunMode,
} from "@domain/engine"
import { addDays } from "@spy4x/time/tz"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { STATUS_NAMES } from "@server/engine-runs/run.ts"
import {
  type ProjectGroup,
  readAccountGroups,
  readProjectGroups,
  runGroup,
} from "@server/engine-settings/groups.ts"
import { codeProject, engineTimeZone } from "@server/engine-settings/install.ts"
import { calendarDayBounds, isLiveBoundary } from "./day-window.ts"

/** A candidate run from `runs` or `engine_runs` touching `[windowStart, windowEnd)`. */
export interface DayRunRow {
  id: string
  name: string
  mode: number
  issue: string | null
  cwd: string
  /** `null` for mirrored `engine_runs` rows. */
  account: string | null
  /** `null` for mirrored `engine_runs` rows. */
  provider: Provider | null
  status: string
  /** Final cost, or estimate when `costIsEstimate` is `true`. */
  costMicros: number | null
  costIsEstimate: boolean
  startedAt: Date
  endedAt: Date | null
}

/** A connected account belonging to a group (`engine_accounts` joined with `account_groups`). */
export interface DayAccountRow {
  account: string
  groupId: string
  provider: Provider
  quotaPrimary: string | null
}

/** A queue item row used for closed and open issue counts and run titles. */
export interface DayQueueItemRow {
  issue: string
  project: string
  title: string | null
  status: QueueStatus
  updatedAt: Date
}

/** All inputs needed to compute one day's {@link DailyDigestRecord} per live group. */
export interface DayRecordInputs {
  date: string
  windowStart: Date
  windowEnd: Date
  /** Only live boundary runs record open remaining issue counts; historical backfills use `null`. */
  liveBoundary: boolean
  groups: readonly GroupRef[]
  limits: ReadonlyMap<string, number>
  previousDaySpend: ReadonlyMap<string, number>
  projectGroups: ReadonlyMap<string, ProjectGroup>
  accountGroups: ReadonlyMap<string, GroupRef>
  accounts: readonly DayAccountRow[]
  runs: readonly DayRunRow[]
  closedItems: readonly DayQueueItemRow[]
  openItems: readonly DayQueueItemRow[]
  titlesByIssue: ReadonlyMap<string, string>
}

const PR_URL_PATTERN = /\/pull\/\d+/i
const OPEN_QUEUE_STATUSES: readonly QueueStatus[] = [
  QueueStatus.Queued,
  QueueStatus.Waiting,
  QueueStatus.Claimed,
  QueueStatus.Blocked,
]

/** Whether `ref` identifies an issue rather than a pull request URL. */
export function isIssueRef(ref: string): boolean {
  return !PR_URL_PATTERN.test(ref)
}

function inWindow(at: Date, start: Date, end: Date): boolean {
  const t = at.getTime()
  return t >= start.getTime() && t < end.getTime()
}

function isChatRun(run: DayRunRow): boolean {
  return run.name === `chat`
}

function sharedCapSetFor(accounts: readonly DayAccountRow[]): Set<string> {
  const referenced = new Set<string>()
  for (const row of accounts) {
    if (row.quotaPrimary !== null) referenced.add(row.quotaPrimary)
  }
  const shared = new Set<string>()
  for (const row of accounts) {
    if (row.quotaPrimary !== null || referenced.has(row.account)) shared.add(row.account)
  }
  return shared
}

/**
 * Pure computation of one {@link DailyDigestRecord} per live group from snapshot rows.
 * Matches Limits accounting: spend is attributed by `startedAt` in `[windowStart, windowEnd)`,
 * finished runs by `endedAt` in `[windowStart, windowEnd)`, and group membership via `runGroup`.
 */
export function computeDailyRecords(inputs: DayRecordInputs): DailyDigestRecord[] {
  const {
    date,
    windowStart,
    windowEnd,
    liveBoundary,
    groups,
    limits,
    previousDaySpend,
    projectGroups,
    accountGroups,
    accounts,
    runs,
    closedItems,
    openItems,
    titlesByIssue,
  } = inputs

  const accountsByGroup = new Map<string, DayAccountRow[]>()
  for (const acct of accounts) {
    const list = accountsByGroup.get(acct.groupId) ?? []
    list.push(acct)
    accountsByGroup.set(acct.groupId, list)
  }

  const startedByGroup = new Map<string, DayRunRow[]>()
  const finishedByGroup = new Map<string, DayRunRow[]>()
  const projectsByGroup = new Map<string, Set<string>>()

  for (const run of runs) {
    const groupId = runGroup(run, projectGroups, accountGroups)
    if (groupId === null) continue
    const started = inWindow(run.startedAt, windowStart, windowEnd)
    const finished = run.endedAt !== null && inWindow(run.endedAt, windowStart, windowEnd)
    if (!started && !finished) continue

    const project = codeProject(run.issue, run.cwd)
    let groupProjects = projectsByGroup.get(groupId)
    if (!groupProjects) {
      groupProjects = new Set()
      projectsByGroup.set(groupId, groupProjects)
    }
    groupProjects.add(project)

    if (started) {
      const list = startedByGroup.get(groupId) ?? []
      list.push(run)
      startedByGroup.set(groupId, list)
    }
    if (finished) {
      const list = finishedByGroup.get(groupId) ?? []
      list.push(run)
      finishedByGroup.set(groupId, list)
    }
  }

  const closedByGroupProject = new Map<string, Map<string, Set<string>>>()
  for (const item of closedItems) {
    if (item.status !== QueueStatus.Done || !isIssueRef(item.issue)) continue
    if (!inWindow(item.updatedAt, windowStart, windowEnd)) continue
    const groupId = projectGroups.get(item.project)?.group.id
    if (!groupId) continue
    let groupProjects = projectsByGroup.get(groupId)
    if (!groupProjects) {
      groupProjects = new Set()
      projectsByGroup.set(groupId, groupProjects)
    }
    groupProjects.add(item.project)
    let byProject = closedByGroupProject.get(groupId)
    if (!byProject) {
      byProject = new Map()
      closedByGroupProject.set(groupId, byProject)
    }
    let issues = byProject.get(item.project)
    if (!issues) {
      issues = new Set()
      byProject.set(item.project, issues)
    }
    issues.add(item.issue.toLowerCase())
  }

  const openByGroupProject = new Map<string, Map<string, Set<string>>>()
  if (liveBoundary) {
    for (const item of openItems) {
      if (!OPEN_QUEUE_STATUSES.includes(item.status) || !isIssueRef(item.issue)) continue
      const groupId = projectGroups.get(item.project)?.group.id
      if (!groupId) continue
      let byProject = openByGroupProject.get(groupId)
      if (!byProject) {
        byProject = new Map()
        openByGroupProject.set(groupId, byProject)
      }
      let issues = byProject.get(item.project)
      if (!issues) {
        issues = new Set()
        byProject.set(item.project, issues)
      }
      issues.add(item.issue.toLowerCase())
    }
  }

  const wsIso = windowStart.toISOString()
  const weIso = windowEnd.toISOString()

  return groups.map((group) => {
    const groupAccounts = accountsByGroup.get(group.id) ?? []
    const sharedCapAccounts = sharedCapSetFor(groupAccounts)
    const started = (startedByGroup.get(group.id) ?? []).slice().sort((a, b) =>
      a.startedAt.getTime() - b.startedAt.getTime() || a.id.localeCompare(b.id)
    )
    const finished = finishedByGroup.get(group.id) ?? []
    const limitUsd = limits.get(group.id) ?? 0
    const limitMicros = limitUsd * 1_000_000

    let spendMicros = 0
    let pendingEstimateCount = 0
    let pendingEstimateMicros = 0
    let heldAt: string | null = null

    for (const run of started) {
      const cost = run.costMicros ?? 0
      spendMicros += cost
      if (run.costIsEstimate) {
        pendingEstimateCount++
        pendingEstimateMicros += cost
      }
      if (limitUsd > 0 && heldAt === null && spendMicros >= limitMicros) {
        heldAt = run.startedAt.toISOString()
      }
    }

    const connectedProviders = new Set<Provider>()
    const sharedByProvider = new Map<Provider, Set<string>>()
    for (const acct of groupAccounts) {
      connectedProviders.add(acct.provider)
      if (sharedCapAccounts.has(acct.account)) {
        let set = sharedByProvider.get(acct.provider)
        if (!set) {
          set = new Set()
          sharedByProvider.set(acct.provider, set)
        }
        set.add(acct.account)
      }
    }

    const closedIssuesByProvider = new Map<Provider, Set<string>>()
    const groupClosedByProject = closedByGroupProject.get(group.id)
    const closedIssueSet = new Set<string>()
    if (groupClosedByProject) {
      for (const issues of groupClosedByProject.values()) {
        for (const issue of issues) closedIssueSet.add(issue)
      }
    }
    for (const run of finished) {
      if (
        run.mode !== RunMode.Lead || run.provider === null || run.issue === null || isChatRun(run)
      ) {
        continue
      }
      const key = run.issue.toLowerCase()
      if (!closedIssueSet.has(key)) continue
      let set = closedIssuesByProvider.get(run.provider)
      if (!set) {
        set = new Set()
        closedIssuesByProvider.set(run.provider, set)
      }
      set.add(key)
    }

    const providerStats = new Map<
      Provider,
      {
        spendMicros: number
        pendingEstimateCount: number
        pendingEstimateMicros: number
        runCount: number
      }
    >()
    const ensureProvider = (p: Provider) => {
      let stats = providerStats.get(p)
      if (!stats) {
        stats = { spendMicros: 0, pendingEstimateCount: 0, pendingEstimateMicros: 0, runCount: 0 }
        providerStats.set(p, stats)
      }
      return stats
    }
    for (const p of connectedProviders) ensureProvider(p)
    for (const run of started) {
      if (run.provider === null) continue
      const stats = ensureProvider(run.provider)
      stats.runCount++
      stats.spendMicros += run.costMicros ?? 0
      if (run.costIsEstimate) {
        stats.pendingEstimateCount++
        stats.pendingEstimateMicros += run.costMicros ?? 0
      }
    }

    const providers: DailyDigestProvider[] = [...providerStats.entries()]
      .sort(([a], [b]) => a - b)
      .map(([provider, stats]) => ({
        provider,
        connected: connectedProviders.has(provider),
        spendMicros: stats.spendMicros,
        billedCashMicros: null,
        pendingEstimateCount: stats.pendingEstimateCount,
        pendingEstimateMicros: stats.pendingEstimateMicros,
        runCount: stats.runCount,
        closedIssueCount: closedIssuesByProvider.get(provider)?.size ?? 0,
        sharedCapAccounts: [...(sharedByProvider.get(provider) ?? [])].sort(),
      }))

    const finishedByProject = new Map<string, DailyDigestRun[]>()
    for (const run of finished) {
      if (run.endedAt === null) continue
      const project = codeProject(run.issue, run.cwd)
      const list = finishedByProject.get(project) ?? []
      const chat = isChatRun(run)
      const issue = chat ? null : run.issue
      const title = chat || issue === null ? null : (titlesByIssue.get(issue.toLowerCase()) ?? null)
      list.push({
        id: run.id,
        issue,
        title,
        status: run.status,
        provider: run.provider,
        costMicros: run.costMicros,
        costIsEstimate: run.costIsEstimate,
        durationSec: Math.max(
          0,
          Math.round((run.endedAt.getTime() - run.startedAt.getTime()) / 1000),
        ),
        startedAt: run.startedAt.toISOString(),
        endedAt: run.endedAt.toISOString(),
      })
      finishedByProject.set(project, list)
    }

    const groupOpenByProject = openByGroupProject.get(group.id)
    const projectNames = [...(projectsByGroup.get(group.id) ?? [])].sort()
    const projects: DailyDigestProject[] = projectNames.map((project) => {
      const projectRuns = (finishedByProject.get(project) ?? []).sort((a, b) =>
        a.endedAt.localeCompare(b.endedAt) || a.id.localeCompare(b.id)
      )
      return {
        project,
        closedCount: groupClosedByProject?.get(project)?.size ?? 0,
        remainingCount: liveBoundary ? (groupOpenByProject?.get(project)?.size ?? 0) : null,
        runs: projectRuns,
      }
    })

    return {
      date,
      groupId: group.id,
      groupName: group.name,
      windowStart: wsIso,
      windowEnd: weIso,
      spendMicros,
      billedCashMicros: null,
      pendingEstimateCount,
      pendingEstimateMicros,
      limitUsd,
      heldAt,
      previousDaySpendMicros: previousDaySpend.get(group.id) ?? null,
      providers,
      projects,
    }
  })
}

/** The newest `engine_date` stored in `daily_digests`, or `null` when none exists. */
export async function lastStoredEngineDate(sql: postgres.Sql): Promise<string | null> {
  const [row] = await sql<{ engine_date: string | Date }[]>`
    SELECT engine_date::text AS engine_date FROM daily_digests
    ORDER BY engine_date DESC LIMIT 1`
  if (!row) return null
  return typeof row.engine_date === `string`
    ? row.engine_date.slice(0, 10)
    : row.engine_date.toISOString().slice(0, 10)
}

function recordJson(record: DailyDigestRecord): postgres.JSONValue {
  return JSON.parse(JSON.stringify(record))
}

/**
 * Computes and upserts `daily_digests` rows for every live group on `engineDate`.
 * All reads run inside one `REPEATABLE READ READ ONLY` snapshot before upserting.
 */
export async function buildAndStoreDayRecords(
  sql: postgres.Sql,
  engineDate: string,
  now: Date,
  tz = engineTimeZone(),
): Promise<DailyDigestRecord[]> {
  const { start, end } = calendarDayBounds(engineDate, tz)
  const prevDate = addDays(engineDate, -1, tz)
  const live = isLiveBoundary(engineDate, now, tz)

  const records = await sql.begin(`ISOLATION LEVEL REPEATABLE READ READ ONLY`, async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [
      groups,
      limitRows,
      prevRows,
      projectGroups,
      accountGroups,
      accountRows,
      runRows,
      closedRows,
      openRows,
    ] = await Promise.all([
      db<{ id: string; name: string }[]>`
          SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name, id`,
      db<{ group_id: string; usd: number }[]>`SELECT group_id, usd FROM group_daily_limits`,
      db<{ group_id: string; spend: string | null }[]>`
          SELECT group_id, record->>'spendMicros' AS spend
            FROM daily_digests WHERE engine_date = ${prevDate}::date`,
      readProjectGroups(db),
      readAccountGroups(db),
      db<{ account: string; group_id: string; provider: number; quota_primary: string | null }[]>`
          SELECT a.account, ag.group_id, a.provider, a.quota_primary
            FROM engine_accounts a
            JOIN account_groups ag ON ag.account = a.account
            JOIN groups g ON g.id = ag.group_id
           WHERE g.deleted_at IS NULL`,
      db<{
        id: string
        name: string
        mode: number
        issue: string | null
        cwd: string
        account: string | null
        provider: number | null
        status_text: string
        cost_micros: string | null
        cost_is_estimate: boolean
        started_at: Date
        ended_at: Date | null
        source: string
      }[]>`
          SELECT r.id, r.name, r.mode, r.issue, r.cwd,
                 NULL::text AS account, NULL::int2 AS provider,
                 r.status AS status_text,
                 r.cost_micros::int8::text AS cost_micros,
                 FALSE AS cost_is_estimate,
                 r.started_at, r.ended_at, 'mirror' AS source
            FROM engine_runs r
           WHERE ((r.started_at >= ${start} AND r.started_at < ${end})
               OR (r.ended_at >= ${start} AND r.ended_at < ${end}))
             AND NOT EXISTS (SELECT 1 FROM runs o WHERE o.id = r.id)
          UNION ALL
          SELECT o.id, o.name, o.mode, o.issue, o.cwd,
                 o.account, o.provider,
                 o.status::text AS status_text,
                 COALESCE(o.cost_micros, o.estimate_micros)::int8::text AS cost_micros,
                 (o.cost_micros IS NULL) AS cost_is_estimate,
                 o.started_at, o.ended_at, 'own' AS source
            FROM runs o
           WHERE (o.started_at >= ${start} AND o.started_at < ${end})
              OR (o.ended_at >= ${start} AND o.ended_at < ${end})`,
      db<
        { issue: string; project: string; title: string | null; status: number; updated_at: Date }[]
      >`
          SELECT issue, project, title, status, updated_at FROM queue_items
           WHERE status = ${QueueStatus.Done}
             AND updated_at >= ${start} AND updated_at < ${end}`,
      live
        ? db<
          {
            issue: string
            project: string
            title: string | null
            status: number
            updated_at: Date
          }[]
        >`
              SELECT issue, project, title, status, updated_at FROM queue_items
               WHERE status IN (${QueueStatus.Queued}, ${QueueStatus.Waiting}, ${QueueStatus.Claimed}, ${QueueStatus.Blocked})`
        : Promise.resolve([]),
    ])

    const issues = [
      ...new Set(
        runRows
          .filter((row) => row.issue !== null && row.name !== `chat`)
          .map((row) => row.issue!.toLowerCase()),
      ),
    ]
    const titleRows = issues.length > 0
      ? await db<{ issue: string; title: string }[]>`
          SELECT DISTINCT ON (lower(issue)) lower(issue) AS issue, title
            FROM queue_items
           WHERE lower(issue) = ANY(${issues}::text[]) AND title IS NOT NULL
           ORDER BY lower(issue), updated_at DESC`
      : []

    const limits = new Map(limitRows.map((r) => [r.group_id, Number(r.usd)]))
    const previousDaySpend = new Map<string, number>()
    for (const r of prevRows) {
      if (r.spend !== null) previousDaySpend.set(r.group_id, Number(r.spend))
    }

    const runs: DayRunRow[] = runRows.map((r) => ({
      id: r.id,
      name: r.name,
      mode: r.mode,
      issue: r.issue,
      cwd: r.cwd,
      account: r.account,
      provider: r.provider === null ? null : r.provider as Provider,
      status: r.source === `own`
        ? (STATUS_NAMES[Number(r.status_text) as keyof typeof STATUS_NAMES] ?? r.status_text)
        : r.status_text,
      costMicros: r.cost_micros === null ? null : Number(r.cost_micros),
      costIsEstimate: r.cost_is_estimate,
      startedAt: new Date(r.started_at),
      endedAt: r.ended_at === null ? null : new Date(r.ended_at),
    }))

    return computeDailyRecords({
      date: engineDate,
      windowStart: start,
      windowEnd: end,
      liveBoundary: live,
      groups,
      limits,
      previousDaySpend,
      projectGroups,
      accountGroups,
      accounts: accountRows.map((a) => ({
        account: a.account,
        groupId: a.group_id,
        provider: a.provider as Provider,
        quotaPrimary: a.quota_primary,
      })),
      runs,
      closedItems: closedRows.map((q) => ({
        ...q,
        status: q.status as QueueStatus,
        updatedAt: new Date(q.updated_at),
      })),
      openItems: openRows.map((q) => ({
        ...q,
        status: q.status as QueueStatus,
        updatedAt: new Date(q.updated_at),
      })),
      titlesByIssue: new Map(titleRows.map((t) => [t.issue, t.title])),
    })
  }) as DailyDigestRecord[]

  await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    for (const record of records) {
      await db`
        INSERT INTO daily_digests (engine_date, group_id, window_start, window_end, generated_at, record)
        VALUES (
          ${engineDate}::date,
          ${record.groupId}::uuid,
          ${start},
          ${end},
          ${now},
          ${db.json(recordJson(record))}
        )
        ON CONFLICT (engine_date, group_id) DO UPDATE SET
          window_start = EXCLUDED.window_start,
          window_end = EXCLUDED.window_end,
          generated_at = EXCLUDED.generated_at,
          record = EXCLUDED.record`
    }
  })

  return records
}
