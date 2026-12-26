import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { UserRole } from "@domain/identity"
import { addLesson, closeLesson } from "@server/engine-lessons/lessons.ts"
import { MAX_LESSONS, readEngineRun } from "@server/engine-run/read-run.ts"
import { MAX_TEXT } from "@server/engine-run/report.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { readGroupScope } from "@server/engine-settings/groups.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { accountInGroup, joinEngineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The lessons on a run's page (docs/engine-run-page.md). Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-13T10:00:00.000Z`)

const fixture = migratedSchema({ max: 4, appMax: 2 })

/** `minute` minutes after nine on the day of {@link NOW}. */
const at = (minute: number) => new Date(Date.UTC(2026, 10, 13, 9, minute))

/** A new run of the new engine on `issue`; answers its id. */
async function newRun(sql: postgres.Sql, issue = `acme/shop#1`): Promise<string> {
  const id = uuidV7()
  await insertRun(sql, { ...RUN, id, issue, account: `own` })
  return id
}

/** Records a lesson of run `runId` at minute `minute`; answers its id. */
const lesson = (
  sql: postgres.Sql,
  runId: string | null,
  minute: number,
  detail: string,
  { kind = `wait`, minutes = 5 as number | null } = {},
) => addLesson(sql, at(minute), { runId, kind, detail, minutes, tokens: null })

/** The lessons on run `id`'s page, as the host reads it through the API's client. */
const lessonsOf = async (app: postgres.Sql, id: string) =>
  (await readEngineRun(app, id, NOW, null))!.lessons

Deno.test(`a new run's page lists its own lessons, open and closed, oldest first`, async () => {
  await fixture.withSchema(async (sql, app) => {
    const id = await newRun(sql)
    const other = await newRun(sql)
    await lesson(sql, id, 2, `CI was slow`, { minutes: null })
    const first = await lesson(sql, id, 1, `waited for a review`)
    expect(await closeLesson(sql, first, `fixed`)).toBe(true)
    await lesson(sql, other, 3, `of another run`)
    await lesson(sql, null, 4, `of no run`)

    expect(await lessonsOf(app, id)).toEqual([
      { at: at(1).toISOString(), kind: `wait`, detail: `waited for a review`, minutes: 5 },
      { at: at(2).toISOString(), kind: `wait`, detail: `CI was slow`, minutes: null },
    ])
    expect(await lessonsOf(app, await newRun(sql))).toEqual([])
  })
})

Deno.test(`a new run's page cuts a long lesson and keeps the oldest up to the limit`, async () => {
  await fixture.withSchema(async (sql, app) => {
    const id = await newRun(sql)
    await lesson(sql, id, 0, `x`.repeat(MAX_TEXT + 1), { kind: `k`.repeat(MAX_TEXT + 1) })
    for (let i = 1; i <= MAX_LESSONS; i++) await lesson(sql, id, i, `lesson ${i}`)

    const lessons = await lessonsOf(app, id)
    expect(lessons.length).toBe(MAX_LESSONS)
    expect(lessons[0]!.detail).toBe(`x`.repeat(MAX_TEXT))
    expect(lessons[0]!.kind).toBe(`k`.repeat(MAX_TEXT))
    expect(lessons.at(-1)!.detail).toBe(`lesson ${MAX_LESSONS - 1}`)
  })
})

Deno.test(`a viewer of one group reads a new run's lesson cut as an old engine's is`, async () => {
  await fixture.withSchema(async (sql, app) => {
    await onAccount(sql, `shop`, `own`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `site`, `client`)
    const [{ id: viewer }] = await sql<{ id: number }[]>`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Person', ${UserRole.OPERATOR} FROM auth_user RETURNING id`
    await joinEngineGroup(sql, viewer)
    const kind = `after acme/site#1`
    const detail = `waited for acme/site#1`
    const fresh = await newRun(sql)
    await lesson(sql, fresh, 1, detail, { kind })
    const old = uuidV7()
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, result)
      VALUES (${old}, 'old lead', 3, 'opus', 'medium', '/work', 'acme/shop#2', 10800,
        100000000, 99999, '[]', ${at(0)}, ${at(9)}, 'done', 7000000, ${sql.json({})})`
    await sql`INSERT INTO engine_lessons (id, run_id, at, kind, minutes, detail, status)
      VALUES (${uuidV7()}, ${old}, ${at(1)}, ${kind}, 5, ${detail}, 'open')`

    const scope = await readGroupScope(app, viewer, UserRole.OPERATOR)
    const cut = {
      at: at(1).toISOString(),
      kind: `after another group's issue`,
      detail: `waited for another group's issue`,
      minutes: 5,
    }
    for (const id of [fresh, old]) {
      expect((await readEngineRun(app, id, NOW, scope, viewer))!.lessons).toEqual([cut])
      expect(await lessonsOf(app, id)).toEqual([{ ...cut, kind, detail }])
    }
  })
})
