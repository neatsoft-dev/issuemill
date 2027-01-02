import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { compareTables } from "@server/engine-mirror/+lib.ts"
import {
  expireMessages,
  IMPORT_LOCK,
  type ImportOptions,
  importTranscripts,
  TRANSCRIPT_TABLES,
  type TranscriptFiles,
} from "@server/engine-import/+lib.ts"
import { listenForEngineChanges } from "@server/engine-events/change-notify.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import { type MemoryFiles, memoryFiles } from "@server/engine-import/testing/memory-files.ts"
import {
  APPENDED,
  FIRST,
  FIRST_MTIME,
  FIXTURE_CHUNK,
  MAIN_PATH,
  ROOT,
  SECOND_MTIME,
  SINCE,
  STALE_FILES,
  STALE_MTIME,
  STALE_PATH,
} from "@server/engine-import/testing/fixture.ts"
import { OLD_ROWS } from "@server/engine-import/testing/old-rows.ts"
import { callCost } from "@server/engine-runs/+lib.ts"
import { readStalls } from "@server/engine-overview/banner.ts"
import { landsFirst } from "./lands-first.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { compareMigrationFiles } from "@spy4x/server/db"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The transcript import (docs/engine-import.md) against a real Postgres with every migration
 * applied, over in-memory transcripts. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const SESSION = `01a1d100-0000-7000-8000-000000000001`
const PATH = `${ROOT}/-srv-code-app/${SESSION}.jsonl`

/** The schema `sql` writes to: change hints of the integration files running beside it name theirs. */
async function currentSchema(sql: postgres.Sql): Promise<string> {
  const [{ schema }] = await sql<{ schema: string }[]>`SELECT current_schema() AS schema`
  return schema
}

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

const MIGRATION = `t_2026_12_28_112139_import_completion.sql`
const BEFORE = migrationNames().filter((name) => compareMigrationFiles(name, MIGRATION) < 0)

async function completion(sql: postgres.Sql) {
  const rows = await sql`SELECT completed_at FROM engine_import_completion`
  return rows.map((row) => row.completed_at)
}

Deno.test("the completion migration leaves an empty installation without a timestamp", async () => {
  await withFreshSchema(async (sql) => {
    await applyMigrations(sql, [MIGRATION])
    expect(await completion(sql)).toEqual([])
  }, BEFORE)
})

for (const end of [null, new Date(`2026-11-03T00:00:00Z`)]) {
  Deno.test(`the completion migration seeds the latest session ${end ? `end` : `start`}`, async () => {
    await withFreshSchema(async (sql) => {
      const start = new Date(`2026-11-02T00:00:00Z`)
      await sql`INSERT INTO engine_sessions
        (id, transcript_session, is_subagent, project, started_at, ended_at) VALUES
        ('a', 'a', false, 'app', ${SINCE}, ${end ?? SINCE}),
        ('b', 'b', false, 'app', ${start}, NULL)`
      await applyMigrations(sql, [MIGRATION])
      expect(await completion(sql)).toEqual([end ?? start])
    }, BEFORE)
  })
}

/** One pass at {@link SINCE}; it must succeed. */
async function pass(sql: postgres.Sql, files: TranscriptFiles, extra: Partial<ImportOptions> = {}) {
  const result = await importTranscripts({
    files,
    sql,
    projectsDir: ROOT,
    now: () => new Date(SINCE),
    ...extra,
  })
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return result.output
}

function put(files: MemoryFiles, map: Record<string, string>, mtimeMs: number) {
  for (const [path, text] of Object.entries(map)) files.put(path, text, mtimeMs)
}

/** A user line at `minute` past 09:00 on 2026-11-02, with a uuid of its own. */
function userLine(minute: number, text = `line ${minute}`): string {
  const at = new Date(Date.parse(`2026-11-02T09:00:00.000Z`) + minute * 60_000).toISOString()
  return `${
    JSON.stringify({
      type: `user`,
      uuid: `m-${minute}`,
      timestamp: at,
      message: { role: `user`, content: text },
    })
  }\n`
}

async function count(sql: postgres.Sql, table: string): Promise<number> {
  const [row] = await sql.unsafe(`SELECT count(*)::int AS n FROM "${table}"`)
  return row.n
}

/** Every transcript table's rows with the transaction that last wrote each. */
async function writes(sql: postgres.Sql): Promise<unknown[]> {
  const tables = [
    `engine_sessions`,
    `engine_messages`,
    `engine_api_calls`,
    `engine_tool_calls`,
    `engine_session_prs`,
  ]
  const all = []
  for (const table of tables) {
    all.push(await sql.unsafe(`SELECT xmin::text, * FROM "${table}" ORDER BY 2, 3`))
  }
  return all
}

Deno.test("two passes in chunks store the rows the old engine stored for the same transcripts", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    put(files, FIRST, FIRST_MTIME)
    put(files, STALE_FILES, STALE_MTIME)
    expect(await pass(sql, files, { chunkBytes: FIXTURE_CHUNK })).toMatchObject({
      files: 6,
      lines: 17,
    })
    for (const [path, text] of Object.entries(APPENDED)) files.append(path, text, SECOND_MTIME)
    expect(await pass(sql, files, { chunkBytes: FIXTURE_CHUNK })).toMatchObject({
      files: 3,
      lines: 8,
    })

    const old = createOldEngine()
    for (const [table, rows] of Object.entries(OLD_ROWS)) {
      for (const row of rows) insertRow(old, table, row as Parameters<typeof insertRow>[2])
    }
    const result = await compareTables(old, sql, TRANSCRIPT_TABLES)
    old.close()
    expect(result.error).toBeUndefined()
    for (const line of result.output) {
      expect({ table: line.view, onlyOld: line.onlySqlite, onlyNew: line.onlyPostgres }).toEqual({
        table: line.view,
        onlyOld: [],
        onlyNew: [],
      })
      expect(line.postgres).toBeGreaterThan(0)
    }
    expect(result.success).toBe(true)
  })
})

Deno.test("a second pass changes nothing, and appended lines add only themselves", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    put(files, FIRST, FIRST_MTIME)
    const first = await pass(sql, files, { chunkBytes: FIXTURE_CHUNK })
    expect(first.changed).toBeGreaterThan(0)
    const before = await writes(sql)

    // Only the main transcript's unfinished last line is read again: its mtime waits for a whole
    // line, as the old engine's did. Every other file is skipped.
    files.reads.length = 0
    expect(await pass(sql, files)).toEqual({ files: 1, lines: 0, changed: 0 })
    const tail = new TextEncoder().encode(FIRST[MAIN_PATH]).length - 20
    expect(files.reads.map(([path, offset]) => [path, offset])).toEqual([[MAIN_PATH, tail]])
    expect(await writes(sql)).toEqual(before)

    // The same bytes under a new mtime: read again from the stored offset, nothing changes.
    files.put(MAIN_PATH, FIRST[MAIN_PATH], SECOND_MTIME)
    expect(await pass(sql, files)).toMatchObject({ changed: 0 })
    expect(await writes(sql)).toEqual(before)

    // Every file read again from its start, as after lost offsets: every row is written again with
    // the values it has, so none changes and none is rewritten. In one chunk per file: a chunk
    // boundary between two lines of one API call sets its usage twice, as the old engine did.
    await sql`DELETE FROM engine_transcript_files`
    expect(await pass(sql, files)).toMatchObject({
      lines: 17,
      changed: 0,
    })
    expect(await writes(sql)).toEqual(before)

    const messages = await count(sql, `engine_messages`)
    files.append(MAIN_PATH, `the rest"}}\n${userLine(1)}`, SECOND_MTIME + 1)
    const appended = await pass(sql, files)
    expect(appended).toEqual({ files: 1, lines: 2, changed: 2 })
    expect(await count(sql, `engine_messages`)).toBe(messages + 1)
  })
})

Deno.test("the first pass stores import_since, a stored one is kept, and older entries are dropped", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(0), FIRST_MTIME)
    await pass(sql, files)
    const [first] = await sql`SELECT value FROM engine_meta WHERE key = 'import_since'`
    expect(first.value).toBe(SINCE)

    await withSchema(async (other) => {
      // The mirror copied the old engine's moment: the import starts from it, not from now.
      await other`INSERT INTO engine_meta (key, value) VALUES ('import_since', '2026-11-02T09:00:30.000Z')`
      files.append(PATH, userLine(1), Date.parse(`2026-11-02T10:00:00.000Z`))
      await pass(other, files)
      const [kept] = await other`SELECT value FROM engine_meta WHERE key = 'import_since'`
      expect(kept.value).toBe(`2026-11-02T09:00:30.000Z`)
      const rows = await other`SELECT uuid FROM engine_messages`
      expect(rows.map((row) => row.uuid)).toEqual([`m-1`])
    })
  })
})

Deno.test("a transcript last modified before import_since is never read", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    put(files, STALE_FILES, STALE_MTIME)
    expect(await pass(sql, files)).toEqual({ files: 0, lines: 0, changed: 0 })
    expect(files.reads.filter(([path]) => path === STALE_PATH)).toEqual([])
    expect(await count(sql, `engine_transcript_files`)).toBe(0)
  })
})

Deno.test("a file that shrank is read again from its start without duplicate rows", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1) + userLine(2) + userLine(3), FIRST_MTIME)
    await pass(sql, files)
    files.put(PATH, userLine(1) + userLine(4), SECOND_MTIME)
    expect(await pass(sql, files)).toEqual({ files: 1, lines: 2, changed: 2 })
    const rows = await sql`SELECT uuid FROM engine_messages ORDER BY uuid`
    expect(rows.map((row) => row.uuid)).toEqual([`m-1`, `m-2`, `m-3`, `m-4`])
    const [file] =
      await sql`SELECT "offset"::int AS "offset", mtime_ms FROM engine_transcript_files`
    expect(file).toEqual({ offset: (userLine(1) + userLine(4)).length, mtime_ms: SECOND_MTIME })
  })
})

Deno.test("a file touched without new bytes only has its new mtime recorded", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    await pass(sql, files)
    files.put(PATH, userLine(1), SECOND_MTIME)
    files.reads.length = 0
    expect(await pass(sql, files)).toEqual({ files: 0, lines: 0, changed: 0 })
    expect(files.reads).toEqual([])
    const [file] = await sql`SELECT mtime_ms FROM engine_transcript_files`
    expect(file.mtime_ms).toBe(SECOND_MTIME)
  })
})

Deno.test("a pass stopped between two chunks keeps what it wrote and leaves the rest for the next", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    await pass(sql, files)
    files.put(PATH, userLine(1) + userLine(2) + userLine(3), FIRST_MTIME)
    const chunkBytes = userLine(1).length + 10
    let reads = 0
    const failing: TranscriptFiles = {
      ...files,
      readFrom(path, offset, length) {
        if (++reads > 1) return Promise.reject(new Error(`disk gone`))
        return files.readFrom(path, offset, length)
      },
    }
    const schema = await currentSchema(sql)
    const changes: number[] = []
    const stop = await listenForEngineChanges(sql, {
      onChange: (change) => void (change.schema === schema && changes.push(change.changed)),
    })
    try {
      const stopped = await importTranscripts({
        files: failing,
        sql,
        projectsDir: ROOT,
        now: () => new Date(SECOND_MTIME),
        chunkBytes,
      })
      expect(stopped).toEqual({
        success: false,
        output: { files: 1, lines: 1, changed: 2 },
        error: `disk gone`,
      })
      expect(await completion(sql)).toEqual([new Date(SINCE)])
      const [file] =
        await sql`SELECT "offset"::int AS "offset", mtime_ms FROM engine_transcript_files`
      expect(file).toEqual({ offset: userLine(1).length, mtime_ms: 0 })
      // A failed pass still announces the rows it changed.
      await waitFor(() => changes.length > 0)
      expect(changes).toEqual([2])

      expect(await pass(sql, files, { chunkBytes })).toMatchObject({ lines: 2 })
      expect(await count(sql, `engine_messages`)).toBe(3)
    } finally {
      await stop()
    }
  })
})

Deno.test("a file that returns no bytes, as one emptied after its stat, is read once", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    let reads = 0
    const emptied: TranscriptFiles = {
      ...files,
      readFrom() {
        // A second read means the loop retried instead of stopping; fail rather than spin.
        if (++reads > 1) return Promise.reject(new Error(`read the emptied file again`))
        return Promise.resolve(new Uint8Array())
      },
    }
    expect(await pass(sql, emptied)).toEqual({ files: 1, lines: 0, changed: 0 })
    expect(reads).toBe(1)
  })
})

Deno.test("a changed pass records completion after reading the transcript", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    await pass(sql, files, { now: () => new Date(files.reads.length ? SECOND_MTIME : SINCE) })
    expect(await completion(sql)).toEqual([new Date(SECOND_MTIME)])
  })
})

Deno.test("a failed completion write rolls back subagent links", async () => {
  await withFreshSchema(async (sql) => {
    await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
      VALUES ('a:b', 'a', true, 'app')`
    await sql`ALTER TABLE engine_import_completion ADD CONSTRAINT refuse CHECK (false)`
    const result = await importTranscripts({
      files: memoryFiles(),
      sql,
      projectsDir: ROOT,
      now: () => new Date(SINCE),
    })
    expect(result).toMatchObject({ success: false, error: expect.stringContaining(`refuse`) })
    const [row] = await sql`SELECT parent_id FROM engine_sessions`
    expect(row.parent_id).toBeNull()
  })
})

Deno.test("a pass that changed rows announces it on engine_change, and an idle one does not", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    const schema = await currentSchema(sql)
    const changes: number[] = []
    const stop = await listenForEngineChanges(sql, {
      onChange: (change) => void (change.schema === schema && changes.push(change.changed)),
    })
    try {
      await pass(sql, files)
      await waitFor(() => changes.length > 0)
      // The session and its message.
      expect(changes).toEqual([2])
      const idle = await pass(sql, files, { now: () => new Date(FIRST_MTIME) })
      expect(idle).toEqual({ files: 0, lines: 0, changed: 0 })
      expect(await completion(sql)).toEqual([new Date(FIRST_MTIME)])
      files.put(PATH, userLine(1), SECOND_MTIME)
      await pass(sql, files, { now: () => new Date(SECOND_MTIME) })
      expect(await completion(sql)).toEqual([new Date(SECOND_MTIME)])
      // A round trip after the idle passes: a hint they sent would have arrived before it.
      await sql`SELECT pg_notify('engine_change', json_build_object('changed', 1, 'schema', current_schema())::text)`
      await waitFor(() => changes.length > 1)
      expect(changes).toEqual([2, 1])
    } finally {
      await stop()
    }
  })
})

Deno.test("a pass waits for one already running before it reads anything", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    const holder = await sql.reserve()
    try {
      await holder`SELECT pg_advisory_lock(${IMPORT_LOCK})`
      const waiting = pass(sql, files)
      await waitFor(async () => {
        const blocked = await sql`SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
          WHERE locktype = 'advisory' AND objid = ${IMPORT_LOCK} AND NOT granted
            AND application_name = current_setting('application_name')`
        return blocked.length > 0
      })
      expect(files.reads).toEqual([])
      const whileLocked = await completion(sql)
      // Written while the pass waits: a pass that read before locking would miss it.
      files.append(PATH, userLine(2), SECOND_MTIME)
      await holder`SELECT pg_advisory_unlock(${IMPORT_LOCK})`
      expect(await waiting).toMatchObject({ lines: 2 })
      expect(whileLocked).toEqual([])
      expect(await completion(sql)).toEqual([new Date(SINCE)])
    } finally {
      holder.release()
    }
  })
})

const ORIGINAL = `01a1d200-0000-7000-8000-000000000001`
const FORK = `01a1d200-0000-7000-8000-000000000002`
const FORK_DIR = `${ROOT}/-srv-code-fork`
const ORIGINAL_PATH = `${FORK_DIR}/${ORIGINAL}.jsonl`
const FORK_PATH = `${FORK_DIR}/${FORK}.jsonl`
const SUBAGENT_PATH = `${FORK_DIR}/${ORIGINAL}/subagents/agent-s1.jsonl`
const MODEL = `claude-opus-5-5`

/** An assistant line of session `sessionId`: one API call of `input` tokens and one tool use. */
function callLine(sessionId: string, name: string, minute: number, input: number): string {
  return `${
    JSON.stringify({
      type: `assistant`,
      sessionId,
      uuid: `m-${name}`,
      timestamp: new Date(Date.parse(`2026-11-02T09:00:00.000Z`) + minute * 60_000).toISOString(),
      message: {
        role: `assistant`,
        id: `msg-${name}`,
        model: MODEL,
        usage: { input_tokens: input },
        content: [{ type: `tool_use`, id: `t-${name}`, name: `Bash`, input: {} }],
      },
    })
  }\n`
}

/** The original's two calls, as its own file and every copy holds them. */
const ORIGINAL_LINES = callLine(ORIGINAL, `o1`, 0, 1000) + callLine(ORIGINAL, `o2`, 1, 2000)
/** A fork: the original's lines copied unchanged, then a call of its own. */
const FORK_TEXT = ORIGINAL_LINES + callLine(FORK, `f1`, 2, 4000)

/** Each session's calls, cost, messages and tool calls, by session id. */
async function owners(sql: postgres.Sql) {
  const rows = await sql`
    SELECT s.id, count(DISTINCT c.message_id)::int AS calls, sum(c.cost_micros)::int8::text AS cost,
      (SELECT array_agg(uuid ORDER BY uuid) FROM engine_messages WHERE session_id = s.id) AS messages,
      (SELECT array_agg(id ORDER BY id) FROM engine_tool_calls WHERE session_id = s.id) AS tools
    FROM engine_sessions AS s LEFT JOIN engine_api_calls AS c ON c.session_id = s.id
    GROUP BY s.id ORDER BY s.id`
  return Object.fromEntries(rows.map(({ id, ...rest }) => [id, rest]))
}

const cost = (...inputs: number[]) =>
  String(inputs.reduce((sum, input) => sum + callCost(MODEL, { input_tokens: input })!, 0))

/** What the old engine stored: copied lines belong to the original, the fork keeps its own. */
const OLD_OWNERS = {
  [ORIGINAL]: {
    calls: 2,
    cost: cost(1000, 2000),
    messages: [`m-o1`, `m-o2`],
    tools: [`t-o1`, `t-o2`],
  },
  [FORK]: { calls: 1, cost: cost(4000), messages: [`m-f1`], tools: [`t-f1`] },
}

for (
  const [order, first, second] of [
    [`the fork before the original`, [FORK_PATH, FORK_TEXT], [ORIGINAL_PATH, ORIGINAL_LINES]],
    [`the original before the fork`, [ORIGINAL_PATH, ORIGINAL_LINES], [FORK_PATH, FORK_TEXT]],
  ] as const
) {
  Deno.test(`lines a fork copied belong to the original session when ${order} is read`, async () => {
    await withSchema(async (sql) => {
      const files = memoryFiles()
      files.put(first[0], first[1], FIRST_MTIME)
      await pass(sql, files)
      files.put(second[0], second[1], SECOND_MTIME)
      await pass(sql, files)
      expect(await owners(sql)).toEqual(OLD_OWNERS)

      // Every file read again: the owners stay and no row changes.
      await sql`DELETE FROM engine_transcript_files`
      expect(await pass(sql, files)).toMatchObject({ changed: 0 })
      expect(await owners(sql)).toEqual(OLD_OWNERS)
    })
  })
}

Deno.test("a fork whose original transcript is missing owns the lines it copied", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(FORK_PATH, FORK_TEXT, FIRST_MTIME)
    await pass(sql, files)
    expect(await owners(sql)).toEqual({
      [FORK]: {
        calls: 3,
        cost: cost(1000, 2000, 4000),
        messages: [`m-f1`, `m-o1`, `m-o2`],
        tools: [`t-f1`, `t-o1`, `t-o2`],
      },
    })
  })
})

Deno.test("a line repeated in its own transcript is stored once, without failing the pass", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(ORIGINAL_PATH, ORIGINAL_LINES + ORIGINAL_LINES, FIRST_MTIME)
    await pass(sql, files)
    expect(await owners(sql)).toEqual({ [ORIGINAL]: OLD_OWNERS[ORIGINAL] })
  })
})

Deno.test("a subagent's lines belong to the subagent, though they carry the main session's id", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(ORIGINAL_PATH, callLine(ORIGINAL, `o1`, 0, 1000), FIRST_MTIME)
    files.put(SUBAGENT_PATH, callLine(ORIGINAL, `s1`, 1, 2000), FIRST_MTIME)
    await pass(sql, files)
    expect(await owners(sql)).toEqual({
      [ORIGINAL]: { calls: 1, cost: cost(1000), messages: [`m-o1`], tools: [`t-o1`] },
      [`${ORIGINAL}:s1`]: { calls: 1, cost: cost(2000), messages: [`m-s1`], tools: [`t-s1`] },
    })
  })
})

Deno.test("expiry removes root and subagent text once and keeps fork costs and stall totals", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(ORIGINAL_PATH, ORIGINAL_LINES + userLine(20, `private`), FIRST_MTIME)
    files.put(SUBAGENT_PATH, callLine(ORIGINAL, `s1`, 1, 2000), FIRST_MTIME)
    files.put(FORK_PATH, FORK_TEXT, FIRST_MTIME)
    await pass(sql, files)
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status)
      VALUES (${ORIGINAL}::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 600, 1000000, 10, '[]',
        ${SINCE}, 'done')`
    const before = await owners(sql)
    const bins = await sql`SELECT * FROM engine_api_call_bins ORDER BY session_id, bin`
    const stalls = await sql`SELECT * FROM v_stalls`
    const since = new Date(`2026-11-02T09:10:00Z`)
    expect(stalls).toHaveLength(1)
    await sql.begin((tx) => expireMessages(tx, []))
    await sql.begin((tx) => expireMessages(tx, [SESSION]))
    expect(await owners(sql)).toEqual(before)
    for (const ids of [[ORIGINAL, ORIGINAL], [ORIGINAL]]) {
      await sql.begin((tx) => expireMessages(tx, ids))
      expect(await owners(sql)).toEqual({
        [FORK]: OLD_OWNERS[FORK],
        [ORIGINAL]: { ...OLD_OWNERS[ORIGINAL], messages: null },
        [`${ORIGINAL}:s1`]: { ...before[`${ORIGINAL}:s1`], messages: null },
      })
      expect(await sql`SELECT * FROM v_stalls`).toEqual(stalls)
      expect(await sql`SELECT * FROM engine_api_call_bins ORDER BY session_id, bin`).toEqual(bins)
      expect(await readStalls(sql, since)).toEqual([stalls[0].to_at])
    }
    const markers = await sql`SELECT * FROM engine_expired_messages`
    expect(markers).toHaveLength(4)
    expect(Object.keys(markers[0]).sort()).toEqual([`at`, `session_id`, `uuid`])
    expect(await sql`SELECT * FROM engine_expired_transcripts ORDER BY id`.values())
      .toEqual([[SESSION], [ORIGINAL]])
  })
})

for (const forkFirst of [true, false]) {
  Deno.test(`expiry blocks replay with the ${forkFirst ? "fork" : "original"} first`, async () => {
    await withSchema(async (sql) => {
      const files = memoryFiles()
      files.put(ORIGINAL_PATH, ORIGINAL_LINES + userLine(3), FIRST_MTIME)
      await pass(sql, files)
      await sql.begin((tx) => expireMessages(tx, [ORIGINAL]))
      await sql`DELETE FROM engine_transcript_files`
      files.remove(ORIGINAL_PATH)
      files.reads.length = 0
      const fork = [FORK_PATH, FORK_TEXT + userLine(3) + callLine(ORIGINAL, `late`, 5, 3000)]
      const original = [ORIGINAL_PATH, ORIGINAL_LINES + userLine(4)]
      const [first, second] = forkFirst ? [fork, original] : [original, fork]
      files.put(first[0], first[1], FIRST_MTIME)
      await pass(sql, files)
      files.put(second[0], second[1], FIRST_MTIME)
      files.put(SUBAGENT_PATH, userLine(6), FIRST_MTIME)
      await pass(sql, files)
      const replay = files.reads.map(([path]) => path)
        .filter((path) => path === ORIGINAL_PATH || path === FORK_PATH)
      expect(replay).toEqual(forkFirst ? [FORK_PATH, ORIGINAL_PATH] : [ORIGINAL_PATH, FORK_PATH])
      expect(await sql`SELECT uuid FROM engine_messages`.values()).toEqual([[`m-f1`]])
      expect((await owners(sql))[FORK]).toMatchObject({ calls: 2, cost: cost(4000, 3000) })
    })
  })
}

Deno.test("expiry rolls back both the deletion and the replay guard", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    await pass(sql, files)
    await expect(sql.begin(async (tx) => {
      await expireMessages(tx, [SESSION])
      expect(await tx`SELECT uuid FROM engine_messages`.values()).toEqual([])
      throw new Error(`abort expiry`)
    })).rejects.toThrow(`abort expiry`)
    files.append(PATH, userLine(2), SECOND_MTIME)
    await pass(sql, files)
    expect(await count(sql, `engine_messages`)).toBe(2)
    await sql`DELETE FROM engine_messages`
    await sql`DELETE FROM engine_transcript_files`
    await pass(sql, files)
    expect(await count(sql, `engine_messages`)).toBe(2)
  })
})

Deno.test("expiry before the first import holds the pass until commit and blocks late lines", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    await landsFirst(sql, (tx) => expireMessages(tx, [SESSION]), () => pass(sql, files))
    expect(await count(sql, `engine_messages`)).toBe(0)
  })
})

Deno.test("expiry waits for an active import and removes its committed messages", async () => {
  await withSchema(async (sql) => {
    const files = memoryFiles()
    files.put(PATH, userLine(1), FIRST_MTIME)
    const read = files.readFrom
    let expiry: Promise<unknown> | undefined
    files.readFrom = async (...args) => {
      expiry = sql.begin((tx) => expireMessages(tx, [SESSION]))
      expiry.catch(() => {}) // Awaited after the importer releases the lock.
      await waitFor(async () => {
        const waiting = await sql`SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
          WHERE locktype = 'advisory' AND objid = ${IMPORT_LOCK} AND NOT granted
            AND application_name = current_setting('application_name')`
        return waiting.length > 0
      })
      return read(...args)
    }
    try {
      await pass(sql, files)
    } finally {
      await expiry
    }
    expect(await count(sql, `engine_messages`)).toBe(0)
  })
})

/** Waits up to two seconds for `ready`, then fails. */
async function waitFor(ready: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 2000
  while (!await ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
