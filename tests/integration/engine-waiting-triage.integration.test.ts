import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { listenForEngineChanges } from "@server/engine-events/change-notify.ts"
import {
  type GitHub,
  type PrState,
  QueueStatus,
  recheckActions,
  watchedRepos,
} from "@server/engine-queue/+lib.ts"
import type postgres from "postgres"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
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

const HANDOFF = `Send PR #44 to Sam in chat for him to merge.`
const PR = `acme/shop#44`
const APPROVAL = `Ask an Acme maintainer in chat to approve https://github.com/acme/shop/pull/5.`
const POINTER = `#6 cannot move until acme/pay#7 is done.`

/** A recheck against `states`; `during` runs while GitHub is being read. */
async function recheck(
  sql: postgres.Sql,
  states: Record<string, PrState | Error> = {},
  during: () => Promise<unknown> = () => Promise.resolve(),
  signal = new AbortController().signal,
) {
  const asked: string[][] = []
  const github = {
    prStates: async (refs: readonly string[]) => {
      asked.push([...refs])
      await during()
      return new Map(Object.entries(states))
    },
  } as unknown as GitHub
  await recheckActions({ sql, github, log: () => {} }, signal)
  return asked
}

/** An `acme` project in shadow mode with one open action. */
async function action(sql: postgres.Sql, question: string) {
  const id = uuidV7()
  await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'acme/shop')
    ON CONFLICT DO NOTHING`
  await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', TRUE, now())
    ON CONFLICT DO NOTHING`
  await sql`INSERT INTO asks (id, project, source, kind, question, created_at)
    VALUES (${id}, 'shop', 'ask:session', 'action', ${question}, now())`
  return id
}

const shown = async (sql: postgres.Sql) =>
  (await readWaiting(sql)).rows.map((row) => row.askId ?? row.issue)
const triage = (sql: postgres.Sql) => sql`SELECT * FROM waiting_triage ORDER BY row_key`
const stop = (sql: postgres.Sql) =>
  sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'Held', 1)`

Deno.test(`a handoff leaves once its PR merged, and its ask stays open and unanswered`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    const before = await sql`SELECT * FROM asks`
    expect(await recheck(sql, { [PR]: `merged` })).toEqual([[PR]])
    expect(await shown(sql)).toEqual([])
    expect((await triage(sql)).map((r) => [r.row_key, r.disposition, r.reason])).toEqual([
      [`ask:${id}`, `completed`, `${PR} merged`],
    ])
    expect(await sql`SELECT * FROM asks`).toEqual(before)
    expect(await sql`SELECT * FROM ask_answers`).toHaveLength(0)
    // The same request with other words is a new one.
    await sql`UPDATE asks SET question = 'Send PR #45 to Sam.'`
    expect(await shown(sql)).toEqual([id])
  }))

Deno.test(`a failed lookup keeps the handoff until a later recheck succeeds`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    await recheck(sql, { [PR]: new Error(`gone`) })
    await recheck(sql, {}, () => Promise.reject(new Error(`no GitHub`)))
    expect(await shown(sql)).toEqual([id])
    expect(await triage(sql)).toEqual([])
    await recheck(sql, { [PR]: `merged` })
    expect(await shown(sql)).toEqual([])
  }))

Deno.test(`a second identical recheck looks nothing up and writes nothing`, () =>
  withSchema(async (sql) => {
    await action(sql, HANDOFF)
    await recheck(sql, { [PR]: `merged` })
    const version = () => sql`SELECT xmin::text FROM waiting_triage`
    const first = await version()
    expect(await recheck(sql, { [PR]: `merged` })).toEqual([])
    expect(await version()).toEqual(first)
  }))

Deno.test(`an action whose run still blocks its queue item stays`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    const run = uuidV7()
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status)
      VALUES (${run}, 'lead', 3, 'opus', 'medium', '/tmp', 60, 1, 1, now(), now(), 4)`
    await sql`UPDATE asks SET run_id = ${run}, source = ${`run:${run}`}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/shop#1', 'shop', 'T', 'p1', 1, ${QueueStatus.Blocked}, ${run},
        now(), now())`
    for (const status of [QueueStatus.Claimed, QueueStatus.Blocked]) {
      await sql`UPDATE queue_items SET status = ${status}, lease_until = now()`
      expect(await recheck(sql, { [PR]: `merged` })).toEqual([])
      expect(await shown(sql)).toContain(id)
    }
    await sql`UPDATE queue_items SET status = ${QueueStatus.Done}`
    await recheck(sql, { [PR]: `merged` })
    expect(await shown(sql)).not.toContain(id)
  }))

Deno.test(`an action whose run blocks an item of the old engine's queue stays`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    const run = uuidV7()
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status)
      VALUES (${run}, 'lead', 3, 'opus', 'medium', '/tmp', 60, 1, 1, now(), now(), 4)`
    await sql`UPDATE asks SET run_id = ${run}, source = ${`run:${run}`}`
    await sql`INSERT INTO engine_queue
        (issue, title, source, rank, status, reason, run_id, planned_at, updated_at)
      VALUES ('acme/shop#1', 'T', 'p1', 1, 'blocked', 'Waits', ${run}, now(), now())`
    expect(await recheck(sql, { [PR]: `merged` })).toEqual([])
    expect(await shown(sql)).toContain(id)
  }))

for (const path of [`#2502 outside handoff`, `#2502 main watch`, `#2503 Waiting on you`]) {
  Deno.test(`${path} follows group deletion and manual stops, not daily limits`, () =>
    withSchema(async (sql) => {
      const group = await engineGroup(sql)
      await onAccount(sql, `shop`, `first`)
      await accountInGroup(sql, `second`, await otherGroup(sql))
      await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
        VALUES ('shop', FALSE, TRUE, now())`

      // Keep one deferred handoff across every read, without rechecking it as the group changes.
      const handoff = path === `#2503 Waiting on you` ? await action(sql, APPROVAL) : null
      if (handoff) {
        await stop(sql)
        await recheck(sql)
        await sql`DELETE FROM project_stops WHERE project = 'shop'`
      }

      const check = async (stage: string, stopped: boolean) => {
        if (handoff) {
          expect(await shown(sql), stage).toEqual(stopped ? [] : [handoff])
          return
        }
        if (path === `#2502 main watch`) {
          expect(await watchedRepos(sql, `acme`), stage).toEqual(stopped ? [] : [`acme/shop`])
          return
        }
        const id = await action(sql, APPROVAL)
        await recheck(sql)
        const fresh = (await triage(sql)).filter((row) => row.row_key === `ask:${id}`)
        expect(fresh.map((row) => [row.disposition, row.while_stopped]), stage)
          .toEqual(stopped ? [[`deferred`, true]] : [])
        await sql`DELETE FROM asks WHERE id = ${id}`
      }

      await check(`live`, false)
      await sql`UPDATE groups SET deleted_at = now() WHERE id = ${group}`
      await check(`deleted`, true)
      await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
      await check(`restored`, false)
      await sql`UPDATE groups SET deleted_at = now() WHERE id = ${group}`
      await onAccount(sql, `shop`, `second`)
      await check(`moved`, false)
      await sql`UPDATE group_daily_limits SET usd = 0 WHERE group_id = ${await otherGroup(sql)}`
      await check(`daily limit reached`, false)
      await onAccount(sql, `shop`, `first`)
      await stop(sql)
      await check(`manual and deleted`, true)
      await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
      await check(`manual after restore`, true)
      await sql`UPDATE groups SET deleted_at = now() WHERE id = ${group}`
      await onAccount(sql, `shop`, `second`)
      await check(`manual after move`, true)
    }))
}

Deno.test(`an outside handoff is deferred by a stop, returns on resume and is read again`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, APPROVAL)
    await recheck(sql)
    expect(await shown(sql)).toEqual([id])
    await stop(sql)
    await recheck(sql)
    expect(await shown(sql)).toEqual([])
    await sql`DELETE FROM project_stops`
    expect(await shown(sql)).toEqual([id])
  }))

Deno.test(`a deferred handoff is replaced once its merged PR is seen after the resume`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition, while_stopped)
      VALUES ('shop', ${`ask:${id}`}, ${
      sql.json([`action`, null, null, HANDOFF, ``, ``, []])
    }, 'deferred', TRUE)`
    await stop(sql)
    expect(await shown(sql)).toEqual([])
    await sql`DELETE FROM project_stops`
    await recheck(sql, { [PR]: `merged` })
    expect((await triage(sql)).map((r) => [r.disposition, r.while_stopped])).toEqual([
      [`completed`, false],
    ])
  }))

Deno.test(`a pointer is hidden only while its manual row is listed and unanswered`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, POINTER)
    const manual = uuidV7()
    const url = `https://github.com/acme/pay/issues/7`
    await sql`INSERT INTO asks (id, project, source, kind, question, issue, url, created_at)
      VALUES (${manual}, 'pay', 'github:manual:pay', 'manual', 'Register', 'acme/pay#7', ${url},
        now())`
    await recheck(sql)
    expect(await shown(sql)).toEqual([manual])
    expect((await triage(sql)).map((r) => [r.disposition, r.prerequisite])).toEqual([
      [`repeated`, url],
    ])
    // A reader of this project alone cannot see the manual row.
    expect((await readWaiting(sql, `shop`)).rows.map((row) => row.askId)).toEqual([id])
    await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by, answered_at)
      VALUES (${uuidV7()}, ${manual}, 'done', 1, now())`
    expect((await shown(sql)).sort()).toEqual([id, manual].sort())
    await sql`UPDATE ask_answers SET undone_at = now()`
    await sql`UPDATE asks SET closed_at = now() WHERE id = ${manual}`
    expect(await shown(sql)).toEqual([id])
  }))

Deno.test(`a disposition a person wrote while GitHub was read is kept`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    await recheck(
      sql,
      { [PR]: `merged` },
      () =>
        sql`INSERT INTO waiting_triage (project, row_key, request, disposition, reason)
        VALUES ('shop', ${`ask:${id}`}, ${
          sql.json([`action`, null, null, HANDOFF, ``, ``, []])
        }, 'agent', 'mine')`,
    )
    expect((await triage(sql)).map((r) => [r.disposition, r.reason])).toEqual([[`agent`, `mine`]])
  }))

Deno.test(`a disposition waiting on an unlisted manual issue is replaced`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, HANDOFF)
    await sql`INSERT INTO waiting_triage (project, row_key, request, disposition, prerequisite)
      VALUES ('shop', ${`ask:${id}`}, ${
      sql.json([`action`, null, null, HANDOFF, ``, ``, []])
    }, 'repeated', 'https://github.com/acme/pay/issues/7')`
    await recheck(sql, { [PR]: `merged` })
    expect((await triage(sql)).map((r) => [r.disposition, r.prerequisite])).toEqual([
      [`completed`, null],
    ])
  }))

Deno.test(`a recheck announces one change when it writes, and none otherwise`, () =>
  withSchema(async (sql) => {
    await action(sql, HANDOFF)
    await action(sql, `Send PR #44 to Lee.`)
    const changes: number[] = []
    const schema = (await sql`SELECT current_schema() AS name`)[0].name
    const stopListening = await listenForEngineChanges(sql, {
      onChange: (change) => {
        if (change.schema === schema) changes.push(change.changed)
      },
    })
    try {
      await recheck(sql, { [PR]: `merged` })
      await recheck(sql, { [PR]: `merged` })
      // A later hint of our own shows that everything before it has arrived.
      await sql`SELECT pg_notify('engine_change',
        json_build_object('changed', 99, 'schema', current_schema())::text)`
      for (let n = 0; !changes.includes(99) && n < 500; n++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(changes).toEqual([2, 99])
    } finally {
      await stopListening()
    }
  }))

Deno.test(`a recheck told to stop writes nothing`, () =>
  withSchema(async (sql) => {
    await action(sql, HANDOFF)
    await recheck(sql, { [PR]: `merged` }, undefined, AbortSignal.abort())
    expect(await triage(sql)).toEqual([])
  }))

Deno.test(`an outside author's row is never triaged`, () =>
  withSchema(async (sql) => {
    const id = await action(sql, APPROVAL)
    await sql`UPDATE asks SET kind = 'outside', source = 'github:outside:shop'`
    await stop(sql)
    await recheck(sql, { [PR]: `merged` })
    expect(await shown(sql)).toEqual([id])
    expect(await triage(sql)).toEqual([])
  }))
