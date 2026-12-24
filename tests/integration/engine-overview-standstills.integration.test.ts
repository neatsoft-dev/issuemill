import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import type { Standstill } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { readEngineOverview, viewerOverview } from "@server/engine-overview/read-overview.ts"
import {
  causeKey,
  sqlStandstillStore,
  STANDSTILL_PUSH_MS,
} from "@server/engine-queue/standstill.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The groups that stand still on Now (docs/engine-overview.md, "What it shows") on a real Postgres:
 * which stretches are read, with which cause and red mains, and who gets them. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing.
 */

const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const MINUTE = 60_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const CEILING = `3 of 3 lead runs are active overall`

/** Opens a stretch of `group` that started `ms` ago with `causes`, a minute apart; its id. */
async function opened(
  sql: postgres.Sql,
  group: string,
  ms: number,
  causes = [`held: CPU`],
): Promise<string> {
  const store = sqlStandstillStore(sql, () => NOW)
  const [first, ...later] = causes.map((text) => ({ key: causeKey(text), text }))
  await store.start(group, ago(ms), first)
  const { id } = (await store.open()).find((stretch) => stretch.groupId === group)!
  for (const [n, cause] of later.entries()) {
    await store.addCause(id, cause, ago(ms - (n + 1) * MINUTE))
  }
  return id
}

/** The lines the host's Now carries. */
const lines = async (app: postgres.Sql): Promise<Standstill[] | undefined> =>
  (await readEngineOverview(app, NOW)).standstills

Deno.test(`a group stands still on Now from exactly the age its push goes out at`, async () => {
  await withSchema(async (sql, app) => {
    expect(await lines(app)).toEqual([])
    const group = await engineGroup(sql)
    await opened(sql, group, STANDSTILL_PUSH_MS - 1)
    expect(await lines(app)).toEqual([])
    await sql`UPDATE engine_standstills SET started_at = ${ago(STANDSTILL_PUSH_MS)}`
    expect(await lines(app)).toEqual([{
      id: expect.any(String),
      group: { id: group, name: `Engine tests` },
      startedAt: ago(STANDSTILL_PUSH_MS).toISOString(),
      cause: `held: CPU`,
      ceiling: false,
      redMains: [],
    }])
  })
})

Deno.test(`a stretch that ended or whose group is deleted is not on Now`, async () => {
  await withSchema(async (sql, app) => {
    const store = sqlStandstillStore(sql, () => NOW)
    const ended = await opened(sql, await engineGroup(sql), 5 * STANDSTILL_PUSH_MS)
    const other = await otherGroup(sql)
    const deleted = await opened(sql, other, 4 * STANDSTILL_PUSH_MS)
    expect((await lines(app))?.map((line) => line.id)).toEqual([ended, deleted])
    await store.end(ended, NOW)
    expect((await lines(app))?.map((line) => line.id)).toEqual([deleted])
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${other}`
    expect(await lines(app)).toEqual([])
  })
})

Deno.test(`each group's line carries its newest cause, the group that has waited longest first`, async () => {
  await withSchema(async (sql, app) => {
    await opened(sql, await engineGroup(sql), 2 * STANDSTILL_PUSH_MS, [CEILING, `held: CPU`])
    await opened(sql, await otherGroup(sql), 3 * STANDSTILL_PUSH_MS, [`held: CPU`, CEILING])
    expect((await lines(app))?.map((line) => [line.group.name, line.cause, line.ceiling])).toEqual([
      [`Client`, CEILING, true],
      [`Engine tests`, `held: CPU`, false],
    ])
  })
})

Deno.test(`a line lists the red mains of its own group's live projects only`, async () => {
  await withSchema(async (sql, app) => {
    const other = await otherGroup(sql)
    await accountInGroup(sql, `client`, other)
    await onAccount(sql, `shop`, `personal`)
    await onAccount(sql, `site`, `personal`)
    await onAccount(sql, `shadowed`, `personal`)
    await onAccount(sql, `zond`, `client`)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES
      ('shop', false, ${NOW}), ('site', false, ${NOW}), ('shadowed', true, ${NOW}),
      ('zond', false, ${NOW}), ('loose', false, ${NOW})`
    await sql`INSERT INTO tick_red_mains (repo, pipeline, issue) VALUES
      ('acme/shop', 7, 'acme/shop#9'), ('acme/site', 8, NULL), ('acme/shadowed', 9, NULL),
      ('acme/zond', 10, 'acme/zond#1'), ('acme/loose', 11, NULL), ('acme/unknown', 12, NULL)`
    await opened(sql, await engineGroup(sql), 3 * STANDSTILL_PUSH_MS)
    await opened(sql, other, 2 * STANDSTILL_PUSH_MS)
    expect((await lines(app))?.map((line) => line.redMains)).toEqual([
      [{ repo: `acme/shop`, issue: `acme/shop#9` }, { repo: `acme/site`, issue: null }],
      [{ repo: `acme/zond`, issue: `acme/zond#1` }],
    ])
  })
})

Deno.test(`a viewer gets the lines of their groups, or of the one group they selected`, async () => {
  await withSchema(async (sql, app) => {
    const group = await engineGroup(sql)
    const other = await otherGroup(sql)
    const mine = await opened(sql, group, 3 * STANDSTILL_PUSH_MS)
    const theirs = await opened(sql, other, 2 * STANDSTILL_PUSH_MS)
    const [{ id }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, role) SELECT id, ${UserRole.OPERATOR} FROM auth_user RETURNING id`
    await joinEngineGroup(sql, id)
    const seen = async (selected: string | null) =>
      (await viewerOverview(
        app,
        (scope, groups) => readEngineOverview(app, NOW, scope, groups),
        { id, role: UserRole.OPERATOR },
        NOW,
        selected,
      ))?.standstills?.map((line) => line.id)
    expect(await seen(null)).toEqual([mine])
    await joinEngineGroup(sql, id, other)
    expect(await seen(null)).toEqual([mine, theirs])
    expect(await seen(other)).toEqual([theirs])
  })
})
