/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ENGINE_TIME_ZONE } from "@server/engine-mirror/compare.ts"
import { mirrorEngine } from "@server/engine-mirror/mirror.ts"
import { OLD_ENGINE_TABLES } from "@server/engine-mirror/tables.ts"
import {
  createOldEngine,
  insertRow,
  insertSample,
  SAMPLE_ROWS,
  VIEW_ROWS,
} from "@server/engine-mirror/testing/old-engine.ts"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { projectFull } from "@server/engine-queue/room.ts"
import { readReportInputs } from "@server/engine-queue/shadow-report-cli.ts"
import { Cause } from "@server/engine-parity/classify.ts"
import { main, readViews } from "@server/engine-parity/cli.ts"
import type { ParityReport } from "@server/engine-parity/parity.ts"
import {
  at,
  DAY,
  pick,
  SHADOW_MIGRATIONS,
  tickAt,
  withEngineSchema,
} from "./engine-shadow-fixtures.ts"

/**
 * The parity report (docs/engine-parity.md) read from a SQLite file of the old engine's shape and
 * a real Postgres holding the mirror's copy of it and the tick's decisions. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const MIGRATIONS = [...SHADOW_MIGRATIONS, `2026_12_16_0005_engine_transcripts.sql`].sort()

/** One of the old engine's lead runs, as its SQLite file holds it. */
const oldRun = (issue: string, startedAt: Date) => ({
  ...SAMPLE_ROWS.runs[0],
  id: uuidV7(),
  issue,
  project: `financy`,
  started_at: startedAt.toISOString(),
})

Deno.test(`the report compares the views, the day's spend and the queue, each with a verdict`, async () => {
  await withEngineSchema(MIGRATIONS, async (sql) => {
    Deno.env.set(`TZ`, ENGINE_TIME_ZONE)
    const db = createOldEngine()
    insertSample(db)
    insertSample(db, VIEW_ROWS)
    insertRow(db, `runs`, oldRun(`spy4x/financy#1`, at(`05:03`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#2`, new Date(`2026-11-11T22:00:00.000Z`)))
    insertRow(db, `runs`, oldRun(`spy4x/financy#3`, at(`06:00`)))
    const mirrored = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(mirrored.error).toBeUndefined()
    await tickAt(sql, `05:00`, [
      pick(`spy4x/financy#1`, {
        kind: DecisionKind.Skipped,
        reason: projectFull(`financy`, 1, 1),
        rank: 1,
      }),
      pick(`spy4x/financy#2`),
    ])
    await tickAt(sql, `08:00`, [
      pick(``, { kind: DecisionKind.Stopped, project: null, issue: null, reason: `paused` }),
    ])
    const deps = {
      now: () => new Date(`2026-11-13T01:00:00.000Z`),
      views: (day: string) => readViews(db, sql, day),
      shadow: (day: string) => readReportInputs(sql, day),
    }

    const out = await main([`--day`, DAY], deps)
    expect(out.code).toBe(0)
    const report = (out.body as { output: ParityReport }).output
    expect([report.data.clean, report.costs.clean, report.queue.clean, report.clean])
      .toEqual([true, true, false, false])
    expect(report.data.views.every((view) => view.sqlite > 0)).toBe(true)
    expect(report.costs.lines).toEqual([
      {
        kind: `headless`,
        old: { sessions: 1, costUsd: 0.153333 },
        new: { sessions: 1, costUsd: 0.153333 },
        same: true,
      },
      {
        kind: `subagent`,
        old: { sessions: 1, costUsd: 0.050001 },
        new: { sessions: 1, costUsd: 0.050001 },
        same: true,
      },
    ])
    expect(report.queue.lines.map((line) => [line.issue, line.cause, line.explained])).toEqual([
      [`spy4x/financy#1`, Cause.SlotTakenFirst, true],
      [`spy4x/financy#3`, Cause.NoDecisionRow, false],
      [`spy4x/financy#2`, Cause.AlreadyRunning, true],
    ])

    // A row the mirror got wrong shows in the data, and the command still writes the report.
    await sql`UPDATE engine_tool_calls SET duration_ms = 61700 WHERE id = 'toolu_01ciwait'`
    const differs = await main([`--day`, DAY, `--markdown`], deps)
    expect(differs.code).toBe(0)
    expect(differs.markdown).toContain(`## Data: differs`)
    expect(differs.markdown).toContain(`### Unexplained (1)`)
    db.close()
  })
})
