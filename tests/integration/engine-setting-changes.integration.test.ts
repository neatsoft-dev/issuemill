import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { CEILING_SET_EVENT, type SettingChanges } from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import {
  readLoadLimits,
  setCeiling,
  setLeadLimit,
  setLoadLimits,
  setPause,
  setProjectLive,
  setWorkstationCpu,
} from "@server/engine-settings/+lib.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Who changed each Limits setting last (docs/limits-page.md, "How it reads"): the projects read
 * carries the newest audit row per setting, written here through the real setters on a real
 * Postgres with every migration applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-15T10:00:00.000Z`)

/** Runs `body` on a reset schema: `sql` plain, `app` as the API connects (camel). */
const { withSchema } = migratedSchema({
  max: 4,
  appMax: 4,
  seed: async (sql) => {
    await sql`
      INSERT INTO projects_added (name, repo)
      VALUES ('alpha', 'acme/alpha'), ('beta', 'acme/beta'), ('gamma', 'acme/gamma')`
  },
})

/** An account named `first last` (either may be `null`), with `email` as its sign-in when given. */
async function account(
  sql: postgres.Sql,
  first: string | null,
  last: string | null,
  email: string | null = null,
): Promise<number> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, ${first}, ${last}, ${UserRole.ADMIN} FROM auth_user RETURNING id`
  if (email !== null) {
    await sql`
      INSERT INTO auth_keys (user_id, method, subject, email)
      VALUES (${id}, 'password', ${email}, ${email})`
  }
  return id
}

/** A person's set, as the API makes it: their id and a request id. */
const by = (userId: number) => ({ userId, requestId: uuidV7() })

/** The `changes` of the projects read. */
async function changes(app: postgres.Sql): Promise<SettingChanges> {
  const list = await readProjectList(app, NOW)
  if (!list.changes) throw new Error(`the projects read carries no changes`)
  return list.changes
}

Deno.test(`a setting never changed here has no change`, async () => {
  await withSchema(async (_sql, app) => {
    expect(await changes(app)).toEqual({
      pause: null,
      ceiling: null,
      loadLimits: null,
      workstationCpu: null,
      leadLimit: {},
      live: {},
    })
  })
})

Deno.test(`a change by a person with a name reads their first and last name`, async () => {
  await withSchema(async (sql, app) => {
    const owner = await account(sql, `Ada`, `Lovelace`, `ada@example.com`)
    expect((await setCeiling(sql, 3, 0, by(owner))).outcome).toBe(`set`)
    const [{ at }] = await sql<{ at: Date }[]>`SELECT created_at AS at FROM audit_events`
    expect((await changes(app)).ceiling).toEqual({
      at: at.toISOString(),
      by: `Ada Lovelace`,
      engine: false,
    })
  })
})

Deno.test(`a change by a person with no name reads their sign-in address`, async () => {
  await withSchema(async (sql, app) => {
    const owner = await account(sql, null, ` `, `owner@example.com`)
    expect((await setCeiling(sql, 3, 0, by(owner))).outcome).toBe(`set`)
    expect((await changes(app)).ceiling).toMatchObject({ by: `owner@example.com`, engine: false })
  })
})

Deno.test(`a pause with neither actor nor request reads as the engine`, async () => {
  await withSchema(async (sql, app) => {
    // As a script sets it, with no signed-in person.
    const set = await setPause(sql, `moving to a new server`, null, {
      userId: null,
      requestId: null,
    })
    expect(set.outcome).toBe(`set`)
    expect((await changes(app)).pause).toMatchObject({ by: null, engine: true })
  })
})

Deno.test(`deleting an account leaves its setting change unattributed`, async () => {
  await withSchema(async (sql, app) => {
    const gone = await account(sql, `Gone`, `Person`, `gone@example.com`)
    expect((await setCeiling(sql, 2, 0, by(gone))).outcome).toBe(`set`)
    await sql`DELETE FROM users WHERE id = ${gone}`
    expect((await changes(app)).ceiling).toMatchObject({ by: null, engine: false })
  })
})

Deno.test(`of two changes of one setting the later one wins, even with the lower id`, async () => {
  await withSchema(async (sql, app) => {
    const first = await account(sql, `First`, `Person`)
    const second = await account(sql, `Second`, `Person`)
    await setCeiling(sql, 1, 0, by(first))
    await setCeiling(sql, 2, 1, by(second))
    // The first row, the lower id, made later: the time decides, not the id.
    await sql`
      UPDATE audit_events SET created_at = created_at + interval '1 hour'
      WHERE actor_user_id = ${first}`
    expect((await changes(app)).ceiling?.by).toBe(`First Person`)
  })
})

Deno.test(`of two changes of one setting at the same instant the higher id wins`, async () => {
  await withSchema(async (sql, app) => {
    const first = await account(sql, `First`, `Person`)
    const second = await account(sql, `Second`, `Person`)
    await setCeiling(sql, 1, 0, by(first))
    await setCeiling(sql, 2, 1, by(second))
    await sql`UPDATE audit_events SET created_at = ${NOW} WHERE event_kind = ${CEILING_SET_EVENT}`
    expect((await changes(app)).ceiling?.by).toBe(`Second Person`)
  })
})

Deno.test(`each project's lead limit change shows on that project only, and none on one never changed`, async () => {
  await withSchema(async (sql, app) => {
    const ada = await account(sql, `Ada`, `Lovelace`)
    const grace = await account(sql, `Grace`, `Hopper`)
    expect((await setLeadLimit(sql, `alpha`, 2, 0, by(ada))).outcome).toBe(`set`)
    expect((await setLeadLimit(sql, `gamma`, 1, 0, by(grace))).outcome).toBe(`set`)
    const read = await changes(app)
    expect(Object.keys(read.leadLimit).sort()).toEqual([`alpha`, `gamma`])
    expect(read.leadLimit.alpha?.by).toBe(`Ada Lovelace`)
    expect(read.leadLimit.gamma?.by).toBe(`Grace Hopper`)
    expect(read.leadLimit.beta).toBeUndefined()
    expect(read.live).toEqual({})
  })
})

Deno.test(`a project's live switch and lead limit each keep their own change`, async () => {
  await withSchema(async (sql, app) => {
    const limiter = await account(sql, `Lead`, `Setter`)
    const switcher = await account(sql, `Live`, `Setter`)
    expect((await setLeadLimit(sql, `alpha`, 2, 0, by(limiter))).outcome).toBe(`set`)
    expect((await setProjectLive(sql, `alpha`, true, by(switcher))).outcome).toBe(`set`)
    // The live switch is the newer row: the lead limit still reads its own.
    const read = await changes(app)
    expect(read.leadLimit.alpha?.by).toBe(`Lead Setter`)
    expect(read.live.alpha?.by).toBe(`Live Setter`)
  })
})

Deno.test(`a load-limits set names who set them and when, and no other setting`, async () => {
  await withSchema(async (sql, app) => {
    const owner = await account(sql, `Ada`, `Lovelace`)
    const known = await readLoadLimits(sql)
    const value = { pressure: 60 }
    expect((await setLoadLimits(sql, value, known, by(owner))).outcome).toBe(`set`)
    const [{ at }] = await sql<{ at: Date }[]>`SELECT created_at AS at FROM audit_events`
    const read = await changes(app)
    expect(read.loadLimits).toEqual({ at: at.toISOString(), by: `Ada Lovelace`, engine: false })
    expect([read.pause, read.ceiling]).toEqual([null, null])
  })
})

Deno.test(`a workstation CPU set names who set it and when, and no other setting`, async () => {
  await withSchema(async (sql, app) => {
    const owner = await account(sql, `Ada`, `Lovelace`)
    const initial = { selection: `automatic`, focus: 100, normal: 100, away: 100 } as const
    const next = { selection: `focus`, focus: 25, normal: 50, away: 75 } as const
    expect((await setWorkstationCpu(sql, next, initial, by(owner))).outcome).toBe(`set`)
    const [{ at }] = await sql<{ at: Date }[]>`SELECT created_at AS at FROM audit_events`
    const read = await changes(app)
    expect(read.workstationCpu).toEqual({ at: at.toISOString(), by: `Ada Lovelace`, engine: false })
    expect([read.pause, read.ceiling, read.loadLimits]).toEqual([null, null, null])
  })
})
