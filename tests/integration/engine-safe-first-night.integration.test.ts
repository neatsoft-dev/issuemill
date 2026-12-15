import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { CEILING_SET_EVENT, GROUP_LIMIT_SET_EVENT } from "@domain/engine"
import { readCeiling } from "@server/engine-settings/ceiling.ts"
import { readProjectChecks, setProjectChecks } from "@server/engine-settings/checks.ts"
import {
  FIRST_CEILING,
  FIRST_GROUP_LIMIT_USD,
  setAccountGroup,
} from "@server/engine-settings/groups.ts"
import { engineGroup } from "./engine-groups.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * A safe first night (spy4x/ringmaster#645), on a real Postgres: a fresh installation's first
 * group gets a low daily limit and the engine one lead run at a time, a new project does not merge
 * on green, and the migration keeps an installation that runs already as it was. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const MIGRATION = `t_2026_12_03_220223_queue_projects_merge_on_green.sql`
/** The person the settings are set as: user 1, the owner of the first group a test makes. */
const ACTOR = { userId: 1, requestId: null }

/** The migration that gives the owner's live projects their checks (spy4x/issuemill#799). */
const CHECKS_MIGRATION = `t_2026_12_14_204056_queue_projects_live_required_checks.sql`

/**
 * Runs `body` on a fresh schema with every migration applied, or those before {@link MIGRATION}
 * when `before` is true, or those before the migration `before` names: `sql` as the scripts
 * connect, `app` as the API does (camel).
 */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql) => Promise<void>,
  before: boolean | string = false,
): Promise<void> {
  const stop = before === true ? MIGRATION : before
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_first_night_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    const names = migrationNames()
    if (stop && !names.includes(stop)) throw new Error(`no migration ${stop}`)
    await applyMigrations(sql, stop ? names.slice(0, names.indexOf(stop)) : names)
    await body(sql, app)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A live group with no daily limit, as a person makes one. */
async function bareGroup(sql: postgres.Sql, name: string): Promise<string> {
  const id = uuidV7()
  await sql`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id),
      owner AS (INSERT INTO users (id) SELECT id FROM auth_user RETURNING id)
    INSERT INTO groups (id, name, owner_user_id, created_by_user_id)
    SELECT ${id}, ${name}, id, id FROM owner`
  return id
}

/** The audit rows of the fresh installation's defaults, oldest first. */
async function defaultsAudit(sql: postgres.Sql) {
  return await sql<{ kind: string; details: unknown }[]>`
    SELECT event_kind AS kind, details FROM audit_events
      WHERE event_kind IN (${GROUP_LIMIT_SET_EVENT}, ${CEILING_SET_EVENT})
      ORDER BY created_at, event_kind DESC`
}

/** Every group's daily limit, by group. */
async function limits(sql: postgres.Sql) {
  const rows = await sql<{ group: string; usd: number }[]>`
    SELECT group_id AS "group", usd FROM group_daily_limits`
  return new Map(rows.map((row) => [row.group, Number(row.usd)]))
}

Deno.test(`a fresh installation's first account in a group sets a $10 limit and one run at a time`, async () => {
  await withSchema(async (sql, app) => {
    await sql`INSERT INTO engine_accounts (account) VALUES ('first'), ('second')`
    const group = await bareGroup(sql, `Mine`)
    const other = await bareGroup(sql, `Client`)
    expect(await readCeiling(sql)).toBe(0)

    const first = await setAccountGroup(app, `first`, group, null, ACTOR, null)
    expect(first.outcome).toBe(`set`)
    expect(await limits(sql)).toEqual(new Map([[group, FIRST_GROUP_LIMIT_USD]]))
    expect(FIRST_GROUP_LIMIT_USD).toBe(10)
    expect(await readCeiling(sql)).toBe(FIRST_CEILING)
    expect(FIRST_CEILING).toBe(1)
    expect(await defaultsAudit(sql)).toEqual([
      { kind: GROUP_LIMIT_SET_EVENT, details: { group, old: 0, new: 10 } },
      { kind: CEILING_SET_EVENT, details: { old: 0, new: 1 } },
    ])

    // The second account, in another group, finds an installation set up already.
    expect((await setAccountGroup(app, `second`, other, null, ACTOR, null)).outcome).toBe(`set`)
    expect(await limits(sql)).toEqual(new Map([[group, FIRST_GROUP_LIMIT_USD]]))
    expect(await readCeiling(sql)).toBe(FIRST_CEILING)
    expect(await defaultsAudit(sql)).toHaveLength(2)
  })
})

Deno.test(`the first account keeps a limit and a ceiling the owner set before it`, async () => {
  await withSchema(async (sql, app) => {
    await sql`INSERT INTO engine_accounts (account) VALUES ('first')`
    const group = await engineGroup(sql)
    await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (4, 1)`
    expect((await setAccountGroup(app, `first`, group, null, ACTOR, null)).outcome).toBe(`set`)
    expect(await limits(sql)).toEqual(new Map([[group, 1000]]))
    expect(await readCeiling(sql)).toBe(4)
    expect(await defaultsAudit(sql)).toEqual([])
  })
})

Deno.test(`a new project does not merge on green until its switch is on, and a rule without it keeps it`, async () => {
  await withSchema(async (sql, app) => {
    await bareGroup(sql, `Mine`)
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('seed', 'spy4x/seed', now(), 0)`
    expect(await readProjectChecks(app, `seed`)).toEqual({
      required: [],
      withoutCi: false,
      merging: false,
    })
    const on = await setProjectChecks(app, `seed`, {
      required: [],
      withoutCi: false,
      merging: true,
    }, ACTOR)
    expect(on.outcome).toBe(`set`)
    const kept = await setProjectChecks(app, `seed`, { required: [`ci`], withoutCi: false }, ACTOR)
    expect(kept.outcome).toBe(`set`)
    expect(await readProjectChecks(app, `seed`)).toEqual({
      required: [`ci`],
      withoutCi: false,
      merging: true,
    })
    const [audit] = await sql<{ details: { new: { merging: boolean } } }[]>`
      SELECT details FROM audit_events WHERE event_kind = 'project.checks_set'
        ORDER BY created_at DESC LIMIT 1`
    expect(audit.details.new.merging).toBe(true)
  })
})

Deno.test(`two concurrent sets of different check fields both survive, and a field left out keeps its value`, async () => {
  await withSchema(async (sql, app) => {
    await bareGroup(sql, `Mine`)
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('seed', 'spy4x/seed', now(), 0)`
    const first = await setProjectChecks(app, `seed`, { required: [`ci`], withoutCi: true }, ACTOR)
    expect(first.outcome).toBe(`set`)
    const outcomes = await Promise.all([
      setProjectChecks(app, `seed`, { merging: true }, ACTOR),
      setProjectChecks(app, `seed`, { required: [`ci`, `browser`] }, ACTOR),
    ])
    expect(outcomes.map(({ outcome }) => outcome)).toEqual([`set`, `set`])
    expect(await readProjectChecks(app, `seed`)).toEqual({
      required: [`ci`, `browser`],
      withoutCi: true,
      merging: true,
    })
    const [{ count }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM audit_events WHERE event_kind = 'project.checks_set'`
    expect(count).toBe(3)
  })
})

Deno.test(`the migration keeps merging on for every project of a running installation, and its limits`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('seed', 'acme/seed', now(), 0), ('rostok', 'acme/rostok', now(), 1)`
    // Before t_2026_12_04_015218 the check takes one fixed login, so this row keeps the product's own.
    await sql`INSERT INTO projects_added (name, repo) VALUES ('ringmaster', 'spy4x/ringmaster')`
    await sql`INSERT INTO queue_projects (project, updated_at, shadow, merge_without_ci)
      VALUES ('rostok', now(), FALSE, TRUE)`
    const group = await engineGroup(sql)
    await sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (3, 1)`

    await applyMigrations(sql, [MIGRATION])

    const rows = await sql<{ project: string; merging: boolean; shadow: boolean; ci: boolean }[]>`
      SELECT project, merge_on_green AS merging, shadow, merge_without_ci AS ci
        FROM queue_projects ORDER BY project`
    expect(rows.every((row) => row.merging)).toBe(true)
    expect(rows.map((row) => row.project)).toEqual(
      expect.arrayContaining([`ringmaster`, `rostok`, `seed`]),
    )
    expect(rows.find((row) => row.project === `rostok`)).toEqual({
      project: `rostok`,
      merging: true,
      shadow: false,
      ci: true,
    })
    expect(rows.find((row) => row.project === `seed`)?.shadow).toBe(true)
    expect(await limits(sql)).toEqual(new Map([[group, 1000]]))
    expect(await readCeiling(sql)).toBe(3)
  }, true)
})

Deno.test(`the migration leaves merging off on a database with no project yet`, async () => {
  await withSchema(async (sql) => {
    await applyMigrations(sql, [MIGRATION])
    const rows = await sql<{ merging: boolean }[]>`
      SELECT merge_on_green AS merging FROM queue_projects`
    expect(rows.every((row) => !row.merging)).toBe(true)
    expect(await readCeiling(sql)).toBe(0)
  }, true)
})

const [CI, BROWSER, WOODPECKER] = [
  `ci/woodpecker/pr/ci`,
  `ci/woodpecker/pr/ci-browser`,
  `ci/woodpecker/pr/woodpecker`,
]

Deno.test(`the checks migration gives the owner's live projects their CI's checks and keeps what the owner set`, async () => {
  await withSchema(async (sql, app) => {
    // The rows spy4x/ringmaster#644 and #645 left: merging on, no check listed but ringmaster's.
    await sql`UPDATE queue_projects SET merge_on_green = TRUE WHERE project = 'ringmaster'`
    await sql`INSERT INTO queue_projects
        (project, updated_at, merge_on_green, required_checks, merge_without_ci)
      VALUES ('seed', now(), TRUE, '{}', FALSE), ('dotfiles', now(), TRUE, '{}', FALSE),
        ('ts-libs', now(), TRUE, '{x}', FALSE), ('preact-components', now(), TRUE, '{}', TRUE),
        ('rostok', now(), TRUE, '{}', FALSE), ('shop', now(), TRUE, '{}', FALSE),
        ('antonshubin.com', now(), TRUE, '{}', FALSE),
        ('caldav-mcp', now(), TRUE, '{}', FALSE),
        ('ringmaster-prototype', now(), TRUE, '{}', FALSE)`

    await applyMigrations(sql, [CHECKS_MIGRATION])

    const rule = (required: string[], withoutCi = false) => ({ required, withoutCi, merging: true })
    const after = Object.fromEntries(
      await Promise.all(
        [
          `seed`,
          `dotfiles`,
          `ringmaster`,
          `ts-libs`,
          `preact-components`,
          `rostok`,
          `shop`,
          `antonshubin.com`,
          `caldav-mcp`,
          `ringmaster-prototype`,
        ].map(async (name) => [name, await readProjectChecks(app, name)]),
      ),
    )
    expect(after).toEqual({
      seed: rule([CI, BROWSER]),
      dotfiles: rule([WOODPECKER]),
      ringmaster: rule([CI, BROWSER]),
      "ts-libs": rule([`x`]),
      "preact-components": rule([], true),
      rostok: rule([WOODPECKER]),
      shop: rule([]),
      "antonshubin.com": rule([WOODPECKER]),
      "caldav-mcp": rule([WOODPECKER]),
      "ringmaster-prototype": rule([WOODPECKER]),
    })
  }, CHECKS_MIGRATION)
})

Deno.test(`the checks migration adds no project row to a fresh database`, async () => {
  await withSchema(async (sql) => {
    const projects = () => sql`SELECT project, required_checks FROM queue_projects ORDER BY project`
    const before = await projects()
    await applyMigrations(sql, [CHECKS_MIGRATION])
    expect(await projects()).toEqual(before)
  }, CHECKS_MIGRATION)
})

/** The migration that adds each project's required checks and lists this repository's two. */
const REQUIRED_CHECKS_MIGRATION = `t_2026_12_03_161224_queue_projects_required_checks.sql`

Deno.test(`the required checks migration gives ringmaster its two checks, keeps its row, and gives another project none`, async () => {
  await withSchema(async (sql) => {
    const at = `2026-12-01T00:00:00Z`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('ringmaster', FALSE, ${at}), ('rostok', TRUE, ${at})`

    await applyMigrations(sql, [REQUIRED_CHECKS_MIGRATION])

    const rows = await sql`
      SELECT project, shadow, updated_at = ${at}::timestamptz AS kept,
        required_checks AS checks, merge_without_ci AS "withoutCi"
        FROM queue_projects ORDER BY project`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      {
        project: `ringmaster`,
        shadow: false,
        kept: true,
        checks: [`ci/woodpecker/pr/ci`, `ci/woodpecker/pr/ci-browser`],
        withoutCi: false,
      },
      { project: `rostok`, shadow: true, kept: true, checks: [], withoutCi: false },
    ])
  }, REQUIRED_CHECKS_MIGRATION)
})

/** The migration that drops the owner's `ringmaster` row unless it is registered (#873). */
const UNREGISTERED_MIGRATION = `t_2026_12_15_230001_queue_projects_drop_unregistered_ringmaster.sql`

const queueRows = (sql: postgres.Sql) =>
  sql`SELECT project, required_checks FROM queue_projects ORDER BY project`

Deno.test(`a fresh database has no ringmaster queue row and no checks for it`, async () => {
  await withSchema(async (sql) => {
    expect(await queueRows(sql)).toEqual([])
  })
})

Deno.test(`the migration keeps ringmaster's row and checks when engine_projects registers it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_projects (name, repo, added_at, position)
      VALUES ('ringmaster', 'spy4x/ringmaster', now(), 1)`
    await applyMigrations(sql, [UNREGISTERED_MIGRATION])
    expect(await queueRows(sql)).toEqual([
      { project: `ringmaster`, required_checks: [CI, BROWSER] },
    ])
  }, UNREGISTERED_MIGRATION)
})

Deno.test(`the migration keeps ringmaster's row and checks when projects_added registers it`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO projects_added (name, repo) VALUES ('ringmaster', 'spy4x/ringmaster')`
    await applyMigrations(sql, [UNREGISTERED_MIGRATION])
    expect(await queueRows(sql)).toEqual([
      { project: `ringmaster`, required_checks: [CI, BROWSER] },
    ])
  }, UNREGISTERED_MIGRATION)
})

Deno.test(`the migration drops only the unregistered ringmaster row, leaving another project's`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, updated_at, required_checks)
      VALUES ('seed', now(), ${[CI]})`
    await applyMigrations(sql, [UNREGISTERED_MIGRATION])
    expect(await queueRows(sql)).toEqual([{ project: `seed`, required_checks: [CI] }])
  }, UNREGISTERED_MIGRATION)
})
