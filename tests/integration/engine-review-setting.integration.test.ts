import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { PROJECT_REVIEW_SET_EVENT } from "@domain/engine"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import { readProjectReviews } from "@server/engine-review/+lib.ts"
import { setProjectLive, setProjectReview } from "@server/engine-settings/+lib.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Turning a project's daily review on and off (`setProjectReview`, docs/engine-projects.md, "Turn
 * on the daily review") on a real Postgres with every migration applied: the row the review job
 * reads, one audit row per change, nothing written for no change, and the project page's read.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when
 * they are missing rather than skipping.
 */

const NOW = new Date(`2026-12-02T10:00:00.000Z`)

const fixture = migratedSchema({ max: 4, appMax: 4 })

/** Runs `body` on a reset schema with the projects `alpha` and `beta`: `sql` plain, `app` camel. */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, by: Actor) => Promise<void>,
): Promise<void> {
  await fixture.withSchema(async (sql, app) => {
    await sql`
      INSERT INTO projects_added (name, repo) VALUES ('alpha', 'acme/alpha'), ('beta', 'acme/beta')`
    const [{ id }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, role)
      SELECT id, 'Owner', ${UserRole.ADMIN} FROM auth_user RETURNING id`
    await body(sql, app, { userId: id, requestId: uuidV7() })
  })
}

interface Actor {
  userId: number
  requestId: string
}

/** Both names have a page, but beta alone is live. */
async function renamed(sql: postgres.Sql) {
  await sql`INSERT INTO queue_projects (project, shadow, repo_id, updated_at)
    VALUES ('alpha', true, 11, now()), ('beta', false, 11, now())`
  await sql`INSERT INTO project_reviews (project, updated_by) VALUES ('alpha', 1)`
}

Deno.test(`#3256 schedules both switches once and clears both in one commit`, async () => {
  await withSchema(async (sql, app, by) => {
    await renamed(sql)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES ('beta', 1)`
    expect(await readProjectReviews(sql)).toEqual([`beta`])
    const seen: number[] = []
    const marker = Promise.withResolvers<void>()
    const { unlisten } = await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const { changed } = JSON.parse(payload)
      if (changed === -1) marker.resolve()
      else seen.push(changed)
    })
    try {
      const off = () => setProjectReview(app, { name: `beta`, on: false }, by)
      const results = await Promise.all([off(), off()])
      expect(results.map((r) => r.outcome).sort()).toEqual([`set`, `unchanged`])
      expect(await sql`SELECT project FROM project_reviews`).toHaveLength(0)
      expect(await audits(sql)).toEqual([
        { project: `alpha`, old: true, new: false },
        { project: `beta`, old: true, new: false },
      ])
      await sql`SELECT pg_notify(${ENGINE_CHANGE_CHANNEL}, '{"changed":-1}')`
      const timer = setTimeout(() => marker.reject(new Error(`Missing notice marker`)), 5000)
      try {
        await marker.promise
      } finally {
        clearTimeout(timer)
      }
      expect(seen).toEqual([2])
    } finally {
      await unlisten()
    }
  })
})

Deno.test(`#3256 the last paused owner inherits the old switch without writing on again`, async () => {
  await withSchema(async (sql, app, by) => {
    await renamed(sql)
    await setProjectLive(app, `beta`, false, by)
    expect((await readEngineProject(app, NOW, `beta`))?.review).toBe(true)
    // `alpha` resolves to its owner `beta`'s unified project page.
    expect((await readEngineProject(app, NOW, `alpha`))?.review).toBe(true)
    expect(await readProjectReviews(sql)).toEqual([`beta`])
    expect((await setProjectReview(app, { name: `beta`, on: true }, by)).outcome).toBe(`unchanged`)
    for (const name of [`alpha`, `ghost`]) {
      expect(await setProjectReview(app, { name, on: false }, by)).toEqual({ outcome: `not_found` })
    }
    expect(await audits(sql)).toEqual([])
    expect(await setProjectReview(app, { name: `beta`, on: false }, by)).toEqual({
      outcome: `set`,
      change: { name: `beta`, previous: true, on: false },
    })
    expect(await audits(sql)).toEqual([{ project: `alpha`, old: true, new: false }])
    expect(await readProjectReviews(sql)).toEqual([])
  })
})

Deno.test(`#3256 ambiguous names neither schedule nor control a review`, async () => {
  await withSchema(async (sql, app, by) => {
    await renamed(sql)
    for (const shadow of [true, false]) {
      await sql`UPDATE queue_projects SET shadow = ${shadow}`
      expect(await readProjectReviews(sql)).toEqual([])
      for (const name of [`alpha`, `beta`]) {
        expect((await setProjectReview(app, { name, on: false }, by)).outcome).toBe(`not_found`)
      }
    }
    expect(await sql`SELECT project FROM project_reviews`).toHaveLength(1)
    expect(await audits(sql)).toEqual([])
  })
})

Deno.test(`#3256 disabling a rename preserves other ids, null ids and unqueued switches`, async () => {
  await withSchema(async (sql, app, by) => {
    await renamed(sql)
    await sql`INSERT INTO queue_projects (project, repo_id, updated_at)
      VALUES ('third', 12, now()), ('fourth', null, now()), ('fifth', null, now())`
    await sql`INSERT INTO project_reviews (project, updated_by)
      VALUES ('third', 1), ('fourth', 1), ('fifth', 1), ('sixth', 1)`
    await setProjectReview(app, { name: `beta`, on: false }, by)
    expect(await readProjectReviews(sql)).toEqual([`fifth`, `fourth`, `sixth`, `third`])
  })
})

Deno.test(`#3256 a failed audit rolls back both deletes and the earlier audit`, async () => {
  await withSchema(async (sql, app, by) => {
    await renamed(sql)
    await sql`INSERT INTO project_reviews (project, updated_by) VALUES ('beta', 1)`
    await sql`ALTER TABLE audit_events ADD CONSTRAINT reject_beta CHECK (details->>'project' <> 'beta')`
    try {
      await expect(setProjectReview(app, { name: `beta`, on: false }, by)).rejects.toThrow(
        /reject_beta/,
      )
    } finally {
      await sql`ALTER TABLE audit_events DROP CONSTRAINT reject_beta`
    }
    expect(await sql`SELECT project FROM project_reviews`).toHaveLength(2)
    expect(await audits(sql)).toEqual([])
    expect(await readProjectReviews(sql)).toEqual([`beta`])
  })
})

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
