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
import { RunStatus } from "@server/engine-runs/run.ts"
import { readRunList, readRunPage } from "@server/engine-overview/runs.ts"
import { readEngineRun } from "@server/engine-run/read-run.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { type GroupScope, readGroupScope } from "@server/engine-settings/groups.ts"
import { Hono, type MiddlewareHandler } from "hono"
import type { APIContext } from "../../apps/api/_types.ts"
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

Deno.test(`GET /engine/runs/:id answers 404 RUN_NOT_FOUND to an operator for another group's run`, async () => {
  await withWorld(async ({ app, operator }) => {
    const unused = () => Promise.reject(new Error(`not read here`))
    const route = createEngineRoute({
      auth: testSessionGuards(),
      mutationGuards: testMutationGuards,
      limit: async (_c, next) => await next(),
      now: () => NOW,
      run: async (id, now, viewer) =>
        readEngineRun(app, id, now, await readGroupScope(app, viewer.id, viewer.role)),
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
    expect((await get(RUNS.shop.id)).status).toBe(200)
  })
})

Deno.test(`the admin app answers an operator and an administrator the main app's read of each run, and the 404 of a missing run for another group's (#1975)`, async () => {
  await withWorld(async ({ app, operator, admin }) => {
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
        expect({ name, ...await get(RUNS[name].id) }).toEqual({ name, ...answer })
        if (page) names.push(name)
      }
    }
    expect(shown).toEqual({
      [UserRole.OPERATOR]: [`shop`, `notesOwn`, `oldShop`],
      [UserRole.ADMIN]: [`shop`, `notesOwn`, `notesStray`, `oldNotes`, `oldShop`],
    })
  })
})
