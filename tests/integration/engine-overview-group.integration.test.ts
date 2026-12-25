import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type AdminOverview, DAILY_DAYS, type EngineOverview } from "@domain/engine"
import { GroupRole } from "@domain/groups"
import { UserRole } from "@domain/identity"
import { NotifyStatus } from "@spy4x/realtime"
import { OutboxProcessor, PostgresOutboxRepository } from "@spy4x/server/outbox"
import { GroupChangeNotifier } from "@server/groups/group-change-notify.ts"
import { PostgresGroupRepository } from "@server/groups/postgres-group-repository.ts"
import { listenForGroupNews } from "../../apps/api/services/group-news.ts"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import {
  createOldEngine,
  insertSample,
  SAMPLE_ROWS,
  type SqliteRow,
} from "@server/engine-mirror/testing/old-engine.ts"
import { localDays } from "@server/engine-overview/days.ts"
import { createOverviewCache } from "@server/engine-overview/overview-cache.ts"
import {
  readAdminOverview,
  readEngineOverview,
  readEngineProject,
  scopedPage,
  viewerOverview,
} from "@server/engine-overview/read-overview.ts"
import {
  readGroupScope,
  readHeldGroups,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import {
  FIXTURE_NOW,
  insertProjectFixture,
  spend,
} from "@server/engine-overview/testing/fixture.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  joinEngineGroup,
  onAccount,
  OTHER_GROUP,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Now for one group (`GET /api/engine/overview?group=`, docs/engine-overview.md, "Who sees what")
 * on a Postgres the mirror just filled: group A owns `seed`, group B owns `zond`, each with runs,
 * spend today, a queue item and a "Needs you" row, and one of A's queue items waits on B's issue.
 * A narrowed answer's totals are checked against the Spend page's read for the same scope, which
 * has its own tests. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing.
 */

const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const NOW = new Date(FIXTURE_NOW)

const ZOND_SESSION = spend(
  `01a1cc70-0000-7000-8000-0000000000f9`,
  `-home-u-sync-code-zond`,
  `2026-11-11T19:40:00.000Z`,
  5_000_000,
)

/** B's rows: a $7 run today, a session today, a queued item and an ask; and A's item on B's. */
const GROUP_ROWS: Record<string, SqliteRow[]> = {
  runs: [{
    ...SAMPLE_ROWS.runs[0],
    id: `01a1b000-0000-7000-8000-0000000000f1`,
    issue: `acme/zond#1`,
    project: `zond`,
    cwd: `/home/u/sync/code/zond`,
    started_at: `2026-11-11T20:00:00.000Z`,
    ended_at: `2026-11-11T20:30:00.000Z`,
    status: `done`,
    cost_micros: 7_000_000,
  }],
  queue: [{
    ...SAMPLE_ROWS.queue[0],
    issue: `acme/zond#3`,
    title: `Zond secret title`,
    status: `queued`,
    reason: null,
    waits_on: null,
    run_id: null,
  }, {
    ...SAMPLE_ROWS.queue[0],
    issue: `acme/seed#11`,
    title: `Seed item`,
    status: `waiting`,
    reason: `waits for acme/zond#3`,
    waits_on: `["acme/zond#3"]`,
    run_id: null,
  }],
  asks: [{
    ...SAMPLE_ROWS.asks[0],
    id: `0190f5c2-0000-7000-8000-0000000000a9`,
    project: `zond`,
    issue: `acme/zond#3`,
    run_id: null,
    source: `github`,
    question: `Zond secret question`,
  }],
  sessions: [ZOND_SESSION.session],
  api_calls: [ZOND_SESSION.call],
}

interface Groups {
  a: string
  b: string
  /** A group that owns no project and no account. */
  empty: string
}

/**
 * Runs `body` on the project fixture and {@link GROUP_ROWS}, with `seed` in group A ($100 a day)
 * and `zond` in group B ($5); every other project is of no group.
 */
async function withGroups(
  body: (sql: postgres.Sql, app: postgres.Sql, groups: Groups) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql, app) => {
    const db = createOldEngine()
    insertProjectFixture(db)
    insertSample(db, GROUP_ROWS)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    if (!result.success) throw new Error(`the pass failed: ${result.error}`)
    const a = await engineGroup(sql)
    const b = await otherGroup(sql)
    await accountInGroup(sql, `client`, b)
    await onAccount(sql, `seed`, `neatsoft`)
    await onAccount(sql, `zond`, `client`)
    await sql`UPDATE group_daily_limits SET usd = 100 WHERE group_id = ${a}`
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${b}`
    const empty = uuidV7()
    await sql`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
        owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
      INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
      SELECT ${empty}, 'Empty', id, id FROM owner`
    await body(sql, app, { a, b, empty })
  })
}

/** A new person of `role`, a member of each of `groups`. */
async function member(sql: postgres.Sql, role: UserRole, ...groups: string[]): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, role) SELECT id, ${role} FROM auth_user RETURNING id`
  for (const group of groups) await joinEngineGroup(sql, id, group)
  return id
}

/**
 * The overview cache as `apps/api/index.ts` builds it, counting its reads; `before` runs ahead of
 * each.
 */
function countedCache(app: postgres.Sql, before: () => Promise<unknown> = () => Promise.resolve()) {
  let reads = 0
  const cache = createOverviewCache(async (scope, groups) => {
    reads++
    await before()
    return await readEngineOverview(app, NOW, scope, groups)
  }, { maxAgeMs: 15_000, maxServedAgeMs: 300_000, maxEntries: 200, onError: () => {} })
  return { ...cache, reads: () => reads }
}

/**
 * Now as the API's overview dependency reads it for person `id` of `role` with `group` selected,
 * and how many overview reads it took from `cache`.
 */
async function nowOf(
  app: postgres.Sql,
  id: number,
  role: UserRole,
  group: string | null,
  cache = countedCache(app),
): Promise<{ overview: EngineOverview | null; reads: number }> {
  const before = cache.reads()
  const overview = await viewerOverview(app, cache.get, { id, role }, NOW, group)
  return { overview, reads: cache.reads() - before }
}

/** The admin app's overview as its route answers person `id` of `role` with `group` selected. */
async function adminOf(
  app: postgres.Sql,
  id: number,
  role: UserRole,
  group: string | null = null,
): Promise<AdminOverview> {
  const read = (...[scope, groups]: Parameters<Parameters<typeof viewerOverview>[1]>) =>
    readAdminOverview(app, NOW, scope, groups)
  return (await viewerOverview(app, read, { id, role }, NOW, group))!
}

Deno.test(`two requests for one group's Now with no change between them read the overview once, in turn or together`, async () => {
  await withGroups(async (sql, app, { a }) => {
    const id = await member(sql, UserRole.OPERATOR, a)
    const cache = countedCache(app)
    const first = await nowOf(app, id, UserRole.OPERATOR, a, cache)
    const second = await nowOf(app, id, UserRole.OPERATOR, a, cache)
    expect([first.reads, second.reads]).toEqual([1, 0])
    expect(second.overview).toEqual(first.overview)
    const together = countedCache(app)
    const read = () => viewerOverview(app, together.get, { id, role: UserRole.OPERATOR }, NOW, a)
    const [one, other] = await Promise.all([read(), read()])
    expect(together.reads()).toBe(1)
    expect(other).toEqual(one)
  })
})

Deno.test(`operators of two groups sharing one cache each get their own rows and totals, in either order`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const ofA = await member(sql, UserRole.OPERATOR, a)
    const ofB = await member(sql, UserRole.OPERATOR, b)
    for (const order of [[ofA, ofB], [ofB, ofA]]) {
      const cache = countedCache(app)
      const seen = new Map<number, EngineOverview>()
      for (const id of order) {
        seen.set(id, (await nowOf(app, id, UserRole.OPERATOR, null, cache)).overview!)
      }
      const [forA, forB] = [seen.get(ofA)!, seen.get(ofB)!]
      expect([forA.projects, forA.banner?.todayMicros]).toEqual([[`seed`], 120_000_000])
      expect([forB.projects, forB.banner?.todayMicros]).toEqual([[`zond`], 7_000_000])
      expect(namesB(forA, b)).toBe(false)
      expect(namesB(await adminOf(app, ofA, UserRole.OPERATOR), b)).toBe(false)
      const runsOfB = (await adminOf(app, ofB, UserRole.OPERATOR)).runs
      expect(runsOfB.map((run) => run.project)).toEqual([`zond`])
    }
  })
})

Deno.test(`an administrator who selects a group and that group's operator do not share an answer`, async () => {
  await withGroups(async (sql, app, { a }) => {
    const admin = await member(sql, UserRole.ADMIN, a)
    const operator = await member(sql, UserRole.OPERATOR, a)
    const people = [[admin, UserRole.ADMIN], [operator, UserRole.OPERATOR]] as const
    for (const order of [people, people.toReversed()]) {
      const cache = countedCache(app)
      const today = new Map<number, number | undefined>()
      for (const [id, role] of order) {
        today.set(id, (await nowOf(app, id, role, a, cache)).overview!.banner?.todayMicros)
      }
      // The administrator also counts the projects of no group.
      expect([today.get(admin), today.get(operator)]).toEqual([121_250_000, 120_000_000])
    }
  })
})

Deno.test(`a person who leaves a group gets nothing of it on the next request, with the overview kept`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const id = await member(sql, UserRole.OPERATOR, a, b)
    const cache = countedCache(app)
    await nowOf(app, id, UserRole.OPERATOR, a, cache)
    await nowOf(app, id, UserRole.OPERATOR, null, cache)
    await sql`DELETE FROM group_members WHERE group_id = ${a} AND user_id = ${id}`
    expect(await nowOf(app, id, UserRole.OPERATOR, a, cache)).toEqual({ overview: null, reads: 0 })
    const rest = (await nowOf(app, id, UserRole.OPERATOR, null, cache)).overview!
    expect([rest.projects, rest.banner?.todayMicros]).toEqual([[`zond`], 7_000_000])
  })
})

Deno.test(`a project moved to another group leaves the old group's rows and totals on the next request, with no invalidation`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const id = await member(sql, UserRole.OPERATOR, a)
    const cache = countedCache(app)
    const before = (await nowOf(app, id, UserRole.OPERATOR, a, cache)).overview!
    expect(before.banner?.todayMicros).toBe(120_000_000)
    await sql`UPDATE project_accounts SET account = 'client', group_id = ${b}
      WHERE project = 'seed'`
    const after = (await nowOf(app, id, UserRole.OPERATOR, a, cache)).overview!
    expect([after.projects, after.runs, after.queue]).toEqual([[], null, null])
    expect(after.banner?.todayMicros).toBe(0)
    expect(Object.values(after.kpis!).every((value) => value === 0)).toBe(true)
    const admin = await adminOf(app, id, UserRole.OPERATOR, a)
    expect([admin.projects, admin.runs, admin.queue]).toEqual([[], [], { counts: {}, open: [] }])
    expect([admin.todayMicros, admin.banner.todayMicros]).toEqual([0, 0])
    expect(admin.daily.kinds).toEqual({})
  })
})

Deno.test(`a kept overview counts by the mapping it is kept under, when a project moves while it is read`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const id = await member(sql, UserRole.OPERATOR, a)
    const cache = countedCache(
      app,
      () =>
        sql`UPDATE project_accounts SET account = 'client', group_id = ${b}
        WHERE project = 'seed'`,
    )
    const seen = (await nowOf(app, id, UserRole.OPERATOR, a, cache)).overview!
    expect([seen.projects, seen.banner?.todayMicros]).toEqual([[`seed`], 120_000_000])
  })
})

Deno.test(`the next request after an invalidation gets the new data`, async () => {
  await withGroups(async (sql, app, { a }) => {
    const id = await member(sql, UserRole.OPERATOR, a)
    const cache = countedCache(app)
    const limit = async () =>
      (await nowOf(app, id, UserRole.OPERATOR, a, cache)).overview!.banner?.limitsUsd
    expect(await limit()).toBe(100)
    await sql`UPDATE group_daily_limits SET usd = 50 WHERE group_id = ${a}`
    expect(await limit()).toBe(100)
    cache.invalidate()
    expect(await limit()).toBe(50)
  })
})

Deno.test(`a timed pause that ended after the overview was kept is gone on the next request, with no invalidation`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const operator = await member(sql, UserRole.OPERATOR, a)
    const admin = await member(sql, UserRole.ADMIN, a, b)
    const cache = countedCache(app)
    // The overview as read while the pause ran: it ends at the moment of the request.
    const paused = <T extends EngineOverview>(overview: T): T => ({
      ...overview,
      banner: { ...overview.banner, paused: `deploy`, pausedUntil: NOW.toISOString() },
    })
    const kept: typeof cache.get = async (scope, groups) => paused(await cache.get(scope, groups))
    for (
      const [id, role, group] of [
        [operator, UserRole.OPERATOR, a],
        [admin, UserRole.ADMIN, null],
      ] as const
    ) {
      const { banner } = (await viewerOverview(app, kept, { id, role }, NOW, group))!
      expect([banner?.paused, banner?.pausedUntil]).toEqual([null, null])
      const admins = await viewerOverview(
        app,
        async (scope, groups) => paused(await readAdminOverview(app, NOW, scope, groups)),
        { id, role },
        NOW,
        group,
      )
      expect([admins!.banner.paused, admins!.banner.pausedUntil]).toEqual([null, null])
    }
  })
})

Deno.test(`a member of one group gets a project's page with no list of projects, held groups or engine totals, and nothing that names another group`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    // Both groups are held, so an answer that carried the engine's banner would name B.
    const held = (await readHeldGroups(app, NOW)).map((group) => group.id)
    expect(held.toSorted()).toEqual([a, b].toSorted())
    // `seed`'s page as `apps/api/index.ts` answers it to an operator of `group`.
    const pageFor = async (group: string) => {
      const id = await member(sql, UserRole.OPERATOR, group)
      return scopedPage(
        await readEngineProject(app, NOW, `seed`),
        await readGroupScope(app, id, UserRole.OPERATOR),
        await readProjectGroups(app),
        await readProjectNames(app),
      )
    }
    const seen = (await pageFor(a))!
    expect(seen.project).toBe(`seed`)
    expect(namesB(seen, b)).toBe(false)
    expect(JSON.stringify(seen)).not.toContain(OTHER_GROUP)
    expect([seen.projects, seen.banner]).toEqual([null, null])
    expect(await pageFor(b)).toBeNull()
  })
})

/** Whether `overview`'s JSON names B's project, its issues, their titles or B itself. */
const namesB = (overview: EngineOverview | null, b: string) =>
  /zond/i.test(JSON.stringify(overview)) || JSON.stringify(overview).includes(b)

/** Spend's read of Now's 30 days for `scope`, whose totals the narrowed Now must match. */
async function spendOf(app: postgres.Sql, groups: string[], unassigned: boolean) {
  const days = localDays(NOW, DAILY_DAYS)
  return await readEngineSpend(app, NOW, { from: days[0], to: days.at(-1)! }, {
    groups: new Set(groups),
    unassigned,
  })
}

Deno.test(`a member of one group gets only its rows and totals on Now, and nothing that names another group's work`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readAdminOverview(app, NOW)
    const id = await member(sql, UserRole.OPERATOR, a)
    const now = (await nowOf(app, id, UserRole.OPERATOR, null)).overview!
    const seen = await adminOf(app, id, UserRole.OPERATOR)
    const spend = await spendOf(app, [a], false)
    expect(seen.projects).toEqual([`seed`])
    expect(seen.runs.map((run) => run.project)).toEqual(
      host.runs.filter((run) => run.project === `seed`).map((run) => run.project),
    )
    expect(seen.waiting.rows.map((row) => row.project)).toEqual([`seed`])
    expect(seen.queue.open.map((item) => item.issue).sort()).toEqual([
      `acme/seed#11`,
      `acme/seed#7`,
    ])
    // Today's spend is seed's run only: not zond's $7 nor ringmaster's, which no group owns.
    expect([seen.todayMicros, seen.banner.todayMicros]).toEqual([120_000_000, 120_000_000])
    expect(host.todayMicros).toBe(128_250_000)
    expect(seen.banner.limitsUsd).toBe(100)
    expect(seen.kpis).toEqual(spend.kpis)
    expect(seen.kpis).not.toEqual(host.kpis)
    expect(seen.daily).toEqual(spend.daily)
    expect(seen.daily).not.toEqual(host.daily)
    expect(seen.queue.counts).toEqual({ blocked: 1, waiting: 1 })
    expect(host.queue.counts).toMatchObject({ queued: 1 })
    expect(seen.acrossProjects?.outcomes).toEqual([])
    expect(host.acrossProjects?.outcomes).not.toEqual([])
    expect(namesB(seen, b)).toBe(false)
    expect(namesB(host, b)).toBe(true)
    expect([now.projects, now.kpis, now.banner?.todayMicros, now.banner?.limitsUsd])
      .toEqual([[`seed`], spend.kpis, 120_000_000, 100])
    expect(namesB(now, b)).toBe(false)
  })
})

Deno.test(`an operator in two groups who selects one gets that group's Now, as its only member does`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const only = await nowOf(app, await member(sql, UserRole.OPERATOR, a), UserRole.OPERATOR, null)
    const both = await member(sql, UserRole.OPERATOR, a, b)
    const selected = await nowOf(app, both, UserRole.OPERATOR, a)
    expect(selected).toEqual(only)
    expect(namesB(selected.overview, b)).toBe(false)
    // Without the selection, the same person sees both groups' work.
    expect(namesB((await nowOf(app, both, UserRole.OPERATOR, null)).overview, b)).toBe(true)
  })
})

Deno.test(`Now of a group the person is not in, or one deleted, is null, read without the overview`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const onlyA = await member(sql, UserRole.OPERATOR, a)
    expect(await nowOf(app, onlyA, UserRole.OPERATOR, b)).toEqual({ overview: null, reads: 0 })
    const both = await member(sql, UserRole.OPERATOR, a, b)
    await sql`UPDATE groups SET deleted_at = now() WHERE id = ${b}`
    expect(await nowOf(app, both, UserRole.OPERATOR, b)).toEqual({ overview: null, reads: 0 })
  })
})

Deno.test(`an administrator in every group with no group selected gets the host's read, engine totals and all`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readEngineOverview(app, NOW)
    const admin = await member(sql, UserRole.ADMIN, a, b)
    const { overview, reads } = await nowOf(app, admin, UserRole.ADMIN, null)
    expect(reads).toBe(1)
    expect(overview).toEqual(host)
    expect(await adminOf(app, admin, UserRole.ADMIN)).toEqual(await readAdminOverview(app, NOW))
  })
})

Deno.test(`an administrator who selects a group gets its rows and totals plus those of no group`, async () => {
  await withGroups(async (sql, app, { a, b }) => {
    const host = await readAdminOverview(app, NOW)
    const admin = await member(sql, UserRole.ADMIN, a, b)
    const now = (await nowOf(app, admin, UserRole.ADMIN, a)).overview!
    const seen = await adminOf(app, admin, UserRole.ADMIN, a)
    const spend = await spendOf(app, [a], true)
    expect(seen.projects).toEqual(host.projects.filter((project) => project !== `zond`))
    expect(seen.runs.map((run) => run.project)).toContain(`ringmaster`)
    // Seed's and ringmaster's runs today, without zond's $7.
    expect(seen.todayMicros).toBe(121_250_000)
    expect([seen.kpis, seen.daily, seen.banner.limitsUsd])
      .toEqual([spend.kpis, spend.daily, spend.limitsUsd])
    expect(seen.queue.counts).toEqual({ blocked: 1, waiting: 2, done: 2 })
    expect(seen.acrossProjects?.outcomes).toEqual([])
    expect(namesB(seen, b)).toBe(false)
    expect([now.projects, now.kpis, now.banner?.todayMicros])
      .toEqual([seen.projects, spend.kpis, 121_250_000])
    expect(namesB(now, b)).toBe(false)
  })
})

Deno.test(`the overview read for a group works out no time lost and no outcomes`, async () => {
  await withGroups(async (_, app, { a }) => {
    const host = await readAdminOverview(app, NOW)
    const scoped = await readAdminOverview(app, NOW, { groups: new Set([a]), unassigned: false })
    expect(host.acrossProjects?.timeLost).not.toEqual([])
    expect(host.acrossProjects?.outcomes).not.toEqual([])
    expect(scoped.acrossProjects?.timeLost).toEqual([])
    expect(scoped.acrossProjects?.outcomes).toEqual([])
  })
})

Deno.test(`Now of a group that owns no project is empty, with every total zero`, async () => {
  await withGroups(async (sql, app, { empty }) => {
    const id = await member(sql, UserRole.OPERATOR, empty)
    const seen = (await nowOf(app, id, UserRole.OPERATOR, empty)).overview!
    expect([seen.projects, seen.running, seen.waiting.rows]).toEqual([[], [], []])
    expect([seen.banner?.todayMicros, seen.banner?.limitsUsd]).toEqual([0, 0])
    expect(Object.values(seen.kpis!).every((value) => value === 0)).toBe(true)
    const admin = await adminOf(app, id, UserRole.OPERATOR, empty)
    expect([admin.projects, admin.runs, admin.running, admin.waiting.rows])
      .toEqual([[], [], [], []])
    expect(admin.queue).toEqual({ counts: {}, open: [] })
    expect([admin.todayMicros, admin.banner.todayMicros, admin.banner.limitsUsd]).toEqual([0, 0, 0])
    expect(Object.values(admin.kpis).every((value) => value === 0)).toBe(true)
    expect(admin.daily.kinds).toEqual({})
  })
})

Deno.test(`after a group held by its limit is renamed, the next read of Now shows the new name`, async () => {
  await withGroups(async (sql, app, { a, b, empty }) => {
    const owner = await member(sql, UserRole.OPERATOR, a)
    await sql`UPDATE group_members SET role = ${GroupRole.ADMIN} WHERE user_id = ${owner}`
    const admin = await member(sql, UserRole.ADMIN, a, b, empty)
    const cache = countedCache(app)
    const heldNames = async () => {
      const reads = [
        await nowOf(app, owner, UserRole.OPERATOR, null, cache),
        await nowOf(app, admin, UserRole.ADMIN, null, cache),
      ]
      return reads.map(({ overview }) => overview!.banner?.held.find(({ id }) => id === a)?.name)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let hint!: () => void
    const hinted = new Promise<void>((resolve, reject) => {
      hint = resolve
      timer = setTimeout(() => reject(new Error(`no hint arrived`)), 5_000)
    })
    // NOTIFY is database-wide: another test file's group changes arrive here too.
    const stop = await listenForGroupNews(
      app,
      {
        notifyGroupChange(groupId) {
          if (groupId === a) hint()
          return Promise.resolve(NotifyStatus.NoRecipients)
        },
        notifyAccessLoss: () => 0,
      },
      () => {},
      { overview: cache, projects: { invalidate: () => {} } },
    )
    try {
      expect(await heldNames()).toEqual([ENGINE_GROUP, ENGINE_GROUP])
      await new PostgresGroupRepository(app).rename(a, `Renamed`, owner)
      await new OutboxProcessor(new PostgresOutboxRepository(app), new GroupChangeNotifier(app))
        .drainOnce()
      await hinted
      expect(await heldNames()).toEqual([`Renamed`, `Renamed`])
    } finally {
      clearTimeout(timer)
      await stop()
    }
  })
})
