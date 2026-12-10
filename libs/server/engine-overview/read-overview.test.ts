import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type {
  BannerRun,
  EngineOverview,
  EngineQueueItem,
  GroupScope,
  RunningRun,
  WaitingRow,
} from "@domain/engine"
import type { ProjectGroup } from "@server/engine-settings/groups.ts"
import { scopedOverview } from "./read-overview.ts"

const NOW = `2026-11-11T22:00:00.000Z`
const A = `01900000-0000-7000-8000-00000000000a`
const B = `01900000-0000-7000-8000-00000000000b`

/** `alpha` belongs to group A, `beta` to group B, and `loose` to no group. */
const GROUPS: ReadonlyMap<string, ProjectGroup> = new Map([
  [`alpha`, { account: `a@example.com`, group: { id: A, name: `Group A` } }],
  [`beta`, { account: `b@example.com`, group: { id: B, name: `Group B` } }],
])
const PROJECTS = [`alpha`, `beta`, `loose`]

const bannerRun = (project: string): BannerRun => ({
  id: `run-${project}`,
  issue: `acme/${project}#1`,
  project,
  status: `done`,
  startedAt: NOW,
  costMicros: 1_000_000,
})

const running = (project: string): RunningRun => ({
  ...bannerRun(project),
  status: `running`,
  name: `lead`,
  mode: 3,
  title: `Secret title of ${project}`,
  parent: null,
  parentIssue: null,
  endedAt: null,
  reviewRounds: null,
  ciWaitSec: null,
  note: `working on ${project}`,
})

const waitingRow = (project: string): WaitingRow => ({
  project,
  kind: `decision`,
  title: `Ship ${project}?`,
  url: null,
  issue: `acme/${project}#2`,
  runId: null,
  reason: ``,
  options: [],
  context: ``,
  since: NOW,
  ask: true,
  askId: null,
  answer: null,
  pushedAt: null,
})

const queueItem = (project: string): EngineQueueItem => ({
  issue: `acme/${project}#3`,
  title: `Queued in ${project}`,
  status: `queued`,
  source: `backlog`,
  reason: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers: [],
})

/** An overview of all projects with one row of each project in every list that names one. */
function fullOverview(): EngineOverview {
  return {
    now: NOW,
    project: null,
    repo: null,
    projects: PROJECTS,
    empty: false,
    banner: {
      now: NOW,
      paused: `paused by the owner`,
      todayMicros: 3_000_000,
      limitsUsd: 30,
      held: [
        { id: A, name: `Group A`, limitUsd: 10, todayMicros: 10_000_000 },
        { id: B, name: `Group B`, limitUsd: 10, todayMicros: 10_000_000 },
      ],
      runs: PROJECTS.map(bannerRun),
      stalls: [NOW],
      lastImport: NOW,
    },
    todayMicros: 3_000_000,
    kpis: {
      merged7: 3,
      cost7Micros: 3_000_000,
      merged30: 9,
      cost30Micros: 9_000_000,
      runsToday: 3,
      runningNow: 3,
      failed7: 1,
    },
    daily: { days: [`2026-11-12`], kinds: { lead: [3_000_000] } },
    runs: PROJECTS.map((project) => ({ ...running(project), status: `done` })),
    running: PROJECTS.map(running),
    anyLeadLimit: true,
    leadLimit: null,
    account: null,
    review: null,
    spend7Micros: null,
    waiting: {
      rows: PROJECTS.map(waitingRow),
      checkedAt: NOW,
      failures: PROJECTS.map((project) => ({
        repo: `acme/${project}`,
        at: NOW,
        error: `cannot read ${project}`,
      })),
    },
    queue: { counts: { queued: 3 }, open: PROJECTS.map(queueItem) },
    acrossProjects: {
      spend: PROJECTS.map((project) => ({ project, micros: 1_000_000, sessions: 1 })),
      timeLost: [{
        label: `CI wait`,
        note: `a lesson from beta`,
        minutes: 5,
        tokens: null,
        micros: null,
      }],
      slowSteps: PROJECTS.map((project) => ({
        tool: `Bash`,
        project,
        run: `run #1`,
        sec: 60,
        failed: false,
      })),
      outcomes: [{ status: `done`, runs: 3 }],
    },
  }
}

/** The projects each list that names one keeps, and whether "Time lost" is kept. */
function seen(overview: EngineOverview) {
  const across = overview.acrossProjects!
  return {
    projects: overview.projects,
    runs: overview.runs.map((run) => run.project),
    running: overview.running.map((run) => run.project),
    waitingRows: overview.waiting.rows.map((row) => row.project),
    failures: overview.waiting.failures.map((failure) => failure.repo.split(`/`)[1]),
    queueOpen: overview.queue.open.map((item) => item.issue.split(/[/#]/)[1]),
    bannerRuns: overview.banner.runs.map((run) => run.project),
    held: overview.banner.held.map((group) => group.name),
    spend: across.spend.map((row) => row.project),
    slowSteps: across.slowSteps.map((step) => step.project),
    timeLost: across.timeLost.length > 0,
  }
}

/** The parts that stay engine-wide whoever reads them. */
function engineWide(overview: EngineOverview) {
  const { kpis, daily, todayMicros, empty, anyLeadLimit, now } = overview
  const { paused, todayMicros: bannerToday, limitsUsd, stalls, lastImport } = overview.banner
  return {
    kpis,
    daily,
    todayMicros,
    empty,
    anyLeadLimit,
    now,
    banner: { paused, bannerToday, limitsUsd, stalls, lastImport },
    counts: overview.queue.counts,
    checkedAt: overview.waiting.checkedAt,
    outcomes: overview.acrossProjects!.outcomes,
  }
}

const memberOfA = (unassigned: boolean): GroupScope => ({ groups: new Set([A]), unassigned })

describe(`scopedOverview`, () => {
  it(`returns the host's overview unchanged`, () => {
    const overview = fullOverview()
    expect(scopedOverview(overview, null, GROUPS)).toBe(overview)
  })

  it(`keeps an admin in group A to A's projects and those of no group`, () => {
    const scoped = scopedOverview(fullOverview(), memberOfA(true), GROUPS)
    expect(seen(scoped)).toEqual({
      projects: [`alpha`, `loose`],
      runs: [`alpha`, `loose`],
      running: [`alpha`, `loose`],
      waitingRows: [`alpha`, `loose`],
      failures: [`alpha`, `loose`],
      queueOpen: [`alpha`, `loose`],
      bannerRuns: [`alpha`, `loose`],
      held: [`Group A`],
      spend: [`alpha`, `loose`],
      slowSteps: [`alpha`, `loose`],
      timeLost: false,
    })
    expect(engineWide(scoped)).toEqual(engineWide(fullOverview()))
  })

  it(`keeps an admin who sees every group to everything, "Time lost" included`, () => {
    const scope = { groups: new Set([A, B]), unassigned: true }
    expect(scopedOverview(fullOverview(), scope, GROUPS)).toEqual(fullOverview())
  })

  it(`keeps an operator in group A to A's projects, without those of no group`, () => {
    const scoped = scopedOverview(fullOverview(), memberOfA(false), GROUPS)
    expect(seen(scoped)).toEqual({
      projects: [`alpha`],
      runs: [`alpha`],
      running: [`alpha`],
      waitingRows: [`alpha`],
      failures: [`alpha`],
      queueOpen: [`alpha`],
      bannerRuns: [`alpha`],
      held: [`Group A`],
      spend: [`alpha`],
      slowSteps: [`alpha`],
      timeLost: false,
    })
    expect(engineWide(scoped)).toEqual(engineWide(fullOverview()))
  })

  it(`leaves the cached overview it cuts unchanged, so the next viewer gets the whole of it`, () => {
    const cached = fullOverview()
    scopedOverview(cached, { groups: new Set(), unassigned: false }, GROUPS)
    expect(cached).toEqual(fullOverview())
  })

  it(`shows an operator in no group no project, with the engine-wide numbers unchanged`, () => {
    const scoped = scopedOverview(fullOverview(), { groups: new Set(), unassigned: false }, GROUPS)
    expect(seen(scoped)).toEqual({
      projects: [],
      runs: [],
      running: [],
      waitingRows: [],
      failures: [],
      queueOpen: [],
      bannerRuns: [],
      held: [],
      spend: [],
      slowSteps: [],
      timeLost: false,
    })
    expect(engineWide(scoped)).toEqual(engineWide(fullOverview()))
  })

  it(`cuts an overview with nothing in it to the same empty lists`, () => {
    const empty: EngineOverview = {
      ...fullOverview(),
      projects: [],
      empty: true,
      banner: { ...fullOverview().banner, held: [], runs: [] },
      runs: [],
      running: [],
      waiting: { rows: [], checkedAt: null, failures: [] },
      queue: { counts: {}, open: [] },
      acrossProjects: { spend: [], timeLost: [], slowSteps: [], outcomes: [] },
    }
    const scope = { groups: new Set<string>(), unassigned: false }
    expect(scopedOverview(empty, scope, new Map())).toEqual(empty)
  })

  it(`leaves a project's page, which has no cards across projects, without them`, () => {
    const page = { ...fullOverview(), acrossProjects: null }
    expect(scopedOverview(page, memberOfA(false), GROUPS).acrossProjects).toBeNull()
  })
})
