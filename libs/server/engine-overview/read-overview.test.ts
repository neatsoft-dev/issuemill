import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type {
  AdminOverview,
  BannerRun,
  EngineOverview,
  EngineQueueItem,
  GroupScope,
  RunningRun,
  Standstill,
  WaitingRow,
} from "@domain/engine"
import type { ProjectGroup } from "@server/engine-settings/+lib.ts"
import { scopedOverview, scopedPage, withoutEndedPause } from "./read-overview.ts"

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
  skipped: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers: [],
})

/** An overview of all projects with one row of each project in every list that names one. */
function fullOverview(): AdminOverview {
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
function seen(overview: AdminOverview) {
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
    outcomes: across.outcomes.length > 0,
  }
}

/** The parts `scopedOverview` leaves as the overview it cuts has them. */
function engineWide(overview: AdminOverview) {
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
      outcomes: false,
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
      outcomes: false,
    })
    expect(engineWide(scoped)).toEqual(engineWide(fullOverview()))
  })

  it(`leaves the cached overview it cuts unchanged, so the next viewer gets the whole of it`, () => {
    const cached = fullOverview()
    scopedOverview(cached, { groups: new Set(), unassigned: false }, GROUPS)
    expect(cached).toEqual(fullOverview())
  })

  it(`shows an operator in no group no project and no outcomes, with the other numbers as read`, () => {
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
      outcomes: false,
    })
    expect(engineWide(scoped)).toEqual(engineWide(fullOverview()))
  })

  it(`cuts an overview with nothing in it to the same empty lists`, () => {
    const empty: AdminOverview = {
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

/**
 * Group A's project `alpha` with three runs and three running runs whose parent issues are of
 * `beta` (group B), of `alpha`, and none, and three open items, each linked to an issue of
 * `alpha`, of `beta` and of `loose` (no group), whose sources free an issue of `alpha`, of `beta`,
 * and none.
 */
function linkedOverview(): AdminOverview {
  const links = [`acme/alpha#5`, `acme/beta#6`, `acme/loose#7`]
  const run = (parentIssue: string | null) => ({ ...running(`alpha`), parent: `p`, parentIssue })
  const runs = [`acme/beta#9`, `acme/alpha#8`, null].map(run)
  return {
    ...fullOverview(),
    runs,
    running: runs,
    queue: {
      counts: { queued: 3 },
      open: [`unblock:acme/alpha#5`, `unblock:acme/beta#6`, `backlog`].map((source) => ({
        ...queueItem(`alpha`),
        source,
        waitsOn: links,
        blockers: links.map((issue) => ({ issue, title: `Title of ${issue}` })),
      })),
    },
  }
}

/** The issues the rows of `overview` link to. */
function linked(overview: EngineOverview) {
  return {
    runs: overview.runs!.map((run) => run.parentIssue),
    running: overview.running.map((run) => run.parentIssue),
    sources: overview.queue!.open.map((item) => item.source),
    waitsOn: overview.queue!.open.map((item) => item.waitsOn),
    blockers: overview.queue!.open.map((item) => item.blockers.map((blocker) => blocker.title)),
  }
}

describe(`scopedOverview's links to other groups' issues (#1139)`, () => {
  it(`drops another group's parent issue from runs and running runs, keeping its own and none`, () => {
    const scoped = linked(scopedOverview(linkedOverview(), memberOfA(false), GROUPS))
    expect(scoped.runs).toEqual([null, `acme/alpha#8`, null])
    expect(scoped.running).toEqual([null, `acme/alpha#8`, null])
  })

  it(`drops another group's blockers and waited-on issues, keeping the viewer's own`, () => {
    const scoped = linked(scopedOverview(linkedOverview(), memberOfA(false), GROUPS))
    expect(scoped.waitsOn).toEqual(Array(3).fill([`acme/alpha#5`]))
    expect(scoped.blockers).toEqual(Array(3).fill([`Title of acme/alpha#5`]))
  })

  it(`keeps a linked issue of no group's project only for a viewer who sees those`, () => {
    const scoped = linked(scopedOverview(linkedOverview(), memberOfA(true), GROUPS))
    expect(scoped.waitsOn).toEqual(Array(3).fill([`acme/alpha#5`, `acme/loose#7`]))
    expect(scoped.blockers).toEqual(
      Array(3).fill([`Title of acme/alpha#5`, `Title of acme/loose#7`]),
    )
  })

  it(`empties a source that frees another group's issue, keeping one of its own and any other`, () => {
    const scoped = linked(scopedOverview(linkedOverview(), memberOfA(false), GROUPS))
    expect(scoped.sources).toEqual([`unblock:acme/alpha#5`, ``, `backlog`])
  })

  it(`hides another group's issue in a queue item's and a waiting row's reason`, () => {
    const reason = `blocked by acme/alpha#5, Acme/Beta#6, acme/loose#7`
    const overview = linkedOverview()
    overview.queue.open = overview.queue.open.map((item) => ({ ...item, reason }))
    overview.waiting.rows = overview.waiting.rows.map((row) => ({ ...row, reason }))
    const scoped = scopedOverview(overview, memberOfA(false), GROUPS)
    const hidden = `blocked by acme/alpha#5, another group's issue, another group's issue`
    expect(scoped.queue.open.map((item) => item.reason)).toEqual(Array(3).fill(hidden))
    expect(scoped.waiting.rows.map((row) => row.reason)).toEqual([hidden])
  })

  it(`counts a linked issue whose repository differs only in letter case as that project's`, () => {
    const overview = linkedOverview()
    overview.runs = [{ ...overview.runs[0], parentIssue: `Acme/Beta#9` }]
    const scoped = scopedOverview(overview, memberOfA(true), GROUPS)
    expect(scoped.runs.map((run) => run.parentIssue)).toEqual([null])
  })

  it(`hides an issue of a project of no group from an operator who sees its namesake in other letters (#2045)`, () => {
    const issue = `acme/Alpha#9`
    const overview = linkedOverview()
    overview.projects = [...PROJECTS, `Alpha`]
    overview.runs = [{ ...overview.runs[0], parentIssue: issue }]
    overview.queue.open = [{ ...queueItem(`alpha`), waitsOn: [issue], reason: `waits: ${issue}` }]
    const shown = (unassigned: boolean) => {
      const { runs, queue } = scopedOverview(overview, memberOfA(unassigned), GROUPS)
      return [runs[0].parentIssue, queue.open[0].waitsOn, queue.open[0].reason]
    }
    expect(shown(false)).toEqual([null, [], `waits: another group's issue`])
    expect(shown(true)).toEqual([issue, [issue], `waits: ${issue}`])
  })
})

const TEXT = `acme/alpha#5 then acme/beta#6`
const CUT = `acme/alpha#5 then another group's issue`

/** A run, a running run, a waiting row and an open item of `project`, each text of them `text`. */
function wordedOverview(project: string, text: string): AdminOverview {
  const run = { ...running(project), name: text, title: text }
  const answer = { id: `answer`, kind: `answer`, option: text, note: text, at: NOW } as const
  const row = { ...waitingRow(project), title: text, reason: text, context: text, askId: `ask` }
  const item = {
    ...queueItem(project),
    title: text,
    reason: text,
    skipped: text,
    source: `milestone:${text}`,
  }
  const blockers = [{ issue: `acme/${project}#4`, title: text }]
  return {
    ...fullOverview(),
    runs: [run],
    running: [{ ...run, note: text }],
    waiting: {
      rows: [{ ...row, options: [{ label: text, detail: text }], answer }],
      checkedAt: NOW,
      failures: [],
    },
    queue: { counts: { queued: 1 }, open: [{ ...item, blockers }] },
  }
}

/** The rows of `overview` that carry agents' texts. */
const worded = ({ runs, running, waiting, queue }: EngineOverview) => ({
  runs,
  running,
  rows: waiting.rows,
  open: queue?.open,
})

describe(`scopedOverview's texts that name other groups' issues (#2093)`, () => {
  it(`hides another group's issue in every text of a run, a waiting row and a queue item`, () => {
    const scoped = scopedOverview(wordedOverview(`alpha`, TEXT), memberOfA(false), GROUPS)
    expect(worded(scoped)).toEqual(worded(wordedOverview(`alpha`, CUT)))
  })

  it(`hides them on Now, which has no runs list and no queue`, () => {
    const now = (text: string) => ({ ...wordedOverview(`alpha`, text), runs: null, queue: null })
    const scoped = scopedOverview<EngineOverview>(now(TEXT), memberOfA(false), GROUPS)
    expect(worded(scoped)).toEqual(worded(now(CUT)))
  })

  it(`drops a waiting row's address and issue of another group, keeping what answers the row`, () => {
    const overview = fullOverview()
    const own = { url: `https://github.com/acme/alpha/issues/2`, issue: `acme/alpha#2` }
    const other = { url: `https://github.com/acme/beta/issues/6`, issue: `acme/beta#6` }
    const blocked = { ...waitingRow(`alpha`), kind: `blocked`, ask: false }
    const ask = { ...waitingRow(`alpha`), askId: `ask` }
    overview.waiting.rows = [blocked, { ...ask, ...own }, { ...ask, ...other }]
    expect(scopedOverview(overview, memberOfA(false), GROUPS).waiting.rows)
      .toEqual([blocked, { ...ask, ...own }, { ...ask, url: null, issue: null }])
  })

  it(`keeps a row's own issues when a namesake in other letters is of another group`, () => {
    const groups = new Map([...GROUPS, [`Loose`, GROUPS.get(`beta`)!]])
    const overview = wordedOverview(`loose`, `acme/loose#7`)
    const scoped = scopedOverview(overview, memberOfA(true), groups)
    expect(worded(scoped)).toEqual(worded(overview))
    const others = scopedOverview(wordedOverview(`alpha`, `acme/loose#7`), memberOfA(true), groups)
    expect(worded(others)).toEqual(worded(wordedOverview(`alpha`, `another group's issue`)))
  })

  it(`leaves every text to a viewer who sees every group and no group`, () => {
    const scope = { groups: new Set([A, B]), unassigned: true }
    const overview = wordedOverview(`alpha`, TEXT)
    expect(scopedOverview(overview, scope, GROUPS)).toEqual(overview)
  })

  it(`keeps a running run's noteAt when note stays and clears it when note is null`, () => {
    const overview = wordedOverview(`alpha`, TEXT)
    overview.running = [
      { ...overview.running[0], note: TEXT, noteAt: NOW },
      { ...overview.running[0], note: null, noteAt: NOW },
    ]
    const scoped = scopedOverview(overview, memberOfA(false), GROUPS)
    expect(scoped.running.map((run) => [run.note, run.noteAt])).toEqual([
      [CUT, NOW],
      [null, null],
    ])
  })

  it(`keeps a missing title, note, skip, answer and blocker title missing`, () => {
    const overview = wordedOverview(`alpha`, TEXT)
    overview.runs[0].title = null
    overview.running[0] = { ...overview.running[0], title: null, note: null }
    const [row] = overview.waiting.rows
    overview.waiting.rows = [
      { ...row, answer: null },
      { ...row, answer: { ...row.answer!, option: null, note: null } },
    ]
    Object.assign(overview.queue.open[0], { reason: null, skipped: null })
    overview.queue.open[0].blockers[0].title = null
    const scoped = scopedOverview(overview, memberOfA(false), GROUPS)
    expect(scoped.runs[0].title).toBeNull()
    expect([scoped.running[0].title, scoped.running[0].note]).toEqual([null, null])
    expect(scoped.waiting.rows.map(({ answer }) => answer))
      .toEqual([null, { ...row.answer, option: null, note: null }])
    expect(scoped.queue.open[0]).toMatchObject({ reason: null, skipped: null })
    expect(scoped.queue.open[0].blockers).toEqual([{ issue: `acme/alpha#4`, title: null }])
  })
})

const pull = (repo: string) => `https://github.com/acme/${repo}/pull/1`
const PULLS = [pull(`alpha`), pull(`beta`), pull(`loose`)]

/** An overview whose open items are one of each of `projects`, each with the pull requests `prs`. */
const pullsOverview = (prs: string[], projects = [`alpha`]): AdminOverview => ({
  ...fullOverview(),
  queue: { counts: {}, open: projects.map((project) => ({ ...queueItem(project), prs })) },
})

const pulls = ({ queue }: EngineOverview) => queue!.open.map((item) => item.prs)

describe(`a queue item's pull requests (#2057)`, () => {
  it(`drops those in another group's repository, keeping no group's only for who sees those`, () => {
    const shown = (unassigned: boolean) =>
      pulls(scopedOverview(pullsOverview(PULLS), memberOfA(unassigned), GROUPS))
    expect(shown(false)).toEqual([[pull(`alpha`)]])
    expect(shown(true)).toEqual([[pull(`alpha`), pull(`loose`)]])
  })

  it(`counts a repository that differs only in letter case as that project's`, () => {
    const overview = pullsOverview([`https://github.com/Acme/Beta/pull/9`])
    expect(pulls(scopedOverview(overview, memberOfA(true), GROUPS))).toEqual([[]])
  })

  it(`keeps a row's own when a namesake in other letters is of another group`, () => {
    const groups = new Map([...GROUPS, [`Loose`, GROUPS.get(`beta`)!]])
    const overview = pullsOverview([pull(`loose`)], [`alpha`, `loose`])
    expect(pulls(scopedOverview(overview, memberOfA(true), groups))).toEqual([[], [pull(`loose`)]])
  })

  it(`drops an entry that is no pull request address, also for a viewer of every group`, () => {
    const others = [
      `12`,
      `#12`,
      `acme/alpha#12`,
      `https://github.com/acme/alpha/issues/12`,
      `https://gitlab.com/acme/alpha/pull/12`,
      `https://github.com/acme/alpha/pull/6/files`,
    ]
    const overview = pullsOverview([...others, ...PULLS])
    const everyGroup = { groups: new Set([A, B]), unassigned: true }
    expect(pulls(scopedOverview(overview, everyGroup, GROUPS))).toEqual([PULLS])
    expect(scopedOverview(overview, null, GROUPS)).toBe(overview)
  })
})

/** An open stretch of `group`, whose cause and red mains name an issue of each {@link GROUPS} project. */
const standstill = (id: string, group: string): Standstill => ({
  id,
  group: { id: group, name: `Group ${id}` },
  startedAt: NOW,
  cause: `blocked by acme/alpha#5, acme/beta#6`,
  ceiling: false,
  redMains: [
    { repo: `acme/alpha`, issue: `acme/alpha#5` },
    { repo: `acme/alpha-site`, issue: `acme/beta#6` },
    { repo: `acme/alpha-docs`, issue: null },
  ],
})

describe(`scopedOverview's groups that stand still (#919)`, () => {
  const overview = () => ({
    ...fullOverview(),
    standstills: [standstill(`one`, A), standstill(`two`, B)],
  })

  it(`keeps only the lines of the viewer's groups`, () => {
    const lines = (scope: GroupScope) =>
      scopedOverview(overview(), scope, GROUPS).standstills?.map((line) => line.id)
    expect(lines(memberOfA(false))).toEqual([`one`])
    expect(lines({ groups: new Set([B]), unassigned: true })).toEqual([`two`])
    expect(lines({ groups: new Set(), unassigned: true })).toEqual([])
    expect(lines({ groups: new Set([A, B]), unassigned: true })).toEqual([`one`, `two`])
  })

  it(`hides another group's issue in the cause and in a red main's fix`, () => {
    const [line] = scopedOverview(overview(), memberOfA(false), GROUPS).standstills!
    expect(line.cause).toBe(`blocked by acme/alpha#5, another group's issue`)
    expect(line.redMains).toEqual([
      { repo: `acme/alpha`, issue: `acme/alpha#5` },
      { repo: `acme/alpha-site`, issue: null },
      { repo: `acme/alpha-docs`, issue: null },
    ])
  })
})

describe(`scopedPage`, () => {
  const page = (): EngineOverview => ({
    ...linkedOverview(),
    project: `alpha`,
    projects: null,
    banner: null,
    account: {
      name: `a@example.com`,
      signedIn: true,
      group: { id: A, name: `Group A` },
      deletedGroup: null,
      offered: [],
      agents: {},
      problem: null,
      groups: [{ id: A, name: `Group A`, accounts: [], agents: {} }],
    },
  })

  it(`returns the host's page unchanged`, () => {
    const host = page()
    expect(scopedPage(host, null, GROUPS, PROJECTS)).toBe(host)
  })

  it(`drops another group's linked issues from the page of a project the viewer sees`, () => {
    const scoped = linked(scopedPage(page(), memberOfA(false), GROUPS, PROJECTS)!)
    expect(scoped).toEqual({
      runs: [null, `acme/alpha#8`, null],
      running: [null, `acme/alpha#8`, null],
      sources: [`unblock:acme/alpha#5`, ``, `backlog`],
      waitsOn: Array(3).fill([`acme/alpha#5`]),
      blockers: Array(3).fill([`Title of acme/alpha#5`]),
    })
  })

  it(`drops a queue item's pull requests in another group's repository (#2057)`, () => {
    const read = { ...page(), queue: pullsOverview(PULLS).queue }
    const scoped = scopedPage(read, memberOfA(false), GROUPS, PROJECTS)!
    expect(pulls(scoped)).toEqual([[pull(`alpha`)]])
  })

  it(`hides another group's issue in every text of a run, a waiting row and a queue item (#2093)`, () => {
    const { account } = page()
    const read = { ...wordedOverview(`alpha`, TEXT), account }
    const scoped = scopedPage(read, memberOfA(false), GROUPS, PROJECTS)!
    expect(worded(scoped)).toEqual(worded(wordedOverview(`alpha`, CUT)))
  })

  it(`tells a namesake in other letters by the names it is given, not by the page's own list (#2045)`, () => {
    const own = { ...page(), projects: [] }
    own.runs = [{ ...own.runs![0], parentIssue: `acme/Alpha#9` }]
    const parent = (names: string[]) =>
      scopedPage(own, memberOfA(false), GROUPS, names)!.runs![0].parentIssue
    expect(parent([...PROJECTS, `Alpha`])).toBeNull()
    expect(parent(PROJECTS)).toBe(`acme/Alpha#9`)
  })
})

describe(`withoutEndedPause`, () => {
  const paused = (pausedUntil: string | null): EngineOverview => {
    const overview = fullOverview()
    return { ...overview, banner: { ...overview.banner, paused: `deploy`, pausedUntil } }
  }
  const pauseOf = ({ banner }: EngineOverview) => [banner?.paused, banner?.pausedUntil]

  it(`drops a timed pause whose end has come, as a kept overview read before it still has it`, () => {
    const kept = paused(`2026-11-11T22:30:00.000Z`)
    expect(pauseOf(withoutEndedPause(kept, new Date(`2026-11-11T22:30:00.000Z`)))).toEqual([
      null,
      null,
    ])
    expect(pauseOf(kept)).toEqual([`deploy`, `2026-11-11T22:30:00.000Z`])
  })

  it(`keeps a timed pause before its end, and a pause with no end`, () => {
    const timed = paused(`2026-11-11T22:30:00.000Z`)
    expect(withoutEndedPause(timed, new Date(`2026-11-11T22:29:59.999Z`))).toBe(timed)
    const open = paused(null)
    expect(withoutEndedPause(open, new Date(`2027-01-01T00:00:00.000Z`))).toBe(open)
  })
})
