import type { DatabaseSync } from "node:sqlite"
import {
  insertSample,
  OTHER_RUN_ID,
  SAMPLE_ROWS,
  type SqliteRow,
  VIEW_ROWS,
} from "../../engine-mirror/testing/old-engine.ts"

/**
 * The moment the overview is read at: 05:00 on 12 November in the engine's zone, so every run of
 * the fixture's evening (UTC) falls on that local day.
 */
export const FIXTURE_NOW = `2026-11-11T22:00:00.000Z`

const run = SAMPLE_ROWS.runs[0]

/** Rows beyond the mirror's samples, so every card of the overview has something to show. */
export const OVERVIEW_ROWS: Record<string, SqliteRow[]> = {
  runs: [
    {
      ...run,
      id: OTHER_RUN_ID,
      name: `tick`,
      issue: `spy4x/seed#5`,
      project: `seed`,
      cwd: `/srv/code/seed`,
      started_at: `2026-11-11T18:00:00.000Z`,
      ended_at: `2026-11-11T18:30:00.000Z`,
      status: `failed`,
      cost_micros: 120_000_000,
      result: `{"status":"failed","prs":["https://github.com/spy4x/seed/pull/9"]}`,
    },
    {
      ...run,
      id: `01a1b000-0000-7000-8000-000000000003`,
      issue: null,
      mode: 4,
      started_at: `2026-11-08T10:00:00.000Z`,
      ended_at: `2026-11-08T10:05:00.000Z`,
      status: `done`,
      cost_micros: 4_200_000,
    },
  ],
  queue: [{
    ...SAMPLE_ROWS.queue[0],
    issue: `spy4x/seed#7`,
    title: `Parked item`,
    status: `blocked`,
    reason: `needs the owner`,
    attempts: 2,
    run_id: OTHER_RUN_ID,
    waits_on: null,
    updated_at: `2026-11-11T19:00:00.000Z`,
  }],
  waiting_checks: [{
    repo: `spy4x/ringmaster`,
    checked_at: `2026-11-11T20:40:00.000Z`,
    error: `HTTP 502`,
  }],
  meta: [{ key: `paused`, value: `two failed runs in a row` }],
}

/** The old engine's database the overview's parity is pinned on. */
export function insertOverviewFixture(db: DatabaseSync): void {
  insertSample(db)
  insertSample(db, VIEW_ROWS)
  insertSample(db, OVERVIEW_ROWS)
}
