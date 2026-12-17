import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import type { DatabaseSync } from "node:sqlite"
import { UserRole } from "@domain/identity"
import { ENGINE_ERROR_MESSAGES, PROJECT_ADDED_EVENT, Provider, RunMode } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { PLAN_ORDER_MAX } from "@server/engine-overview/plan-orders.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { recordCheckouts } from "@server/engine-mirror/checkouts.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import { checkProject } from "@server/engine-overview/check-project.ts"
import { addProject } from "@server/engine-settings/add-project.ts"
import { saveOfferedAccounts } from "@server/engine-settings/account.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { createEngineRoute } from "../../apps/api/routes/engine.ts"
import { buildAuthData } from "../../apps/api/_testing/fake-auth.ts"
import {
  API_URL,
  crossSiteHeaders,
  mountRoute,
  sameOriginHeaders,
  sameOriginWithoutCookieHeaders,
  testMutationGuards,
  testSessionGuards,
} from "../../apps/api/_testing/mutation-requests.ts"
import { type EngineCallOptions, engineCalls } from "./engine-calls.ts"
import { applyMigrations } from "./migrations.ts"
import { accountInGroup, engineGroup, joinEngineGroup, otherGroup } from "./engine-groups.ts"

/**
 * "Add project" (docs/engine-projects.md) through `engine.project.add` and the check route on a real Postgres with every
 * migration applied: what an add writes, what each refusal leaves untouched, who may add, and that
 * the old engine's data stays as it was. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

/** Runs `body` on a fresh schema: `sql` as the mirror connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_projects_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    // The host has a sign-in for these two, as the dispatcher records it.
    const claude = (account: string) => ({ account, provider: Provider.Claude })
    await saveOfferedAccounts(sql, [claude(`personal`), claude(`neatsoft`)], NOW)
    for (const name of [`personal`, `neatsoft`]) await accountInGroup(sql, name)
    await body(sql, app, schema)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A signed-in account of `role`, as the users table holds it. */
async function account(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${role} FROM auth_user RETURNING id`
  await joinEngineGroup(sql, id)
  return id
}

/** An administrator who is a member of the {@link otherGroup} only. */
async function outsider(sql: postgres.Sql): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Outsider', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  await joinEngineGroup(sql, id, await otherGroup(sql))
  return id
}

/** The API's engine route on `app`, signed in as `userId` with `role`, or signed out. */
function api(app: postgres.Sql, who: { id: number; role: UserRole } | null) {
  const route = createEngineRoute({
    auth: testSessionGuards(),
    mutationGuards: testMutationGuards,
    limit: async (_c, next) => await next(),
    chat: () => Promise.reject(new Error(`not read here`)),
    chats: () => Promise.reject(new Error(`not read here`)),
    now: () => NOW,
    overview: () => Promise.reject(new Error(`not read here`)),
    project: () => Promise.reject(new Error(`not read here`)),
    run: () => Promise.reject(new Error(`not read here`)),
    runs: () => Promise.reject(new Error(`not read here`)),
    runCursor: {
      encode: () => Promise.reject(new Error(`not read here`)),
      decode: () => Promise.reject(new Error(`not read here`)),
    },
    projects: () => Promise.reject(new Error(`not read here`)),
    spend: () => Promise.reject(new Error(`not read here`)),
    checkProject: (name) => checkProject(app, name),
    digests: () => Promise.reject(new Error(`not read here`)),
    digest: () => Promise.reject(new Error(`not read here`)),
    pushes: () => Promise.reject(new Error(`not read here`)),
    stripChatImage: () => Promise.reject(new Error(`not read here`)),
    keepChatImage: () => Promise.reject(new Error(`not read here`)),
    chatImage: () => Promise.reject(new Error(`not read here`)),
    deleteChatImage: () => Promise.reject(new Error(`not read here`)),
    roleOf: () => Promise.resolve(who?.role ?? null),
  })
  const auth = who ? buildAuthData({ user: { id: who.id, role: who.role } }) : null
  const mounted = mountRoute(`/engine`, route, auth)
  const call = engineCalls(app, who?.id ?? null, () => NOW)
  return {
    add: (payload: unknown, options?: EngineCallOptions) =>
      call(`engine.project.add`, payload, options),
    check: (name: string) =>
      mounted.request(`${API_URL}/engine/projects/${name}/check`, { headers: sameOriginHeaders }),
  }
}

const body = (name: string, account = `neatsoft`) => ({ name, account })

/** Everything an add may write, to compare before and after a refusal. */
async function written(sql: postgres.Sql) {
  return {
    added: await sql`SELECT name, repo, added_by FROM projects_added ORDER BY name`,
    accounts: await sql`SELECT project, account FROM project_accounts ORDER BY project`,
    audit: await sql`SELECT event_kind, details FROM audit_events ORDER BY id`,
    projects: await sql`SELECT name FROM engine_projects ORDER BY name`,
    limits: await sql`SELECT project FROM engine_project_limits ORDER BY project`,
  }
}

/** Every row of every table of the old engine's file, to show it did not change. */
function snapshot(db: DatabaseSync): Record<string, unknown[]> {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
    .all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
  )
}

/** The old engine with `seed` registered, mirrored into `sql`. */
async function mirroredSeed(sql: postgres.Sql): Promise<DatabaseSync> {
  const db = createOldEngine()
  insertRow(db, `projects`, {
    name: `seed`,
    repo: `spy4x/seed`,
    added_at: `2026-11-07T22:17:41.362Z`,
    position: 1,
  })
  insertRow(db, `project_limits`, {
    project: `seed`,
    max_leads: 1,
    updated_at: `2026-11-11T20:40:51.725Z`,
  })
  const result = await mirrorEngine(db, sql)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return db
}

Deno.test(`an administrator adds a repository with a checkout, at lead limit 0, with its audit row`, async () => {
  await withSchema(async (sql, app, schema) => {
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`, `seed`], NOW)
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      max: 1,
      onnotice: () => {},
    })
    const notices: string[] = []
    try {
      // Only this schema's hints: integration files running in parallel announce on the same channel.
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
        if (JSON.parse(payload).schema === schema) notices.push(payload)
      })
      const response = await api(app, { id: admin, role: UserRole.ADMIN }).add(
        body(`shop`),
      )

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        name: `shop`,
        repo: `acme/shop`,
        account: `neatsoft`,
      })
      expect(await sql`SELECT name, repo, added_by FROM projects_added`).toEqual([
        { name: `shop`, repo: `acme/shop`, added_by: admin },
      ])
      expect(await sql`SELECT project, account, updated_by FROM project_accounts`).toEqual([
        { project: `shop`, account: `neatsoft`, updated_by: admin },
      ])
      expect(
        await sql`
          SELECT event_kind, actor_user_id, request_id, entity_type, details FROM audit_events`,
      ).toEqual([{
        event_kind: PROJECT_ADDED_EVENT,
        actor_user_id: admin,
        request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        entity_type: `project`,
        details: {
          name: `shop`,
          repo: `acme/shop`,
          account: `neatsoft`,
          group: await engineGroup(sql),
        },
      }])
      // No lead limit row: the lead plans nothing there until one is set.
      expect(await sql`SELECT * FROM engine_project_limits`).toEqual([])
      expect(await readProjectNames(app)).toContain(`shop`)
      const deadline = Date.now() + 5000
      while (notices.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(notices.map((payload) => JSON.parse(payload))).toEqual([{ changed: 1, schema }])
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})

Deno.test(`a name the old engine registered answers 409 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await mirroredSeed(sql)
    await recordCheckouts(sql, [`seed`], NOW)
    const before = await written(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    const response = await client.add(body(`seed`))
    expect(response.status).toBe(409)
    expect((await response.json()).error.reason).toBe(`PROJECT_EXISTS`)
    expect(await written(sql)).toEqual(before)
    expect(await (await client.check(`seed`)).json()).toEqual({ name: `seed`, state: `exists` })
  })
})

Deno.test(`an administrator outside a project's group learns from the check and the add only that its name is taken, as a member does`, async () => {
  await withSchema(async (sql, app) => {
    const member = await account(sql, UserRole.ADMIN)
    const other = await outsider(sql)
    await recordCheckouts(sql, [`shop`], NOW)
    expect((await api(app, { id: member, role: UserRole.ADMIN }).add(body(`shop`))).status).toBe(
      200,
    )
    const before = await written(sql)

    const answers = []
    for (const id of [member, other]) {
      const client = api(app, { id, role: UserRole.ADMIN })
      const check = await client.check(`shop`)
      const add = await client.add(body(`shop`))
      const { message, reason } = (await add.json()).error
      answers.push({
        check: [check.status, await check.json()],
        add: [add.status, message, reason],
      })
    }
    expect(answers[0].check).toEqual([200, { name: `shop`, state: `exists` }])
    expect(answers[0].add).toEqual([409, ENGINE_ERROR_MESSAGES.PROJECT_EXISTS, `PROJECT_EXISTS`])
    expect(answers[1]).toEqual(answers[0])
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`a name added here checks as a project, the same key replays its add, and a new add answers 409, keeping one row`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`], NOW)
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    const first = await client.add(body(`shop`), { key: `add-retry` })
    expect(first.status).toBe(200)
    // The same key again replays the first answer and adds nothing.
    const replayed = await client.add(body(`shop`), { key: `add-retry` })
    expect(replayed.status).toBe(200)
    expect(await replayed.json()).toEqual(await first.json())
    expect(await (await client.check(`shop`)).json()).toEqual({
      name: `shop`,
      state: `exists`,
    })
    const before = await written(sql)
    const again = await client.add(body(`shop`))
    expect(again.status).toBe(409)
    expect((await again.json()).error.reason).toBe(`PROJECT_EXISTS`)
    expect(await written(sql)).toEqual(before)
    expect(before.audit).toHaveLength(1)
  })
})

Deno.test(`two adds of one name at once add it once`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`], NOW)
    const actor = { userId: admin, requestId: null }

    const outcomes = await Promise.all([
      addProject(app, `shop`, `personal`, actor, null),
      addProject(app, `shop`, `personal`, actor, null),
      addProject(app, `shop`, `personal`, actor, null),
    ])
    expect(outcomes.toSorted()).toEqual([`added`, `exists`, `exists`])
    expect((await written(sql)).audit).toHaveLength(1)
  })
})

Deno.test(`a bad name, a name with no checkout, or an account with no sign-in answers 400 and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`], NOW)
    const before = await written(sql)
    const client = api(app, { id: admin, role: UserRole.ADMIN })

    for (
      const bad of [body(`..`), body(`-rf`), body(`acme/shop`), { name: `shop`, x: 1 }]
    ) {
      const response = await client.add(bad)
      expect(response.status, JSON.stringify(bad)).toBe(400)
      expect((await response.json()).error.reason, JSON.stringify(bad)).toBe(`PROJECT_NAME_INVALID`)
    }
    const unsigned = await client.add(body(`shop`, `client`))
    expect(unsigned.status).toBe(400)
    expect((await unsigned.json()).error.reason).toBe(`ACCOUNT_NOT_SIGNED_IN`)
    const noAccount = await client.add({ name: `shop` })
    expect(noAccount.status).toBe(400)
    expect((await noAccount.json()).error.reason).toBe(`ACCOUNT_INVALID`)
    const missing = await client.add(body(`ghost`))
    expect(missing.status).toBe(400)
    expect((await missing.json()).error.reason).toBe(`PROJECT_NO_CHECKOUT`)
    expect(await (await client.check(`ghost`)).json()).toEqual({
      name: `ghost`,
      state: `no_checkout`,
    })
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`below administrator, cross-site or signed out, an add is refused and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const viewer = await account(sql, UserRole.VIEWER)
    const operator = await account(sql, UserRole.OPERATOR)
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`], NOW)
    const before = await written(sql)

    const asViewer = await api(app, { id: viewer, role: UserRole.VIEWER }).add(body(`shop`))
    expect(asViewer.status).toBe(403)
    const asOperator = await api(app, { id: operator, role: UserRole.OPERATOR }).add(
      body(`shop`),
    )
    expect(asOperator.status).toBe(403)
    const crossSite = await api(app, { id: admin, role: UserRole.ADMIN })
      .add(body(`shop`), { headers: crossSiteHeaders })
    expect(crossSite.status).toBe(403)
    const noOrigin = await api(app, { id: admin, role: UserRole.ADMIN })
      .add(body(`shop`), {
        headers: { "content-type": `application/json`, cookie: `sessionIdToken=1:t` },
      })
    expect(noOrigin.status).toBe(403)
    const signedOut = await api(app, null)
      .add(body(`shop`), { headers: sameOriginWithoutCookieHeaders })
    expect(signedOut.status).toBe(401)
    expect(await written(sql)).toEqual(before)
  })
})

Deno.test(`an add leaves the old engine's file and its mirrored registry as they were`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    const db = await mirroredSeed(sql)
    await recordCheckouts(sql, [`seed`, `shop`], NOW)
    const file = snapshot(db)
    const registry = await sql`SELECT * FROM engine_projects ORDER BY name`
    const limits = await sql`SELECT * FROM engine_project_limits ORDER BY project`

    const response = await api(app, { id: admin, role: UserRole.ADMIN }).add(body(`shop`))
    expect(response.status).toBe(200)
    expect(snapshot(db)).toEqual(file)
    expect(await sql`SELECT * FROM engine_projects ORDER BY name`).toEqual(registry)
    expect(await sql`SELECT * FROM engine_project_limits ORDER BY project`).toEqual(limits)

    // The next mirror pass keeps the added project: it writes only the engine_ tables.
    const pass = await mirrorEngine(db, sql)
    expect(pass.success).toBe(true)
    expect(await sql`SELECT name FROM projects_added`).toEqual([{ name: `shop` }])
    expect(await readProjectNames(app)).toEqual([`seed`, `shop`])
    db.close()
  })
})

Deno.test(`the checkouts replace the last list, and the same list twice changes nothing`, async () => {
  await withSchema(async (sql) => {
    expect(await recordCheckouts(sql, [`shop`, `seed`], NOW)).toEqual({
      checkouts: 2,
      inserted: 2,
      deleted: 0,
    })
    const later = new Date(NOW.getTime() + 60_000)
    expect(await recordCheckouts(sql, [`seed`, `zond`], later)).toEqual({
      checkouts: 2,
      inserted: 1,
      deleted: 1,
    })
    expect(await sql`SELECT name, seen_at FROM engine_checkouts ORDER BY name`).toEqual([
      { name: `seed`, seen_at: later },
      { name: `zond`, seen_at: later },
    ])
    expect(await recordCheckouts(sql, [`seed`, `zond`], later)).toEqual({
      checkouts: 2,
      inserted: 0,
      deleted: 0,
    })
    expect(await recordCheckouts(sql, [], later)).toEqual({ checkouts: 0, inserted: 0, deleted: 2 })
  })
})

Deno.test(`the projects read carries the priorities a set saved`, async () => {
  await withSchema(async (sql, app) => {
    const admin = await account(sql, UserRole.ADMIN)
    await recordCheckouts(sql, [`shop`, `seed`], NOW)
    const client = api(app, { id: admin, role: UserRole.ADMIN })
    for (const name of [`shop`, `seed`]) expect((await client.add(body(name))).status).toBe(200)
    const before = (await readProjectList(app, NOW)).priorities
    expect(before).toEqual({
      order: [`seed`, `shop`],
      weights: { shop: 1, seed: 1 },
      focus: [],
      mode: `share`,
      waitHours: 6,
    })
    const value = { ...before!, order: [`seed`, `shop`], focus: [`shop`] }

    const set = await engineCalls(app, admin, () => NOW)(`engine.priorities.set`, {
      value,
      expected: before,
    })

    expect(set.status, JSON.stringify(await set.json())).toBe(200)
    expect((await readProjectList(app, NOW)).priorities).toEqual(value)
  })
})

/** A planning run's row, as the starter names it: `plan <repo>`; done by default. */
async function planRun(
  sql: postgres.Sql,
  repo: string,
  endedAt: string,
  result: unknown,
  over: { status?: RunStatus; mode?: RunMode } = {},
): Promise<string> {
  const id = uuidV7()
  const status = over.status ?? RunStatus.Done
  // A running run has no end yet; `endedAt` is then when it started.
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result)
    VALUES (${id}, ${`plan ${repo}`}, ${over.mode ?? RunMode.Plan}, 'opus', 'medium',
      '/home/u/sync/code', 600, 1000000, 10, ${endedAt},
      ${status === RunStatus.Running ? null : endedAt}, ${status},
      ${sql.json(result as postgres.JSONValue)})`
  return id
}

/** The planning orders the projects read carries, as the API's connection reads them. */
const plans = async (app: postgres.Sql) => (await readProjectList(app, NOW)).plans

Deno.test(`the projects read carries no planning order when no planning run ended`, async () => {
  await withSchema(async (_sql, app) => {
    expect(await plans(app)).toEqual([])
  })
})

Deno.test(`the projects read carries only a repository's newest done planning run`, async () => {
  await withSchema(async (sql, app) => {
    await planRun(sql, `acme/shop`, `2026-11-12T08:00:00.000Z`, { order: [`acme/shop#1`] })
    const newer = await planRun(sql, `acme/shop`, `2026-11-13T08:00:00.000Z`, {
      order: [`acme/shop#2`, `acme/shop#1`],
    })
    expect(await plans(app)).toEqual([{
      repo: `acme/shop`,
      runId: newer,
      endedAt: `2026-11-13T08:00:00.000Z`,
      order: [`acme/shop#2`, `acme/shop#1`],
    }])
  })
})

Deno.test(`the projects read skips a newer planning run that did not end done`, async () => {
  await withSchema(async (sql, app) => {
    const done = await planRun(sql, `acme/shop`, `2026-11-11T08:00:00.000Z`, {
      order: [`acme/shop#1`],
    })
    await planRun(sql, `acme/shop`, `2026-11-12T08:00:00.000Z`, { order: [`acme/shop#2`] }, {
      status: RunStatus.Failed,
    })
    await planRun(sql, `acme/shop`, `2026-11-13T08:00:00.000Z`, { order: [`acme/shop#3`] }, {
      status: RunStatus.Running,
    })
    expect((await plans(app))?.map((plan) => plan.runId)).toEqual([done])
  })
})

Deno.test(`the projects read skips a done planning run whose answer has no order list`, async () => {
  await withSchema(async (sql, app) => {
    const valid = await planRun(sql, `acme/shop`, `2026-11-11T08:00:00.000Z`, {
      order: [`acme/shop#1`],
    })
    await planRun(sql, `acme/shop`, `2026-11-12T08:00:00.000Z`, { order: `acme/shop#2` })
    await planRun(sql, `acme/shop`, `2026-11-13T08:00:00.000Z`, { relations: [] })
    await planRun(sql, `acme/seed`, `2026-11-13T08:00:00.000Z`, { order: { first: 1 } })
    await planRun(sql, `acme/seed`, `2026-11-13T09:00:00.000Z`, null)
    expect((await plans(app))?.map((plan) => plan.runId)).toEqual([valid])
  })
})

Deno.test(`the projects read keeps only well-formed issue refs of an order, each once, at most ${PLAN_ORDER_MAX}`, async () => {
  await withSchema(async (sql, app) => {
    const many = Array.from({ length: PLAN_ORDER_MAX + 50 }, (_, n) => `acme/shop#${n + 10}`)
    await planRun(sql, `acme/shop`, `2026-11-13T08:00:00.000Z`, {
      order: [
        `acme/shop#2`,
        7,
        null,
        { ref: `acme/shop#3` },
        `shop#4`,
        `acme/shop#5 and more`,
        `<img src=x>`,
        `acme/shop#1`,
        `acme/shop#2`,
        ...many,
      ],
    })
    const [plan] = (await plans(app)) ?? []
    expect(plan.order.length).toBe(PLAN_ORDER_MAX)
    expect(plan.order.slice(0, 3)).toEqual([`acme/shop#2`, `acme/shop#1`, `acme/shop#10`])
    expect(plan.order.at(-1)).toBe(`acme/shop#${PLAN_ORDER_MAX + 7}`)
  })
})

Deno.test(`the projects read lists every repository's planning order, newest run first`, async () => {
  await withSchema(async (sql, app) => {
    const shop = await planRun(sql, `acme/shop`, `2026-11-12T08:00:00.000Z`, { order: [] })
    const seed = await planRun(sql, `acme/seed`, `2026-11-13T08:00:00.000Z`, {
      order: [`acme/seed#4`],
    })
    expect(await plans(app)).toEqual([
      {
        repo: `acme/seed`,
        runId: seed,
        endedAt: `2026-11-13T08:00:00.000Z`,
        order: [`acme/seed#4`],
      },
      { repo: `acme/shop`, runId: shop, endedAt: `2026-11-12T08:00:00.000Z`, order: [] },
    ])
    // The mirror's connection, without the API's camel case, reads the same.
    expect((await readProjectList(sql, NOW)).plans).toEqual(await plans(app))
  })
})

Deno.test(`the projects read ignores a run of another mode named like a planning run`, async () => {
  await withSchema(async (sql, app) => {
    await planRun(sql, `acme/shop`, `2026-11-13T08:00:00.000Z`, { order: [`acme/shop#1`] }, {
      mode: RunMode.Lead,
    })
    expect(await plans(app)).toEqual([])
  })
})
