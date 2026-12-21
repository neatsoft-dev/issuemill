import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { migratedSchema } from "./migrated-schema.ts"

const { withSchema } = migratedSchema({ max: 1 })

Deno.test(`a stopped project defers dispatch requests but keeps manual steps visible`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO asks (id, project, source, kind, question, options, created_at)
      VALUES (${uuidV7()}, 'shop', 'ask:session', 'decision',
        'Should the background lead build this now?', '[{"label":"Build","detail":""}]', now()),
        (${uuidV7()}, 'shop', 'ask:session', 'action',
          'The dispatcher queued an issue for a background lead', '[]', now()),
        (${uuidV7()}, 'shop', 'github:manual:shop', 'manual', 'Sign in', '[]', now())`
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'Held', 1)`
    expect((await readWaiting(sql)).rows.map((row) => row.kind)).toEqual([`manual`])
    await sql`DELETE FROM project_stops WHERE project = 'shop'`
    expect((await readWaiting(sql)).rows).toHaveLength(3)
  }))

Deno.test(`only an explicit deferral hides the exact approval and never releases work`, () =>
  withSchema(async (sql) => {
    const id = uuidV7()
    await sql`INSERT INTO asks (id, project, source, kind, question, options, created_at)
      VALUES (${id}, 'shop', 'ask:session', 'decision', 'Ship?',
        '[{"label":"Approve release","detail":""}]', now())`
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition)
      VALUES ('shop', ${`ask:${id}`},
        '["decision",null,null,"Ship?","","",[["Approve release",""]]]', 'agent')`
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'Held', 1)`
    expect((await readWaiting(sql)).rows).toHaveLength(1)
    await sql`UPDATE waiting_triage SET disposition = 'deferred', while_stopped = TRUE`
    expect((await readWaiting(sql)).rows).toEqual([])
    await sql`DELETE FROM project_stops WHERE project = 'shop'`
    expect((await readWaiting(sql)).rows.map((row) => row.askId)).toEqual([id])
    await sql`UPDATE waiting_triage SET while_stopped = FALSE`
    expect((await readWaiting(sql)).rows).toEqual([])
    await sql`UPDATE asks SET question = 'Ship the new version?'`
    expect((await readWaiting(sql)).rows.map((row) => row.askId)).toEqual([id])
  }))

Deno.test(`triage hides only the reviewed request and never answers it`, () =>
  withSchema(async (sql) => {
    const id = uuidV7()
    await sql`INSERT INTO asks (id, project, source, kind, question, context, created_at)
      VALUES (${id}, 'shop', 'ask:session', 'action', 'Release', 'After launch', now())`
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition)
      VALUES ('shop', ${`ask:${id}`}, '["action",null,null,"Release","After launch","",[]]', 'deferred')`
    expect((await readWaiting(sql)).rows).toEqual([])
    expect(await sql`SELECT * FROM ask_answers`).toHaveLength(0)
    await sql`UPDATE asks SET context = 'Launch complete' WHERE id = ${id}`
    expect((await readWaiting(sql, `shop`)).rows.map((row) => row.askId)).toEqual([id])
    expect((await readWaiting(sql, null, () => false)).rows).toEqual([])
    await sql`UPDATE asks SET context = 'After launch' WHERE id = ${id}`
    await sql`DELETE FROM waiting_triage WHERE row_key = ${`ask:${id}`}`
    expect((await readWaiting(sql)).rows.map((row) => row.askId)).toEqual([id])
  }))

Deno.test(`a restamped block stays triaged until its reason or run changes`, () =>
  withSchema(async (sql) => {
    await sql`INSERT INTO engine_queue
        (issue, title, source, rank, status, reason, planned_at, updated_at)
      VALUES ('acme/shop#1', 'Deploy', 'p1', 1, 'blocked', 'Running elsewhere', now(), now())`
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition)
      VALUES ('shop', 'blocked:acme/shop#1',
        '["blocked","acme/shop#1",null,"Deploy","Running elsewhere","",[]]', 'agent')`
    await sql`UPDATE engine_queue SET updated_at = updated_at + interval '1 hour'`
    expect((await readWaiting(sql)).rows).toEqual([])
    await sql`UPDATE engine_queue SET reason = 'Approve deployment'`
    expect((await readWaiting(sql)).rows.map((row) => row.reason)).toEqual([`Approve deployment`])
    await sql`UPDATE engine_queue SET reason = 'Running elsewhere', run_id = ${uuidV7()}`
    expect((await readWaiting(sql)).rows).toHaveLength(1)
  }))
