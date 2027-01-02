import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { NO_FILTERS } from "@domain/engine"
import { UserRole } from "@domain/identity"
import {
  readAdminOverview,
  readEngineOverview,
  viewerOverview,
} from "@server/engine-overview/read-overview.ts"
import {
  closeRun,
  insertRun,
  readRunTextScope,
  RunEventKind,
  RunStatus,
} from "@server/engine-runs/+lib.ts"
import { readRunList, readRunPage } from "@server/engine-overview/runs.ts"
import { readAround, readEngineRun } from "@server/engine-run/+lib.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type GroupScope, readGroupScope } from "@server/engine-settings/+lib.ts"
import { Hono, type MiddlewareHandler } from "hono"
import type { APIContext } from "../../apps/api/_types.ts"
import { dashboardReads } from "../../apps/api/features/engine/dashboard.ts"
import { engineAdminModule } from "../../apps/api/routes/admin/engine.ts"
import type { AdminModuleContext } from "../../apps/api/routes/admin/module.ts"
import { createEngineRoute, RUN_NOT_FOUND } from "../../apps/api/routes/engine.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  API_URL,
  mountRoute,
  sameOriginHeaders,
  testMutationGuards,
  testSessionGuards,
} from "../../apps/api/_testing/mutation-requests.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Groups and the Runs page (https://github.com/spy4x/issuemill/issues/1132): the Runs list, its
 * project filter and a run's page, with its previous and next run, show only the runs whose group
 * (docs/engine-projects.md, "Groups") the reader sees, of both engines. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

/**
 * The runs, oldest first, one minute apart. `shop` is on the account `own` of the engine's group
 * (G1), `site` on `client` of the other group (G2), and `notes` on no account, so a `notes` run
 * belongs to its account's group, and an old engine's `notes` run, which names no account, to none.
 */
const RUNS = {
  /** New engine, project `site`: G2. */
  siteFirst: { id: `01a1cd00-0000-7000-8000-000000000001`, issue: `acme/site#1`, account: `own` },
  /** New engine, project `shop` though it ran on G2's account: G1. */
  shop: { id: `01a1cd00-0000-7000-8000-000000000002`, issue: `acme/shop#1`, account: `client` },
  /** New engine, no project group, account `client`: G2. */
  notesClient: {
    id: `01a1cd00-0000-7000-8000-000000000003`,
    issue: `acme/notes#1`,
    account: `client`,
  },
  /** New engine, no project group, account `own`: G1. */
  notesOwn: { id: `01a1cd00-0000-7000-8000-000000000004`, issue: `acme/notes#2`, account: `own` },
  /** New engine, no project group, an account of no group: none. */
  notesStray: {
    id: `01a1cd00-0000-7000-8000-000000000005`,
    issue: `acme/notes#3`,
    account: `stray`,
  },
  /** Old engine, no project group, no account: none. */
  oldNotes: { id: `01a1cd00-0000-7000-8000-000000000006`, issue: `acme/notes#4`, account: null },
  /** Old engine, project `shop`: G1. */
  oldShop: { id: `01a1cd00-0000-7000-8000-000000000007`, issue: `acme/shop#2`, account: null },
  /** Old engine, project `site`: G2. */
  oldSite: { id: `01a1cd00-0000-7000-8000-000000000008`, issue: `acme/site#2`, account: null },
} as const

type Name = keyof typeof RUNS

interface World {
  sql: postgres.Sql
  app: postgres.Sql
  /** An operator below administrator, a member of G1 only. */
  operator: number
  /** An administrator, a member of G1 only. */
  admin: number
}

const fixture = migratedSchema({ max: 4, appMax: 4 })

/** Runs `body` on a reset schema holding {@link RUNS}. */
async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await onAccount(sql, `shop`, `own`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `site`, `client`)
    const entries = Object.values(RUNS)
    for (const [i, run] of entries.entries()) {
      const startedAt = new Date(NOW.getTime() - (entries.length - i) * 60_000)
      if (run.account === null) {
        await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
            budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, result)
          VALUES (${run.id}, 'old lead', 3, 'opus', 'medium', '/work', ${run.issue}, 10800,
            100000000, 99999, '[]', ${startedAt}, ${startedAt}, 'done', 7000000, ${sql.json({})})`
      } else {
        await insertRun(sql, {
          ...RUN,
          id: run.id,
          issue: run.issue,
          account: run.account,
          startedAt,
        })
      }
    }
    const group = await engineGroup(sql)
    const operator = await person(sql, UserRole.OPERATOR)
    const admin = await person(sql, UserRole.ADMIN)
    await joinEngineGroup(sql, operator, group)
    await joinEngineGroup(sql, admin, group)
    await body({ sql, app, operator, admin })
  })
}

/** A signed-in person of `role`, in no group yet. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

/** The names of {@link RUNS} the Runs list shows `scope`, oldest first. */
async function listed(app: postgres.Sql, scope: GroupScope | null): Promise<Name[]> {
  const ids = (await readRunList(app, scope)).map((run) => run.id).reverse()
  return ids.map((id) => (Object.keys(RUNS) as Name[]).find((name) => RUNS[name].id === id)!)
}

Deno.test(`only a visible account with a live sign-in hold asks for help, once (#1779)`, async () => {
  await withWorld(async ({ sql, app, operator }) => {
    const viewer = { id: operator, role: UserRole.OPERATOR }
    const scope = await readGroupScope(app, operator, viewer.role)
    const { id } = RUNS.notesOwn
    await sql`UPDATE runs SET issue = NULL, cwd = '/home/u/sync/code/notes', name = 'Weekly kit',
      status = ${RunStatus.Limited}, ended_at = ${NOW}
      WHERE id IN (${id}, ${RUNS.notesClient.id})`
    const until = new Date(NOW.getTime() + 3_600_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, sign_in)
      VALUES ('own', ${until}, ${id}, true), ('client', ${until}, ${RUNS.notesClient.id}, true)`
    const read: Parameters<typeof viewerOverview>[1] = (rows, groups) =>
      readEngineOverview(app, NOW, rows, groups)
    const actions = async (at: Date) => (await viewerOverview(app, read, viewer, at))?.signIns ?? []
    expect(await actions(NOW)).toEqual([{ id, account: `own`, name: `Weekly kit` }])
    const admins = await viewerOverview(
      app,
      (rows, groups) => readAdminOverview(app, NOW, rows, groups),
      viewer,
      NOW,
    )
    expect(admins?.signIns).toEqual([{ id, account: `own`, name: `Weekly kit` }])
    expect((await readEngineRun(app, id, NOW, scope))?.signInAccount).toBe(`own`)
    expect((await readRunList(app, scope)).find((run) => run.id === id)?.signInAccount).toBe(`own`)
    expect(await actions(until)).toEqual([])
    // The run's project moves into the viewer's group but its account stays outside.
    await sql`UPDATE runs SET cwd = '/home/u/sync/code/shop' WHERE id = ${RUNS.notesClient.id}`
    const moved = await readEngineRun(app, RUNS.notesClient.id, NOW, scope)
    expect(moved?.id).toBe(RUNS.notesClient.id)
    expect(moved?.signInAccount).toBeUndefined()
    expect(await actions(NOW)).toEqual([{ id, account: `own`, name: `Weekly kit` }])
    await sql`UPDATE runs SET status = ${RunStatus.Done}, started_at = ${NOW},
      ended_at = ${NOW} WHERE id = ${RUNS.siteFirst.id}`
    expect(await actions(NOW)).toEqual([])
    await sql`UPDATE runs SET status = ${RunStatus.Running}, ended_at = NULL
      WHERE id = ${RUNS.siteFirst.id}`
    await sql`UPDATE engine_account_holds SET sign_in = false WHERE account = 'own'`
    expect(await actions(NOW)).toEqual([])
    expect((await readEngineRun(app, id, NOW, scope))?.signInAccount).toBeUndefined()
  })
})

Deno.test(`an operator in one group lists the runs of its projects and of its accounts' projects of no group, of both engines`, async () => {
  await withWorld(async ({ app, operator }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    expect(await listed(app, scope)).toEqual([`shop`, `notesOwn`, `oldShop`])
  })
})

Deno.test(`an administrator in one group also lists the runs of no group, never another group's`, async () => {
  await withWorld(async ({ app, admin }) => {
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    expect(await listed(app, scope)).toEqual([
      `shop`,
      `notesOwn`,
      `notesStray`,
      `oldNotes`,
      `oldShop`,
    ])
  })
})

Deno.test(`selected Runs and Spend keep unassigned work only for administrators (#2875)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    const group = await engineGroup(sql)
    const outside = await otherGroup(sql)
    const { runs, spend } = dashboardReads(app)
    const request = { filters: NO_FILTERS, since: null, limit: 50, after: null }
    for (
      const [id, role, total, cost] of [
        [operator, UserRole.OPERATOR, 3, 7_000_000],
        [admin, UserRole.ADMIN, 5, 14_000_000],
      ] as const
    ) {
      const viewer = { id, role }
      const selected = async () => [
        (await runs(request, {}, `en`, viewer, group))?.total,
        (await spend(NOW, null, viewer, group))?.todayMicros,
      ]
      expect(await selected()).toEqual([total, cost])
      expect(await runs(request, {}, `en`, viewer, outside)).toBeNull()
      expect(await spend(NOW, null, viewer, outside)).toBeNull()
      await joinEngineGroup(sql, id, outside)
      expect(await selected()).toEqual([total, cost])
    }
  })
})

Deno.test(`a blocked or deleted member lists no run`, async () => {
  await withWorld(async ({ app, operator }) => {
    expect(await listed(app, await readGroupScope(app, operator, null))).toEqual([])
  })
})

Deno.test(`the host, with no scope, lists every run`, async () => {
  await withWorld(async ({ app }) => {
    expect(await listed(app, null)).toEqual(Object.keys(RUNS))
  })
})

Deno.test(`the Runs project filter offers and counts only the projects of runs in scope`, async () => {
  await withWorld(async ({ app, operator }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    const request = { filters: NO_FILTERS, since: null, limit: 50, after: null }
    const page = await readRunPage(app, scope, request, {})
    expect(page.total).toBe(3)
    expect(page.choices.project).toEqual([`notes`, `shop`])
    expect(page.counts.project).toEqual({ notes: 1, shop: 2 })
  })
})

Deno.test(`a run's page is null for a run out of scope, of either engine, and shown for one in scope`, async () => {
  await withWorld(async ({ app, operator }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    for (
      const name of [`siteFirst`, `notesClient`, `notesStray`, `oldNotes`, `oldSite`] as Name[]
    ) {
      expect({ name, page: await readEngineRun(app, RUNS[name].id, NOW, scope) })
        .toEqual({ name, page: null })
    }
    expect((await readEngineRun(app, RUNS.notesOwn.id, NOW, scope))?.id).toBe(RUNS.notesOwn.id)
    expect((await readEngineRun(app, RUNS.oldShop.id, NOW, scope))?.id).toBe(RUNS.oldShop.id)
    expect((await readEngineRun(app, RUNS.siteFirst.id, NOW, null))?.id).toBe(RUNS.siteFirst.id)
  })
})

Deno.test(`a run's previous and next skip the runs out of scope, and are null when every neighbour is`, async () => {
  await withWorld(async ({ app, operator }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    const around = async (name: Name, of: GroupScope | null) => {
      const page = await readEngineRun(app, RUNS[name].id, NOW, of)
      return { previousId: page?.previousId, nextId: page?.nextId }
    }
    expect(await around(`notesOwn`, scope)).toEqual({
      previousId: RUNS.shop.id,
      nextId: RUNS.oldShop.id,
    })
    expect(await around(`shop`, scope)).toEqual({ previousId: null, nextId: RUNS.notesOwn.id })
    expect(await around(`oldShop`, scope)).toEqual({ previousId: RUNS.notesOwn.id, nextId: null })
    expect(await around(`notesOwn`, null)).toEqual({
      previousId: RUNS.notesClient.id,
      nextId: RUNS.notesStray.id,
    })
  })
})

/** `sql`, noting each neighbour query it runs: the call, and how many rows Postgres answered. */
function watched(sql: postgres.Sql) {
  const reads: { call: [TemplateStringsArray, ...never[]]; rows: number }[] = []
  const proxy = new Proxy(sql, {
    apply(target, self, call: [TemplateStringsArray, ...never[]]) {
      const query = Reflect.apply(target, self, call) as PromiseLike<unknown[]>
      if (call[0].raw?.join(``).includes(`(r.started_at, r.id)`)) {
        const read = { call, rows: -1 }
        reads.push(read)
        query.then((rows) => read.rows = rows.length)
      }
      return query
    },
  })
  return { sql: proxy, reads }
}

/** What the operator of G1 may open, as `readEngineRun` asks it. */
async function operatorSees({ app, operator }: World) {
  return await readRunTextScope(app, await readGroupScope(app, operator, UserRole.OPERATOR))
}

Deno.test(`a run's page fetches one row on each side when the nearest run is one its reader may open (#2229)`, async () => {
  await withWorld(async (world) => {
    const { sql, app } = world
    const jobs: string[] = []
    for (let minute = 1; minute <= 7; minute++) {
      jobs.push(await folderRun(sql, `job`, uuidV7(), minute))
    }
    const page = { id: jobs[3], startedAt: new Date(NOW.getTime() + 4 * 60_000).toISOString() }
    for (const sees of [null, await operatorSees(world)]) {
      const read = watched(app)
      expect(await readAround(read.sql, page, sees))
        .toMatchObject({ previousId: jobs[2], nextId: jobs[4] })
      expect(read.reads.map(({ rows }) => rows)).toEqual([1, 1])
    }
  })
})

Deno.test(`a run's previous and next are found past more hidden runs than one read takes, and are null when nothing beyond may be opened (#2229)`, async () => {
  await withWorld(async ({ sql, app, operator }) => {
    await sql`DELETE FROM runs`
    await sql`DELETE FROM engine_runs`
    const [low, high] = [
      `01a1cd00-0000-7000-8000-0000000000a1`,
      `01a1cd00-0000-7000-a000-000000000001`,
    ]
    const at = new Date(NOW.getTime() + 60_000)
    await folderRun(sql, `job`, low, 1)
    await folderRun(sql, `job`, high, 1)
    await sql`UPDATE runs SET started_at = ${new Date(at.getTime() + 1)} WHERE id = ${high}`
    // 400 hidden runs between them by (started_at, id): half started at the same moment as `low`,
    // half at the same moment as `high`, so only the id tells where a read broke off.
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status)
      SELECT ('01a1cd00-0000-7000-9000-' || lpad(i::text, 12, '0'))::uuid, 'digest-summary', 3,
        'opus', 'medium', '/home/u/sync/code/shop', 1, 1, 1, t, t, ${RunStatus.Done}
      FROM generate_series(1, 400) AS i,
        LATERAL (SELECT ${at}::timestamptz + ((i - 1) / 200) * interval '1 millisecond' AS t) AS s`
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    const around = async (id: string) => {
      const page = await readEngineRun(app, id, NOW, scope)
      return { previousId: page?.previousId, nextId: page?.nextId }
    }
    expect(await around(low)).toEqual({ previousId: null, nextId: high })
    expect(await around(high)).toEqual({ previousId: low, nextId: null })
    // Exactly as many runs are left as the reads so far took, and none may be opened.
    await sql`UPDATE runs SET name = 'digest-summary' WHERE id = ${low}`
    expect(await around(high)).toEqual({ previousId: null, nextId: null })
    await sql`UPDATE runs SET name = 'job' WHERE id = ${low}`
    await sql`UPDATE runs SET name = 'digest-summary' WHERE id = ${high}`
    expect(await around(low)).toEqual({ previousId: null, nextId: null })
  })
})

Deno.test(`Postgres takes only the nearest runs from the runs_by_start index to find a run's neighbours (#2229)`, async () => {
  await withWorld(async ({ sql, app }) => {
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status)
      SELECT uuidv7(), 'job', 3, 'opus', 'medium', '/work', 1, 1, 1, t, t, ${RunStatus.Done}
      FROM generate_series(1, 5000) AS i,
        LATERAL (SELECT ${NOW}::timestamptz + i * interval '1 second' AS t) AS s`
    await sql`ANALYZE runs`
    const page = { id: uuidV7(), startedAt: new Date(NOW.getTime() + 2_500_500).toISOString() }
    const read = watched(app)
    let asked = 0
    // Refuses each side's nearest run, so that the further read is explained too.
    await readAround(read.sql, page, () => ++asked % 2 === 0)
    for (const { call } of read.reads) {
      const plan = await app`EXPLAIN ANALYZE ${app(...call)}`
      const text = plan.map((row) => Object.values(row)[0]).join(`\n`)
      // 2500 runs lie on each side; a read that sorted them would take them all from the index.
      const taken = text.match(/using runs_by_start on runs .*\(actual [^)]*?rows=([\d.]+)/)?.[1]
      expect(Number(taken)).toBeLessThan(500)
    }
    expect(read.reads).toHaveLength(4)
  })
})

/**
 * A run named `name` that ended `done` in `shop`'s folder, as the engine's chat and digest runs work
 * in the Issuemill checkout: its group is G1. It costs $3 and starts `minute` minutes after
 * {@link NOW}, so after every one of {@link RUNS}.
 */
async function folderRun(
  sql: postgres.Sql,
  name: string,
  id: string = uuidV7(),
  minute = 0,
): Promise<string> {
  const startedAt = new Date(NOW.getTime() + minute * 60_000)
  await insertRun(sql, { ...RUN, id, name, cwd: `/home/u/sync/code/shop`, startedAt })
  await closeRun(sql, id, RunStatus.Done, startedAt, 3_000_000)
  await sql`UPDATE runs SET result = ${sql.json({ summary: `private` })} WHERE id = ${id}`
  return id
}

/** A new chat by `starter` about `about` with one question; answers its turn's id. */
async function question(
  sql: postgres.Sql,
  starter: number | null,
  about: string | null = null,
): Promise<string> {
  const [chat, turn] = [uuidV7(), uuidV7()]
  await sql`INSERT INTO chats (id, run_id, user_id, created_at, context)
    VALUES (${chat}, ${about}, ${starter}, ${NOW}, ${about === null ? 2 : 3})`
  await sql`INSERT INTO chat_turns (id, chat_id, text, user_id, asked_at)
    VALUES (${turn}, ${chat}, 'Why?', ${starter}, ${NOW})`
  return turn
}

/** Has `turn` answered again: its next run's id, which the turn names from now on. */
async function retry(sql: postgres.Sql, turn: string): Promise<string> {
  const next = uuidV7()
  await sql`UPDATE chat_turns SET run_id = NULL, retry_id = ${next} WHERE id = ${turn}`
  return next
}

/** Who of `world` opens run `id`: the operator, the administrator (both of G1 only) and the host. */
async function openedBy({ app, operator, admin }: World, id: string): Promise<string[]> {
  const people = [[`operator`, operator, UserRole.OPERATOR], [`admin`, admin, UserRole.ADMIN]]
  const opened: string[] = []
  for (const [name, viewer, role] of people as [string, number, UserRole][]) {
    const scope = await readGroupScope(app, viewer, role)
    if (await readEngineRun(app, id, NOW, scope, viewer)) opened.push(name)
  }
  if (await readEngineRun(app, id, NOW, null)) opened.push(`host`)
  return opened
}

Deno.test(`the run of a chat about no run opens for its starter and the host only, before and after it is linked to its question (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator } = world
    const turn = await question(sql, operator)
    await folderRun(sql, `chat`, turn)
    expect(await openedBy(world, turn)).toEqual([`operator`, `host`])
    await sql`UPDATE chat_turns SET run_id = id WHERE id = ${turn}`
    expect(await openedBy(world, turn)).toEqual([`operator`, `host`])
  })
})

Deno.test(`after a retry, the first attempt's run and the new one open for the chat's starter and the host only (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator } = world
    const turn = await question(sql, operator)
    await folderRun(sql, `chat`, turn)
    const second = await folderRun(sql, `chat`, await retry(sql, turn))
    expect(await openedBy(world, turn)).toEqual([`operator`, `host`])
    expect(await openedBy(world, second)).toEqual([`operator`, `host`])
  })
})

Deno.test(`a chat run no question names any more, as the middle attempt of two retries, opens for the host only (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator } = world
    const turn = await question(sql, operator)
    const middle = await folderRun(sql, `chat`, await retry(sql, turn))
    await retry(sql, turn)
    expect(await openedBy(world, middle)).toEqual([`host`])
  })
})

Deno.test(`the run of a chat about a run opens for those who may open that run (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator } = world
    const visible = await folderRun(sql, `chat`, await question(sql, operator, RUNS.shop.id))
    expect(await openedBy(world, visible)).toEqual([`operator`, `admin`, `host`])
    const unseen = await folderRun(sql, `chat`, await question(sql, operator, RUNS.siteFirst.id))
    expect(await openedBy(world, unseen)).toEqual([`host`])
    // A chat about the run of a private chat is as private, whoever asks.
    const secret = await folderRun(sql, `chat`, await question(sql, operator))
    const about = await folderRun(sql, `chat`, await question(sql, operator, secret))
    expect(await openedBy(world, about)).toEqual([`operator`, `host`])
  })
})

Deno.test(`the run of a chat that asks about that same run opens for the host only (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator } = world
    const id = await folderRun(sql, `chat`)
    await sql`UPDATE chat_turns SET run_id = ${id} WHERE id = ${await question(sql, operator, id)}`
    expect(await openedBy(world, id)).toEqual([`host`])
  })
})

Deno.test(`once its starter is deleted, a chat's run opens for the host only, or for those who may open the run it is about, and no chat's run opens for a reader without an id (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, app, operator } = world
    const gone = await folderRun(sql, `chat`, await question(sql, null))
    const goneAbout = await folderRun(sql, `chat`, await question(sql, null, RUNS.shop.id))
    expect(await openedBy(world, gone)).toEqual([`host`])
    expect(await openedBy(world, goneAbout)).toEqual(await openedBy(world, RUNS.shop.id))
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    for (const about of [null, RUNS.shop.id]) {
      const id = await folderRun(sql, `chat`, await question(sql, operator, about))
      expect(await readEngineRun(app, id, NOW, scope)).toBe(null)
    }
  })
})

Deno.test(`the digest's summary run, of either engine, opens only for an administrator in every group and the host (#2235)`, async () => {
  await withWorld(async (world) => {
    const { sql, operator, admin } = world
    const digests = [await folderRun(sql, `digest-summary`), RUNS.oldShop.id]
    await sql`UPDATE engine_runs SET name = 'digest-summary' WHERE id = ${RUNS.oldShop.id}`
    for (const id of digests) expect(await openedBy(world, id)).toEqual([`host`])
    for (const person of [operator, admin]) {
      await joinEngineGroup(sql, person, await otherGroup(sql))
    }
    for (const id of digests) expect(await openedBy(world, id)).toEqual([`admin`, `host`])
  })
})

Deno.test(`a run's previous and next skip another person's chat run and the digest's summary run (#2235)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    const first = await folderRun(sql, `job`, uuidV7(), 1)
    const secret = await folderRun(sql, `chat`, await question(sql, admin), 2)
    const digest = await folderRun(sql, `digest-summary`, uuidV7(), 3)
    const last = await folderRun(sql, `job`, uuidV7(), 4)
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    expect((await readEngineRun(app, first, NOW, scope, operator))?.nextId).toBe(last)
    expect((await readEngineRun(app, last, NOW, scope, operator))?.previousId).toBe(first)
    expect((await readEngineRun(app, first, NOW, null))?.nextId).toBe(secret)
    expect((await readEngineRun(app, last, NOW, null))?.previousId).toBe(digest)
  })
})

Deno.test(`the Runs list and Spend keep the runs whose page the reader may not open, with their cost (#2235)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    const before = (await readEngineSpend(app, NOW, null, scope)).todayMicros
    const hidden = [
      await folderRun(sql, `digest-summary`),
      await folderRun(sql, `chat`, await question(sql, admin)),
    ]
    const rows = (await readRunList(app, scope)).filter((run) => hidden.includes(run.id))
    expect(rows.map((run) => run.costMicros)).toEqual([3_000_000, 3_000_000])
    expect((await readEngineSpend(app, NOW, null, scope)).todayMicros).toBe(before + 6_000_000)
  })
})

/** Issues of G1's `shop`, G2's `site` and `notes` of no group, in the text and lists of every run. */
const NAMED = `acme/shop#5, acme/site#6, https://github.com/acme/site/pull/7#issuecomment-1, site#8`
const HIDDEN = `another group's issue`
const CUT = `acme/shop#5, ${HIDDEN}, ${HIDDEN}, ${HIDDEN}`

/** Makes {@link RUNS}' `shop` and `oldShop` name issues of G2 everywhere a run's page shows any. */
async function nameOtherGroups(sql: postgres.Sql): Promise<void> {
  const result = sql.json({
    summary: NAMED,
    prs: [`https://github.com/acme/site/pull/7`, `https://github.com/acme/shop/pull/5`],
    needs_owner: NAMED,
    injection: NAMED,
    noticed: [NAMED],
    alert: NAMED,
    good_news: NAMED,
    handoff: NAMED,
    waits_on: [`acme/site#6`, `acme/shop#5`],
    order: [`acme/shop#5`, `acme/site#6`],
    relations: [
      { from: `acme/shop#1`, to: `acme/site#6`, kind: `blocked_by`, reason: `hidden` },
      { from: `acme/shop#1`, to: `acme/shop#5`, kind: `related`, reason: NAMED },
    ],
  })
  const { shop, oldShop, oldSite } = RUNS
  await sql`UPDATE runs SET result = ${result}, name = ${NAMED}, activity = ${NAMED}
    WHERE id = ${shop.id}`
  await sql`UPDATE engine_runs SET result = ${result}, name = ${NAMED}, activity = ${NAMED},
    parent = ${oldSite.id} WHERE id = ${oldShop.id}`
  for (const issue of [shop.issue, oldShop.issue]) {
    for (const to of [`acme/site#6`, `acme/shop#5`]) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
        VALUES (${issue}, ${to}, 'blocked_by', true, ${NOW})`
    }
  }
  for (const [i, kind] of [RunEventKind.Note, RunEventKind.MessageRequest].entries()) {
    await sql`INSERT INTO run_events (id, run_id, at, kind, detail)
      VALUES (${`01a1cd00-0000-7000-8000-00000000010${i}`}, ${shop.id}, ${NOW}, ${kind}, ${NAMED})`
  }
  await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
    VALUES (1, ${oldShop.id}, ${NOW}, 'note', ${NAMED})`
  await sql`INSERT INTO engine_lessons (id, run_id, at, kind, detail)
    VALUES ('01a1cd00-0000-7000-8000-000000000110', ${oldShop.id}, ${NOW}, 'slow', ${NAMED})`
  await sql`INSERT INTO asks (id, project, issue, run_id, source, kind, question, context, created_at)
    VALUES ('01a1cd00-0000-7000-8000-000000000120', 'shop', ${shop.issue}, ${shop.id},
      ${`run:${shop.id}`}, 'action', ${NAMED}, ${NAMED}, ${NOW})`
}

Deno.test(`a run's page names no issue of a group its reader is not in, for a run of either engine (#2045)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    await nameOtherGroups(sql)
    for (const [id, role] of [[operator, UserRole.OPERATOR], [admin, UserRole.ADMIN]] as const) {
      const scope = await readGroupScope(app, id, role)
      const own = await readEngineRun(app, RUNS.shop.id, NOW, scope)
      const old = await readEngineRun(app, RUNS.oldShop.id, NOW, scope)
      for (const page of [own, old]) {
        expect(page).toMatchObject({
          name: CUT,
          activity: CUT,
          links: [{ issue: `acme/shop#5` }],
          report: {
            summary: CUT,
            needsOwner: CUT,
            injection: CUT,
            noticed: [CUT],
            alert: CUT,
            goodNews: CUT,
            handoff: CUT,
            prs: [`https://github.com/acme/shop/pull/5`],
            waitsOn: [`acme/shop#5`],
            order: [`acme/shop#5`],
            relations: [{ to: `acme/shop#5`, reason: CUT }],
          },
        })
        expect(JSON.stringify(page)).not.toContain(`site`)
      }
      expect(own).toMatchObject({
        events: [{ detail: CUT }],
        messages: [{ text: CUT }],
        needsYou: [{ title: CUT, reason: CUT }],
      })
      expect(old).toMatchObject({
        events: [{ detail: CUT }],
        lessons: [{ detail: CUT }],
        parent: { id: RUNS.oldSite.id, issue: null },
      })
    }
  })
})

Deno.test(`an administrator in every group reads the host's page of each run, which names every issue (#2045)`, async () => {
  await withWorld(async ({ sql, app, admin }) => {
    await nameOtherGroups(sql)
    await joinEngineGroup(sql, admin, await otherGroup(sql))
    const scope = await readGroupScope(app, admin, UserRole.ADMIN)
    for (const { id } of Object.values(RUNS)) {
      expect(await readEngineRun(app, id, NOW, scope)).toEqual(
        await readEngineRun(app, id, NOW, null),
      )
    }
    const host = await readEngineRun(app, RUNS.shop.id, NOW, null)
    expect(host).toMatchObject({ name: NAMED, report: { waitsOn: [`acme/site#6`, `acme/shop#5`] } })
    expect(host?.links).toHaveLength(2)
  })
})

Deno.test(`a run of a project of no group keeps its own project's issues for an operator who sees it through its account (#2045)`, async () => {
  await withWorld(async ({ sql, app, operator }) => {
    const { id, issue } = RUNS.notesOwn
    const result = {
      summary: `${issue} after acme/notes#9 and acme/site#6`,
      waits_on: [`acme/notes#9`],
    }
    await sql`UPDATE runs SET result = ${sql.json(result)} WHERE id = ${id}`
    await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
      VALUES (${issue}, 'acme/notes#9', 'related', true, ${NOW})`
    const scope = await readGroupScope(app, operator, UserRole.OPERATOR)
    expect(await readEngineRun(app, id, NOW, scope)).toMatchObject({
      issue,
      links: [{ issue: `acme/notes#9` }],
      report: { summary: `${issue} after acme/notes#9 and ${HIDDEN}`, waitsOn: [`acme/notes#9`] },
    })
  })
})

Deno.test(`GET /engine/runs/:id answers 404 RUN_NOT_FOUND to an operator for another group's run, and names none of its issues`, async () => {
  await withWorld(async ({ sql, app, operator }) => {
    await nameOtherGroups(sql)
    const unused = () => Promise.reject(new Error(`not read here`))
    const route = createEngineRoute({
      auth: testSessionGuards(),
      mutationGuards: testMutationGuards,
      limit: async (_c, next) => await next(),
      now: () => NOW,
      run: async (id, now, viewer) =>
        readEngineRun(app, id, now, await readGroupScope(app, viewer.id, viewer.role)),
      quota: unused,
      runs: unused,
      runCursor: { encode: unused, decode: unused },
      chat: unused,
      chats: unused,
      overview: unused,
      project: unused,
      projects: unused,
      spend: unused,
      checkProject: unused,
      digests: unused,
      digest: unused,
      weeklyList: unused,
      weekly: unused,
      pushes: unused,
      chatImagesFull: unused,
      stripChatImage: unused,
      keepChatImage: unused,
      chatImage: unused,
      deleteChatImage: unused,
      dictate: null,
      roleOf: unused,
    })
    const auth = buildAuthData({ user: { id: operator, role: UserRole.OPERATOR } })
    const mounted = mountRoute(`/engine`, route, auth)
    const get = (id: string) =>
      mounted.request(`${API_URL}/engine/runs/${id}`, { headers: sameOriginHeaders })

    const hidden = await get(RUNS.siteFirst.id)
    expect(hidden.status).toBe(404)
    expect((await hidden.json()).error.message).toBe(RUN_NOT_FOUND)
    const shown = await get(RUNS.shop.id)
    expect(shown.status).toBe(200)
    const body = await shown.text()
    expect(body).toContain(HIDDEN)
    expect(body).not.toContain(`site`)
  })
})

Deno.test(`the admin app answers a private chat's run to its starter, and the 404 of a missing run to anyone else (#2235)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    const run = await folderRun(sql, `chat`, await question(sql, admin))
    const routes = engineAdminModule.routes({
      sql: app,
      limit: (async (_c, next) => await next()) satisfies MiddlewareHandler<APIContext>,
      now: () => NOW,
    } as Partial<AdminModuleContext> as AdminModuleContext)
    const status = async (id: number, role: UserRole) => {
      const mounted = new Hono<APIContext>()
        .use(async (c, next) => {
          c.set(`auth`, buildAuthData({ user: { id, role } }))
          await next()
        })
        .route(`/`, routes)
      return (await mounted.request(`/engine/runs/${run}`)).status
    }
    expect([await status(admin, UserRole.ADMIN), await status(operator, UserRole.OPERATOR)])
      .toEqual([200, 404])
  })
})

Deno.test(`the admin app answers an operator and an administrator the main app's read of each run, and the 404 of a missing run for another group's (#1975), naming none of its issues (#2045)`, async () => {
  await withWorld(async ({ sql, app, operator, admin }) => {
    await nameOtherGroups(sql)
    const routes = engineAdminModule.routes({
      sql: app,
      limit: (async (_c, next) => await next()) satisfies MiddlewareHandler<APIContext>,
      now: () => NOW,
    } as Partial<AdminModuleContext> as AdminModuleContext)
    const shown: Record<string, Name[]> = {}
    for (const [id, role] of [[operator, UserRole.OPERATOR], [admin, UserRole.ADMIN]] as const) {
      const mounted = new Hono<APIContext>()
        .use(async (c, next) => {
          c.set(`auth`, buildAuthData({ user: { id, role } }))
          await next()
        })
        .route(`/`, routes)
      const get = async (run: string) => {
        const response = await mounted.request(`/engine/runs/${run}`)
        return { status: response.status, body: await response.json() }
      }
      const missing = await get(`01a1cd00-0000-7000-8000-0000000000ff`)
      expect(missing).toMatchObject({ status: 404, body: { error: { message: RUN_NOT_FOUND } } })
      const scope = await readGroupScope(app, id, role)
      const names: Name[] = shown[role] = []
      for (const name of Object.keys(RUNS) as Name[]) {
        const page = await readEngineRun(app, RUNS[name].id, NOW, scope)
        const answer = page ? { status: 200, body: JSON.parse(JSON.stringify(page)) } : missing
        const got = await get(RUNS[name].id)
        expect({ name, ...got }).toEqual({ name, ...answer })
        expect(JSON.stringify(got)).not.toContain(`site`)
        if (page) names.push(name)
      }
    }
    expect(shown).toEqual({
      [UserRole.OPERATOR]: [`shop`, `notesOwn`, `oldShop`],
      [UserRole.ADMIN]: [`shop`, `notesOwn`, `notesStray`, `oldNotes`, `oldShop`],
    })
  })
})
