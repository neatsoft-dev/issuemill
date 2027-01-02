import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import { readKpis, readTodayMicros } from "@server/engine-overview/kpis.ts"
import { readOutcomes } from "@server/engine-overview/outcomes.ts"
import { readProjectList, readRunningByProject } from "@server/engine-overview/project-list.ts"
import { readQueue } from "@server/engine-overview/queue.ts"
import { readAdminOverview } from "@server/engine-overview/read-overview.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { readRecentRuns, readRunning } from "@server/engine-overview/runs.ts"
import { readEngineRun } from "@server/engine-run/+lib.ts"
import {
  anotherRunWorks,
  claimItem,
  claimParked,
  claimPlan,
  type Decision,
  DecisionKind,
  ghCli,
  giveBackItem,
  launchClaims,
  projectFull,
  QueueStatus,
  readBriefItem,
  readParked,
  readRelations,
  readSignals,
  runTick,
  spentToday,
  startDecided,
  type StarterDeps,
} from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { RunEventKind, RunStatus, start } from "@server/engine-runs/+lib.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { readGroupHolds } from "@server/engine-settings/+lib.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { ENGINE_GROUP, engineGroup, onAccount } from "./engine-groups.ts"

/**
 * The new engine's own runs in lead slots and spend (spy4x/ringmaster-next#202), on a real Postgres
 * with every migration applied and a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const YESTERDAY = new Date(NOW.getTime() - 24 * 60 * 60 * 1000)
const ISSUE = `acme/shop#1`
const OTHER_ISSUE = `acme/shop#2`
const BUSY_ISSUE = `acme/shop#9`

const { withSchema } = migratedSchema({ max: 4 })

/** Registers shop off shadow mode on `personal` with a lead limit of `leads`. */
async function liveShop(sql: postgres.Sql, leads: number) {
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES ('shop', 'acme/shop', ${NOW}, 0)`
  await onAccount(sql, `shop`, `personal`)
  await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
    VALUES ('shop', ${leads}, ${NOW})`
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW})`
  await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES ('personal', 10, 10, ${NOW})`
  // Planned already, so no planning run takes the lead slots these tests count.
  const input = { at: NOW.toISOString(), refs: [`acme/shop#1`, `acme/shop#2`] }
  await sql`INSERT INTO initial_planning (key, value)
    VALUES ('planner_input:acme/shop', ${JSON.stringify(input)})`
}

/** What a row of the new engine's `runs` differs in. */
interface NewRun {
  issue?: string | null
  mode?: RunMode
  status?: RunStatus
  costMicros?: number | null
  estimateMicros?: number
  startedAt?: Date
}

/** Adds a row to the new engine's `runs`, by default a lead running on {@link BUSY_ISSUE}. */
async function newRun(sql: postgres.Sql, over: NewRun = {}): Promise<string> {
  const id = uuidV7()
  const status = over.status ?? RunStatus.Running
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, issue, started_at, ended_at, status, cost_micros, estimate_micros)
    VALUES (${id}, 'lead', ${over.mode ?? RunMode.Lead}, 'opus', 'medium', '/home/u/sync/code',
      600, 1000000, 10, ${over.issue === undefined ? BUSY_ISSUE : over.issue},
      ${over.startedAt ?? NOW}, ${status === RunStatus.Running ? null : NOW}, ${status},
      ${over.costMicros ?? null}, ${over.estimateMicros ?? 0})`
  return id
}

/** Adds a run of the old engine on shop to the mirror. */
async function oldRun(
  sql: postgres.Sql,
  over: { status?: string; costMicros?: number; startedAt?: Date } = {},
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project, cost_micros)
    VALUES (${id}, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/home/u/sync/code/shop', 600,
      1000000, 10, '[]', ${over.startedAt ?? NOW}, ${over.status ?? `running`}, 'shop',
      ${over.costMicros ?? null})`
  return id
}

/**
 * One tick that must succeed, with open issues {@link ISSUE} and {@link OTHER_ISSUE} on GitHub, and
 * {@link BUSY_ISSUE} readable, so the tick can tell it closes nothing.
 */
async function tick(sql: postgres.Sql): Promise<readonly Decision[]> {
  const fake = fakeGh()
  const open = [issue(1, [`p1-critical`]), issue(2, [`p1-critical`])]
  fake.issues.set(`acme/shop`, open)
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  for (const item of [...open, issue(9)]) {
    fake.views.set(`acme/shop#${item.number}`, fake.view(item, `acme/shop`))
  }
  const { outcome, decisions } = await runTick({
    sql,
    github: ghCli(fake.exec),
    now: () => NOW,
    signals: signals(),
    conditions: conditions(),
    scan: () => Promise.resolve(true),
  })
  expect(outcome.body.success).toBe(true)
  return decisions
}

const startsOf = (decisions: readonly Decision[]) =>
  decisions.filter((decision) => decision.kind === DecisionKind.Start).map((d) => d.issue)

Deno.test(`a project at its limit through a running new lead starts no further lead`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await newRun(sql)
    const decisions = await tick(sql)
    expect(startsOf(decisions)).toEqual([])
    expect(decisions.map((decision) => decision.reason)).toContain(projectFull(`shop`, 1, 1))
  })
})

Deno.test(`a project below its limit with a running new lead still starts the next item`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 2)
    await newRun(sql)
    expect(startsOf(await tick(sql))).toEqual([ISSUE])
  })
})

// spy4x/issuemill#1012: a pass reads the group holds once, so its starts can pass the limit.
Deno.test(`a group $1 under its daily limit starts two runs in one pass, and is held after them`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 2)
    await sql`UPDATE group_daily_limits SET usd = 10 WHERE group_id = ${await engineGroup(sql)}`
    await newRun(sql, { status: RunStatus.Done, costMicros: 9_000_000 })
    expect([...await readGroupHolds(sql, NOW)]).toEqual([])

    expect(startsOf(await tick(sql))).toEqual([ISSUE, OTHER_ISSUE])

    await newRun(sql, { issue: ISSUE, estimateMicros: 3_000_000 })
    await newRun(sql, { issue: OTHER_ISSUE, estimateMicros: 3_000_000 })
    const over = `group ${ENGINE_GROUP} spent $15.00 today, its $10 daily limit`
    expect([...await readGroupHolds(sql, NOW)]).toEqual([[`shop`, over]])
  })
})

Deno.test(`a new lead that ended frees its slot`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await newRun(sql, { status: RunStatus.Done })
    expect(startsOf(await tick(sql))).toEqual([ISSUE])
  })
})

for (const mode of [RunMode.Read, RunMode.Write]) {
  Deno.test(`a running new run of mode ${mode} is listed as running and takes no lead slot`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      const id = await newRun(sql, { mode })
      expect((await readRunning(sql)).map((run) => [run.id, run.status])).toEqual([[id, `running`]])
      expect(startsOf(await tick(sql))).toEqual([ISSUE])
    })
  })
}

Deno.test(`a queued item a new lead already works on is skipped`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 3)
    await newRun(sql, { issue: ISSUE })
    const decisions = await tick(sql)
    expect(decisions.find((decision) => decision.issue === ISSUE)).toMatchObject({
      kind: DecisionKind.Skipped,
      reason: anotherRunWorks(ISSUE),
    })
    expect(startsOf(decisions)).toEqual([OTHER_ISSUE])
  })
})

Deno.test(`a ceiling filled by an old and a new lead stops the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await sql`INSERT INTO engine_ceiling (max_leads) VALUES (2)`
    await oldRun(sql)
    await newRun(sql)
    const decisions = await tick(sql)
    expect(startsOf(decisions)).toEqual([])
    expect(decisions.map((decision) => decision.reason)).toContain(`2 lead runs are active`)
  })
})

Deno.test(`the dispatcher's signals count a new lead against the project's limit`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    expect((await readSignals(sql)).free).toBe(true)
    const id = await newRun(sql)
    expect(await readSignals(sql)).toMatchObject({ leads: [id], free: false })
  })
})

/** The queue row of `ref`, queued. */
async function queued(sql: postgres.Sql, ref: string) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
      updated_at)
    VALUES (${uuidV7()}, ${ref}, 'shop', 'Fix it', 'p1', 1, 1, ${NOW}, ${NOW})`
}

Deno.test(`a start the index refuses gives its item back and the next decision goes on`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`
    await queued(sql, ISSUE)
    await queued(sql, OTHER_ISSUE)
    const first = await newRun(sql, { issue: ISSUE })
    const runner = fakeRunner()
    const engine = fakeEngineDeps(sql, {
      runner,
      now: () => NOW,
      self: [`/usr/bin/deno`],
      push: () => Promise.resolve({ sent: false, detail: `no pushes in these tests` }),
    })
    const log: string[] = []
    const deps: StarterDeps = {
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      leadBrief: () => Promise.resolve(`The brief.`),
      readItem: (ref) => readBriefItem(sql, ref),
      claim: (ref, runId, leaseUntil, now) => claimItem(sql, ref, runId, leaseUntil, now),
      giveBack: (runId) => giveBackItem(sql, runId, NOW),
      readParked: (id) => readParked(sql, id),
      claimParked: (parkedId, runId, now) => claimParked(sql, parkedId, runId, now),
      ...launchClaims(sql, sql, runner),
      planBrief: () => Promise.resolve(`The plan brief.`),
      claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
      readRelations: (refs) => readRelations(sql, refs),
      readThreads: () => Promise.resolve([]),
      closeDeadRuns: () => Promise.resolve(),
      signals: { pressure: () => Promise.resolve(null), ciPending: () => Promise.resolve(null) },
      openLessons: () => Promise.resolve([]),
      start: (input) => start(engine, input),
      now: () => NOW,
      home: `/home/me`,
      log: (line) => log.push(line),
    }
    const decision = (ref: string): Decision => ({
      kind: DecisionKind.Start,
      reason: `p1`,
      project: `shop`,
      issue: ref,
      rank: 1,
      waitsOn: [],
    })
    await startDecided([decision(ISSUE), decision(OTHER_ISSUE)], deps)
    const items = await sql<{ issue: string; status: number; run_id: string | null }[]>`
      SELECT issue, status, run_id FROM queue_items ORDER BY issue`
    expect(items[0]).toMatchObject({ issue: ISSUE, status: 1, run_id: expect.any(String) })
    expect(items[1]).toMatchObject({ issue: OTHER_ISSUE, status: 4 })
    expect(runner.started.map((unit) => unit.id)).toEqual([items[1].run_id])
    expect(log[0]).toBe(`starter: ${ISSUE} failed: a lead already runs on ${ISSUE}`)
    const leads = await sql<{ id: string }[]>`SELECT id FROM runs WHERE issue = ${ISSUE}`
    expect(leads.map((row) => row.id)).toEqual([first])
  })
})

Deno.test(`a plan decision records a running planning run that takes a lead slot`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    const runner = fakeRunner()
    const engine = fakeEngineDeps(sql, {
      runner,
      now: () => NOW,
      self: [`/usr/bin/deno`],
      push: () => Promise.resolve({ sent: false, detail: `no pushes in these tests` }),
    })
    const log: string[] = []
    const deps: StarterDeps = {
      oldEngineState: () =>
        Promise.resolve(`inactive
`),
      deployRefusal: () => Promise.resolve(null),
      leadBrief: () => Promise.resolve(`The brief.`),
      readItem: (ref) => readBriefItem(sql, ref),
      claim: (ref, runId, leaseUntil, now) => claimItem(sql, ref, runId, leaseUntil, now),
      giveBack: (runId) => giveBackItem(sql, runId, NOW),
      readParked: (id) => readParked(sql, id),
      claimParked: (parkedId, runId, now) => claimParked(sql, parkedId, runId, now),
      ...launchClaims(sql, sql, runner),
      planBrief: () => Promise.resolve(`The plan brief.`),
      claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
      readRelations: (refs) => readRelations(sql, refs),
      readThreads: () => Promise.resolve([]),
      closeDeadRuns: () => Promise.resolve(),
      signals: { pressure: () => Promise.resolve(null), ciPending: () => Promise.resolve(null) },
      openLessons: () => Promise.resolve([]),
      start: (input) => start(engine, input),
      now: () => NOW,
      home: `/home/me`,
      log: (line) => log.push(line),
    }
    const candidates = [{ issue: ISSUE, title: `Fix it`, source: `p1` }]
    await startDecided([{
      kind: DecisionKind.Plan,
      reason: `plan acme/shop: 2 candidates`,
      project: `shop`,
      issue: null,
      rank: null,
      waitsOn: [],
      plan: { repo: `acme/shop`, candidates },
    }], deps)
    expect(log).toEqual([expect.stringMatching(/^starter: plan acme\/shop started: /)])
    const runs = await sql`SELECT id, mode, cwd, issue, status FROM runs`
    expect(runs).toEqual([{
      id: expect.any(String),
      mode: RunMode.Plan,
      cwd: `/home/u/sync/code/shop`,
      issue: null,
      status: RunStatus.Running,
    }])
    expect(runner.started.length).toBe(1)
    expect(await readSignals(sql)).toMatchObject({ leads: [runs[0].id], free: false })
  })
})

const SPEND_CASES: { name: string; run: NewRun; micros: number }[] = [
  {
    name: `an ended new run with a cost counts its cost`,
    run: { status: RunStatus.Done, costMicros: 700, estimateMicros: 900 },
    micros: 700,
  },
  {
    name: `a running new run counts its estimate`,
    run: { estimateMicros: 900 },
    micros: 900,
  },
  {
    name: `an ended new run with no cost counts its estimate`,
    run: { status: RunStatus.Failed, estimateMicros: 900 },
    micros: 900,
  },
  {
    name: `a new run from yesterday is not in today's spend`,
    run: { status: RunStatus.Done, costMicros: 700, startedAt: YESTERDAY },
    micros: 0,
  },
]

for (const { name, run, micros } of SPEND_CASES) {
  Deno.test(name, async () => {
    await withSchema(async (sql) => {
      await newRun(sql, run)
      expect(await spentToday(sql, NOW)).toBe(micros)
      expect(await readTodayMicros(sql, NOW)).toBe(micros)
    })
  })
}

Deno.test(`old and new runs on one day sum up in the spend sum, on Now, on Limits and on Spend`, async () => {
  await withSchema(async (sql) => {
    await oldRun(sql, { status: `done`, costMicros: 1_000 })
    await newRun(sql, { status: RunStatus.Done, costMicros: 200, estimateMicros: 999 })
    await newRun(sql, { issue: OTHER_ISSUE, estimateMicros: 30 })
    expect(await spentToday(sql, NOW)).toBe(1_230)
    const overview = await readAdminOverview(sql, NOW)
    expect(overview.todayMicros).toBe(1_230)
    // The Limits page shows the banner's figure (`LimitsView.tsx`).
    expect(overview.banner.todayMicros).toBe(1_230)
    expect((await readEngineSpend(sql, NOW, null)).todayMicros).toBe(1_230)
  })
})

Deno.test(`the key figures add the new engine's spend, runs today and running runs`, async () => {
  await withSchema(async (sql) => {
    await oldRun(sql, { costMicros: 1_000 })
    await newRun(sql, { estimateMicros: 30 })
    await newRun(sql, { status: RunStatus.Done, issue: ISSUE, costMicros: 200 })
    await newRun(sql, { status: RunStatus.Done, issue: null, costMicros: 5, startedAt: YESTERDAY })
    expect(await readKpis(sql, NOW)).toMatchObject({
      cost7Micros: 1_235,
      cost30Micros: 1_235,
      runsToday: 3,
      runningNow: 2,
    })
    expect(await readKpis(sql, NOW, (project) => project === `shop`)).toMatchObject({
      cost7Micros: 1_230,
      cost30Micros: 1_230,
      // A run that ended done is not a merged issue until a queue holds the issue as done.
      merged7: 0,
      runsToday: 3,
      runningNow: 2,
    })
  })
})

Deno.test(`Now lists both engines' running runs newest first, a new one with its queue title`, async () => {
  await withSchema(async (sql) => {
    await queued(sql, BUSY_ISSUE)
    const older = await oldRun(sql, { startedAt: new Date(NOW.getTime() - 60_000) })
    const newer = await newRun(sql, { estimateMicros: 30 })
    await newRun(sql, { status: RunStatus.Done, issue: ISSUE })
    const running = await readRunning(sql)
    expect(running.map((run) => run.id)).toEqual([newer, older])
    expect(running[0]).toMatchObject({
      issue: BUSY_ISSUE,
      title: `Fix it`,
      status: `running`,
      project: `shop`,
      costMicros: 30,
      note: null,
    })
    expect((await readRunning(sql, `shop`)).length).toBe(2)
    expect((await readRunningByProject(sql)).get(`shop`)).toBe(2)
  })
})

Deno.test(`a new run's page shows its issue and its queue title`, async () => {
  await withSchema(async (sql) => {
    await queued(sql, BUSY_ISSUE)
    const id = await newRun(sql)
    expect(await readEngineRun(sql, id, NOW, null)).toMatchObject({
      issue: BUSY_ISSUE,
      title: `Fix it`,
      project: `shop`,
    })
  })
})

const HOUR_MS = 60 * 60 * 1000

/** `hours` before {@link NOW}. */
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS)

/** Gives shop a page, live (`shadow` false), in shadow mode, or with no `queue_projects` row. */
async function shopProject(sql: postgres.Sql, shadow: boolean | null) {
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES ('shop', 'acme/shop', ${NOW}, 0)`
  if (shadow === null) return
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', ${shadow}, ${NOW})`
}

/** A queued item of the old engine's mirrored queue. */
async function oldQueued(sql: postgres.Sql, ref: string) {
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
    VALUES (${ref}, 'Fix it', 'backlog', 1, 'queued', ${NOW}, ${NOW})`
}

const QUEUE_CASES: { name: string; shadow: boolean | null; old: boolean; shown: boolean }[] = [
  { name: `a live project's new-engine item`, shadow: false, old: false, shown: true },
  { name: `a shadow project's new-engine item`, shadow: true, old: false, shown: false },
  { name: `an unregistered project's new-engine item`, shadow: null, old: false, shown: false },
  { name: `a live project's old-engine item`, shadow: false, old: true, shown: false },
  { name: `a shadow project's old-engine item`, shadow: true, old: true, shown: true },
]

for (const { name, shadow, old, shown } of QUEUE_CASES) {
  Deno.test(`${name} ${shown ? `shows` : `is left out`} in the queue and its queued count`, async () => {
    await withSchema(async (sql) => {
      await shopProject(sql, shadow)
      await (old ? oldQueued : queued)(sql, ISSUE)
      for (const queue of [await readQueue(sql), await readQueue(sql, `shop`, null)]) {
        expect(queue.counts).toEqual(shown ? { queued: 1 } : {})
        expect(queue.open.map((item) => [item.issue, item.status])).toEqual(
          shown ? [[ISSUE, `queued`]] : [],
        )
      }
      const list = await readProjectList(sql, NOW)
      expect(list.projects.find((project) => project.name === `shop`)?.queued).toBe(shown ? 1 : 0)
    })
  })
}

Deno.test(`a live project's claimed item lists the PRs of its new-engine run`, async () => {
  await withSchema(async (sql) => {
    await shopProject(sql, false)
    const run = await newRun(sql, { issue: ISSUE })
    await sql`UPDATE runs SET result = ${sql.json({ prs: [`acme/shop#50`] })} WHERE id = ${run}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        lease_until, planned_at, updated_at)
      VALUES (${uuidV7()}, ${ISSUE}, 'shop', 'Fix it', 'p1', 1, ${QueueStatus.Claimed}, ${run},
        ${NOW}, ${NOW}, ${NOW})`
    expect((await readQueue(sql)).open.map((item) => [item.status, item.prs])).toEqual([
      [`claimed`, [`acme/shop#50`]],
    ])
  })
})

Deno.test(`the banner lists a failed new run of the last 24 hours, not an older one`, async () => {
  await withSchema(async (sql) => {
    const recent = await newRun(sql, { status: RunStatus.Failed, startedAt: hoursAgo(23) })
    await newRun(sql, { status: RunStatus.Failed, startedAt: hoursAgo(25) })
    expect((await readRecentRuns(sql, NOW)).map((run) => [run.id, run.status]))
      .toEqual([[recent, `failed`]])
  })
})

Deno.test(`the failed figure counts new runs that ended badly in the last 7 days`, async () => {
  await withSchema(async (sql) => {
    const statuses = [
      RunStatus.Failed,
      RunStatus.Timeout,
      RunStatus.Budget,
      RunStatus.Turns,
      RunStatus.Done,
      RunStatus.Parked,
    ]
    for (const status of statuses) await newRun(sql, { status, startedAt: hoursAgo(24) })
    await newRun(sql, { status: RunStatus.Failed, startedAt: hoursAgo(8 * 24) })
    await oldRun(sql, { status: `failed` })
    expect((await readKpis(sql, NOW)).failed7).toBe(5)
  })
})

Deno.test(`run outcomes merge both engines' ended runs by status, without running ones`, async () => {
  await withSchema(async (sql) => {
    await oldRun(sql, { status: `done` })
    await oldRun(sql, { status: `failed` })
    await newRun(sql, { status: RunStatus.Done })
    await newRun(sql, { status: RunStatus.Done, issue: ISSUE })
    await newRun(sql, { status: RunStatus.Parked, issue: OTHER_ISSUE })
    await newRun(sql)
    expect(await readOutcomes(sql, NOW)).toEqual([
      { status: `done`, runs: 3 },
      { status: `failed`, runs: 1 },
      { status: `parked`, runs: 1 },
    ])
  })
})

Deno.test(`Now shows a running run's newest note and time only when an earlier note exists, in both engines`, async () => {
  await withSchema(async (sql) => {
    const newTwo = await newRun(sql, { startedAt: new Date(NOW.getTime() - 60_000) })
    const newOne = await newRun(sql, {
      issue: OTHER_ISSUE,
      startedAt: new Date(NOW.getTime() - 50_000),
    })
    const newZero = await newRun(sql, {
      issue: ISSUE,
      startedAt: new Date(NOW.getTime() - 40_000),
    })
    const sameAt = new Date(NOW.getTime() - 20_000)
    const newTieA = uuidV7()
    const newTieB = uuidV7()
    const events: [string, Date, RunEventKind, string][] = [
      [uuidV7(), new Date(NOW.getTime() - 30_000), RunEventKind.Note, `first`],
      [uuidV7(), new Date(NOW.getTime() - 10_000), RunEventKind.Note, `second`],
      [uuidV7(), new Date(NOW.getTime() - 5_000), RunEventKind.Tool, `Bash: not a note`],
    ]
    for (const [id, at, kind, detail] of events) {
      await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
        VALUES (${id}, ${newTwo}, ${at}, ${kind}, ${detail})`
    }
    // Single note stays hidden.
    await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${uuidV7()}, ${newOne}, ${new Date(
      NOW.getTime() - 10_000,
    )}, ${RunEventKind.Note}, 'only')`
    // Same-timestamp tie-breaking: higher id wins.
    const newTie = await newRun(sql, {
      issue: `acme/seed#999`,
      startedAt: new Date(NOW.getTime() - 35_000),
    })
    await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${newTieA}, ${newTie}, ${sameAt}, ${RunEventKind.Note}, 'tie-first'),
             (${newTieB}, ${newTie}, ${sameAt}, ${RunEventKind.Note}, 'tie-second')`

    // Old engine: 0, 1, 2 notes (with non-note interleaved), and same-timestamp tie.
    const oldZero = uuidV7()
    const oldOne = uuidV7()
    const oldTwo = uuidV7()
    const oldTie = uuidV7()
    for (
      const [id, offset] of [[oldZero, 70], [oldOne, 80], [oldTwo, 90], [oldTie, 100]] as const
    ) {
      await sql`INSERT INTO engine_runs
        (id, name, mode, model, effort, cwd, deadline_sec, budget_micros, max_turns, allow,
         started_at, status)
        VALUES (${id}, 'lead', 3, 'opus', 'medium', '/code/seed', 600, 1000000, 50, '[]',
          ${new Date(NOW.getTime() - offset * 1000)}, 'running')`
    }
    await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail) VALUES
      (1001, ${oldOne}, ${new Date(NOW.getTime() - 25_000)}, 'note', 'old-only'),
      (1002, ${oldTwo}, ${new Date(NOW.getTime() - 30_000)}, 'note', 'old-first'),
      (1003, ${oldTwo}, ${new Date(NOW.getTime() - 15_000)}, 'note', 'old-second'),
      (1004, ${oldTwo}, ${new Date(NOW.getTime() - 5_000)}, 'tool', 'Bash: ignored'),
      (1005, ${oldTie}, ${sameAt}, 'note', 'old-tie-1'),
      (1006, ${oldTie}, ${sameAt}, 'note', 'old-tie-2')`

    const byId = new Map((await readRunning(sql)).map((run) => [run.id, run]))
    expect([byId.get(newZero)?.note, byId.get(newZero)?.noteAt]).toEqual([null, null])
    expect([byId.get(newOne)?.note, byId.get(newOne)?.noteAt]).toEqual([null, null])
    expect([byId.get(newTwo)?.note, byId.get(newTwo)?.noteAt]).toEqual([
      `second`,
      new Date(NOW.getTime() - 10_000).toISOString(),
    ])
    expect([byId.get(newTie)?.note, byId.get(newTie)?.noteAt]).toEqual([
      `tie-second`,
      sameAt.toISOString(),
    ])
    expect([byId.get(oldZero)?.note, byId.get(oldZero)?.noteAt]).toEqual([null, null])
    expect([byId.get(oldOne)?.note, byId.get(oldOne)?.noteAt]).toEqual([null, null])
    expect([byId.get(oldTwo)?.note, byId.get(oldTwo)?.noteAt]).toEqual([
      `old-second`,
      new Date(NOW.getTime() - 15_000).toISOString(),
    ])
    expect([byId.get(oldTie)?.note, byId.get(oldTie)?.noteAt]).toEqual([
      `old-tie-2`,
      sameAt.toISOString(),
    ])
  })
})

Deno.test(`a mirror with only new-engine runs and no import is not empty`, async () => {
  await withSchema(async (sql) => {
    await newRun(sql, { status: RunStatus.Done })
    expect((await readAdminOverview(sql, NOW)).empty).toBe(false)
    expect((await readEngineSpend(sql, NOW, null)).empty).toBe(false)
  })
})
