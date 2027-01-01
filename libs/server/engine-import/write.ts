/**
 * Writes one chunk of a transcript into the `engine_*` transcript tables, with the old engine's
 * upsert rules, and links subagents to their parents.
 *
 * Every name in the SQL comes from `TRANSCRIPT_TABLES`, never from a transcript, and every value
 * travels as one JSON parameter, read back with `jsonb_to_recordset`, as the mirror writes.
 *
 * @module
 */
import type postgres from "postgres"
import { type MappedRow, recordShape } from "./row.ts"
import { callCost, callTokens } from "@server/engine-runs/cost.ts"
import type { Transcript } from "./list.ts"
import type { AgentMeta } from "./meta.ts"
import type { Batch } from "./parse.ts"
import { sqliteText } from "./columns.ts"
import { mapColumns, tableSpec } from "./rows.ts"

const SESSIONS = tableSpec(`sessions`)
const MESSAGES = tableSpec(`messages`)
const API_CALLS = tableSpec(`api_calls`)
const TOOL_CALLS = tableSpec(`tool_calls`)
const FILES = tableSpec(`transcript_files`)
const SESSION_PRS = tableSpec(`session_prs`)

type Spec = typeof SESSIONS

const quote = (name: string) => `"${name}"`

/** `jsonb_to_recordset($1) AS r(...)` over the given columns of `spec`. */
function recordset(spec: Spec, names: readonly string[]): string {
  return `jsonb_to_recordset($1::text::jsonb) AS r${recordShape(spec, names)}`
}

/**
 * An insert of the rows in `$1`. With `sets`, a row whose key exists takes those values (SQL over
 * the old row `o` and the new one `excluded`), and only when one of them differs, so the count
 * holds only rows that changed. Without, a row whose key exists is left as it is.
 */
function insertSql(spec: Spec, names: readonly string[], sets?: Record<string, string>): string {
  const columns = names.map(quote).join(`, `)
  const insert = `INSERT INTO ${quote(spec.target)} AS o (${columns}) ` +
    `SELECT ${columns} FROM ${recordset(spec, names)} `
  if (!sets) return insert + `ON CONFLICT DO NOTHING`
  const targets = Object.keys(sets).map(quote)
  const values = Object.values(sets)
  return insert + `ON CONFLICT (${spec.key.map(quote).join(`, `)}) DO UPDATE SET ` +
    targets.map((target, index) => `${target} = ${values[index]}`).join(`, `) +
    ` WHERE (${targets.map((target) => `o.${target}`).join(`, `)}) IS DISTINCT FROM ` +
    `(${values.join(`, `)})`
}

/** Writes `rows` (all with the same columns) and answers how many rows changed. */
async function write(
  tx: postgres.TransactionSql,
  spec: Spec,
  rows: MappedRow[],
  sets?: Record<string, string>,
): Promise<number> {
  if (rows.length === 0) return 0
  const result = await tx.unsafe(insertSql(spec, Object.keys(rows[0]), sets), [
    JSON.stringify(rows),
  ])
  return result.count
}

/**
 * Whether a row of `file` comes from a line copied out of another session's transcript. A fork or a
 * resume copies earlier lines into a new main transcript with their `sessionId` unchanged; a
 * subagent's lines all carry their main session's, so a subagent file holds no copies.
 */
export function isCopy(file: Transcript, sessionId: string | undefined): boolean {
  return !file.metaPath && sessionId !== undefined && sessionId !== file.sessionId
}

/**
 * Writes rows that belong to a session, as the old engine's incremental import left them, where
 * the original transcript was always read before its copies. The file's own row takes the row
 * over (`session_id`) whatever file was read first; a copied row is stored under the file's
 * session only when no row has its key yet. Both take `sets`, so a copy still updates a call's
 * tokens as before. Answers how many rows changed.
 */
async function writeOwned(
  tx: postgres.TransactionSql,
  spec: Spec,
  rows: { copy: boolean; row: MappedRow }[],
  sets: Record<string, string> = {},
): Promise<number> {
  const own = new Map<string, MappedRow>()
  // One INSERT may not update a row twice: a key repeated in the file keeps its first line.
  for (const { copy, row } of rows) {
    const key = JSON.stringify(spec.key.map((name) => row[name]))
    if (!copy && !own.has(key)) own.set(key, row)
  }
  const copies = rows.filter(({ copy }) => copy).map(({ row }) => row)
  return await write(tx, spec, [...own.values()], { ...sets, session_id: `excluded.session_id` }) +
    await write(tx, spec, copies, Object.keys(sets).length > 0 ? sets : undefined)
}

/**
 * The old engine's session upsert: meta fields and the title take the new value, the place
 * (`cwd`, branch, entrypoint) keeps the first one, and the span widens. SQLite's two-argument
 * `MIN` and `MAX` give NULL when either side is NULL, as the `CASE` does here.
 */
const SESSION_SETS: Record<string, string> = {
  agent_type: `COALESCE(excluded.agent_type, o.agent_type)`,
  description: `COALESCE(excluded.description, o.description)`,
  spawn_tool_use_id: `COALESCE(excluded.spawn_tool_use_id, o.spawn_tool_use_id)`,
  cwd: `COALESCE(o.cwd, excluded.cwd)`,
  git_branch: `COALESCE(o.git_branch, excluded.git_branch)`,
  entrypoint: `COALESCE(o.entrypoint, excluded.entrypoint)`,
  title: `COALESCE(excluded.title, o.title)`,
  started_at: `CASE WHEN o.started_at IS NULL OR excluded.started_at IS NULL THEN NULL ` +
    `ELSE LEAST(o.started_at, excluded.started_at) END`,
  ended_at: `CASE WHEN o.ended_at IS NULL OR excluded.ended_at IS NULL THEN NULL ` +
    `ELSE GREATEST(o.ended_at, excluded.ended_at) END`,
}

/** A call's tokens and cost take the latest line's; its session, time and model stay. */
const CALL_SETS: Record<string, string> = Object.fromEntries(
  [
    `input_tokens`,
    `output_tokens`,
    `cache_read_tokens`,
    `cache_write_5m_tokens`,
    `cache_write_1h_tokens`,
    `cost_micros`,
  ].map((name) => [name, `excluded.${name}`]),
)

const FILE_SETS: Record<string, string> = {
  offset: `excluded."offset"`,
  mtime_ms: `excluded.mtime_ms`,
}

/**
 * SQLite's `CAST(ROUND((julianday(end) - julianday(start)) * 86400000) AS INTEGER)`, through the
 * migration's `engine_julianday` and `engine_round`, which give SQLite's results.
 */
const DURATION = `engine_round((engine_julianday(r.ended_at) - engine_julianday(o.started_at)) ` +
  `* 86400000)::int8`

const RESULT_COLUMNS = [`ended_at`, `is_error`, `output`, `resumed_agent_id`]

/** Ends the tool calls in `$1`; a call that is not stored is left alone, as in the old engine. */
function resultSql(): string {
  const sets = [...RESULT_COLUMNS.map((name) => [name, `r.${name}`]), [`duration_ms`, DURATION]]
  return `UPDATE ${quote(TOOL_CALLS.target)} AS o SET ` +
    sets.map(([name, value]) => `${quote(name)} = ${value}`).join(`, `) +
    ` FROM ${recordset(TOOL_CALLS, [`id`, ...RESULT_COLUMNS])} WHERE o.id = r.id AND ` +
    `(${sets.map(([name]) => `o.${quote(name)}`).join(`, `)}) IS DISTINCT FROM ` +
    `(${sets.map(([, value]) => value).join(`, `)})`
}

const RESULT_SQL = resultSql()

/** Where a file's read stopped: the offset after its last complete line, and its mtime or 0. */
export interface FileState {
  offset: number
  mtimeMs: number
}

/**
 * Writes one chunk of `file` and its new state inside `tx`, as the old engine's `writeBatch` did,
 * and answers how many transcript rows changed; the file's own state is not counted.
 */
export async function writeChunk(
  tx: postgres.TransactionSql,
  file: Transcript,
  meta: AgentMeta | undefined,
  batch: Batch,
  state: FileState,
): Promise<number> {
  const session = file.sessionId
  let changed = 0
  await write(tx, FILES, [mapColumns(FILES, {
    path: file.path,
    session_id: session,
    offset: state.offset,
    mtime_ms: state.mtimeMs,
  })], FILE_SETS)

  if (batch.firstAt !== undefined) {
    changed += await write(tx, SESSIONS, [mapColumns(SESSIONS, {
      id: session,
      transcript_session: file.transcriptSession,
      parent_id: file.metaPath ? file.transcriptSession : null,
      is_subagent: file.metaPath ? 1 : 0,
      agent_type: meta?.agentType,
      description: meta?.description,
      spawn_tool_use_id: meta?.toolUseId,
      project: file.project,
      cwd: batch.cwd,
      git_branch: batch.gitBranch,
      entrypoint: batch.entrypoint,
      title: batch.title,
      started_at: batch.firstAt,
      ended_at: batch.lastAt,
    })], SESSION_SETS)
  } else if (batch.title !== undefined) {
    const row = mapColumns(SESSIONS, { id: session, title: batch.title })
    const result = await tx`UPDATE engine_sessions SET title = ${row.title}
      WHERE id = ${row.id} AND title IS DISTINCT FROM ${row.title}`
    changed += result.count
  }

  // A copy may lack its source id. Check the stored UUID too, before either ownership path.
  let messages = batch.messages
  if (messages.length) {
    const sources = new Set([file.transcriptSession])
    for (const { sessionId } of messages) {
      if (sessionId !== undefined) sources.add(sqliteText(sessionId))
    }
    const [{ ids, uuids }] = await tx<{ ids: string[]; uuids: string[] }[]>`
      SELECT ARRAY(SELECT id FROM engine_expired_transcripts
        WHERE id = ANY(${[...sources]}::text[])) AS ids,
        ARRAY(SELECT uuid FROM engine_expired_messages
        WHERE uuid = ANY(${messages.map((m) => sqliteText(m.uuid))}::text[])) AS uuids`
    const expired = new Set(ids)
    const removed = new Set(uuids)
    messages = expired.has(file.transcriptSession)
      ? []
      : messages.filter((m) =>
        !removed.has(sqliteText(m.uuid)) &&
        (m.sessionId === undefined || !expired.has(sqliteText(m.sessionId)))
      )
  }
  changed += await writeOwned(
    tx,
    MESSAGES,
    messages.map((message) => ({
      copy: isCopy(file, message.sessionId),
      row: mapColumns(MESSAGES, {
        uuid: message.uuid,
        session_id: session,
        at: message.at,
        role: message.role,
        message_id: message.messageId,
        model: message.model,
        text: message.text,
      }),
    })),
  )

  changed += await writeOwned(
    tx,
    API_CALLS,
    [...batch.calls].map(([messageId, { at, model, usage, sessionId }]) => {
      const tokens = callTokens(usage)
      const row = mapColumns(API_CALLS, {
        message_id: messageId,
        session_id: session,
        at,
        model,
        input_tokens: tokens.input,
        output_tokens: tokens.output,
        cache_read_tokens: tokens.read,
        cache_write_5m_tokens: tokens.write5m,
        cache_write_1h_tokens: tokens.write1h,
        cost_micros: callCost(model, usage),
      })
      return { copy: isCopy(file, sessionId), row }
    }),
    CALL_SETS,
  )

  changed += await writeOwned(
    tx,
    TOOL_CALLS,
    batch.toolUses.map((use) => ({
      copy: isCopy(file, use.sessionId),
      row: mapColumns(TOOL_CALLS, {
        id: use.id,
        session_id: session,
        name: use.name,
        input: use.input,
        started_at: use.at,
      }),
    })),
  )

  // One UPDATE sets a row once, so a call ended twice in the chunk keeps its last result, as the
  // old engine's updates one after the other did.
  const results = new Map(batch.toolResults.map((result) => [result.id, result]))
  if (results.size > 0) {
    const rows = [...results.values()].map((result) =>
      mapColumns(TOOL_CALLS, {
        id: result.id,
        ended_at: result.at,
        is_error: result.isError ? 1 : 0,
        output: result.output,
        resumed_agent_id: result.resumedAgentId,
      })
    )
    changed += (await tx.unsafe(RESULT_SQL, [JSON.stringify(rows)])).count
  }

  changed += await write(
    tx,
    SESSION_PRS,
    batch.prs.map((pr) =>
      mapColumns(SESSION_PRS, {
        session_id: session,
        url: pr.url,
        repo: pr.repo,
        number: pr.number,
        at: pr.at,
      })
    ),
  )
  return changed
}

/**
 * Sets each subagent's parent: the session whose tool call spawned it, else its transcript's main
 * session. Answers how many parents changed.
 */
export async function linkSubagents(tx: postgres.TransactionSql): Promise<number> {
  const result = await tx`
    UPDATE engine_sessions AS s SET parent_id = p.parent_id
    FROM (
      SELECT id, COALESCE(
        (SELECT session_id FROM engine_tool_calls WHERE id = sessions.spawn_tool_use_id),
        transcript_session) AS parent_id
      FROM engine_sessions AS sessions WHERE is_subagent
    ) AS p
    WHERE s.id = p.id AND s.parent_id IS DISTINCT FROM p.parent_id`
  return result.count
}
