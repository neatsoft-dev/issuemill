/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { PROJECT_REVIEW_SET_EVENT } from "@domain/engine"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import { readProjectReviews } from "@server/engine-review/settings.ts"
import { setProjectReview } from "@server/engine-settings/review.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Turning a project's daily review on and off (`setProjectReview`, docs/engine-projects.md, "Turn
 * on the daily review") on a real Postgres with every migration applied: the row the review job
 * reads, one audit row per change, nothing written for no change, and the project page's read.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-12-02T10:00:00.000Z`)

/** Runs `body` on a fresh schema with the projects `alpha` and `beta`: `sql` plain, `app` camel. */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, by: Actor) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_review_setting_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await sql`
      INSERT INTO projects_added (name, repo) VALUES ('alpha', 'acme/alpha'), ('beta', 'acme/beta')`
    const [{ id }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, role)
      SELECT id, 'Owner', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    await body(sql, app, { userId: id, requestId: uuidV7() })
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

interface Actor {
  userId: number
  requestId: string
}

/** The details of every `project.review_set` audit row, oldest first. */
async function audits(sql: postgres.Sql): Promise<unknown[]> {
  const rows = await sql<{ details: unknown }[]>`
    SELECT details FROM audit_events WHERE event_kind = ${PROJECT_REVIEW_SET_EVENT} ORDER BY id`
  return rows.map((row) => row.details)
}

Deno.test(`turns a project's review on and off, with one audit row per change`, async () => {
  await withSchema(async (sql, app, by) => {
    const on = await setProjectReview(app, { name: `alpha`, on: true }, by)
    expect(on).toEqual({ outcome: `set`, change: { name: `alpha`, on: true, previous: false } })
    expect(await readProjectReviews(sql)).toEqual([`alpha`])
    const [row] = await sql`SELECT updated_by FROM project_reviews WHERE project = 'alpha'`
    expect(row.updated_by).toBe(by.userId)

    const off = await setProjectReview(app, { name: `alpha`, on: false }, by)
    expect(off).toEqual({ outcome: `set`, change: { name: `alpha`, on: false, previous: true } })
    expect(await readProjectReviews(sql)).toEqual([])

    expect(await audits(sql)).toEqual([
      { project: `alpha`, old: false, new: true },
      { project: `alpha`, old: true, new: false },
    ])
  })
})

Deno.test(`writes nothing, no audit row included, when the review is in that state already`, async () => {
  await withSchema(async (sql, app, by) => {
    const off = await setProjectReview(app, { name: `alpha`, on: false }, by)
    expect(off).toEqual({
      outcome: `unchanged`,
      change: { name: `alpha`, on: false, previous: false },
    })
    await setProjectReview(app, { name: `beta`, on: true }, by)
    const again = await setProjectReview(app, { name: `beta`, on: true }, by)
    expect(again.outcome).toBe(`unchanged`)
    expect(await readProjectReviews(sql)).toEqual([`beta`])
    expect(await audits(sql)).toEqual([{ project: `beta`, old: false, new: true }])
  })
})

Deno.test(`refuses a project with no page, writing nothing`, async () => {
  await withSchema(async (sql, app, by) => {
    expect(await setProjectReview(app, { name: `ghost`, on: true }, by))
      .toEqual({ outcome: `not_found` })
    expect(await readProjectReviews(sql)).toEqual([])
    expect(await audits(sql)).toEqual([])
  })
})

Deno.test(`the project page's read says whether its review is on`, async () => {
  await withSchema(async (_sql, app, by) => {
    expect((await readEngineProject(app, NOW, `alpha`))?.review).toBe(false)
    await setProjectReview(app, { name: `alpha`, on: true }, by)
    expect((await readEngineProject(app, NOW, `alpha`))?.review).toBe(true)
    expect((await readEngineProject(app, NOW, `beta`))?.review).toBe(false)
  })
})
