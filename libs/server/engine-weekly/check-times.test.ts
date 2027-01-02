import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { WeeklyCheckTimeProject } from "@domain/engine"
import type { Exec } from "@server/engine-queue/+lib.ts"
import {
  type CheckTimeJob,
  type CheckTimeWorkflowRun,
  compareWithBaseline,
  computeProjectCheckTimes,
  filterEligibleRuns,
  percentile,
  readWeeklyCheckTimes,
  sampleEvenly,
} from "./check-times.ts"
import type { WeekBounds } from "./window.ts"

const BOUNDS: WeekBounds = {
  weekStart: `2026-12-21`,
  weekEnd: `2026-12-27`,
  since: new Date(`2026-12-21T00:00:00.000Z`),
  until: new Date(`2026-12-28T00:00:00.000Z`),
}

const MIN = 60_000

function makeRun(
  id: number,
  durationMs: number,
  over: Partial<CheckTimeWorkflowRun> = {},
): CheckTimeWorkflowRun {
  const start = `2026-12-22T10:00:00.000Z`
  const end = new Date(Date.parse(start) + durationMs).toISOString()
  return {
    id,
    name: `ci`,
    status: `completed`,
    conclusion: `success`,
    created_at: start,
    run_started_at: start,
    updated_at: end,
    pull_requests: [{ number: id }],
    ...over,
  }
}

function makeJob(
  name: string,
  durationMs: number,
  waitMs = 0,
  over: Partial<CheckTimeJob> = {},
): CheckTimeJob {
  const created = Date.parse(`2026-12-22T10:00:00.000Z`)
  const started = created + waitMs
  const completed = started + durationMs
  return {
    name,
    status: `completed`,
    conclusion: `success`,
    created_at: new Date(created).toISOString(),
    started_at: new Date(started).toISOString(),
    completed_at: new Date(completed).toISOString(),
    ...over,
  }
}

function priorWeek(
  project: string,
  medianMs: number,
  jobMedians: Record<string, number> = {},
  over: Partial<WeeklyCheckTimeProject> = {},
): WeeklyCheckTimeProject[] {
  return [{
    project,
    status: `ok`,
    runCount: 5,
    medianMs,
    p90Ms: medianMs + MIN,
    waitMs: 10_000,
    baselineMedianMs: null,
    deltaMs: null,
    deltaPct: null,
    slower: false,
    grewMost: null,
    jobMedians,
    ...over,
  }]
}

describe(`percentile and sampleEvenly`, () => {
  it(`computes rounded median and p90 accurately`, () => {
    expect(percentile([], 0.5)).toBe(0)
    expect(percentile([100], 0.5)).toBe(100)
    expect(percentile([100, 200], 0.5)).toBe(150)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9)
  })

  it(`samples evenly across the full list`, () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
    expect(sampleEvenly(items, 5)).toEqual([0, 2, 5, 7, 9])
    expect(sampleEvenly([1, 2], 5)).toEqual([1, 2])
  })
})

describe(`filterEligibleRuns`, () => {
  it(`excludes cancelled, skipped, stale, in-progress, null conclusion, out-of-window, and empty PR runs`, () => {
    const runs = [
      makeRun(1, 5 * MIN),
      makeRun(2, 5 * MIN, { conclusion: `cancelled` }),
      makeRun(3, 5 * MIN, { conclusion: `skipped` }),
      makeRun(4, 5 * MIN, { conclusion: `stale` }),
      makeRun(5, 5 * MIN, { conclusion: null }),
      makeRun(6, 5 * MIN, { status: `in_progress` }),
      makeRun(7, 5 * MIN, { created_at: `2026-12-20T23:59:59.999Z` }),
      makeRun(8, 5 * MIN, { created_at: `2026-12-28T00:00:00.000Z` }),
      makeRun(9, 5 * MIN, { pull_requests: [{ number: 99 }] }),
      makeRun(10, 5 * MIN, { conclusion: `failure` }),
    ]
    const filtered = filterEligibleRuns(runs, BOUNDS, new Set([99]))
    expect(filtered.map((run) => run.id)).toEqual([1, 10])
  })
})

describe(`compareWithBaseline`, () => {
  it(`compares against the lowest weekly median of the last 4 weeks, not just last week`, () => {
    const history = [
      priorWeek(`alpha`, 6 * MIN, { test: 3 * MIN, lint: 30_000 }), // last week
      priorWeek(`alpha`, 4 * MIN, { test: 2 * MIN, lint: 30_000 }), // lowest
      priorWeek(`alpha`, 5 * MIN, { test: 2.5 * MIN, lint: 30_000 }),
      priorWeek(`alpha`, 7 * MIN, { test: 3.5 * MIN, lint: 30_000 }),
    ]
    const result = compareWithBaseline(
      `alpha`,
      {
        runCount: 10,
        medianMs: 6 * MIN,
        p90Ms: 8 * MIN,
        waitMs: 15_000,
        jobMedians: { test: 3.5 * MIN, lint: 34_000 },
      },
      history,
    )
    expect(result.baselineMedianMs).toBe(4 * MIN)
    expect(result.deltaMs).toBe(2 * MIN)
    expect(result.deltaPct).toBe(50)
    expect(result.slower).toBe(true)
    expect(result.grewMost).toEqual({ job: `test`, deltaMs: 90_000 })
  })

  it(`does not flag slower at exact +25% or exact +60s boundaries`, () => {
    // Exactly +25% (4 min -> 5 min, +60s)
    const atBoth = compareWithBaseline(
      `alpha`,
      { runCount: 3, medianMs: 5 * MIN, p90Ms: 6 * MIN, waitMs: 0, jobMedians: {} },
      [priorWeek(`alpha`, 4 * MIN)],
    )
    expect(atBoth.slower).toBe(false)

    // +30% but exactly +60s (200s -> 260s)
    const atMinute = compareWithBaseline(
      `alpha`,
      { runCount: 3, medianMs: 260_000, p90Ms: 300_000, waitMs: 0, jobMedians: {} },
      [priorWeek(`alpha`, 200_000)],
    )
    expect(atMinute.slower).toBe(false)

    // +25% exactly and >60s (8 min -> 10 min, +120s)
    const atPct = compareWithBaseline(
      `alpha`,
      { runCount: 3, medianMs: 10 * MIN, p90Ms: 11 * MIN, waitMs: 0, jobMedians: {} },
      [priorWeek(`alpha`, 8 * MIN)],
    )
    expect(atPct.slower).toBe(false)

    // >25% AND >60s (4 min -> 5 min + 1 ms)
    const crossed = compareWithBaseline(
      `alpha`,
      { runCount: 3, medianMs: 5 * MIN + 1, p90Ms: 6 * MIN, waitMs: 0, jobMedians: {} },
      [priorWeek(`alpha`, 4 * MIN)],
    )
    expect(crossed.slower).toBe(true)
  })

  it(`returns null baseline and grewMost when no prior ok week exists`, () => {
    const result = compareWithBaseline(
      `alpha`,
      { runCount: 2, medianMs: 5 * MIN, p90Ms: 6 * MIN, waitMs: 0, jobMedians: { test: 2 * MIN } },
      [priorWeek(`alpha`, 0, {}, { status: `not_measured`, medianMs: null })],
    )
    expect(result.baselineMedianMs).toBeNull()
    expect(result.deltaMs).toBeNull()
    expect(result.deltaPct).toBeNull()
    expect(result.slower).toBe(false)
    expect(result.grewMost).toBeNull()
  })

  it(`returns negative deltaMs and deltaPct when current week is faster`, () => {
    const result = compareWithBaseline(
      `alpha`,
      { runCount: 5, medianMs: 3 * MIN, p90Ms: 4 * MIN, waitMs: 0, jobMedians: {} },
      [priorWeek(`alpha`, 4 * MIN)],
    )
    expect(result.baselineMedianMs).toBe(4 * MIN)
    expect(result.deltaMs).toBe(-MIN)
    expect(result.deltaPct).toBe(-25)
    expect(result.slower).toBe(false)
  })

  it(`omits grewMost when job growth is below 0.1 min and tie-breaks alphabetically`, () => {
    const small = compareWithBaseline(
      `alpha`,
      { runCount: 2, medianMs: 5 * MIN, p90Ms: 6 * MIN, waitMs: 0, jobMedians: { test: 65_999 } },
      [priorWeek(`alpha`, 5 * MIN, { test: 60_000 })],
    )
    expect(small.grewMost).toBeNull()

    const tie = compareWithBaseline(
      `alpha`,
      {
        runCount: 2,
        medianMs: 5 * MIN,
        p90Ms: 6 * MIN,
        waitMs: 0,
        jobMedians: { unit: 90_000, build: 90_000 },
      },
      [priorWeek(`alpha`, 5 * MIN, { unit: 60_000, build: 60_000 })],
    )
    expect(tie.grewMost).toEqual({ job: `build`, deltaMs: 30_000 })
  })
})

describe(`computeProjectCheckTimes`, () => {
  it(`excludes runs whose jobs are all skipped/cancelled from both durations and job medians`, () => {
    const runs = [
      makeRun(1, 100 * MIN), // empty jobs — must be excluded
      makeRun(2, 4 * MIN),
      makeRun(3, 6 * MIN),
    ]
    const jobs = new Map<number, CheckTimeJob[]>([
      [1, [makeJob(`test`, 0, 0, { conclusion: `skipped` })]],
      [2, [makeJob(`test`, 3 * MIN, 20_000), makeJob(`lint`, 30_000, 5_000)]],
      [3, [makeJob(`test`, 5 * MIN, 40_000), makeJob(`lint`, 30_000, 10_000)]],
    ])
    const result = computeProjectCheckTimes(`alpha`, runs, jobs, [])
    expect(result.status).toBe(`ok`)
    expect(result.runCount).toBe(2)
    expect(result.medianMs).toBe(5 * MIN)
    expect(result.p90Ms).toBe(5.8 * MIN)
    expect(result.waitMs).toBe(30_000)
    expect(result.jobMedians).toEqual({ lint: 30_000, test: 4 * MIN })
  })

  it(`returns no_runs when every eligible run had only skipped jobs`, () => {
    const runs = [makeRun(1, 2 * MIN)]
    const jobs = new Map<number, CheckTimeJob[]>([
      [1, [makeJob(`ci`, 0, 0, { conclusion: `skipped` })]],
    ])
    expect(computeProjectCheckTimes(`alpha`, runs, jobs, []).status).toBe(`no_runs`)
  })
})

describe(`readWeeklyCheckTimes`, () => {
  it(`isolates one project's GitHub failure as not_measured and keeps measuring the rest`, async () => {
    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`acme/broken`)) {
        return Promise.resolve({
          success: false,
          code: 1,
          stdout: ``,
          stderr: `HTTP 502 Bad Gateway`,
        })
      }
      if (target.includes(`actions/runs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({
            total_count: 1,
            workflow_runs: [makeRun(42, 4 * MIN)],
          }),
          stderr: ``,
        })
      }
      if (target.includes(`graphql`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({
            data: { repository: { pr0: { changedFiles: 3 } } },
          }),
          stderr: ``,
        })
      }
      if (target.includes(`/jobs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ jobs: [makeJob(`test`, 3 * MIN, 12_000)] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const results = await readWeeklyCheckTimes(
      exec,
      [
        { project: `broken`, repo: `acme/broken` },
        { project: `alpha`, repo: `acme/alpha` },
      ],
      BOUNDS,
      [priorWeek(`alpha`, 4 * MIN, { test: 2 * MIN })],
    )
    expect(results).toHaveLength(2)
    expect(results[0]).toMatchObject({
      project: `broken`,
      status: `not_measured`,
      runCount: 0,
      medianMs: null,
      slower: false,
    })
    expect(results[0].error).toContain(`HTTP 502 Bad Gateway`)
    expect(results[1]).toMatchObject({
      project: `alpha`,
      status: `ok`,
      runCount: 1,
      medianMs: 4 * MIN,
      waitMs: 12_000,
      baselineMedianMs: 4 * MIN,
      deltaMs: 0,
      deltaPct: 0,
      slower: false,
      grewMost: { job: `test`, deltaMs: MIN },
    })
  })

  it(`fails open to job-based check when GraphQL changedFiles lookup fails`, async () => {
    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`actions/runs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({
            total_count: 1,
            workflow_runs: [makeRun(7, 5 * MIN)],
          }),
          stderr: ``,
        })
      }
      if (target.includes(`graphql`)) {
        return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `rate limited` })
      }
      if (target.includes(`/jobs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ jobs: [makeJob(`check`, 4 * MIN, 5_000)] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const [alpha] = await readWeeklyCheckTimes(
      exec,
      [{ project: `alpha`, repo: `acme/alpha` }],
      BOUNDS,
      [],
    )
    expect(alpha.status).toBe(`ok`)
    expect(alpha.medianMs).toBe(5 * MIN)
  })

  it(`fetches all 1,400 runs across 7 UTC days with per-day pagination`, async () => {
    const dayPagesFetched: string[] = []
    const days = [
      `2026-12-21`,
      `2026-12-22`,
      `2026-12-23`,
      `2026-12-24`,
      `2026-12-25`,
      `2026-12-26`,
      `2026-12-27`,
    ]
    const runsByDay = new Map<string, CheckTimeWorkflowRun[]>()
    let nextId = 1
    for (let d = 0; d < days.length; d++) {
      const day = days[d]
      const durationMs = d < 2 ? 3 * MIN : 9 * MIN // 400 oldest at 3m, 1000 newest at 9m
      const list: CheckTimeWorkflowRun[] = []
      for (let i = 0; i < 200; i++) {
        const hour = String(Math.floor(i / 60)).padStart(2, `0`)
        const minute = String(i % 60).padStart(2, `0`)
        const start = `${day}T${hour}:${minute}:00.000Z`
        list.push(
          makeRun(nextId++, durationMs, {
            created_at: start,
            run_started_at: start,
            updated_at: new Date(Date.parse(start) + durationMs).toISOString(),
          }),
        )
      }
      runsByDay.set(day, list)
    }

    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`actions/runs?`)) {
        const url = new URL(`https://api.github.com/${argv[2]}`)
        const created = url.searchParams.get(`created`) ?? ``
        const page = Number(url.searchParams.get(`page`) ?? `1`)
        dayPagesFetched.push(`${created}:p${page}`)
        const list = runsByDay.get(created) ?? []
        const slice = list.slice((page - 1) * 100, page * 100)
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ total_count: list.length, workflow_runs: slice }),
          stderr: ``,
        })
      }
      if (target.includes(`graphql`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ data: { repository: {} } }),
          stderr: ``,
        })
      }
      if (target.includes(`/jobs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ jobs: [makeJob(`check`, 3 * MIN, 5_000)] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const [alpha] = await readWeeklyCheckTimes(
      exec,
      [{ project: `alpha`, repo: `acme/alpha` }],
      BOUNDS,
      [],
    )
    expect(alpha.status).toBe(`ok`)
    expect(alpha.runCount).toBe(1400)
    expect(alpha.medianMs).toBe(9 * MIN)
    expect(dayPagesFetched).toHaveLength(14)
    for (const day of days) {
      expect(dayPagesFetched).toContain(`${day}:p1`)
      expect(dayPagesFetched).toContain(`${day}:p2`)
    }
  })

  it(`fails loudly as not_measured when a single day exceeds the page cap`, async () => {
    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`actions/runs?`)) {
        const url = new URL(`https://api.github.com/${argv[2]}`)
        const created = url.searchParams.get(`created`) ?? ``
        const page = Number(url.searchParams.get(`page`) ?? `1`)
        if (created === `2026-12-22`) {
          const runs = Array.from({ length: 100 }, (_, i) => makeRun((page - 1) * 100 + i + 1, MIN))
          return Promise.resolve({
            success: true,
            code: 0,
            stdout: JSON.stringify({ total_count: 1200, workflow_runs: runs }),
            stderr: ``,
          })
        }
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const [alpha] = await readWeeklyCheckTimes(
      exec,
      [{ project: `alpha`, repo: `acme/alpha` }],
      BOUNDS,
      [],
    )
    expect(alpha.status).toBe(`not_measured`)
    expect(alpha.error).toContain(`truncated`)
    expect(alpha.error).toContain(`2026-12-22`)
  })

  it(`splits non-UTC week bounds across all overlapping UTC calendar days`, async () => {
    // Asia/Bangkok (UTC+7): 2026-12-21T00:00+07:00 .. 2026-12-28T00:00+07:00
    const bkkBounds: WeekBounds = {
      weekStart: `2026-12-21`,
      weekEnd: `2026-12-27`,
      since: new Date(`2026-12-20T17:00:00.000Z`),
      until: new Date(`2026-12-27T17:00:00.000Z`),
    }
    const queriedDays: string[] = []
    const earlyRun = makeRun(1, 4 * MIN, {
      created_at: `2026-12-20T18:00:00.000Z`,
      run_started_at: `2026-12-20T18:00:00.000Z`,
      updated_at: `2026-12-20T18:04:00.000Z`,
    })
    const lateRun = makeRun(2, 6 * MIN, {
      created_at: `2026-12-27T16:30:00.000Z`,
      run_started_at: `2026-12-27T16:30:00.000Z`,
      updated_at: `2026-12-27T16:36:00.000Z`,
    })
    const outOfWindowRun = makeRun(3, 10 * MIN, {
      created_at: `2026-12-27T17:30:00.000Z`,
      run_started_at: `2026-12-27T17:30:00.000Z`,
      updated_at: `2026-12-27T17:40:00.000Z`,
    })

    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`actions/runs?`)) {
        const url = new URL(`https://api.github.com/${argv[2]}`)
        const created = url.searchParams.get(`created`) ?? ``
        queriedDays.push(created)
        const runs = created === `2026-12-20`
          ? [earlyRun]
          : created === `2026-12-27`
          ? [lateRun, outOfWindowRun]
          : []
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
          stderr: ``,
        })
      }
      if (target.includes(`graphql`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ data: { repository: {} } }),
          stderr: ``,
        })
      }
      if (target.includes(`/jobs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ jobs: [makeJob(`test`, 3 * MIN, 1_000)] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const [alpha] = await readWeeklyCheckTimes(
      exec,
      [{ project: `alpha`, repo: `acme/alpha` }],
      bkkBounds,
      [],
    )
    expect(queriedDays).toEqual([
      `2026-12-20`,
      `2026-12-21`,
      `2026-12-22`,
      `2026-12-23`,
      `2026-12-24`,
      `2026-12-25`,
      `2026-12-26`,
      `2026-12-27`,
    ])
    expect(alpha.status).toBe(`ok`)
    expect(alpha.runCount).toBe(2)
    expect(alpha.medianMs).toBe(5 * MIN)
  })

  it(`excludes PR runs with changedFiles: 0 via GraphQL while keeping non-empty PR runs`, async () => {
    const exec: Exec = (argv) => {
      const target = argv.join(` `)
      if (target.includes(`actions/runs?`)) {
        const url = new URL(`https://api.github.com/${argv[2]}`)
        const created = url.searchParams.get(`created`) ?? ``
        const runs = created === `2026-12-22` ? [makeRun(10, 20 * MIN), makeRun(11, 4 * MIN)] : []
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
          stderr: ``,
        })
      }
      if (target.includes(`graphql`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({
            data: {
              repository: {
                pr0: { changedFiles: 0 },
                pr1: { changedFiles: 3 },
              },
            },
          }),
          stderr: ``,
        })
      }
      if (target.includes(`/jobs?`)) {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: JSON.stringify({ jobs: [makeJob(`test`, 3 * MIN, 2_000)] }),
          stderr: ``,
        })
      }
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `unexpected` })
    }

    const [alpha] = await readWeeklyCheckTimes(
      exec,
      [{ project: `alpha`, repo: `acme/alpha` }],
      BOUNDS,
      [],
    )
    expect(alpha.status).toBe(`ok`)
    expect(alpha.runCount).toBe(1)
    expect(alpha.medianMs).toBe(4 * MIN)
  })
})
