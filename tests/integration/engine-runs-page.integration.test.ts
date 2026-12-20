import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import {
  NO_FILTERS,
  type RunFilters,
  type RunKey,
  runKey,
  type RunListPage,
  type RunPageRequest,
} from "@domain/engine"
import { UserRole } from "@domain/identity"
import { readRunList, readRunPage, runPage } from "@server/engine-overview/runs.ts"
import { type GroupScope, readGroupScope } from "@server/engine-settings/groups.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The Runs page's two paths (docs/runs-page.md, "How it reads"): without a search SQL answers, with
 * one the runs are filtered in memory. Both must give the same page for the same request, and the
 * SQL path must read one page of rows.
 */
const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const BASE = Date.parse(`2026-11-01T00:00:00.000Z`)
const MINUTE = 60_000

/** An id whose hex digits vary, so the order of two runs that started together is not the order of insertion. */
const idOf = (group: string, i: number) =>
  `01a1b000-0000-7000-8000-${group.repeat(4)}${
    ((i * 7919) % 0xfffffffff).toString(16).padStart(8, `0`)
  }`

/** The old engine's status names, then the new engine's codes (1 running, 2 done, 3 parked, 6 failed). */
const OLD_STATUSES = [`running`, `done`, `failed`, `weird`, `timeout`]
const NEW_STATUSES = [1, 2, 3, 6]

/** Where the i-th run worked: an issue, or none and a folder. */
function placeOf(i: number): { issue: string | null; cwd: string } {
  const places = [
    { issue: `acme/shop#${i}`, cwd: `/home/u/sync/code/shop` },
    { issue: `acme/seed#${i}`, cwd: `/work` },
    { issue: null, cwd: `/home/u/sync/code/worktrees/shop/feat/x` },
    { issue: null, cwd: `/opt/elsewhere` },
    { issue: `not an issue ${i}`, cwd: `/home/u/sync/code/worktrees/seed/fix/y` },
    { issue: null, cwd: `/home/u/sync/code` },
    { issue: `acme/mig.x-y_z#${i}`, cwd: `/opt/elsewhere` },
  ]
  return places[i % places.length]
}

/** The accounts of the new engine's runs: of the first group, of the second, and of none. */
const ACCOUNTS = [`own`, `client`, `stray`]

/**
 * `count` runs of both engines, two at each start so ties are common. The new engine's runs take
 * the {@link ACCOUNTS} in turn, the old engine's have none, and every fifth issue has another owner.
 */
async function seed(
  sql: postgres.Sql,
  group: string,
  count: number,
  accounts = ACCOUNTS,
): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { cwd, ...place } = placeOf(i)
    const issue = place.issue?.replace(`acme/`, i % 5 === 0 ? `zed/` : `acme/`) ?? null
    const startedAt = new Date(BASE + Math.floor(i / 2) * MINUTE)
    const mode = (i % 4) + 1
    if (i % 2 === 0) {
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status, cost_micros)
        VALUES (${idOf(group, i)}, 'old', ${mode}, 'm', 'low', ${cwd}, ${issue}, 60, 1, 3, '[]',
          ${startedAt}, ${OLD_STATUSES[i % OLD_STATUSES.length]}, ${i % 3 === 0 ? null : i})
        ON CONFLICT (id) DO NOTHING`
    } else {
      const status = NEW_STATUSES[i % NEW_STATUSES.length]
      await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, started_at, ended_at, status, estimate_micros, account)
        VALUES (${idOf(group, i)}, 'new', ${Math.min(mode, 3)}, 'm', 'low', ${cwd}, ${issue}, 60, 1,
          3, ${startedAt}, ${status === 1 ? null : new Date(+startedAt + MINUTE)}, ${status}, ${i},
          ${accounts[i % accounts.length]})
        ON CONFLICT (id) DO NOTHING`
    }
  }
}

/** Every page of `request` from the first, by the SQL path, each next to the in-memory page. */
async function pages(
  app: postgres.Sql,
  filters: RunFilters,
  since: number | null,
  limit: number,
  scope: GroupScope | null = null,
): Promise<[RunListPage, RunListPage][]> {
  const all = await readRunList(app, scope)
  const found: [RunListPage, RunListPage][] = []
  let after: RunKey | null = null
  do {
    const request: RunPageRequest = { filters, since, limit, after }
    const page = await readRunPage(app, scope, request, {})
    found.push([page, runPage(all, request, {})])
    after = page.nextKey
    // A cursor that does not move on would page for ever.
    if (found.length > all.length + 1) {
      throw new Error(`more pages than runs: the cursor does not move`)
    }
  } while (after !== null)
  return found
}

/** A signed-in person of `role`, in no group yet. */
async function person(sql: postgres.Sql, role: UserRole): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Person', ${role} FROM auth_user RETURNING id`
  return id
}

/**
 * The scopes the page is read with, by name: `null` for the host, an operator of the first group
 * (project `shop`, account `own`), an operator of no group, and an administrator of the second
 * (project `seed`, account `client`) who also sees what is in no group. The account `stray` and
 * the old engine's runs without a project group belong to none.
 */
async function scopesOf(sql: postgres.Sql): Promise<[string, GroupScope | null][]> {
  const first = await engineGroup(sql)
  const second = await otherGroup(sql)
  await accountInGroup(sql, `client`, second)
  await onAccount(sql, `shop`, `own`)
  await onAccount(sql, `seed`, `client`)
  const operator = await person(sql, UserRole.OPERATOR)
  const loner = await person(sql, UserRole.OPERATOR)
  const admin = await person(sql, UserRole.ADMIN)
  await joinEngineGroup(sql, operator, first)
  await joinEngineGroup(sql, admin, second)
  return [
    [`the host`, null],
    [`an operator of the first group`, await readGroupScope(sql, operator, UserRole.OPERATOR)],
    [`an operator of no group`, await readGroupScope(sql, loner, UserRole.OPERATOR)],
    [`an administrator of the second group`, await readGroupScope(sql, admin, UserRole.ADMIN)],
  ]
}

Deno.test(`the Runs page of an empty table is empty on the SQL path, as in memory`, async () => {
  await withSchema(async (_sql, app) => {
    const [[page, memory]] = await pages(app, NO_FILTERS, null, 5)
    expect(page).toEqual(memory)
    expect(page).toMatchObject({ runs: [], nextKey: null, total: 0 })
  })
})

const SINCE = BASE + 12 * MINUTE

const FILTERS: [string, Partial<RunFilters>, number | null][] = [
  [`no filter`, {}, null],
  [`a blank search`, { q: `   ` }, null],
  [`only running runs`, { status: [`running`] }, null],
  [`several statuses`, { status: [`done`, `failed`] }, null],
  [`a status no run has`, { status: [`bogus`] }, null],
  [`a status outside the known ones`, { status: [`weird`] }, null],
  [`a project by its issue`, { project: `shop` }, null],
  [`a project by its folder`, { project: `seed` }, null],
  [`a project outside the code root`, { project: `other` }, null],
  [`the code root itself`, { project: `workspace` }, null],
  [`a repository name with dots, dashes and underscores`, { project: `mig.x-y_z` }, null],
  [`an unknown project`, { project: `nowhere` }, null],
  [`a kind`, { kind: `lead` }, null],
  [`another kind`, { kind: `write` }, null],
  [`an unknown kind`, { kind: `nonsense` }, null],
  [`a period that leaves some out`, {}, SINCE],
  [`a period with a project and a status`, { project: `shop`, status: [`done`, `running`] }, SINCE],
  [`a period after every run`, {}, BASE + 10_000 * MINUTE],
  [`every filter`, { project: `seed`, kind: `read`, status: [`done`, `timeout`] }, SINCE],
]

Deno.test(`the Runs page gives the same pages, total, counts and choices on the SQL path and in memory`, async () => {
  await withSchema(async (sql, app) => {
    await seed(sql, `a`, 60)
    const scopes = await scopesOf(sql)
    const seen: number[] = []
    for (const [who, scope] of scopes) {
      for (const [name, filters, since] of FILTERS) {
        for (const limit of [1, 7, 500]) {
          const label = `${who}, ${name}, limit ${limit}`
          const found = await pages(app, { ...NO_FILTERS, ...filters }, since, limit, scope)
          for (const [page, memory] of found) expect(page, label).toEqual(memory)
          const runs = found.flatMap(([page]) => page.runs.map((run) => run.id))
          expect(new Set(runs).size, label).toBe(runs.length)
          expect(runs.length, label).toBe(found[0][0].total)
        }
      }
      seen.push((await readRunList(app, scope)).length)
    }
    // Each scope sees its own part: all, some, none, and some others.
    expect(seen[0]).toBe(60)
    expect(seen[2]).toBe(0)
    expect(seen[1]).toBeGreaterThan(0)
    expect(seen[3]).toBeGreaterThan(0)
    expect(seen[1]).toBeLessThan(60)
    expect(seen[3]).toBeLessThan(60)
    // The table is not trivial: it has running runs mid-list, ties, and both engines.
    const all = await readRunList(app, null)
    expect(all.filter((run) => run.status === `running`).length).toBeGreaterThan(3)
    expect(new Set(all.map((run) => run.startedAt)).size).toBeLessThan(all.length)

    // A cursor past the last run, and a limit of exactly the runs left.
    const listed = runPage(all, { filters: NO_FILTERS, since: null, limit: 500, after: null }, {})
      .runs
    const keyAt = (index: number) => ({ ...runKey(listed[index]) })
    const past = { filters: NO_FILTERS, since: null, limit: 5, after: keyAt(listed.length - 1) }
    expect(await readRunPage(app, null, past, {})).toEqual(runPage(all, past, {}))
    expect((await readRunPage(app, null, past, {})).runs).toEqual([])
    const exact = { ...past, limit: 3, after: keyAt(listed.length - 4) }
    const page = await readRunPage(app, null, exact, {})
    expect(page).toEqual(runPage(all, exact, {}))
    expect(page.runs).toHaveLength(3)
    expect(page.nextKey).toBeNull()
  })
})

Deno.test(`the Runs page keeps the search in memory: it finds an alias, a typo and the other layout`, async () => {
  await withSchema(async (sql, app) => {
    await seed(sql, `a`, 60)
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
      VALUES ('acme/shop#14', 'Rebuild the checkout', 'plan', 1, 'done', now(), now())`
    for (const q of [`#14`, `acme/shop#14`, `Rebuild the chekout`, `Ксуищдв`, `shop#14`]) {
      const request = { filters: { ...NO_FILTERS, q }, since: null, limit: 50, after: null }
      const page = await readRunPage(app, null, request, {})
      expect(page, q).toEqual(runPage(await readRunList(app, null), request, {}))
      expect(page.runs.some((run) => run.issue === `acme/shop#14`), q).toBe(q !== `Ксуищдв`)
    }
  })
})

Deno.test(`the Runs page without a search reads one page of rows and the groups, not every run`, async () => {
  await withSchema(async (sql, app) => {
    await seed(sql, `b`, 300, [`own`])
    const read: number[] = []
    const counting = new Proxy(app, {
      apply(target, self, args) {
        const query = Reflect.apply(target, self, args)
        const then = query.then.bind(query)
        // Only a query that is awaited reads rows; a fragment inside another is never awaited.
        query.then = (ok: (rows: unknown[]) => unknown, fail: (error: unknown) => unknown) =>
          then((rows: unknown[]) => {
            read.push(rows.length)
            return ok?.(rows)
          }, fail)
        return query
      },
    })
    const request = { filters: NO_FILTERS, since: null, limit: 5, after: null }
    const page = await readRunPage(counting, null, request, {})
    expect(page.total).toBeGreaterThanOrEqual(300)
    expect(page.runs).toHaveLength(5)
    expect(read).toHaveLength(2)
    const [groups, rows] = read
    expect(rows).toBe(6)
    expect(groups).toBeLessThan(100)
    expect(groups + rows).toBeLessThan(300)
  })
})
