import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { UserRole } from "@domain/identity"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import { createOldEngine } from "@server/engine-mirror/testing/old-engine.ts"
import {
  readAdminOverview,
  readEngineOverview,
  readEngineProject,
  viewerOverview,
} from "@server/engine-overview/read-overview.ts"
import { FIXTURE_NOW, insertProjectFixture } from "@server/engine-overview/testing/fixture.ts"
import { sqlStandstillStore, STANDSTILL_PUSH_MS } from "@server/engine-queue/+lib.ts"
import type { GroupScope } from "@server/engine-settings/groups.ts"
import {
  accountInGroup,
  engineGroup,
  joinEngineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Which statements a read of Now, of a project's page and of the admin app's overview sends
 * (docs/engine-overview.md). The statements are recorded on the client, and each pattern is shown
 * to match an admin read first, so it cannot pass by matching nothing. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing.
 */

const { withSchema } = migratedSchema({ max: 4, appMax: 2 })

const NOW = new Date(FIXTURE_NOW)

/** A statement only that read sends, by the read's name. */
const READS = {
  "daily spend": /FROM v_sessions|engine_api_call_bins b/,
  stalls: /LAG\(at\) OVER/,
  "spend by project": /SELECT SUM\(micros\) AS micros FROM engine_api_call_bins/,
  "time lost": /FROM (engine_)?lessons/,
  "slow steps": /t\.duration_ms >= COALESCE/,
  outcomes: /SELECT status, COUNT\(\*\)::int4 AS runs/,
  "newest runs": /r\.cost_micros AS "costMicros", r\.title FROM/,
  queue: /SELECT issue, status FROM/,
  /** Now's only; the red mains only while a group stands still. */
  standstills: /FROM engine_standstills/,
  "red mains": /FROM tick_red_mains/,
  /** The key figures of every project, and of the projects a narrowed read keeps. */
  "key figures": /AS "cost30Micros"\s+FROM engine_runs/,
  "key figures of some projects": /FROM (engine_)?runs WHERE TRUE/,
}

type Read = keyof typeof READS

/** The statements of the engine's facts, which Now sends and a project's page does not. */
const ENGINE_FACTS = {
  "today's spend": /\(micros\), 0\)::int8 AS micros FROM \(/,
  "held groups": /SELECT id, name FROM groups WHERE deleted_at IS NULL AND id IN/,
  "limits sum": /SUM\(l\.usd\)/,
  pause: /FROM engine_meta WHERE key = 'paused'|FROM engine_pause WHERE/,
}

/** Which of {@link ENGINE_FACTS} `statements` hold. */
const facts = (statements: string[]) =>
  Object.entries(ENGINE_FACTS)
    .filter(([, pattern]) => statements.some((one) => pattern.test(one)))
    .map(([name]) => name)

/** Which of {@link READS} `statements` hold. */
const sent = (statements: string[]) =>
  (Object.keys(READS) as Read[]).filter((read) => statements.some((one) => READS[read].test(one)))

/**
 * Runs `body` on the project fixture with `ringmaster` in the engine's group and `seed` in another,
 * with `record` giving what a read sends through a client of its own.
 */
async function recorded(
  body: (
    sql: postgres.Sql,
    record: (read: (db: postgres.Sql) => Promise<unknown>) => Promise<Read[]>,
    /** The statements of the last read recorded. */
    statements: string[],
  ) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql, _app, schema) => {
    const db = createOldEngine()
    insertProjectFixture(db)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    if (!result.success) throw new Error(`the pass failed: ${result.error}`)
    await onAccount(sql, `ringmaster`, `neatsoft`)
    // `seed` belongs to another group, so the engine group's viewers do not see every project.
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `seed`, `client`)
    const statements: string[] = []
    const app = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      onnotice: () => {},
      transform: postgres.camel,
      max: 1,
      debug: (_connection, query) => statements.push(query.replace(/\s+/g, ` `)),
    })
    try {
      await body(sql, async (read) => {
        statements.length = 0
        await read(app)
        return sent(statements)
      }, statements)
    } finally {
      await app.end({ timeout: 5 })
    }
  })
}

/** What only the admin app draws, as the host's read sends it. */
const ADMIN_ONLY: Read[] = [
  "daily spend",
  "stalls",
  "spend by project",
  "time lost",
  "slow steps",
  "outcomes",
  "newest runs",
  "queue",
]

Deno.test(`the host's Now sends no statement for what only the admin app draws`, async () => {
  await recorded(async (_sql, record) => {
    const admin = await record((db) => readAdminOverview(db, NOW))
    expect(admin).toEqual([...ADMIN_ONLY, "key figures"])
    expect(await record((db) => readEngineOverview(db, NOW))).toEqual([
      "standstills",
      "key figures",
    ])
  })
})

Deno.test(`Now reads the red mains only while a group stands still, and the admin app never`, async () => {
  await recorded(async (sql, record) => {
    await sqlStandstillStore(sql, () => NOW).start(
      await engineGroup(sql),
      new Date(NOW.getTime() - STANDSTILL_PUSH_MS),
      { key: `held`, text: `held` },
    )
    expect(await record((db) => readEngineOverview(db, NOW))).toEqual([
      "standstills",
      "red mains",
      "key figures",
    ])
    expect(await record((db) => readAdminOverview(db, NOW))).toEqual([...ADMIN_ONLY, "key figures"])
  })
})

Deno.test(`Now of a narrowed viewer and of a selected group sends no statement for what only the admin app draws`, async () => {
  await recorded(async (sql, record) => {
    const person = async (role: UserRole) => {
      const [{ id }] = await sql<{ id: number }[]>`
        WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
        INSERT INTO users (id, role) SELECT id, ${role} FROM auth_user RETURNING id`
      await joinEngineGroup(sql, id)
      return { id, role }
    }
    const group = await engineGroup(sql)
    const operator = await person(UserRole.OPERATOR)
    const administrator = await person(UserRole.ADMIN)
    for (const [viewer, selected] of [[operator, null], [administrator, group]] as const) {
      const admin = await record((db) =>
        viewerOverview(
          sql,
          (scope, groups) => readAdminOverview(db, NOW, scope, groups),
          viewer,
          NOW,
          selected,
        )
      )
      expect(admin).toEqual(expect.arrayContaining(["daily spend", "newest runs", "queue"]))
      expect(admin).toContain("key figures of some projects")
      const now = await record((db) =>
        viewerOverview(
          sql,
          (scope, groups) => readEngineOverview(db, NOW, scope, groups),
          viewer,
          NOW,
          selected,
        )
      )
      expect(now).toEqual(["standstills", "key figures of some projects"])
    }
  })
})

Deno.test(`a project's page sends no statement for daily spend, stalls, key figures or the engine's facts`, async () => {
  await recorded(async (sql, record, statements) => {
    const narrowed: GroupScope = {
      groups: new Set([await engineGroup(sql)]),
      unassigned: false,
    }
    const admin = [
      ...await record((db) => readAdminOverview(db, NOW)),
      ...await record((db) => readAdminOverview(db, NOW, narrowed)),
    ]
    for (
      const read of [
        "daily spend",
        "stalls",
        "key figures",
        "key figures of some projects",
      ] as const
    ) {
      expect(admin).toContain(read)
    }
    await record((db) => readEngineOverview(db, NOW))
    expect(facts(statements)).toEqual(Object.keys(ENGINE_FACTS))
    for (const scope of [null, narrowed]) {
      const page = await record((db) => readEngineProject(db, NOW, `ringmaster`, scope))
      expect(page).toEqual(["spend by project", "newest runs", "queue"])
      expect(facts(statements)).toEqual([])
    }
  })
})
