/**
 * The old engine's tables the mirror copies, column by column. Each Postgres table is the SQLite
 * name prefixed `engine_`, created by `libs/server/db/migrations/2026_12_16_0004_engine_tables.sql`
 * and, for the transcript tables, `2026_12_16_0005_engine_transcripts.sql`.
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
    { name: `cause`, kind: K.Text, nullable: true },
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
    { name: `watches`, kind: K.Json, nullable: true },
    { name: `merge_after`, kind: K.Boolean },
    { name: `merge_stopped`, kind: K.Boolean },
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
  table(`project_priorities`, [`project`], [
    { name: `project`, kind: K.Text },
    { name: `weight`, kind: K.Int4 },
    { name: `focus_until`, kind: K.Text, nullable: true },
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
    { name: `signal`, kind: K.Text },
    { name: `value`, kind: K.Float8 },
    { name: `lim`, kind: K.Float8, nullable: true },
    { name: `let_through`, kind: K.Json, nullable: true },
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
    { name: `title`, kind: K.Text, nullable: true },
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
  table(`red_mains`, [`repo`], [
    { name: `repo`, kind: K.Text },
    { name: `pipeline`, kind: K.Int4 },
    { name: `issue`, kind: K.Text, nullable: true },
    { name: `alerted`, kind: K.Boolean },
  ]),
  table(`releases`, [`id`], [
    { name: `id`, kind: K.Int4 },
    { name: `source`, kind: K.Text },
    { name: `repo`, kind: K.Text },
    { name: `issue`, kind: K.Text },
    { name: `level`, kind: K.Text },
    { name: `recipe`, kind: K.Json },
    { name: `version`, kind: K.Text, nullable: true },
    { name: `stage`, kind: K.Text },
    { name: `pr`, kind: K.Text, nullable: true },
    { name: `head`, kind: K.Text, nullable: true },
    { name: `bump`, kind: K.Json, nullable: true },
    { name: `merge_commit`, kind: K.Text, nullable: true },
    { name: `tag`, kind: K.Text, nullable: true },
    { name: `pipeline`, kind: K.Text, nullable: true },
    { name: `since`, kind: K.Timestamp, nullable: true },
    { name: `after`, kind: K.Text, nullable: true },
    { name: `error`, kind: K.Text, nullable: true },
    { name: `joined_to`, kind: K.Int4, nullable: true },
    { name: `created_at`, kind: K.Timestamp },
    { name: `updated_at`, kind: K.Timestamp },
  ]),
  table(`meta`, [`key`], [
    { name: `key`, kind: K.Text },
    { name: `value`, kind: K.Text },
  ]),
]

/**
 * The transcript tables. The transcript import (`libs/server/engine-import`, docs/engine-import.md)
 * writes them from `~/.claude/projects`, so the mirror no longer copies them. Their columns stay
 * here: the import maps its rows through them, so it stores what the mirror stored, and
 * `engine:compare --tables` checks them against the old file.
 */
export const TRANSCRIPT_TABLES: readonly TableSpec[] = [
  // Their ids are TEXT: a subagent's session is `<transcript session>:<agent id>`, and messages
  // and tool calls carry the API's own ids.
  table(`sessions`, [`id`], [
    { name: `id`, kind: K.Text },
    { name: `transcript_session`, kind: K.Text },
    { name: `parent_id`, kind: K.Text, nullable: true },
    { name: `is_subagent`, kind: K.Boolean },
    { name: `agent_type`, kind: K.Text, nullable: true },
    { name: `description`, kind: K.Text, nullable: true },
    { name: `spawn_tool_use_id`, kind: K.Text, nullable: true },
    { name: `project`, kind: K.Text },
    { name: `cwd`, kind: K.Text, nullable: true },
    { name: `git_branch`, kind: K.Text, nullable: true },
    { name: `entrypoint`, kind: K.Text, nullable: true },
    { name: `title`, kind: K.Text, nullable: true },
    { name: `started_at`, kind: K.Timestamp, nullable: true },
    { name: `ended_at`, kind: K.Timestamp, nullable: true },
  ]),
  table(`messages`, [`uuid`], [
    { name: `uuid`, kind: K.Text },
    { name: `session_id`, kind: K.Text },
    { name: `at`, kind: K.Timestamp },
    { name: `role`, kind: K.Text },
    { name: `message_id`, kind: K.Text, nullable: true },
    { name: `model`, kind: K.Text, nullable: true },
    { name: `text`, kind: K.Text, nullable: true },
  ]),
  table(`api_calls`, [`message_id`], [
    { name: `message_id`, kind: K.Text },
    { name: `session_id`, kind: K.Text },
    { name: `at`, kind: K.Timestamp },
    { name: `model`, kind: K.Text },
    { name: `input_tokens`, kind: K.Int8 },
    { name: `output_tokens`, kind: K.Int8 },
    { name: `cache_read_tokens`, kind: K.Int8 },
    { name: `cache_write_5m_tokens`, kind: K.Int8 },
    { name: `cache_write_1h_tokens`, kind: K.Int8 },
    { name: `cost_micros`, kind: K.Int8, nullable: true },
  ]),
  table(`tool_calls`, [`id`], [
    { name: `id`, kind: K.Text },
    { name: `session_id`, kind: K.Text },
    { name: `name`, kind: K.Text },
    { name: `input`, kind: K.JsonText },
    { name: `started_at`, kind: K.Timestamp },
    { name: `ended_at`, kind: K.Timestamp, nullable: true },
    { name: `duration_ms`, kind: K.Int8, nullable: true },
    { name: `is_error`, kind: K.Boolean, nullable: true },
    { name: `output`, kind: K.Text, nullable: true },
    { name: `resumed_agent_id`, kind: K.Text, nullable: true },
  ]),
  table(`transcript_files`, [`path`], [
    { name: `path`, kind: K.Text },
    { name: `session_id`, kind: K.Text },
    { name: `offset`, kind: K.Int8 },
    { name: `mtime_ms`, kind: K.Float8 },
  ]),
  table(`session_prs`, [`session_id`, `url`], [
    { name: `session_id`, kind: K.Text },
    { name: `url`, kind: K.Text },
    { name: `repo`, kind: K.Text, nullable: true },
    { name: `number`, kind: K.Int4, nullable: true },
    { name: `at`, kind: K.Timestamp },
  ]),
]

/**
 * PR state from GitHub. The transcript import reads it with `gh` after each pass
 * (`libs/server/engine-import/pr-stats.ts`), so the mirror no longer copies it; the rows it copied
 * before stay as the import's starting state.
 */
export const PR_STATS_TABLE: TableSpec = table(`pr_stats`, [`url`], [
  { name: `url`, kind: K.Text },
  { name: `repo`, kind: K.Text },
  { name: `number`, kind: K.Int4 },
  { name: `state`, kind: K.Text, nullable: true },
  { name: `merged_at`, kind: K.Timestamp, nullable: true },
  { name: `additions`, kind: K.Int4, nullable: true },
  { name: `deletions`, kind: K.Int4, nullable: true },
  { name: `checked_at`, kind: K.Timestamp },
  { name: `title`, kind: K.Text, nullable: true },
  { name: `merge_commit`, kind: K.Text, nullable: true },
  { name: `main_ci`, kind: K.Text, nullable: true },
])

/** Every table the import writes and `engine:compare --tables` checks: the transcripts and PRs. */
export const IMPORTED_TABLES: readonly TableSpec[] = [...TRANSCRIPT_TABLES, PR_STATS_TABLE]

/** Every table of the old file, for the tests and checks that copy a whole fixture of it. */
export const OLD_ENGINE_TABLES: readonly TableSpec[] = [...ENGINE_TABLES, ...IMPORTED_TABLES]
