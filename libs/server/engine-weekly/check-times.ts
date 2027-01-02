/**
 * Reads weekly GitHub Actions PR check-time metrics per enabled project and compares each
 * project's weekly median duration against its lowest weekly median from the preceding 4 weeks.
 *
 * @module
 */
import { type } from "arktype"
import type { WeeklyCheckTimeJobGrowth, WeeklyCheckTimeProject } from "@domain/engine"
import type { Exec } from "@server/engine-queue/+lib.ts"
import type { WeeklyRepoTarget } from "./github.ts"
import type { WeekBounds } from "./window.ts"

const MAX_RUN_PAGES = 10
const RUNS_PER_PAGE = 100
const SAMPLE_RUNS = 30
const GRAPHQL_PR_BATCH = 50
const PER_PROJECT_TIMEOUT_MS = 60_000
const MIN_SLOWDOWN_MS = 60_000
const MIN_SLOWDOWN_RATIO = 0.25
const MIN_JOB_GROWTH_MS = 6_000
const MAX_ERROR_LENGTH = 160

const EXCLUDED_RUN_CONCLUSIONS = new Set([`cancelled`, `skipped`, `stale`])
const EXCLUDED_JOB_CONCLUSIONS = new Set([`cancelled`, `skipped`])

const GhWorkflowRun = type({
  id: `number.integer > 0`,
  "name?": `string | null`,
  status: `string`,
  conclusion: `string | null`,
  created_at: `string`,
  "run_started_at?": `string | null`,
  updated_at: `string`,
  "pull_requests?": type({ number: `number.integer > 0` }).array(),
})

const GhWorkflowRunsResponse = type({
  total_count: `number.integer >= 0`,
  workflow_runs: GhWorkflowRun.array(),
})

const GhJob = type({
  name: `string`,
  status: `string`,
  conclusion: `string | null`,
  "created_at?": `string | null`,
  "started_at?": `string | null`,
  "completed_at?": `string | null`,
})

const GhJobsResponse = type({
  jobs: GhJob.array(),
})

/** Validated GitHub Actions workflow run shape used by check-time calculation. */
export type CheckTimeWorkflowRun = typeof GhWorkflowRun.infer

/** Validated GitHub Actions job shape used by check-time calculation. */
export type CheckTimeJob = typeof GhJob.infer

/** Computes a rounded percentile (`0 <= p <= 1`) on a non-empty sorted numeric array. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  if (sorted.length === 1) return Math.round(sorted[0])
  const index = (sorted.length - 1) * p
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  if (lower === upper) return Math.round(sorted[lower])
  return Math.round(sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower))
}

/** Selects up to `limit` evenly spaced items while preserving order. */
export function sampleEvenly<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items]
  if (limit <= 1) return [items[0]]
  const sampled: T[] = []
  const step = (items.length - 1) / (limit - 1)
  for (let i = 0; i < limit; i++) {
    sampled.push(items[Math.round(i * step)])
  }
  return sampled
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function runDurationMs(run: CheckTimeWorkflowRun): number | null {
  const start = parseMs(run.run_started_at || run.created_at)
  const end = parseMs(run.updated_at)
  if (start === null || end === null) return null
  return Math.max(0, end - start)
}

function scrubError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  // Strip ASCII control characters and collapse whitespace into a short single-line message.
  // deno-lint-ignore no-control-regex
  const single = raw.replaceAll(/[\x00-\x1f\x7f]+/g, ` `).replaceAll(/\s+/g, ` `).trim()
  if (!single) return `GitHub check read failed`
  return single.length > MAX_ERROR_LENGTH ? `${single.slice(0, MAX_ERROR_LENGTH - 1)}…` : single
}

function utcDaysInBounds(bounds: WeekBounds): string[] {
  if (bounds.until.getTime() <= bounds.since.getTime()) return []
  const days: string[] = []
  const cursor = new Date(`${bounds.since.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const lastDay = new Date(bounds.until.getTime() - 1).toISOString().slice(0, 10)
  while (true) {
    const day = cursor.toISOString().slice(0, 10)
    days.push(day)
    if (day >= lastDay) break
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

/** Filters workflow runs to completed, non-empty, in-window PR runs with valid timestamps. */
export function filterEligibleRuns(
  runs: readonly CheckTimeWorkflowRun[],
  bounds: WeekBounds,
  emptyPrNumbers: ReadonlySet<number> = new Set(),
): CheckTimeWorkflowRun[] {
  const sinceMs = bounds.since.getTime()
  const untilMs = bounds.until.getTime()
  return runs
    .filter((run) => {
      if (run.status !== `completed`) return false
      if (run.conclusion === null || EXCLUDED_RUN_CONCLUSIONS.has(run.conclusion)) return false
      const createdMs = parseMs(run.created_at)
      if (createdMs === null || createdMs < sinceMs || createdMs >= untilMs) return false
      if (runDurationMs(run) === null) return false
      const prs = run.pull_requests ?? []
      if (prs.length > 0 && prs.every((pr) => emptyPrNumbers.has(pr.number))) return false
      return true
    })
    .sort((a, b) => (parseMs(a.created_at) ?? 0) - (parseMs(b.created_at) ?? 0))
}

/** Compares this week's metrics against the lowest weekly median in the preceding 4 weeks. */
export function compareWithBaseline(
  project: string,
  current: {
    runCount: number
    medianMs: number
    p90Ms: number
    waitMs: number
    jobMedians: Record<string, number>
  },
  history: readonly (readonly WeeklyCheckTimeProject[])[],
): WeeklyCheckTimeProject {
  let lowest: WeeklyCheckTimeProject | null = null
  for (const week of history) {
    for (const entry of week) {
      if (entry.project !== project || entry.status !== `ok` || entry.medianMs === null) continue
      if (lowest === null || entry.medianMs < lowest.medianMs!) {
        lowest = entry
      }
    }
  }

  const baselineMedianMs = lowest?.medianMs ?? null
  const deltaMs = baselineMedianMs !== null ? current.medianMs - baselineMedianMs : null
  const deltaPct = baselineMedianMs !== null && baselineMedianMs > 0 && deltaMs !== null
    ? Math.round((deltaMs / baselineMedianMs) * 100)
    : null
  const slower = baselineMedianMs !== null &&
    baselineMedianMs > 0 &&
    deltaMs !== null &&
    deltaMs > MIN_SLOWDOWN_MS &&
    deltaMs / baselineMedianMs > MIN_SLOWDOWN_RATIO

  let grewMost: WeeklyCheckTimeJobGrowth | null = null
  const baselineJobs = lowest?.jobMedians
  if (baselineJobs) {
    for (const [job, currentJobMs] of Object.entries(current.jobMedians)) {
      if (!Object.hasOwn(baselineJobs, job)) continue
      const priorJobMs = baselineJobs[job]
      if (typeof priorJobMs !== `number` || !Number.isFinite(priorJobMs)) continue
      const jobDelta = currentJobMs - priorJobMs
      if (jobDelta < MIN_JOB_GROWTH_MS) continue
      if (
        grewMost === null ||
        jobDelta > grewMost.deltaMs ||
        (jobDelta === grewMost.deltaMs && job.localeCompare(grewMost.job) < 0)
      ) {
        grewMost = { job, deltaMs: jobDelta }
      }
    }
  }

  return {
    project,
    status: `ok`,
    runCount: current.runCount,
    medianMs: current.medianMs,
    p90Ms: current.p90Ms,
    waitMs: current.waitMs,
    baselineMedianMs,
    deltaMs,
    deltaPct,
    slower,
    grewMost,
    jobMedians: current.jobMedians,
  }
}

function emptyProjectResult(
  project: string,
  status: `no_runs` | `not_measured`,
  error: string | null = null,
): WeeklyCheckTimeProject {
  return {
    project,
    status,
    runCount: 0,
    medianMs: null,
    p90Ms: null,
    waitMs: null,
    baselineMedianMs: null,
    deltaMs: null,
    deltaPct: null,
    slower: false,
    grewMost: null,
    ...(error !== null ? { error } : {}),
  }
}

/**
 * Computes weekly check-time metrics from eligible runs and sampled runs' jobs.
 * Sampled runs whose jobs are all skipped/cancelled (or lack valid durations) are treated as
 * empty and excluded from both run duration stats and job stats.
 */
export function computeProjectCheckTimes(
  project: string,
  eligibleRuns: readonly CheckTimeWorkflowRun[],
  jobsByRunId: ReadonlyMap<number, readonly CheckTimeJob[]>,
  history: readonly (readonly WeeklyCheckTimeProject[])[],
): WeeklyCheckTimeProject {
  const excludedRunIds = new Set<number>()
  const runWaitTimes: number[] = []
  const jobDurations = new Map<string, number[]>()

  for (const run of eligibleRuns) {
    const jobs = jobsByRunId.get(run.id)
    if (!jobs) continue
    const countedJobs = jobs.filter((job) => {
      if (job.status !== `completed`) return false
      if (job.conclusion === null || EXCLUDED_JOB_CONCLUSIONS.has(job.conclusion)) return false
      const start = parseMs(job.started_at)
      const end = parseMs(job.completed_at)
      return start !== null && end !== null && end >= start
    })
    if (countedJobs.length === 0) {
      excludedRunIds.add(run.id)
      continue
    }

    const runCreated = parseMs(run.created_at)
    const runStarted = parseMs(run.run_started_at)
    let maxWait = runCreated !== null && runStarted !== null
      ? Math.max(0, runStarted - runCreated)
      : 0
    for (const job of countedJobs) {
      const start = parseMs(job.started_at)!
      const end = parseMs(job.completed_at)!
      const list = jobDurations.get(job.name) ?? []
      list.push(end - start)
      jobDurations.set(job.name, list)
      const jobCreated = parseMs(job.created_at)
      if (jobCreated !== null) {
        maxWait = Math.max(maxWait, start - jobCreated)
      }
    }
    runWaitTimes.push(maxWait)
  }

  const finalRuns = eligibleRuns.filter((run) => !excludedRunIds.has(run.id))
  if (finalRuns.length === 0) {
    return emptyProjectResult(project, `no_runs`)
  }

  const durations = finalRuns
    .map((run) => runDurationMs(run)!)
    .sort((a, b) => a - b)
  const medianMs = percentile(durations, 0.5)
  const p90Ms = percentile(durations, 0.9)
  const sortedWaits = [...runWaitTimes].sort((a, b) => a - b)
  const waitMs = sortedWaits.length > 0 ? percentile(sortedWaits, 0.5) : 0

  const jobMedians: Record<string, number> = {}
  for (const name of [...jobDurations.keys()].sort((a, b) => a.localeCompare(b))) {
    const sorted = jobDurations.get(name)!.sort((a, b) => a - b)
    jobMedians[name] = percentile(sorted, 0.5)
  }

  return compareWithBaseline(
    project,
    { runCount: finalRuns.length, medianMs, p90Ms, waitMs, jobMedians },
    history,
  )
}

async function ghJson(
  exec: Exec,
  argv: string[],
  signal: AbortSignal,
  label: string,
): Promise<unknown> {
  const result = await exec(argv, { signal })
  if (!result.success) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`
    throw new Error(`${label}: ${detail}`)
  }
  try {
    return JSON.parse(result.stdout)
  } catch (error) {
    throw new Error(`${label} invalid JSON: ${(error as Error).message}`)
  }
}

async function fetchEmptyPrNumbers(
  exec: Exec,
  repo: string,
  runs: readonly CheckTimeWorkflowRun[],
  signal: AbortSignal,
): Promise<Set<number>> {
  const empty = new Set<number>()
  const parts = repo.split(`/`)
  if (parts.length !== 2) return empty
  const [owner, name] = parts
  const prNumbers = [
    ...new Set(runs.flatMap((run) => (run.pull_requests ?? []).map((pr) => pr.number))),
  ].sort((a, b) => a - b)
  if (prNumbers.length === 0) return empty

  for (let i = 0; i < prNumbers.length; i += GRAPHQL_PR_BATCH) {
    const batch = prNumbers.slice(i, i + GRAPHQL_PR_BATCH)
    const fields = batch
      .map((num, idx) => `pr${idx}: pullRequest(number: ${num}) { changedFiles }`)
      .join(` `)
    const query = `query { repository(owner: ${JSON.stringify(owner)}, name: ${
      JSON.stringify(name)
    }) { ${fields} } }`
    try {
      const parsed = await ghJson(
        exec,
        [`gh`, `api`, `graphql`, `-f`, `query=${query}`],
        signal,
        `gh graphql changedFiles`,
      ) as { data?: { repository?: Record<string, { changedFiles?: unknown } | null> } }
      const repository = parsed?.data?.repository
      if (!repository || typeof repository !== `object`) continue
      batch.forEach((num, idx) => {
        const node = repository[`pr${idx}`]
        if (node && node.changedFiles === 0) empty.add(num)
      })
    } catch {
      // Fail open to the job-based empty-run check if GraphQL lookup fails.
      return empty
    }
  }
  return empty
}

async function readRepoCheckTimes(
  exec: Exec,
  target: WeeklyRepoTarget,
  bounds: WeekBounds,
  history: readonly (readonly WeeklyCheckTimeProject[])[],
  signal: AbortSignal,
): Promise<WeeklyCheckTimeProject> {
  const seenIds = new Set<number>()
  const allRuns: CheckTimeWorkflowRun[] = []
  for (const day of utcDaysInBounds(bounds)) {
    const dayRuns: CheckTimeWorkflowRun[] = []
    let totalCount = 0
    for (let page = 1; page <= MAX_RUN_PAGES; page++) {
      const url =
        `repos/${target.repo}/actions/runs?event=pull_request&created=${day}&per_page=${RUNS_PER_PAGE}&page=${page}`
      const parsed = await ghJson(
        exec,
        [`gh`, `api`, url],
        signal,
        `gh api actions/runs`,
      )
      const validated = GhWorkflowRunsResponse(parsed)
      if (validated instanceof type.errors) {
        throw new Error(`unexpected runs schema: ${validated.summary}`)
      }
      totalCount = validated.total_count
      dayRuns.push(...validated.workflow_runs)
      if (
        dayRuns.length >= totalCount ||
        validated.workflow_runs.length < RUNS_PER_PAGE
      ) {
        break
      }
    }
    if (dayRuns.length < totalCount) {
      throw new Error(
        `gh api actions/runs truncated on ${day}: read ${dayRuns.length} of ${totalCount}`,
      )
    }
    for (const run of dayRuns) {
      if (seenIds.has(run.id)) continue
      seenIds.add(run.id)
      allRuns.push(run)
    }
  }

  const initialEligible = filterEligibleRuns(allRuns, bounds)
  if (initialEligible.length === 0) {
    return emptyProjectResult(target.project, `no_runs`)
  }

  const emptyPrs = await fetchEmptyPrNumbers(exec, target.repo, initialEligible, signal)
  const eligible = emptyPrs.size > 0
    ? filterEligibleRuns(allRuns, bounds, emptyPrs)
    : initialEligible
  if (eligible.length === 0) {
    return emptyProjectResult(target.project, `no_runs`)
  }

  const sampled = sampleEvenly(eligible, SAMPLE_RUNS)
  const jobsByRunId = new Map<number, CheckTimeJob[]>()
  for (const run of sampled) {
    const parsed = await ghJson(
      exec,
      [`gh`, `api`, `repos/${target.repo}/actions/runs/${run.id}/jobs?per_page=100`],
      signal,
      `gh api actions/runs/${run.id}/jobs`,
    )
    const validated = GhJobsResponse(parsed)
    if (validated instanceof type.errors) {
      throw new Error(`unexpected jobs schema: ${validated.summary}`)
    }
    jobsByRunId.set(run.id, validated.jobs)
  }

  return computeProjectCheckTimes(target.project, eligible, jobsByRunId, history)
}

/**
 * Reads weekly check times for every enabled project in `targets`.
 * A failure on one project produces `status: "not_measured"` for that project and never aborts
 * the remaining projects.
 */
export async function readWeeklyCheckTimes(
  exec: Exec,
  targets: readonly WeeklyRepoTarget[],
  bounds: WeekBounds,
  history: readonly (readonly WeeklyCheckTimeProject[])[],
): Promise<WeeklyCheckTimeProject[]> {
  const results: WeeklyCheckTimeProject[] = []
  for (const target of targets) {
    try {
      const result = await readRepoCheckTimes(
        exec,
        target,
        bounds,
        history,
        AbortSignal.timeout(PER_PROJECT_TIMEOUT_MS),
      )
      results.push(result)
    } catch (error) {
      results.push(emptyProjectResult(target.project, `not_measured`, scrubError(error)))
    }
  }
  return results
}
