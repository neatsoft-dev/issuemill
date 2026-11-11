/// <reference lib="deno.ns" />
/**
 * A SQLite database shaped like the old engine's, for tests: the DDL, one realistic row per
 * mirrored table, and a generic insert.
 *
 * @module
 */
import { DatabaseSync } from "node:sqlite"
import { OLD_ENGINE_DDL } from "./old-schema.ts"

/** The ids the sample rows use. */
export const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
export const OTHER_RUN_ID = `01a1cc62-7632-750d-be7e-f3d10bd7a56e`

/** A row of a table, by SQLite column name. */
export type SqliteRow = Record<string, string | number | null>

/** One row per mirrored table, as the old engine writes them. */
export const SAMPLE_ROWS: Record<string, SqliteRow[]> = {
  runs: [{
    id: RUN_ID,
    name: `tick`,
    mode: 3,
    model: `opus`,
    effort: `medium`,
    cwd: `/srv/code`,
    parent: null,
    issue: `spy4x/ringmaster#49`,
    deadline_sec: 10800,
    budget_usd: 19.99,
    max_turns: 0,
    allow: `["Bash(gh issue view *)"]`,
    started_at: `2026-11-11T20:52:52.552Z`,
    ended_at: null,
    status: `running`,
    activity: `Claiming #49.`,
    cost_micros: 1_250_000,
    turns: 12,
    result: `{"status":"done","summary":"ok"}`,
    events_offset: 74738,
    project: `ringmaster`,
  }],
  events: [
    { run_id: RUN_ID, at: `2026-11-11T20:55:57.115Z`, kind: `start`, detail: `started` },
    { run_id: RUN_ID, at: `2026-11-11T20:55:57.137Z`, kind: `tool`, detail: `Bash: status` },
  ],
  queue: [{
    issue: `spy4x/ringmaster#62`,
    title: `Rebuild 15`,
    source: `milestone:Ringmaster on Seed`,
    rank: 19,
    status: `waiting`,
    reason: `blocked by spy4x/ringmaster#61`,
    attempts: 0,
    lease_until: null,
    run_id: RUN_ID,
    planned_at: `2026-11-11T20:50:47.819Z`,
    updated_at: `2026-11-11T20:53:48.459Z`,
    handoff: null,
    waits_on: `["spy4x/ringmaster#61"]`,
    exclusive: 1,
    merges: null,
  }],
  projects: [{
    name: `seed`,
    repo: `spy4x/seed`,
    added_at: `2026-11-07T22:17:41.362Z`,
    position: 4,
  }],
  project_limits: [{ project: `seed`, max_leads: 1, updated_at: `2026-11-11T20:40:51.725Z` }],
  limit_changes: [{
    id: `01a1b6d2-d7cf-7580-bf9c-222915188203`,
    project: `seed`,
    old: 0,
    new: 1,
    at: `2026-11-07T16:23:53.530Z`,
  }],
  budget_changes: [{
    id: `01a1bc82-9e89-70aa-8105-8161264c8f66`,
    old: 300,
    new: 350,
    at: `2026-11-08T18:53:59.299Z`,
  }],
  load_holds: [{ at: `2026-11-11T19:39:09.178Z`, load: 16.04, cpus: 16 }],
  waiting: [{
    project: `seed`,
    kind: `question`,
    title: `A question`,
    url: `https://github.com/spy4x/seed/issues/1`,
    reason: `An agent asked you a question.`,
    author: `spy4x`,
    since: `2026-11-10T19:29:27Z`,
  }],
  waiting_checks: [{ repo: `spy4x/seed`, checked_at: `2026-11-11T20:45:54.012Z`, error: null }],
  asks: [{
    id: `0190f5c2-0000-7000-8000-0000000000a1`,
    project: `seed`,
    issue: null,
    run_id: OTHER_RUN_ID,
    source: OTHER_RUN_ID,
    kind: `decision`,
    question: `Keep the name?`,
    options: `[{"label":"Keep","detail":"No work."}]`,
    context: ``,
    url: null,
    created_at: `2026-11-11T20:53:47.992Z`,
    answer: null,
    answered_at: null,
    closed_at: null,
    commented_at: null,
  }],
  issue_links: [{
    from_issue: `spy4x/seed#2`,
    to_issue: `spy4x/seed#1`,
    kind: `related`,
    open: null,
    seen_at: `2026-11-07T19:41:48.673Z`,
  }],
  lessons: [{
    id: `01a1cc63-6434-74be-9626-93239735c2a6`,
    run_id: RUN_ID,
    at: `2026-11-11T20:53:48.212Z`,
    kind: `ci-wait`,
    minutes: 12.5,
    tokens: 4200,
    detail: `Waited on CI.`,
    status: `open`,
    closed_reason: null,
  }],
  pushes: [{
    id: `01a1b1cf-88b2-73b3-9519-fa6ed661612d`,
    at: `2026-11-06T17:02:10.610Z`,
    kind: `urgent`,
    title: `Background lead paused`,
    run_id: null,
  }],
  meta: [{ key: `daily_budget_usd`, value: `200` }],
}

/**
 * Opens a SQLite database at `path` (in memory by default) with the old engine's tables. Foreign
 * keys stay off, as on the old engine's connections, so an event may name a run the file lacks.
 */
export function createOldEngine(path = `:memory:`): DatabaseSync {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
  db.exec(OLD_ENGINE_DDL)
  return db
}

/** Inserts `row` into `table`. */
export function insertRow(db: DatabaseSync, table: string, row: SqliteRow): void {
  const names = Object.keys(row)
  db.prepare(
    `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(`, `)}) ` +
      `VALUES (${names.map(() => `?`).join(`, `)})`,
  ).run(...names.map((name) => row[name]))
}

/** Inserts every row of {@link SAMPLE_ROWS}. */
export function insertSample(db: DatabaseSync): void {
  for (const [table, rows] of Object.entries(SAMPLE_ROWS)) {
    for (const row of rows) insertRow(db, table, row)
  }
}
