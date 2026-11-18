/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { main, readReportInputs } from "@server/engine-queue/shadow-report-cli.ts"
import {
  at,
  DAY,
  pick,
  SHADOW_MIGRATIONS,
  tickAt,
  withEngineSchema,
} from "./engine-shadow-fixtures.ts"

/**
 * The shadow report (docs/engine-shadow-report.md) read from a real Postgres holding the mirror's
 * tables and the tick's. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

async function run(
  sql: postgres.Sql,
  issue: string,
  startedAt: Date,
  status = `running`,
  endedAt: Date | null = null,
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, project)
    VALUES (${uuidV7()}, 'tick', 3, 'opus', 'medium', '/home/me/sync/code', ${issue}, 600,
      1000000, 10, '[]', ${startedAt}, ${endedAt}, ${status}, NULL)`
}

Deno.test(`the report's inputs leave out the red-main decision kinds`, async () => {
  await withEngineSchema(SHADOW_MIGRATIONS, async (sql) => {
    const held = { kind: DecisionKind.WouldHoldMerge, reason: `held merge` }
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`),
      pick(`spy4x/financy#1`, held),
      pick(`spy4x/financy#2`, held),
      pick(`spy4x/financy#3`, { kind: DecisionKind.WouldFileFix, reason: `would file` }),
      pick(`spy4x/financy#4`, { kind: DecisionKind.WouldAlert, reason: `would alert` }),
      pick(``, { kind: DecisionKind.WouldRelease, issue: null, reason: `would release merges` }),
    ])
    const planned = at(`00:00`)
    for (const n of [1, 2, 3, 4]) {
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
        VALUES (${`spy4x/financy#${n}`}, 't', 'backlog', 1, 'queued', ${planned}, ${planned})`
    }
    const inputs = await readReportInputs(sql, DAY)
    expect(inputs.decisions.map((row) => [row.issue, row.kind])).toEqual([
      [`spy4x/financy#1`, DecisionKind.WouldStart],
    ])
    expect(inputs.queue.map((row) => row.issue)).toEqual([`spy4x/financy#1`])
  })
})

Deno.test(`the report still reads a day holding release decisions`, async () => {
  await withEngineSchema(SHADOW_MIGRATIONS, async (sql) => {
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`),
      pick(`spy4x/financy#2`, { kind: DecisionKind.WouldHoldRelease, reason: `held release` }),
      pick(`spy4x/financy#3`, { kind: DecisionKind.WouldReleaseStep, reason: `reached checks` }),
    ])
    const inputs = await readReportInputs(sql, DAY)
    expect(inputs.decisions.map((row) => [row.issue, row.kind])).toEqual([
      [`spy4x/financy#1`, DecisionKind.WouldStart],
    ])
  })
})

Deno.test(`the report reads one UTC day from Postgres and sorts its issues into buckets`, async () => {
  await withEngineSchema(SHADOW_MIGRATIONS, async (sql) => {
    await tickAt(sql, `04:55`, [pick(`spy4x/financy#1`), pick(`spy4x/financy#2`)])
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`),
      pick(`spy4x/financy#3`, {
        kind: DecisionKind.Waiting,
        reason: `blocked by spy4x/financy#4`,
        waitsOn: [`spy4x/financy#4`],
      }),
    ])
    await tickAt(sql, `10:00`, [pick(`spy4x/financy#1`)])
    await tickAt(sql, `23:59`, [
      pick(``, { kind: DecisionKind.Stopped, project: null, issue: null }),
    ])
    await sql`INSERT INTO tick_decisions (id, tick_id, at, project, issue, kind, reason)
      VALUES (${uuidV7()}, ${uuidV7()}, ${new Date(`2026-11-13T00:00:00.000Z`)}, 'financy',
        'spy4x/financy#9', 1, 'the next day')`
    await run(sql, `spy4x/financy#1`, at(`01:00`), `parked`, at(`02:00`))
    await run(sql, `spy4x/financy#1`, at(`05:02`))
    await run(sql, `spy4x/financy#2`, new Date(`2026-11-11T22:00:00.000Z`))
    await run(sql, `spy4x/financy#3`, at(`06:00`), `done`, at(`07:00`))
    await run(sql, `spy4x/financy#5`, at(`03:00`), `done`, at(`04:00`))
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
      VALUES ('spy4x/financy#1', 't', 'backlog', 3, 'claimed', ${at(`00:00`)}, ${at(`00:00`)})`
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, merges, planned_at,
        updated_at)
      VALUES ('spy4x/financy#2', 't', 'gate-sweep', 0, 'queued',
        '[{"pr":"spy4x/financy#40","head":"abc1234"}]', ${at(`00:00`)}, ${at(`00:00`)})`

    const inputs = await readReportInputs(sql, DAY)
    expect(inputs.queue.map((entry) => [entry.issue, entry.merging]).sort()).toEqual([
      [`spy4x/financy#1`, false],
      [`spy4x/financy#2`, true],
    ])

    const out = await main([`--day`, DAY], { read: (day) => readReportInputs(sql, day) })
    expect(out.code).toBe(0)
    expect(out.body).toEqual({
      success: true,
      output: {
        day: DAY,
        window: { from: `${DAY}T04:55:00.000Z`, to: `${DAY}T23:59:00.000Z` },
        note: null,
        projects: [{
          project: `financy`,
          both: [{
            issue: `spy4x/financy#1`,
            newAt: `${DAY}T04:55:00.000Z`,
            oldAt: `${DAY}T05:02:00.000Z`,
            oldStarts: 1,
            oldStartedAt: [`${DAY}T05:02:00.000Z`],
            newReason: `would_start, rank 2: next in the queue: backlog`,
            oldReason: `old queue: backlog, rank 3, claimed; after a parked run`,
          }],
          onlyNew: [{
            issue: `spy4x/financy#2`,
            newAt: `${DAY}T04:55:00.000Z`,
            oldAt: null,
            oldStarts: 0,
            oldStartedAt: [],
            newReason: `would_start, rank 2: next in the queue: backlog`,
            oldReason: `old queue: gate-sweep, rank 0, queued, merges pending; ` +
              `already running in the old engine since 2026-11-11T22:00:00.000Z`,
            oldRunningSince: `2026-11-11T22:00:00.000Z`,
            newGateSweep: false,
            oldMergedInCode: false,
          }],
          onlyOld: [{
            issue: `spy4x/financy#3`,
            newAt: null,
            oldAt: `${DAY}T06:00:00.000Z`,
            oldStarts: 1,
            oldStartedAt: [`${DAY}T06:00:00.000Z`],
            newReason:
              `waiting, rank 2: blocked by spy4x/financy#4 (waits on spy4x/financy#4) (row at ${DAY}T05:00:00.000Z)`,
            oldReason: `not in the old queue`,
            newDecision: {
              tickId: expect.any(String),
              at: `${DAY}T05:00:00.000Z`,
              project: `financy`,
              kind: DecisionKind.Waiting,
              rank: 2,
              noSlot: null,
            },
          }],
          oldStartsOutside: 2,
        }],
      },
    })
    const empty = await main([`--day`, `2026-11-10`], { read: (day) => readReportInputs(sql, day) })
    expect(empty.body).toEqual({
      success: true,
      output: {
        day: `2026-11-10`,
        window: null,
        note: `no tick decisions on 2026-11-10 (UTC)`,
        projects: [],
      },
    })
  })
})
