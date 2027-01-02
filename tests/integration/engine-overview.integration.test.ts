import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  failureHold,
  limitHold,
  NO_FILTERS,
  RunMode,
  RUNNING_MAX,
  RUNS_SHOWN,
  signInHold,
  weeklyPace,
} from "@domain/engine"
import { QueueStatus, sqlMarks, USAGE_MAX_AGE_MS } from "@server/engine-queue/+lib.ts"
import { GITHUB_REST_KEY } from "@server/engine-queue/github-rest.ts"
import { insertRun, RunStatus } from "@server/engine-runs/+lib.ts"
import { QuotaSource } from "@server/engine-runs/quota-history.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import {
  RUN_ID,
  type Sample,
  SAMPLE_ROWS,
  type SampleRow,
} from "@server/engine-overview/testing/sample.ts"
import { Hono, type MiddlewareHandler } from "hono"
import type { AdminOverview } from "@domain/engine"
import { UserRole } from "@domain/identity"
import {
  readAdminOverview,
  readEngineOverview,
  readEngineProject,
  viewerOverview,
} from "@server/engine-overview/read-overview.ts"
import { createOverviewCache } from "@server/engine-overview/overview-cache.ts"
import type { APIContext } from "../../apps/api/_types.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import type { AdminModuleContext } from "../../apps/api/routes/admin/module.ts"
import { engineAdminModule } from "../../apps/api/routes/admin/engine.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  inGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { readKpis } from "@server/engine-overview/kpis.ts"
import { readDaily } from "@server/engine-overview/daily.ts"
import { QUEUE_SHOWN, readQueue } from "@server/engine-overview/queue.ts"
import { readRunList, readRunning, readRunPage, readRuns } from "@server/engine-overview/runs.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { addLesson, closeKind, expireLessons } from "@server/engine-lessons/+lib.ts"
import {
  ACROSS_FIXTURE,
  ACROSS_SINCE,
  FIXTURE_NOW,
  OVERVIEW_FIXTURE,
  PROJECT_FIXTURE,
  PROJECT_ROWS,
} from "@server/engine-overview/testing/fixture.ts"
import { seedEngine } from "./engine-sample.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The dashboard's read model (docs/engine-overview.md) on a Postgres that
 * holds the old engine's rows. The pinned numbers are what the old
 * engine's `readDashboard` answered for the same fixture at the same moment, in the engine's zone
 * (the parity table in the PR that added this file). Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

/**
 * Runs `body` on a reset schema with every migration. `app` reads that schema the way the API
 * does, through a client with `postgres.camel`, which renames columns and the keys of JSON values.
 */
const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

/** Stores `samples` and copies their projects into the registry, as its migration did. */
async function seeded(
  sql: postgres.Sql,
  samples: readonly Sample[] = OVERVIEW_FIXTURE,
): Promise<void> {
  await seedEngine(sql, ...samples)
  await applyMigrations(sql, [`t_2026_12_21_152800_own_registry.sql`])
}

/** Waits until `check` holds, for at most `ms`; the notification arrives on its own connection. */
async function until(check: () => boolean, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${check}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

Deno.test(`the overview of a mirrored fixture, read through the API's camelCase client, gives the old dashboard's numbers`, async () => {
  await withSchema(async (sql, app) => {
    await seeded(sql)
    const overview = await readAdminOverview(app, new Date(FIXTURE_NOW))
    expect(await readAdminOverview(sql, new Date(FIXTURE_NOW))).toEqual(overview)
    // Now's read is the same answer without what only the admin app shows, plus the standstills.
    const { empty: _empty, todayMicros: _today, daily: _daily, acrossProjects: _across, ...both } =
      overview
    const { runs: _recent, stalls: _stalls, lastImport: _import, ...banner } = overview.banner
    expect(await readEngineOverview(app, new Date(FIXTURE_NOW)))
      .toStrictEqual({ ...both, banner, standstills: [], runs: null, queue: null })

    expect(overview.now).toBe(FIXTURE_NOW)
    expect(overview.project).toBeNull()
    expect(overview.projects).toEqual([`ringmaster`, `seed`])
    expect(overview.empty).toBe(false)
    expect(overview.todayMicros).toBe(121_250_000)
    expect(Number.isSafeInteger(overview.todayMicros)).toBe(true)
    expect(overview.banner).toEqual({
      now: FIXTURE_NOW,
      paused: `moving to a new server`,
      pausedUntil: null,
      githubUntil: null,
      todayMicros: 121_250_000,
      limitsUsd: 0,
      held: [],
      runningCount: 1,
      runs: [
        {
          id: RUN_ID,
          issue: `acme/ringmaster#49`,
          project: `ringmaster`,
          status: `running`,
          startedAt: `2026-11-11T20:52:52.552Z`,
          costMicros: 1_250_000,
        },
        {
          id: `01a1cc62-7632-750d-be7e-f3d10bd7a56e`,
          issue: `acme/seed#5`,
          project: `seed`,
          status: `failed`,
          startedAt: `2026-11-11T18:00:00.000Z`,
          costMicros: 120_000_000,
        },
      ],
      stalls: [`2026-11-11T20:15:02.250Z`],
      lastImport: `2026-11-11T21:10:00.500Z`,
    })
    expect(overview.kpis).toEqual({
      merged7: 2,
      cost7Micros: 125_450_000,
      merged30: 2,
      cost30Micros: 125_450_000,
      runsToday: 2,
      runningNow: 1,
      failed7: 1,
    })

    const { days, kinds } = overview.daily
    expect([days.length, days[0], days[29]]).toEqual([30, `2026-10-14`, `2026-11-12`])
    expect(Object.keys(kinds).sort()).toEqual([`headless`, `interactive`, `subagent`])
    expect([kinds.headless[29], kinds.subagent[29], kinds.interactive[28]]).toEqual([
      153_333,
      50_001,
      7,
    ])
    expect(Object.values(kinds).flat().reduce((sum, micros) => sum + micros, 0)).toBe(203_341)

    expect(overview.runs.map((run) => [run.id, run.title, run.costMicros, run.status])).toEqual([
      [RUN_ID, `Rebuild 15`, 1_250_000, `running`],
      [`01a1cc62-7632-750d-be7e-f3d10bd7a56e`, null, 120_000_000, `failed`],
      [`01a1b000-0000-7000-8000-000000000003`, null, 4_200_000, `done`],
    ])
    expect([overview.runs[0].reviewRounds, overview.runs[0].ciWaitSec]).toEqual([2, 61.6])
    expect(overview.runs[2].project).toBe(`other`)

    // The old engine is switched off, so its GitHub checks are frozen and Now leaves them out: the
    // fixture has none of the new engine's own.
    expect(overview.waiting).toEqual({
      rows: [{
        project: `seed`,
        kind: `blocked`,
        title: `Parked item`,
        url: null,
        issue: `acme/seed#7`,
        runId: `01a1cc62-7632-750d-be7e-f3d10bd7a56e`,
        reason: `needs the owner`,
        options: [],
        context: ``,
        since: `2026-11-11T19:00:00.000Z`,
        ask: false,
        pushedAt: null,
        askId: null,
        answer: null,
      }],
      checkedAt: null,
      failures: [],
    })

    expect(overview.queue).toEqual({
      counts: { waiting: 1, done: 2, blocked: 1 },
      open: [
        {
          issue: `acme/seed#7`,
          title: `Parked item`,
          status: `blocked`,
          source: `milestone:Issuemill on Seed`,
          reason: `needs the owner`,
          skipped: null,
          attempts: 2,
          prs: [`https://github.com/acme/seed/pull/9`],
          waitsOn: [],
          blockers: [],
        },
        {
          issue: `acme/ringmaster#62`,
          title: `Rebuild 15`,
          status: `waiting`,
          source: `milestone:Issuemill on Seed`,
          reason: `blocked by acme/ringmaster#61`,
          skipped: null,
          attempts: 0,
          prs: [],
          waitsOn: [`acme/ringmaster#61`],
          blockers: [],
        },
      ],
    })

    // The old dashboard's answer for this fixture, but for one change: a step's project is its
    // short name, not its folder slug, and the fixture's slug `ringmaster` names no folder.
    const step = (sec: number, run: string, failed = false) => ({
      tool: `Bash`,
      project: `other`,
      run,
      sec,
      failed,
    })
    expect(overview.acrossProjects).toEqual({
      spend: [{ project: `other`, micros: 203_341, sessions: 4 }],
      timeLost: [{
        label: `CI wait`,
        note: `Waited on CI.`,
        minutes: 62.5 / 60,
        tokens: 4200,
        micros: 33_333,
      }],
      slowSteps: [
        step(61.6, `run #49`),
        step(2, `run #49`, true),
        step(1.3, `own session`),
        { ...step(1, `run #49`), tool: `Agent` },
        { ...step(0.5, `run #49`), tool: `SendMessage` },
      ],
      outcomes: [{ status: `done`, runs: 1 }, { status: `failed`, runs: 1 }],
    })
  })
})

Deno.test(`a project's page of a mirrored fixture gives the old dashboard's numbers for that project only`, async () => {
  await withSchema(async (sql, app) => {
    await seeded(sql, PROJECT_FIXTURE)
    const now = new Date(FIXTURE_NOW)
    const seed = await readEngineProject(app, now, `seed`)
    if (!seed) throw new Error(`seed has no page`)
    expect(await readEngineProject(sql, now, `seed`)).toEqual(seed)

    // A page holds no list of projects and no engine facts.
    expect([seed.project, seed.projects, seed.banner, seed.kpis]).toEqual([
      `seed`,
      null,
      null,
      null,
    ])
    const all = await readAdminOverview(app, now)
    expect(all.empty).toBe(false)
    expect(all.projects).toEqual([`seed`, `ringmaster`, `caldav-mcp`, `zond`])
    expect(all.banner).toMatchObject({
      paused: `moving to a new server`,
      todayMicros: 121_250_000,
      limitsUsd: 0,
      held: [],
      stalls: [`2026-11-11T20:15:02.250Z`],
      lastImport: `2026-11-11T21:10:00.500Z`,
    })
    expect(
      all.banner.runs.filter((run) => run.project === `seed`)
        .map((run) => [run.id, run.costMicros]),
    ).toEqual([[`01a1cc62-7632-750d-be7e-f3d10bd7a56e`, 120_000_000]])
    const only = (project: string) => (name: string) => name === project
    expect(await readKpis(app, now, only(`seed`))).toEqual({
      // Its run ended done, but no queue holds its issue as done, so it is not merged, as overall.
      merged7: 0,
      cost7Micros: 123_000_000,
      merged30: 0,
      cost30Micros: 123_000_000,
      runsToday: 1,
      runningNow: 0,
      failed7: 1,
    })
    // shop's $9 session of the same day is left out.
    const { days, kinds } = await readDaily(app, now, only(`seed`), all.projects)
    expect([days[0], days[29]]).toEqual([`2026-10-14`, `2026-11-12`])
    const nonZero = (series: number[]) =>
      series.flatMap((micros, i) => micros === 0 ? [] : [[i, micros] as const])
    expect(Object.fromEntries(Object.entries(kinds).map(([kind, v]) => [kind, nonZero(v)])))
      .toEqual({ interactive: [[27, 1_000_000], [29, 2_500_000]], subagent: [[29, 400_000]] })
    expect(seed.runs!.map((run) => [run.id, run.status, run.costMicros])).toEqual([
      [`01a1cc62-7632-750d-be7e-f3d10bd7a56e`, `failed`, 120_000_000],
      [`01a1b000-0000-7000-8000-000000000004`, `done`, 3_000_000],
    ])
    expect(seed.waiting.rows.map((row) => [row.kind, row.issue])).toEqual([
      [`blocked`, `acme/seed#7`],
    ])
    expect([seed.waiting.checkedAt, seed.waiting.failures]).toEqual([null, []])
    expect(seed.queue!.counts).toEqual({ blocked: 1 })
    expect(seed.queue!.open.map((item) => item.issue)).toEqual([`acme/seed#7`])

    const ringmaster = await readEngineProject(app, now, `ringmaster`)
    expect(await readKpis(app, now, only(`ringmaster`))).toEqual({
      // The mirrored queue holds #49 and #50 as done, so they are merged, run or no run.
      merged7: 2,
      cost7Micros: 1_250_000,
      merged30: 2,
      cost30Micros: 1_250_000,
      runsToday: 1,
      runningNow: 1,
      failed7: 0,
    })
    expect((await readDaily(app, now, only(`ringmaster`), all.projects)).kinds).toEqual({})
    expect(ringmaster!.runs!.map((run) => [run.title, run.reviewRounds, run.ciWaitSec])).toEqual([
      [`Rebuild 15`, 2, 61.6],
    ])
    expect(ringmaster?.waiting.rows.map((row) => [row.kind, row.title, row.reason])).toEqual([
      [`action`, `Merge the PR`, `Needs your merge.`],
    ])
    // The old engine's failed check is frozen, so Now leaves it out.
    expect(ringmaster?.waiting.failures).toEqual([])
    expect(ringmaster?.queue).toMatchObject({ counts: { waiting: 1, done: 2 } })
    expect(ringmaster!.queue!.open.map((item) => item.issue)).toEqual([`acme/ringmaster#62`])

    // A registered project with nothing else has an empty page; a name without a page has none.
    const zond = await readEngineProject(app, now, `zond`)
    expect([zond?.runs, zond?.queue, zond?.waiting.rows, zond?.waiting.checkedAt]).toEqual([
      [],
      { counts: {}, open: [] },
      [],
      null,
    ])
    // A dash in a name: the page names read the session's folder slug as caldav-mcp, not caldav.
    const caldav = await readEngineProject(app, now, `caldav-mcp`)
    const caldavDaily = await readDaily(app, now, only(`caldav-mcp`), all.projects)
    expect(
      Object.entries(caldavDaily.kinds).map(([kind, v]) => [kind, nonZero(v)]),
    ).toEqual([[`interactive`, [[29, 700_000]]]])
    for (const name of [`shop`, `workspace`, `other`]) {
      expect(await readEngineProject(app, now, name), name).toBeNull()
    }
    for (const page of [seed, caldav]) {
      for (const key of [`empty`, `todayMicros`, `daily`, `acrossProjects`]) {
        expect(page, key).not.toHaveProperty(key)
      }
    }
  })
})

/** Each row of the pause table: a project live or not, the own pause, the mirrored one, the banner. */
const PAUSE_ROWS: [boolean, string | null, string | null, string | null][] = [
  [true, `own`, `mirror`, `own`],
  [true, `own`, null, `own`],
  [true, null, `mirror`, null],
  [false, `own`, null, null],
  [false, null, `mirror`, `mirror`],
  [false, null, ``, null],
]

for (const [live, own, mirror, shown] of PAUSE_ROWS) {
  Deno.test(`with ${live ? `a live project` : `no live project`}, own pause ${own} and mirrored pause ${JSON.stringify(mirror)}, the banner shows ${shown}`, async () => {
    await withSchema(async (sql, app) => {
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES ('seed', ${!live}, ${new Date(FIXTURE_NOW)})`
      if (own !== null) await sql`INSERT INTO engine_pause (reason) VALUES (${own})`
      if (mirror !== null) {
        await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', ${mirror})`
      }
      const { banner } = await readEngineOverview(app, new Date(FIXTURE_NOW))
      expect({ paused: banner?.paused, pausedUntil: banner?.pausedUntil }).toEqual({
        paused: shown,
        pausedUntil: null,
      })
    })
  })
}

Deno.test(`#3528 the banner shows GitHub's reset while its requests are used up, not while they are low`, async () => {
  await withSchema(async (sql, app) => {
    const now = new Date(FIXTURE_NOW)
    const shown = async (usedUp: boolean, minutes: number, guessed?: boolean) => {
      const reset = now.getTime() + minutes * 60_000
      await sqlMarks(sql).set(
        GITHUB_REST_KEY,
        JSON.stringify({ reset, usedUp, guessed, pushed: false }),
      )
      return (await readEngineOverview(app, now)).banner?.githubUntil
    }
    expect(await shown(true, 30)).toBe(new Date(now.getTime() + 30 * 60_000).toISOString())
    expect(await shown(false, 30)).toBeNull()
    // No headers gave this reset, so there is no time to name.
    expect(await shown(true, 30, true)).toBeNull()
    expect(await shown(true, 0)).toBeNull()
  })
})

/** Each row: a project live or not, the own pause's end from now in minutes, what both reads show. */
const PAUSE_END_ROWS: [boolean, number, string | null, boolean][] = [
  [true, 60, `own`, true],
  [true, -1, null, false],
  [false, 60, `mirror`, false],
]

for (const [live, minutes, shown, ended] of PAUSE_END_ROWS) {
  Deno.test(`with ${live ? `a live project` : `no live project`} and an own pause ending ${minutes} minutes from now, the banner shows ${shown} ${ended ? `with` : `without`} its end`, async () => {
    await withSchema(async (sql, app) => {
      const now = new Date(FIXTURE_NOW)
      const until = new Date(now.getTime() + minutes * 60_000)
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES ('seed', ${!live}, ${now})`
      await sql`INSERT INTO engine_pause (reason, until) VALUES ('own', ${until})`
      await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'mirror')`
      const { banner } = await readEngineOverview(app, now)
      expect({ paused: banner?.paused, pausedUntil: banner?.pausedUntil }).toEqual({
        paused: shown,
        pausedUntil: ended ? until.toISOString() : null,
      })
      // The projects read carries the own pause whatever is live, so only a passed end hides it.
      const list = await readProjectList(app, now)
      expect({ pause: list.pause, pauseUntil: list.pauseUntil }).toEqual(
        minutes > 0
          ? { pause: `own`, pauseUntil: until.toISOString() }
          : { pause: null, pauseUntil: null },
      )
    })
  })
}

Deno.test(`an administrator who is no member of a group sees none of its projects on the overview, one who is sees them`, async () => {
  await withSchema(async (sql) => {
    await seeded(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client')`
    await onAccount(sql, `ringmaster`, `neatsoft`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `seed`, `client`)
    const admin = async (member: boolean) => {
      const [{ id }] = await sql<{ id: number }[]>`
        WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
        INSERT INTO users (id, role) SELECT id, ${UserRole.ADMIN} FROM auth_user RETURNING id`
      if (member) await joinEngineGroup(sql, id)
      return id
    }
    // The admin app's route, as `GET /api/admin/engine/overview` runs it, signed in as `id`.
    const seen = async (id: number): Promise<AdminOverview> => {
      const routes = engineAdminModule.routes({
        sql,
        limit: (async (_c, next) => await next()) satisfies MiddlewareHandler<APIContext>,
        now: () => new Date(FIXTURE_NOW),
      } as Partial<AdminModuleContext> as AdminModuleContext)
      const app = new Hono<APIContext>()
        .use(async (c, next) => {
          c.set(`auth`, buildAuthData({ user: { id, role: UserRole.ADMIN } }))
          await next()
        })
        .route(`/`, routes)
      return await (await app.request(`/engine/overview`)).json()
    }
    const member = await seen(await admin(true))
    expect(member.projects).toEqual([`ringmaster`])
    expect(member.runs.map((run) => run.project)).not.toContain(`seed`)
    const outsider = await seen(await admin(false))
    expect(outsider.projects).toEqual([])
    // An administrator sees the projects of no group: the fixture's run of `other`.
    expect(outsider.runs.map((run) => run.project)).toEqual([`other`])
    expect(outsider.running).toEqual([])
  })
})

Deno.test(`the panel shares one overview read in flight and keeps one per scope, while the admin app reads its own, cut to the same viewer`, async () => {
  await withSchema(async (sql) => {
    await seeded(sql)
    await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client')`
    await onAccount(sql, `ringmaster`, `neatsoft`)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `client`, client)
    await onAccount(sql, `seed`, `client`)
    // An admin of both groups, one of the engine's group only, and one of no group.
    const [allId, memberId, outsiderId] = await Promise.all(
      [[undefined, client], [undefined], []].map(async (joins) => {
        const [{ id }] = await sql<{ id: number }[]>`
        WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
        INSERT INTO users (id, role) SELECT id, ${UserRole.ADMIN} FROM auth_user RETURNING id`
        for (const group of joins) await joinEngineGroup(sql, id, group)
        return id
      }),
    )
    // The cache as `apps/api/index.ts` builds it: one read, held until both requests wait on it.
    let reads = 0
    let gets = 0
    const release = Promise.withResolvers<void>()
    const cache = createOverviewCache(async (scope, groups) => {
      reads++
      await release.promise
      return await readEngineOverview(sql, new Date(FIXTURE_NOW), scope, groups)
    }, { maxAgeMs: 15_000, maxServedAgeMs: 60_000, maxEntries: 3, onError: () => {} })
    const shared: typeof cache.get = (scope, groups) => {
      gets++
      return cache.get(scope, groups)
    }
    // The panel's overview dependency, wired as `index.ts` wires it.
    const panel = async (id: number) =>
      (await viewerOverview(sql, shared, { id, role: UserRole.ADMIN }, new Date(FIXTURE_NOW)))!
    const admin = async (id: number): Promise<AdminOverview> => {
      const routes = engineAdminModule.routes({
        sql,
        limit: (async (_c, next) => await next()) satisfies MiddlewareHandler<APIContext>,
        now: () => new Date(FIXTURE_NOW),
      } as unknown as AdminModuleContext)
      const app = new Hono<APIContext>()
        .use(async (c, next) => {
          c.set(`auth`, buildAuthData({ user: { id, role: UserRole.ADMIN } }))
          await next()
        })
        .route(`/`, routes)
      return await (await app.request(`/engine/overview`)).json()
    }
    const both = Promise.all([panel(allId), panel(allId), admin(allId)])
    await until(() => gets >= 2)
    release.resolve()
    const [panelAll, panelAgain, adminAll] = await both
    expect(gets).toBe(2)
    expect(reads).toBe(1)
    expect(panelAgain).toEqual(panelAll)
    expect(panelAll.projects).toEqual(adminAll.projects)
    expect(adminAll.projects).toContain(`seed`)
    // A viewer who does not see every group gets the read of its own scope, kept for the next.
    const [member, outsider] = await Promise.all([panel(memberId), panel(outsiderId)])
    expect([gets, reads]).toEqual([4, 3])
    expect((await panel(memberId)).projects).toEqual(member.projects)
    expect([gets, reads]).toEqual([5, 3])
    const adminMember = await admin(memberId)
    const adminOutsider = await admin(outsiderId)
    expect([gets, reads]).toEqual([5, 3])
    expect([member.projects, adminMember.projects]).toEqual([[`ringmaster`], [`ringmaster`]])
    expect(adminMember.runs.map((run) => run.project)).not.toContain(`seed`)
    expect([outsider.projects, adminOutsider.projects]).toEqual([[], []])
    expect(adminOutsider.runs.map((run) => run.project)).toEqual([`other`])
  })
})

Deno.test(`an empty mirror reads as the first run, with nothing in any card`, async () => {
  await withSchema(async (sql) => {
    const overview = await readAdminOverview(sql, new Date(FIXTURE_NOW))
    const now = await readEngineOverview(sql, new Date(FIXTURE_NOW))
    expect([now.runs, now.queue, now.kpis?.runsToday]).toEqual([null, null, 0])
    expect(overview.empty).toBe(true)
    expect(overview.runs).toEqual([])
    expect(overview.queue).toEqual({ counts: {}, open: [] })
    expect(overview.waiting).toEqual({ rows: [], checkedAt: null, failures: [] })
    expect(overview.kpis.runsToday).toBe(0)
    expect(overview.acrossProjects).toEqual({
      spend: [],
      timeLost: [],
      slowSteps: [],
      outcomes: [],
    })
  })
})

Deno.test(`the cards across projects count from exactly 7 × 24 hours back, as the old dashboard did`, async () => {
  await withSchema(async (sql, app) => {
    await seeded(sql, ACROSS_FIXTURE)
    const overview = await readAdminOverview(app, new Date(FIXTURE_NOW))
    const across = overview.acrossProjects
    if (!across) throw new Error(`the overview has no cards across projects`)
    // The old dashboard's rows for this fixture; zond's $99 session a millisecond too old is out.
    expect(across.spend).toEqual([
      { project: `shop`, micros: 9_000_000, sessions: 1 },
      { project: `seed`, micros: 3_900_000, sessions: 3 },
      { project: `caldav-mcp`, micros: 700_000, sessions: 1 },
      { project: `zond`, micros: 300_000, sessions: 1 },
      { project: `other`, micros: 203_341, sessions: 4 },
    ])
    // The closed lesson and the one at the cutoff count, the older and timeless ones do not; the CI
    // wait is the measured 162.5 seconds, the step at the cutoff included, with the lessons' tokens.
    expect(across.timeLost).toEqual([
      { label: `Closed`, note: `closed detail`, minutes: 50, tokens: null, micros: null },
      { label: `At cutoff`, note: `at cutoff detail`, minutes: 6, tokens: null, micros: null },
      {
        label: `Review round`,
        note: `Missed a test (and 1 more)`,
        minutes: 5,
        tokens: 100,
        micros: null,
      },
      { label: `Flaky test`, note: `flaky test detail`, minutes: 4, tokens: null, micros: null },
      {
        label: `CI wait`,
        note: `Waited on CI. (and 1 more)`,
        minutes: 162.5 / 60,
        tokens: 5100,
        micros: 333_333,
      },
    ])
    // The 9,000-second step a millisecond too old is out; the one at the cutoff leads.
    expect(across.slowSteps.map((step) => [step.sec, step.project, step.run])).toEqual([
      [100, `zond`, `own session`],
      [61.6, `other`, `run #49`],
      [2, `other`, `run #49`],
      [1.3, `other`, `own session`],
      [1, `other`, `run #49`],
    ])
    expect(across.outcomes).toEqual([
      { status: `done`, runs: 2 },
      { status: `failed`, runs: 1 },
      { status: `timeout`, runs: 1 },
    ])
  })
})

Deno.test(`the 7-day card counts recorded lessons of both tables, open, closed or expired`, async () => {
  await withSchema(async (sql, app) => {
    const now = new Date(FIXTURE_NOW)
    const since = new Date(ACROSS_SINCE)
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
    await seeded(sql, [{
      lessons: [{
        ...SAMPLE_ROWS.lessons[0],
        run_id: null,
        at: yesterday.toISOString(),
        kind: `flaky-test`,
        minutes: 5,
        tokens: 100,
        detail: `old engine`,
        status: `closed`,
        closed_reason: `fixed`,
      }],
    }])
    const record = (kind: string, minutes: number | null, detail: string, at = yesterday) =>
      addLesson(sql, at, { kind, minutes, tokens: null, detail, runId: null })
    await record(`flaky-test`, 8, `new engine`)
    await record(`rework`, 6, `at the start`, since)
    await record(`rework`, null, `no minutes`)
    await record(`rework`, 0, `zero minutes`)
    await record(`stall`, 99, `before the start`, new Date(since.getTime() - 1))
    await record(`tooling-bug`, 4, `left to expire`)
    const card = async () => (await readAdminOverview(app, now)).acrossProjects?.timeLost
    const rows = [
      {
        label: `Flaky test`,
        note: `new engine (and 1 more)`,
        minutes: 13,
        tokens: 100,
        micros: null,
      },
      { label: `Rework`, note: `at the start`, minutes: 6, tokens: null, micros: null },
      { label: `Tooling bug`, note: `left to expire`, minutes: 4, tokens: null, micros: null },
    ]
    expect(await card()).toEqual(rows)

    expect(await closeKind(sql, `flaky-test`, `Filed #1`)).toBe(1)
    // A month on, every lesson still open has had no newer one of its kind for 7 days.
    const later = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
    expect(await expireLessons(sql, later, null)).toBe(5)
    expect(await card()).toEqual(rows)
  })
})

Deno.test(`Now gets each running run's newest progress note, a row's first ask push and whether a project is live`, async () => {
  await withSchema(async (sql, app) => {
    const blockedRun = `01a1cc62-7632-750d-be7e-f3d10bd7a56e`
    const push = (at: string, kind: string, runId: string | null) => ({
      id: uuidV7(),
      at,
      kind,
      title: `seed: decision needed`,
      run_id: runId,
    })
    const note = (at: string, kind: string, detail: string) => ({
      run_id: RUN_ID,
      at,
      kind,
      detail,
    })
    await seeded(sql, [...OVERVIEW_FIXTURE, {
      events: [
        note(`2026-11-11T20:58:00.000Z`, `note`, `an older note`),
        note(`2026-11-11T21:00:00.000Z`, `note`, `running\n tests ${`x`.repeat(300)}`),
        note(`2026-11-11T21:01:00.000Z`, `tool`, `Bash: a later tool call`),
      ],
      // The blocked row appeared at 19:00: a push before it, an urgent one and another run's miss.
      pushes: [
        push(`2026-11-11T18:00:00.000Z`, `ask`, blockedRun),
        push(`2026-11-11T19:05:00.000Z`, `urgent`, blockedRun),
        push(`2026-11-11T19:10:00.000Z`, `ask`, RUN_ID),
        push(`2026-11-11T19:30:00.000Z`, `ask`, blockedRun),
        push(`2026-11-11T19:20:00.000Z`, `ask`, blockedRun),
      ],
    }])
    // A limit of 0 is no limit above 0.
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES ('ringmaster', 0, ${FIXTURE_NOW})`
    const now = new Date(FIXTURE_NOW)
    const overview = await readEngineOverview(app, now)
    expect(overview.running.map((run) => [run.id, run.title, run.project, run.note])).toEqual([
      [RUN_ID, `Rebuild 15`, `ringmaster`, `running tests ${`x`.repeat(185)}…`],
    ])
    expect(overview.running[0].note?.length).toBe(200)
    expect(overview.waiting.rows.map((row) => [row.kind, row.pushedAt])).toEqual([
      [`blocked`, `2026-11-11T19:20:00.000Z`],
    ])
    expect(overview.anyLeadLimit).toBe(false)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, now())`
    expect((await readEngineProject(sql, now, `seed`))?.anyLeadLimit).toBe(true)
    const ringmaster = await readEngineProject(sql, now, `ringmaster`)
    expect([ringmaster?.anyLeadLimit, ringmaster?.running.length]).toEqual([false, 1])
    expect((await readEngineProject(sql, now, `seed`))?.running).toEqual([])
  })
})

Deno.test(`a mirror with runs but no imported session is not the first run`, async () => {
  await withSchema(async (sql) => {
    await seeded(sql, [{ runs: [PROJECT_ROWS.runs[0]] }])
    const now = new Date(FIXTURE_NOW)
    const overview = await readAdminOverview(sql, now)
    expect([overview.empty, overview.banner.lastImport]).toEqual([false, null])
  })
})

Deno.test(`the Runs page's list holds every run, newest first, with its queue title and project`, async () => {
  await withSchema(async (sql, app) => {
    const queued = `01a1b000-0000-7000-8000-0000000000f1`
    const folder = `01a1b000-0000-7000-8000-0000000000f2`
    const job = `01a1b000-0000-7000-8000-0000000000f3`
    // A queued run, a plain run in a shop worktree and a named job.
    const added: SampleRow[] = [
      { id: queued, issue: `acme/seed#7`, started_at: `2026-11-11T21:00:00.000Z` },
      {
        id: folder,
        name: `lead`,
        issue: null,
        cwd: `/home/u/sync/code/worktrees/shop/feat/x`,
        started_at: `2026-11-11T21:00:00.000Z`,
        mode: 1,
        ended_at: `2026-11-11T21:10:00.000Z`,
        status: `timeout`,
        cost_micros: null,
      },
      {
        id: job,
        name: `Weekly kit`,
        issue: null,
        started_at: `2026-11-11T20:00:00.000Z`,
        ended_at: `2026-11-11T20:10:00.000Z`,
        status: `timeout`,
      },
    ]
    await seeded(sql, [...OVERVIEW_FIXTURE, {
      runs: added.map((row) => ({ ...SAMPLE_ROWS.runs[0], ...row })),
    }])
    const runs = await readRunList(app, null)
    const total = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM engine_runs`

    expect(runs).toHaveLength(total[0].count)
    const starts = runs.map((run) => Date.parse(run.startedAt))
    expect(starts).toEqual([...starts].sort((a, b) => b - a))
    // Two runs that started together come by id, the larger first.
    expect(runs.slice(0, 2).map((run) => run.id)).toEqual([folder, queued])
    expect(runs[1]).toMatchObject({ issue: `acme/seed#7`, title: `Parked item`, project: `seed` })
    expect(runs[0]).toEqual({
      id: folder,
      name: `lead`,
      mode: 1,
      issue: null,
      title: null,
      project: `shop`,
      status: `timeout`,
      startedAt: `2026-11-11T21:00:00.000Z`,
      endedAt: `2026-11-11T21:10:00.000Z`,
      costMicros: 0,
    })
    expect(runs.find((run) => run.id === RUN_ID)).toMatchObject({
      issue: `acme/ringmaster#49`,
      project: `ringmaster`,
      status: `running`,
      endedAt: null,
      costMicros: 1_250_000,
    })

    // One page of them, and a run with no issue found by its title line in the reader's zone.
    const request = { filters: NO_FILTERS, since: null, limit: 1, after: null }
    const first = await readRunPage(app, null, request, {})
    expect(first.runs).toHaveLength(1)
    expect(first.total).toBe(total[0].count)
    expect(first.nextKey).toEqual({
      running: first.runs[0].status === `running`,
      startedAt: first.runs[0].startedAt,
      id: first.runs[0].id,
    })
    const search = (q: string, timeZone: string, language: `en` | `ar` = `en`) =>
      readRunPage(app, null, { ...request, limit: 50, filters: { ...NO_FILTERS, q } }, {
        locale: `en-GB`,
        timeZone,
        hourCycle: `h23`,
      }, language)
    expect((await search(`Weekly kit`, `UTC`)).runs[0]?.id).toBe(job)
    expect((await search(`Weekly kit`, `UTC`, `ar`)).runs[0]?.id).toBe(job)
    expect((await search(`Read run, 12 Nov 04:00`, `Asia/Ho_Chi_Minh`)).runs[0]?.id).toBe(folder)
    expect((await search(`Read run, 11 Nov 21:00`, `UTC`)).runs[0]?.id).toBe(folder)
    // In Arabic, by the Arabic title line the page shows.
    const arabic = await search(`تشغيل قراءة، 12 Nov 04:00`, `Asia/Ho_Chi_Minh`, `ar`)
    expect(arabic.runs[0]?.id).toBe(folder)
  })
})

Deno.test(`the Runs page and a project's runs card list the new engine's runs beside the old one's, at their cost or estimate`, async () => {
  await withSchema(async (sql, app) => {
    await seeded(sql)
    // Both after every mirrored run: one done with no cost yet, one running at a cost.
    const estimated = `01a1b000-0000-7000-8000-0000000000e1`
    const costed = `01a1b000-0000-7000-8000-0000000000e2`
    await insertRun(sql, {
      ...RUN,
      id: estimated,
      mode: RunMode.Lead,
      issue: `acme/mig#3`,
      startedAt: new Date(`2026-11-20T10:00:00.000Z`),
    })
    await insertRun(sql, {
      ...RUN,
      id: costed,
      cwd: `/home/u/sync/code/worktrees/shop/feat/y`,
      startedAt: new Date(`2026-11-20T11:00:00.000Z`),
    })
    await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = '2026-11-20T10:30:00Z',
        estimate_micros = 500
      WHERE id = ${estimated}`
    await sql`UPDATE runs SET cost_micros = 700, estimate_micros = 650 WHERE id = ${costed}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
        planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/mig#3', 'mig', 'Add export', 'plan', 1, ${QueueStatus.Done},
        '2026-11-01T00:00:00Z', '2026-11-20T10:30:00Z')`
    const [{ count: old }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM engine_runs`

    const runs = await readRunList(app, null)
    expect(runs).toHaveLength(old + 2)
    expect(runs.slice(0, 2)).toEqual([{
      id: costed,
      name: RUN.name,
      mode: RUN.mode,
      issue: null,
      title: null,
      project: `shop`,
      status: `running`,
      startedAt: `2026-11-20T11:00:00.000Z`,
      endedAt: null,
      costMicros: 700,
    }, {
      id: estimated,
      name: RUN.name,
      mode: RunMode.Lead,
      issue: `acme/mig#3`,
      title: `Add export`,
      project: `mig`,
      status: `done`,
      startedAt: `2026-11-20T10:00:00.000Z`,
      endedAt: `2026-11-20T10:30:00.000Z`,
      costMicros: 500,
    }])
    const request = { filters: NO_FILTERS, since: null, limit: 50, after: null }
    const page = await readRunPage(app, null, request, {})
    expect(page.total).toBe(old + 2)
    expect(page.runs.map((run) => run.id)).toContain(estimated)

    expect((await readRuns(app))[0]).toMatchObject({ id: costed, parent: null, costMicros: 700 })
    expect((await readRuns(app, `mig`)).map((run) => run.id)).toEqual([estimated])
    expect((await readRuns(app, `shop`))[0]).toMatchObject({ id: costed, project: `shop` })
  })
})

Deno.test(`the Projects page lists every project with its running, lead limit, queued, needs-you, 7-day spend and live switch, and the own pause, the ceiling and the CPU limit`, async () => {
  await withSchema(async (sql, app) => {
    const zondAsk = `0190f5c2-0000-7000-8000-0000000000e1`
    const zondAnswered = `0190f5c2-0000-7000-8000-0000000000e2`
    // zond: one run going now, and one that ended; queue items of every open status.
    const statuses: [number, string][] = [
      [3, `queued`],
      [4, `queued`],
      [5, `claimed`],
      [6, `waiting`],
      [7, `parked`],
    ]
    await seeded(sql, [...ACROSS_FIXTURE, {
      runs: [{
        ...SAMPLE_ROWS.runs[0],
        id: `01a1b000-0000-7000-8000-0000000000e1`,
        issue: `acme/zond#1`,
        started_at: `2026-11-11T21:30:00.000Z`,
      }, {
        ...SAMPLE_ROWS.runs[0],
        id: `01a1b000-0000-7000-8000-0000000000e2`,
        issue: `acme/zond#2`,
        ended_at: `2026-11-11T21:40:00.000Z`,
        status: `done`,
      }],
      queue: statuses.map(([n, status]) => ({
        ...SAMPLE_ROWS.queue[0],
        issue: `acme/zond#${n}`,
        status,
        run_id: null,
        waits_on: null,
      })),
      // Two open asks of zond: one answered here, which no longer needs the owner.
      asks: [zondAsk, zondAnswered].map((id) => ({
        ...SAMPLE_ROWS.asks[0],
        id,
        project: `zond`,
        run_id: null,
        source: `github`,
        kind: `action`,
        question: `Merge the PR ${id.slice(-2)}`,
        options: `[]`,
      })),
    }])
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES ('zond', 2, ${FIXTURE_NOW})`
    await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by)
      VALUES (${uuidV7()}, ${zondAnswered}, 'done', 1)`
    // Added here, with nothing else yet.
    await sql`INSERT INTO projects_added (name, repo) VALUES ('fresh', 'acme/fresh')`
    // The old engine's pause and ceiling, mirrored, and the new engine's own pause.
    await sql`INSERT INTO engine_meta (key, value)
      VALUES ('paused', 'old engine pause'), ('max_leads', '3'), ('cpu_pressure_percent', '30')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    await sql`INSERT INTO engine_pause (reason) VALUES ('own pause')`
    // seed has a row but stays in shadow mode.
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', true, ${FIXTURE_NOW})`

    // With no live project a pass obeys the mirrored pause, but the page reads the own one, which
    // `engine.pause.set` compares with; the mirrored ceiling is ignored.
    const shadow = await readProjectList(app, new Date(FIXTURE_NOW))
    expect({ pause: shadow.pause, ceiling: shadow.ceiling }).toEqual({
      pause: `own pause`,
      ceiling: 0,
    })
    // Without an own row, the CPU limit is the default.
    expect(shadow.loadLimits).toEqual({ pressure: 40 })
    expect(shadow.projects.some((row) => row.live)).toBe(false)
    // Only `queued` counts as queued, from the old engine's queue while zond is not live.
    expect(shadow.projects.find((row) => row.name === `zond`)?.queued).toBe(2)

    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('zond', false, ${FIXTURE_NOW})`
    await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (7, 1)`
    await sql`INSERT INTO engine_load_limits (pressure, updated_by) VALUES (55, 1)`
    const list = await readProjectList(app, new Date(FIXTURE_NOW))
    expect(await readProjectList(sql, new Date(FIXTURE_NOW))).toEqual(list)
    // The own ceiling wins over the mirrored one.
    expect({ pause: list.pause, ceiling: list.ceiling }).toEqual({ pause: `own pause`, ceiling: 7 })
    // The own CPU limit wins over the mirrored one.
    expect(list.loadLimits).toEqual({ pressure: 55 })
    const rows = list.projects

    // Exactly the projects with a page, in their order.
    expect(rows.map((row) => row.name)).toEqual(await readProjectNames(sql))
    const byName = new Map(rows.map((row) => [row.name, row]))
    expect(byName.get(`fresh`)).toEqual({
      name: `fresh`,
      running: 0,
      leadLimit: 0,
      queued: 0,
      needsYou: 0,
      spend7Micros: 0,
      live: false,
      group: null,
    })
    // Live, zond's queue is the new engine's, which is empty; the session at the cutoff counts,
    // the $99 one a millisecond older does not.
    expect(byName.get(`zond`)).toEqual({
      name: `zond`,
      running: 1,
      leadLimit: 2,
      queued: 0,
      needsYou: 1,
      spend7Micros: 300_000,
      live: true,
      group: null,
    })
    // seed: its stored limit, its blocked item, its sessions in three folders.
    expect(byName.get(`seed`)).toEqual({
      name: `seed`,
      running: 0,
      leadLimit: 1,
      queued: 0,
      needsYou: 1,
      spend7Micros: 3_900_000,
      live: false,
      group: null,
    })
    expect(`account` in byName.get(`fresh`)!).toBe(false)
    expect(byName.get(`ringmaster`)).toMatchObject({ running: 1, leadLimit: 0, needsYou: 1 })
    expect(byName.get(`caldav-mcp`)).toMatchObject({ running: 0, spend7Micros: 700_000 })
    // A session-only project (shop) has no page, so no row.
    expect(byName.has(`shop`)).toBe(false)
  })
})

Deno.test(`readProjectList returns a project's active group without account, even when account is null`, async () => {
  await withSchema(async (sql, app) => {
    const active = await engineGroup(sql)
    const deleted = await otherGroup(sql)
    await sql`INSERT INTO projects_added (name, repo) VALUES
      ('no-acct', 'acme/no-acct'),
      ('signed-out', 'acme/signed-out'),
      ('gone-group', 'acme/gone-group')`
    await inGroup(sql, `no-acct`, active)
    await onAccount(sql, `signed-out`, `personal`)
    await accountInGroup(sql, `client`, deleted)
    await onAccount(sql, `gone-group`, `client`)
    await sql`UPDATE groups SET deleted_at = ${FIXTURE_NOW} WHERE id = ${deleted}`
    const list = await readProjectList(app, new Date(FIXTURE_NOW))
    const byName = new Map(list.projects.map((row) => [row.name, row]))
    expect(byName.get(`no-acct`)?.group).toEqual({ id: active, name: ENGINE_GROUP })
    expect(byName.get(`signed-out`)?.group).toEqual({ id: active, name: ENGINE_GROUP })
    expect(byName.get(`gone-group`)?.group).toBeNull()
    for (const name of [`no-acct`, `signed-out`, `gone-group`]) {
      expect(`account` in byName.get(name)!).toBe(false)
    }
    expect(list.accounts?.find((account) => account.name === `personal`)?.signedIn).toBe(false)
  })
})

Deno.test(`Limits shows a usage reading 15 minutes old or dated ahead as unknown, as the queue reads it`, async () => {
  await withSchema(async (sql, app) => {
    const now = new Date(FIXTURE_NOW)
    const readAt = (ms: number) => new Date(now.getTime() + ms)
    const saveAt = (ms: number) =>
      sql`INSERT INTO engine_usage (account, session, weekly, read_at)
        VALUES ('personal', 99, 99, ${readAt(ms)})
        ON CONFLICT (account) DO UPDATE SET read_at = excluded.read_at`
    const personal = async () =>
      (await readProjectList(app, now)).accounts?.find((row) => row.name === `personal`)?.usage
    await saveAt(1 - USAGE_MAX_AGE_MS)
    expect(await personal()).toEqual({
      session: 99,
      weekly: 99,
      weeklyReadAt: null,
      readAt: readAt(1 - USAGE_MAX_AGE_MS).toISOString(),
    })
    await saveAt(-USAGE_MAX_AGE_MS)
    expect(await personal()).toBe(null)
    await saveAt(1)
    expect(await personal()).toBe(null)
  })
})

Deno.test(`Limits shows a usage reading with the time of the last accepted weekly report`, async () => {
  await withSchema(async (sql, app) => {
    const at = (minutes: number) => new Date(Date.parse(FIXTURE_NOW) + minutes * 60_000)
    const session = { percent: 10, resetsAt: at(60) }
    const weekly = { percent: 40, resetsAt: at(30) }
    const personal = async (now: Date) =>
      (await readProjectList(app, now)).accounts?.find((row) => row.name === `personal`)?.usage
    await saveUsage(sql, `personal`, { session, weekly: null }, at(0), QuotaSource.Ping)
    expect((await personal(at(0)))?.weeklyReadAt).toBe(null)
    await saveUsage(sql, `personal`, { session, weekly }, at(1), QuotaSource.Ping)
    await saveUsage(sql, `personal`, { session, weekly: null }, at(16), QuotaSource.Ping)
    const retained = await personal(at(16))
    expect(retained).toEqual({
      session: 10,
      weekly: 40,
      readAt: at(16).toISOString(),
      weeklyReadAt: at(1).toISOString(),
    })
    await saveUsage(
      sql,
      `personal`,
      { session, weekly: { ...weekly, percent: 39 } },
      at(17),
      QuotaSource.Ping,
    )
    expect(await personal(at(17))).toEqual(retained)
    await saveUsage(sql, `personal`, { session, weekly: null }, at(30), QuotaSource.Ping)
    expect((await personal(at(30)))?.weeklyReadAt).toBe(null)
    await saveUsage(
      sql,
      `personal`,
      { session, weekly: { percent: 0, resetsAt: at(90) } },
      at(31),
      QuotaSource.Ping,
    )
    expect(await personal(at(31))).toEqual({
      session: 10,
      weekly: 0,
      readAt: at(31).toISOString(),
      weeklyReadAt: at(31).toISOString(),
    })
  })
})

Deno.test(`Limits shows an account's weekly window from a stored reading of any age, as the ranking reads it`, async () => {
  await withSchema(async (sql, app) => {
    const now = new Date(FIXTURE_NOW)
    const at = (hours: number) => new Date(now.getTime() + hours * 3600_000)
    const personal = async () =>
      (await readProjectList(app, now)).accounts?.find((row) => row.name === `personal`)
    expect((await personal())?.week).toBe(null)
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at, weekly_resets_at)
      VALUES ('personal', 40, 38, ${at(-24)}, ${at(30)})`
    const row = await personal()
    expect(row?.usage).toBe(null)
    expect(row?.week).toEqual({
      resetsAt: at(30).toISOString(),
      left: 62,
      pace: weeklyPace(38, at(30), now),
    })
  })
})

// spy4x/issuemill#937: a hold after failed leads is told from a refusal at the usage limit.
Deno.test(`Limits tells an account held after two failed leads from one refused at its usage limit`, async () => {
  await withSchema(async (sql, app) => {
    const now = new Date(FIXTURE_NOW)
    const until = new Date(now.getTime() + 15 * 60_000)
    const personal = async () =>
      (await readProjectList(app, now)).accounts?.find((row) => row.name === `personal`)?.hold
    await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
      VALUES ('personal', ${until}, ${uuidV7()}, ${15 * 60_000})`
    const iso = until.toISOString()
    expect(await personal()).toEqual({
      until: iso,
      reason: failureHold(`personal`, iso),
      failures: true,
      signIn: false,
    })
    await sql`UPDATE engine_account_holds SET failures_wait_ms = NULL`
    expect(await personal()).toEqual({
      until: iso,
      reason: limitHold(`personal`, iso),
      failures: false,
      signIn: false,
    })
    await sql`UPDATE engine_account_holds SET sign_in = true`
    expect(await personal()).toEqual({
      until: iso,
      reason: signInHold(`personal`, iso),
      failures: false,
      signIn: true,
    })
  })
})

Deno.test(`a project's page reads its 7-day spend from its sessions, as the Projects list does, not from its runs`, async () => {
  await withSchema(async (sql, app) => {
    // zond: a $5 run this week, which the key figures count and the spend leaves out.
    await seeded(sql, [...ACROSS_FIXTURE, {
      runs: [{
        ...SAMPLE_ROWS.runs[0],
        id: `01a1b000-0000-7000-8000-0000000000e3`,
        issue: `acme/zond#1`,
        started_at: `2026-11-11T21:30:00.000Z`,
        ended_at: `2026-11-11T21:40:00.000Z`,
        status: `done`,
        cost_micros: 5_000_000,
      }],
    }])
    const now = new Date(FIXTURE_NOW)
    const rows = (await readProjectList(app, now)).projects
    expect(rows.length).toBeGreaterThan(1)
    for (const row of rows) {
      expect((await readEngineProject(app, now, row.name))?.spend7Micros, row.name)
        .toBe(row.spend7Micros)
    }
    // The session at exactly 7 × 24 hours back counts; the $99 one a millisecond older does not.
    const zond = await readEngineProject(app, now, `zond`)
    expect(zond?.spend7Micros).toBe(300_000)
    expect((await readKpis(app, now, (name) => name === `zond`)).cost7Micros).toBe(5_000_000)
    // The overview of all projects has no project to read it for.
    expect((await readEngineOverview(app, now)).spend7Micros).toBeNull()
  })
})

Deno.test(`the key figures sum run costs as exact micros by engine day, the days v_goal counts`, async () => {
  await withSchema(async (sql, app) => {
    // 10:00 on 12 November in Asia/Ho_Chi_Minh: the 7 engine days start at 17:00 UTC on
    // 5 November, the 30 at 17:00 UTC on 13 October.
    const now = new Date(`2026-11-12T03:00:00.000Z`)
    const runs: [string, number][] = [
      [`2026-10-13T16:59:59.999Z`, 1_000_000],
      [`2026-10-13T17:00:00.000Z`, 100_000],
      [`2026-11-05T16:59:59.999Z`, 200_000],
      [`2026-11-05T17:00:00.000Z`, 100_000],
      [`2026-11-12T02:00:00.000Z`, 200_000],
    ]
    for (const [startedAt, micros] of runs) {
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, cost_micros)
        VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/seed', 600,
          1000000, 10, '[]', ${new Date(startedAt)}, 'done', ${micros})`
    }
    const kpis = await readKpis(app, now)
    expect([kpis.cost7Micros, kpis.cost30Micros]).toEqual([300_000, 600_000])
    const [goal] = await sql<{ cost7: string; cost30: string }[]>`
      SELECT ROUND(SUM(cost_usd * 1e6) FILTER (WHERE day >= '2026-11-06'))::int8 AS cost7,
        ROUND(SUM(cost_usd * 1e6))::int8 AS cost30
      FROM v_goal WHERE day >= '2026-10-14'`
    expect([Number(goal.cost7), Number(goal.cost30)]).toEqual([300_000, 600_000])
  })
})

Deno.test(`each listed queue item carries its open blockers from both engines' links, once per pair whatever the letter case`, async () => {
  await withSchema(async (sql, app) => {
    const at = new Date(FIXTURE_NOW)
    const items: [string, string][] = [
      [`spy4x/seed#10`, `blocked`],
      [`spy4x/seed#11`, `queued`],
      [`spy4x/seed#12`, `waiting`],
    ]
    for (const [i, [issue, status]] of items.entries()) {
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
        VALUES (${issue}, ${issue}, 'github', ${i}, ${status}, ${at}, ${at})`
    }
    const mirror: [string, string, string, boolean | null, string | null][] = [
      [`spy4x/seed#10`, `spy4x/seed#1`, `blocked_by`, true, null],
      [`spy4x/seed#10`, `spy4x/seed#2`, `blocked_by`, false, `Closed one`],
      [`spy4x/seed#10`, `spy4x/seed#3`, `blocked_by`, null, `Unknown state`],
      [`spy4x/seed#10`, `spy4x/seed#4`, `step_of`, true, `An epic`],
      [`spy4x/seed#11`, `acme/zond#5`, `blocked_by`, true, `Zond thing`],
    ]
    for (const [from, to, kind, open, title] of mirror) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at, title)
        VALUES (${from}, ${to}, ${kind}, ${open}, ${at}, ${title})`
    }
    const own: [string, string, boolean, string | null][] = [
      [`Spy4x/Seed#10`, `spy4x/seed#1`, true, `Login`],
      [`spy4x/seed#11`, `ACME/ZOND#5`, true, null],
      [`spy4x/seed#12`, `spy4x/seed#6`, false, `Closed here`],
    ]
    for (const [from, to, open, title] of own) {
      await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
        VALUES (${from}, ${to}, 'blocked_by', ${open}, ${title}, ${at})`
    }
    const expected = [
      [`spy4x/seed#10`, [{ issue: `spy4x/seed#1`, title: `Login` }, {
        issue: `spy4x/seed#3`,
        title: `Unknown state`,
      }]],
      [`spy4x/seed#12`, []],
      [`spy4x/seed#11`, [{ issue: `acme/zond#5`, title: `Zond thing` }]],
    ]
    for (const shown of [QUEUE_SHOWN, null]) {
      const queue = await readQueue(app, `seed`, shown)
      expect(queue.open.map((item) => [item.issue, item.blockers]), String(shown))
        .toEqual(expected)
    }
  })
})

Deno.test(`a listed queue item carries the tick's skip reason, and a mirrored item none`, async () => {
  await withSchema(async (sql, app) => {
    const at = new Date(FIXTURE_NOW)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, ${at})`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
        planned_at, updated_at, skip_reason)
      VALUES (${uuidV7()}, 'spy4x/seed#1', 'seed', 't', 'plan', 1, ${QueueStatus.Queued},
        ${at}, ${at}, 'held: CI backlog'),
        (${uuidV7()}, 'spy4x/seed#2', 'seed', 't', 'plan', 2, ${QueueStatus.Queued},
        ${at}, ${at}, NULL)`
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
      VALUES ('acme/other#3', 't', 'github', 3, 'queued', ${at}, ${at})`
    const queue = await readQueue(app, null, null)
    expect(queue.open.map((item) => [item.issue, item.skipped])).toEqual([
      [`spy4x/seed#1`, `held: CI backlog`],
      [`spy4x/seed#2`, null],
      [`acme/other#3`, null],
    ])
  })
})

Deno.test(`Now reads at most RUNNING_MAX running runs, the newest, and filters a project after the cap`, async () => {
  await withSchema(async (sql) => {
    // Two more than the cap, alternating between two projects, each a minute after the last.
    const ids = Array.from({ length: RUNNING_MAX + 2 }, () => uuidV7())
    for (const [i, id] of ids.entries()) {
      const issue = `acme/${i % 2 === 0 ? `seed` : `zond`}#${i + 1}`
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status)
        VALUES (${id}, 'lead', 1, 'opus', 'high', '/code', ${issue}, 60, 1, 1, '[]',
          ${new Date(Date.UTC(2026, 10, 11, 0, i)).toISOString()}, 'running')`
    }
    const newest = ids.toReversed().slice(0, RUNNING_MAX)
    expect((await readRunning(sql)).map((run) => run.id)).toEqual(newest)
    // The oldest two, `seed` runs 1 and `zond` run 2, fall under the cap before the filter.
    const seed = await readRunning(sql, `seed`)
    expect(seed.map((run) => run.id)).toEqual(newest.filter((_, i) => i % 2 === 1))
    expect(seed.length).toBe(RUNNING_MAX / 2)
  })
})

Deno.test(`Now caps a viewer's runs, running runs and open queue items after cutting them to the viewer's groups (#1139)`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_accounts (account) VALUES ('neatsoft'), ('client')`
    await onAccount(sql, `seed`, `neatsoft`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `zond`, `client`)
    const [{ id: viewer }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, role) SELECT id, ${UserRole.OPERATOR} FROM auth_user RETURNING id`
    await joinEngineGroup(sql, viewer)
    // The viewer's `seed`: 3 running runs and 22 ended ones, all older than the other group's
    // `zond`: RUNNING_MAX running runs and 25 ended ones, so every cap fills with `zond` first.
    const own = { running: 3, done: 22 }
    const other = { running: RUNNING_MAX, done: 25 }
    let minute = 0
    const run = async (project: string, status: string) => {
      const id = uuidV7()
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status)
        VALUES (${id}, 'lead', 1, 'opus', 'high', '/code', ${`acme/${project}#${minute + 1}`}, 60,
          1, 1, '[]', ${new Date(Date.UTC(2026, 10, 11, 0, minute++))}, ${status})`
      return id
    }
    const ownRunning: string[] = []
    for (let i = 0; i < own.done; i++) await run(`seed`, `done`)
    for (let i = 0; i < own.running; i++) ownRunning.unshift(await run(`seed`, `running`))
    for (let i = 0; i < other.done; i++) await run(`zond`, `done`)
    for (let i = 0; i < other.running; i++) await run(`zond`, `running`)
    // QUEUE_SHOWN + 50 open `zond` items ranked before the viewer's two.
    const at = new Date(FIXTURE_NOW)
    const queue = [
      ...Array.from({ length: QUEUE_SHOWN + 50 }, (_, i) => `acme/zond#${i + 1}`),
      `acme/seed#1`,
      `acme/seed#2`,
    ]
    for (const [rank, issue] of queue.entries()) {
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
        VALUES (${issue}, ${issue}, 'backlog', ${rank}, 'queued', ${at}, ${at})`
    }
    const host = await readAdminOverview(sql, at)
    expect(host.running.map((one) => one.project)).not.toContain(`seed`)
    expect(host.runs.map((one) => one.project)).not.toContain(`seed`)
    expect(host.queue.open.map((item) => item.issue)).not.toContain(`acme/seed#1`)
    // The admin app's route, as `GET /api/admin/engine/overview` runs it, signed in as `viewer`.
    const routes = engineAdminModule.routes({
      sql,
      limit: (async (_c, next) => await next()) satisfies MiddlewareHandler<APIContext>,
      now: () => at,
    } as Partial<AdminModuleContext> as AdminModuleContext)
    const app = new Hono<APIContext>()
      .use(async (c, next) => {
        c.set(`auth`, buildAuthData({ user: { id: viewer, role: UserRole.OPERATOR } }))
        await next()
      })
      .route(`/`, routes)
    const seen: AdminOverview = await (await app.request(`/engine/overview`)).json()
    expect(seen.running.map((one) => one.id)).toEqual(ownRunning)
    expect(seen.runs.map((one) => one.project)).toEqual(Array(RUNS_SHOWN).fill(`seed`))
    expect(seen.runs[0].id).toBe(ownRunning[0])
    expect(seen.queue.open.map((item) => item.issue)).toEqual([`acme/seed#1`, `acme/seed#2`])
    // The queue's counts are the viewer's groups' too.
    expect(seen.queue.counts).toEqual({ queued: 2 })
  })
})

Deno.test(`Now's ask push read by run can use the engine_pushes run index`, async () => {
  await withSchema(async (sql) => {
    // An empty table is cheapest to scan, so the scan is turned off to ask whether an index fits.
    const plan = await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`
      return await tx<{ "QUERY PLAN": string }[]>`EXPLAIN SELECT run_id AS "runId", at
        FROM engine_pushes WHERE kind = 'ask' AND run_id = ANY(${[uuidV7()]}::uuid[])`
    })
    expect(plan.map((row) => row[`QUERY PLAN`]).join(`\n`)).toContain(`engine_pushes_run_id_at`)
  })
})
