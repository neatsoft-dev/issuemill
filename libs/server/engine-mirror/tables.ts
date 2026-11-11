/**
 * The old engine's tables the mirror copies, column by column. The transcript tables are not here
 * (spy4x/ringmaster#50). Each Postgres table is the SQLite name prefixed `engine_`, created by
 * `libs/server/db/migrations/2026_12_16_0004_engine_tables.sql`.
 *
 * @module
 */
import { type Column, ColumnKind as K } from "./columns.ts"

/** One mirrored table. */
export interface TableSpec {
  /** The SQLite table. */
  source: string
  /** The Postgres table. */
  target: string
  /** Postgres names of the key columns, in key order. */
  key: readonly string[]
  columns: readonly Column[]
}

/** The SQLite rowid, the key of a table that has none of its own. */
const ROWID: Column = { name: `source_rowid`, source: `rowid`, kind: K.Int8 }

function table(source: string, key: readonly string[], columns: readonly Column[]): TableSpec {
  return { source, target: `engine_${source}`, key, columns }
}

export const ENGINE_TABLES: readonly TableSpec[] = [
  table(`runs`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `name`, kind: K.Text },
    { name: `mode`, kind: K.Int4 },
    { name: `model`, kind: K.Text },
    { name: `effort`, kind: K.Text },
    { name: `cwd`, kind: K.Text },
    { name: `parent`, kind: K.Uuid, nullable: true },
    { name: `issue`, kind: K.Text, nullable: true },
    { name: `deadline_sec`, kind: K.Int4 },
    { name: `budget_micros`, source: `budget_usd`, kind: K.Micros },
    { name: `max_turns`, kind: K.Int4 },
    { name: `allow`, kind: K.Json },
    { name: `started_at`, kind: K.Timestamp },
    { name: `ended_at`, kind: K.Timestamp, nullable: true },
    { name: `status`, kind: K.Text },
    { name: `activity`, kind: K.Text, nullable: true },
    { name: `cost_micros`, kind: K.Int8, nullable: true },
    { name: `turns`, kind: K.Int4, nullable: true },
    { name: `result`, kind: K.Json, nullable: true },
    { name: `events_offset`, kind: K.Int8 },
    { name: `project`, kind: K.Text, nullable: true },
  ]),
  table(`events`, [`source_rowid`], [
    ROWID,
    { name: `run_id`, kind: K.Uuid },
    { name: `at`, kind: K.Timestamp },
    { name: `kind`, kind: K.Text },
    { name: `detail`, kind: K.Text },
  ]),
  table(`queue`, [`issue`], [
    { name: `issue`, kind: K.Text },
    { name: `title`, kind: K.Text },
    { name: `source`, kind: K.Text },
    { name: `rank`, kind: K.Int4 },
    { name: `status`, kind: K.Text },
    { name: `reason`, kind: K.Text, nullable: true },
    { name: `attempts`, kind: K.Int4 },
    { name: `lease_until`, kind: K.Timestamp, nullable: true },
    { name: `run_id`, kind: K.Uuid, nullable: true },
    { name: `planned_at`, kind: K.Timestamp },
    { name: `updated_at`, kind: K.Timestamp },
    { name: `handoff`, kind: K.Text, nullable: true },
    { name: `waits_on`, kind: K.Json, nullable: true },
    { name: `exclusive`, kind: K.Boolean },
    { name: `merges`, kind: K.Json, nullable: true },
  ]),
  table(`projects`, [`name`], [
    { name: `name`, kind: K.Text },
    { name: `repo`, kind: K.Text },
    { name: `added_at`, kind: K.Timestamp },
    { name: `position`, kind: K.Int4 },
  ]),
  table(`project_limits`, [`project`], [
    { name: `project`, kind: K.Text },
    { name: `max_leads`, kind: K.Int4 },
    { name: `updated_at`, kind: K.Timestamp },
  ]),
  table(`limit_changes`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `project`, kind: K.Text },
    { name: `old`, kind: K.Int4 },
    { name: `new`, kind: K.Int4 },
    { name: `at`, kind: K.Timestamp },
  ]),
  table(`budget_changes`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `old`, kind: K.Int4 },
    { name: `new`, kind: K.Int4 },
    { name: `at`, kind: K.Timestamp },
  ]),
  table(`load_holds`, [`source_rowid`], [
    ROWID,
    { name: `at`, kind: K.Timestamp },
    { name: `load`, kind: K.Float8 },
    { name: `cpus`, kind: K.Int4 },
  ]),
  table(`waiting`, [`project`, `url`], [
    { name: `project`, kind: K.Text },
    { name: `kind`, kind: K.Text },
    { name: `title`, kind: K.Text },
    { name: `url`, kind: K.Text },
    { name: `reason`, kind: K.Text },
    { name: `author`, kind: K.Text },
    { name: `since`, kind: K.Timestamp },
  ]),
  table(`waiting_checks`, [`repo`], [
    { name: `repo`, kind: K.Text },
    { name: `checked_at`, kind: K.Timestamp },
    { name: `error`, kind: K.Text, nullable: true },
  ]),
  table(`asks`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `project`, kind: K.Text },
    { name: `issue`, kind: K.Text, nullable: true },
    { name: `run_id`, kind: K.Uuid, nullable: true },
    { name: `source`, kind: K.Text },
    { name: `kind`, kind: K.Text },
    { name: `question`, kind: K.Text },
    { name: `options`, kind: K.Json },
    { name: `context`, kind: K.Text },
    { name: `url`, kind: K.Text, nullable: true },
    { name: `created_at`, kind: K.Timestamp },
    { name: `answer`, kind: K.Text, nullable: true },
    { name: `answered_at`, kind: K.Timestamp, nullable: true },
    { name: `closed_at`, kind: K.Timestamp, nullable: true },
    { name: `commented_at`, kind: K.Timestamp, nullable: true },
  ]),
  table(`issue_links`, [`from_issue`, `to_issue`, `kind`], [
    { name: `from_issue`, kind: K.Text },
    { name: `to_issue`, kind: K.Text },
    { name: `kind`, kind: K.Text },
    { name: `open`, kind: K.Boolean, nullable: true },
    { name: `seen_at`, kind: K.Timestamp },
  ]),
  table(`lessons`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `run_id`, kind: K.Uuid, nullable: true },
    { name: `at`, kind: K.Timestamp },
    { name: `kind`, kind: K.Text },
    { name: `minutes`, kind: K.Float8, nullable: true },
    { name: `tokens`, kind: K.Int8, nullable: true },
    { name: `detail`, kind: K.Text },
    { name: `status`, kind: K.Text },
    { name: `closed_reason`, kind: K.Text, nullable: true },
  ]),
  table(`pushes`, [`id`], [
    { name: `id`, kind: K.Uuid },
    { name: `at`, kind: K.Timestamp },
    { name: `kind`, kind: K.Text },
    { name: `title`, kind: K.Text },
    { name: `run_id`, kind: K.Uuid, nullable: true },
  ]),
  table(`meta`, [`key`], [
    { name: `key`, kind: K.Text },
    { name: `value`, kind: K.Text },
  ]),
]
