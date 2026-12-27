/**
 * The tables the transcript import writes, column by column: the transcripts and pull requests'
 * state. Each keeps the name the old engine gave it, prefixed `engine_`.
 *
 * @module
 */
import { type Column, ColumnKind as K } from "./columns.ts"

/** One table and its columns. */
export interface TableSpec {
  /** The SQLite table. */
  source: string
  /** The Postgres table. */
  target: string
  /** Postgres names of the key columns, in key order. */
  key: readonly string[]
  columns: readonly Column[]
}

/** A spec whose Postgres table is `source` prefixed `engine_`. */
export function table(
  source: string,
  key: readonly string[],
  columns: readonly Column[],
): TableSpec {
  return { source, target: `engine_${source}`, key, columns }
}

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
