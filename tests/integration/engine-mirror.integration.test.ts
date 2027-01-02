import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import type { DatabaseSync } from "node:sqlite"
import {
  compareTables,
  compareViews,
  ENGINE_VIEWS,
  MIRROR_LOCK,
  mirrorEngine,
  OLD_ENGINE_TABLES,
  type TableReport,
} from "@server/engine-mirror/+lib.ts"
import {
  ENGINE_CHANGE_CHANNEL,
  listenForEngineChanges,
} from "@server/engine-events/change-notify.ts"
import { IMPORTED_TABLES, TRANSCRIPT_TABLES } from "@server/engine-import/+lib.ts"
import {
  createOldEngine,
  insertRow,
  insertSample,
} from "@server/engine-mirror/testing/old-engine.ts"
import {
  LEAD_ONLY_DAY,
  OTHER_RUN_ID,
  OUTCOME_ROWS,
  OUTCOMES_DAY,
  RUN_ID,
  SAMPLE_ROWS,
  VIEW_ROWS,
} from "@server/engine-overview/testing/sample.ts"
import { readEngineProject } from "@server/engine-overview/read-overview.ts"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The engine mirror and the view comparison (docs/engine-mirror.md) from a SQLite database of the
 * old engine's shape into a real Postgres with every migration applied. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than
 * skipping.
 */

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

/**
 * Runs a pass over every table of the old file, the transcript tables included, so the fixtures
 * also prove the mapping the transcript import reuses. It must succeed; answers its report by table.
 */
async function pass(db: DatabaseSync, sql: postgres.Sql): Promise<Record<string, TableReport>> {
  const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  return Object.fromEntries(result.output.map((line) => [line.table, line]))
}

/**
 * Every engine table's rows with each row's `marks`: by default `xmin`, the transaction that last
 * wrote it.
 */
async function contents(
  sql: postgres.Sql,
  marks = `xmin::text AS xmin`,
): Promise<Record<string, unknown[]>> {
  const all: Record<string, unknown[]> = {}
  for (const spec of OLD_ENGINE_TABLES) {
    const order = spec.key.map((name) => `"${name}"`).join(`, `)
    all[spec.target] = await sql.unsafe(
      `SELECT ${marks}, * FROM "${spec.target}" ORDER BY ${order}`,
    )
  }
  return all
}

/** Waits until `check` holds, for at most `ms`. */
async function until(check: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${check}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const changed = (report: Record<string, TableReport>) =>
  Object.values(report).filter((line) => line.inserted || line.updated || line.deleted)

Deno.test("the first pass copies every table with its values converted", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    const report = await pass(db, sql)

    for (const [table, rows] of Object.entries(SAMPLE_ROWS)) {
      expect(report[table]).toEqual({
        table,
        source: rows.length,
        target: rows.length,
        inserted: rows.length,
        updated: 0,
        deleted: 0,
      })
    }
    const [run] = await sql`SELECT * FROM engine_runs`
    expect(run).toMatchObject({
      id: RUN_ID,
      budget_micros: `19990000`,
      allow: [`Bash(gh issue view *)`],
      result: { status: `done`, summary: `ok` },
      started_at: new Date(`2026-11-11T20:52:52.552Z`),
      ended_at: null,
      events_offset: `74738`,
    })
    const [queue] = await sql`SELECT exclusive, waits_on, merges FROM engine_queue`
    expect(queue).toEqual({ exclusive: true, waits_on: [`acme/ringmaster#61`], merges: null })
    const [link] = await sql`SELECT open FROM engine_issue_links`
    expect(link.open).toBe(null)
    const [waiting] = await sql`SELECT since FROM engine_waiting`
    expect(waiting.since).toEqual(new Date(`2026-11-10T19:29:27Z`))
    const holds = await sql`
      SELECT source_rowid, signal, value, lim, let_through FROM engine_load_holds
       ORDER BY source_rowid`
    expect([...holds]).toEqual([
      { source_rowid: `1`, signal: `load`, value: 16.04, lim: null, let_through: null },
      {
        source_rowid: `2`,
        signal: `cpu-pressure`,
        value: 42.5,
        lim: 30,
        let_through: [`merge spy4x/seed#9`],
      },
    ])
    const [escaped] =
      await sql`SELECT input, output FROM engine_tool_calls WHERE id = 'toolu_01escaped'`
    expect(escaped).toEqual({
      input: SAMPLE_ROWS.tool_calls.find((row) => row.id === `toolu_01escaped`)!.input,
      // node:sqlite reads TEXT up to its first NUL, so SQLite's own text functions and the mirror
      // see the same value.
      output: `bin`,
    })
    const [session] =
      await sql`SELECT is_subagent, started_at FROM engine_sessions WHERE id = ${RUN_ID}`
    expect(session).toEqual({
      is_subagent: false,
      started_at: new Date(`2026-11-11T20:00:00.000Z`),
    })
    db.close()
  })
})

Deno.test("a second pass right after the first changes nothing and rewrites no row", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    const before = await contents(sql)

    const report = await pass(db, sql)
    expect(changed(report)).toEqual([])
    expect(await contents(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("a second pass locks no row of any engine table", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    // A row lock sets `xmax` and writes a log record; a rewrite moves `ctid` and `xmin` too.
    const marks = `ctid::text, xmin::text, xmax::text`
    const before = await contents(sql, marks)

    await pass(db, sql)

    const after = await contents(sql, marks)
    for (const spec of OLD_ENGINE_TABLES) {
      expect([spec.target, after[spec.target]]).toEqual([spec.target, before[spec.target]])
    }
    db.close()
  })
})

Deno.test("an update and a delete in SQLite reach Postgres, and nothing else moves", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)

    db.exec(`UPDATE runs SET status = 'done', ended_at = '2026-11-11T21:00:00.000Z'`)
    db.exec(`DELETE FROM queue`)
    insertRow(db, `meta`, { key: `planned_at`, value: `2026-11-11T20:50:47.819Z` })
    const report = await pass(db, sql)

    expect(
      changed(report).map(({ table, inserted, updated, deleted }) => ({
        table,
        inserted,
        updated,
        deleted,
      })),
    ).toEqual([
      { table: `runs`, inserted: 0, updated: 1, deleted: 0 },
      { table: `queue`, inserted: 0, updated: 0, deleted: 1 },
      { table: `meta`, inserted: 1, updated: 0, deleted: 0 },
    ])
    const [run] = await sql`SELECT status, ended_at FROM engine_runs`
    expect(run).toEqual({ status: `done`, ended_at: new Date(`2026-11-11T21:00:00.000Z`) })
    expect(report.queue.target).toBe(0)
    db.close()
  })
})

Deno.test("events follow their SQLite rowids, even when the rows are renumbered", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    for (const detail of [`one`, `two`, `three`]) {
      insertRow(db, `events`, {
        run_id: RUN_ID,
        at: `2026-11-11T20:55:57.115Z`,
        kind: `tool`,
        detail,
      })
    }
    const mirrored = async () =>
      (await sql`SELECT source_rowid, detail FROM engine_events ORDER BY source_rowid`)
        .map((row) => ({ ...row }))
    // A deleted first row leaves a gap: the others keep rowids 2 and 3.
    db.exec(`DELETE FROM events WHERE detail = 'one'`)
    await pass(db, sql)
    expect(await mirrored()).toEqual([
      { source_rowid: `2`, detail: `two` },
      { source_rowid: `3`, detail: `three` },
    ])
    // Renumbers the two left as VACUUM may: an emptied table hands out rowids from 1 again. (Deno's
    // SQLite refuses VACUUM itself, which attaches a database.)
    db.exec(
      `CREATE TEMP TABLE kept AS SELECT run_id, at, kind, detail FROM events`,
    )
    db.exec(`DELETE FROM events`)
    db.exec(`INSERT INTO events SELECT * FROM kept ORDER BY detail`)
    const sqliteRows = db.prepare(`SELECT rowid AS source_rowid, detail FROM events ORDER BY rowid`)
      .all().map((row) => ({ source_rowid: String(row.source_rowid), detail: row.detail }))

    await pass(db, sql)
    expect(await mirrored()).toEqual(sqliteRows)
    expect(sqliteRows).toEqual([
      { source_rowid: `1`, detail: `three` },
      { source_rowid: `2`, detail: `two` },
    ])
    db.close()
  })
})

Deno.test("a row that does not validate fails the pass and leaves Postgres as it was", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    const before = await contents(sql)

    db.exec(`UPDATE runs SET status = 'done'`)
    db.exec(`UPDATE lessons SET at = '2026-02-30T00:00:00.000Z'`)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(result.success).toBe(false)
    expect(result.error).toContain(`lessons row id="01a1cc63-6434-74be-9626-93239735c2a6"`)
    expect(await contents(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("a row Postgres refuses rolls back every table the pass had written", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    const before = await contents(sql)

    // Written before `asks`, so the rollback has something to undo.
    db.exec(`UPDATE runs SET status = 'done'`)
    // Too long for the unique index on asks: random letters, so compression cannot shrink it.
    let seed = 7
    const question = Array.from({ length: 9000 }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return String.fromCharCode(97 + (seed % 26))
    }).join(``)
    db.prepare(`UPDATE asks SET question = ?`).run(question)
    const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)
    expect(result.success).toBe(false)
    expect(result.error).toContain(`index row`)
    expect(await contents(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("two asks may trade questions in one pass, as the unique triple is checked at commit", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    const FIRST = `0190f5c2-0000-7000-8000-00000000000a`
    const SECOND = `0190f5c2-0000-7000-8000-00000000000b`
    const ask = SAMPLE_ROWS.asks[0]
    insertRow(db, `asks`, { ...ask, id: FIRST, question: `first` })
    insertRow(db, `asks`, { ...ask, id: SECOND, question: `second` })
    await pass(db, sql)

    // SQLite checks the triple row by row, so the old engine would trade them in three steps.
    db.exec(`UPDATE asks SET question = 'moving' WHERE id = '${FIRST}'`)
    db.exec(`UPDATE asks SET question = 'first' WHERE id = '${SECOND}'`)
    db.exec(`UPDATE asks SET question = 'second' WHERE id = '${FIRST}'`)
    const report = await pass(db, sql)
    expect(report.asks.updated).toBe(2)
    const rows = await sql`SELECT id, question FROM engine_asks ORDER BY id`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { id: FIRST, question: `second` },
      { id: SECOND, question: `first` },
    ])
    db.close()
  })
})

Deno.test("watches, merge holds, red mains and releases arrive with their Postgres types", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)

    const [queue] = await sql`
      SELECT watches, merge_after, merge_stopped, pg_typeof(watches)::text AS watches_type,
        pg_typeof(merge_after)::text AS after_type, pg_typeof(merge_stopped)::text AS stopped_type
      FROM engine_queue`
    expect(queue).toEqual({
      watches: [{
        pipeline: `https://ci.example.com/repos/7/pipeline/901`,
        after: `Check the deploy.`,
      }],
      merge_after: false,
      merge_stopped: true,
      watches_type: `jsonb`,
      after_type: `boolean`,
      stopped_type: `boolean`,
    })

    const [red] = await sql`SELECT * FROM engine_red_mains`
    expect(red).toEqual({
      repo: `spy4x/seed`,
      pipeline: 412,
      issue: `spy4x/seed#880`,
      alerted: true,
    })

    const releases = await sql`
      SELECT *, pg_typeof(recipe)::text AS recipe_type, pg_typeof(bump)::text AS bump_type,
        pg_typeof(since)::text AS since_type
      FROM engine_releases ORDER BY id`
    expect(releases.length).toBe(2)
    expect(releases[0]).toMatchObject({
      id: 1,
      source: `spy4x/ts-libs#310`,
      recipe: JSON.parse(String(SAMPLE_ROWS.releases[0].recipe)),
      bump: JSON.parse(String(SAMPLE_ROWS.releases[0].bump)),
      pipeline: `https://ci.example.com/repos/7/pipeline/902`,
      since: new Date(`2026-11-11T20:40:00.000Z`),
      recipe_type: `jsonb`,
      bump_type: `jsonb`,
      since_type: `timestamp with time zone`,
    })
    expect(releases[1]).toMatchObject({
      id: 2,
      bump: null,
      since: null,
      after: `Restart the service.`,
      joined_to: 1,
    })

    // Both holds flip, so neither column can pass by holding its default.
    db.exec(`UPDATE queue SET merge_after = 1, merge_stopped = 0`)
    expect((await pass(db, sql)).queue.updated).toBe(1)
    const [flipped] = await sql`SELECT merge_after, merge_stopped FROM engine_queue`
    expect(flipped).toEqual({ merge_after: true, merge_stopped: false })
    db.close()
  })
})

Deno.test("a red main the old engine deleted leaves engine_red_mains on the next pass", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    insertRow(db, `red_mains`, { repo: `acme/oko`, pipeline: 9, issue: null, alerted: 0 })
    await pass(db, sql)

    db.exec(`DELETE FROM red_mains WHERE repo = 'spy4x/seed'`)
    const report = await pass(db, sql)

    expect(report.red_mains).toMatchObject({ source: 1, target: 1, deleted: 1, inserted: 0 })
    const rows = await sql`SELECT repo FROM engine_red_mains`
    expect(rows.map((row) => row.repo)).toEqual([`acme/oko`])
    db.close()
  })
})

Deno.test("a second pass rewrites no watch, red main or release, however the JSON is spaced", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    // JSONB drops spaces and sorts keys, so comparing the text would rewrite these on every pass.
    db.exec(`UPDATE queue SET watches = '[ { "pipeline": "p", "after": "a" } ]'`)
    db.exec(
      `UPDATE releases SET bump = '{ "pr": "spy4x/ts-libs#311", "head": "abc" }' WHERE id = 1`,
    )
    await pass(db, sql)
    const before = await contents(sql)

    const report = await pass(db, sql)

    for (const table of [`queue`, `red_mains`, `releases`]) {
      expect(report[table]).toMatchObject({ inserted: 0, updated: 0, deleted: 0 })
    }
    expect(await contents(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("two releases may trade sources in one pass, as the unique source is checked at commit", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)

    // SQLite checks the source row by row, so the old engine would trade them in three steps.
    db.exec(`UPDATE releases SET source = 'moving' WHERE id = 1`)
    db.exec(`UPDATE releases SET source = 'spy4x/ts-libs#310' WHERE id = 2`)
    db.exec(`UPDATE releases SET source = 'spy4x/ts-libs#312' WHERE id = 1`)
    const report = await pass(db, sql)

    expect(report.releases.updated).toBe(2)
    const rows = await sql`SELECT id, source FROM engine_releases ORDER BY id`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { id: 1, source: `spy4x/ts-libs#312` },
      { id: 2, source: `spy4x/ts-libs#310` },
    ])
    db.close()
  })
})

Deno.test("watches and recipes of any JSON shape are stored as they are", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    // The mirror checks that a value is JSON, never what it means: the ports that read it decide.
    db.exec(`UPDATE queue SET watches = 'null'`)
    db.exec(`UPDATE releases SET recipe = '{"unknown":[1,{"deep":true}]}' WHERE id = 1`)
    db.exec(`UPDATE releases SET recipe = '7' WHERE id = 2`)
    await pass(db, sql)

    const [queue] = await sql`SELECT watches IS NULL AS sql_null, watches::text AS json
      FROM engine_queue`
    expect(queue).toEqual({ sql_null: false, json: `null` })
    const rows = await sql`SELECT recipe::text AS json FROM engine_releases ORDER BY id`
    expect(rows.map((row) => row.json)).toEqual([`{"unknown": [1, {"deep": true}]}`, `7`])
    db.close()
  })
})

for (
  const [name, update, row] of [
    [`a watch that is not JSON`, `UPDATE queue SET watches = 'not json'`, `queue row`],
    [`a watch holding \\u0000`, `UPDATE queue SET watches = '["\\u0000"]'`, `queue row`],
    [`a merge hold other than 0 or 1`, `UPDATE queue SET merge_stopped = 2`, `queue row`],
    [`a recipe that is not JSON`, `UPDATE releases SET recipe = '{' WHERE id = 1`, `releases row`],
    [`a bump that is not JSON`, `UPDATE releases SET bump = '{' WHERE id = 1`, `releases row`],
    [`a clock that is no time`, `UPDATE releases SET since = 'soon' WHERE id = 1`, `releases row`],
  ] as const
) {
  Deno.test(`${name} fails the pass, names its row and leaves Postgres as it was`, async () => {
    await withSchema(async (sql) => {
      const db = createOldEngine()
      insertSample(db)
      await pass(db, sql)
      const before = await contents(sql)

      db.exec(`UPDATE runs SET status = 'done'`)
      db.exec(update)
      const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)

      expect(result.success).toBe(false)
      expect(result.error).toContain(row)
      expect(await contents(sql)).toEqual(before)
      db.close()
    })
  })
}

for (
  const [name, update, refusal] of [
    [
      `half a surrogate pair in a watch`,
      `UPDATE queue SET watches = '["\\ud83d"]'`,
      `invalid input syntax for type json`,
    ],
    [
      `a number too large for a recipe`,
      `UPDATE releases SET recipe = '1e999999' WHERE id = 1`,
      `value overflows numeric format`,
    ],
  ] as const
) {
  Deno.test(`${name} passes the row check, Postgres refuses it and the pass rolls back`, async () => {
    await withSchema(async (sql) => {
      const db = createOldEngine()
      insertSample(db)
      await pass(db, sql)
      const before = await contents(sql)

      db.exec(`UPDATE runs SET status = 'done'`)
      db.exec(update)
      const result = await mirrorEngine(db, sql, OLD_ENGINE_TABLES)

      expect(result.success).toBe(false)
      expect(result.error).toContain(refusal)
      expect(await contents(sql)).toEqual(before)
      db.close()
    })
  })
}

Deno.test("an emptied SQLite table empties its Postgres table", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    db.exec(`DELETE FROM events`)
    const report = await pass(db, sql)
    expect(report.events).toMatchObject({ source: 0, target: 0, deleted: 2 })
    db.close()
  })
})

Deno.test("a pass waits for one already running and then reads the file as it is", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    let release!: () => void
    const released = new Promise<void>((resolve) => release = resolve)
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => locked = resolve)
    const holder = sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${MIRROR_LOCK})`
      locked()
      await released
    })
    await isLocked
    const waiting = mirrorEngine(db, sql)
    // Written while the pass waits for the lock: a pass that read before locking misses it.
    await until(async () => {
      const blocked = await sql`SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
        WHERE locktype = 'advisory' AND objid = ${MIRROR_LOCK} AND NOT granted
          AND application_name = current_setting('application_name')`
      return blocked.length > 0
    })
    insertRow(db, `meta`, { key: `written_while_waiting`, value: `yes` })
    release()
    await holder
    const result = await waiting
    expect(result.success).toBe(true)
    const [row] = await sql`SELECT value FROM engine_meta WHERE key = 'written_while_waiting'`
    expect(row?.value).toBe(`yes`)
    db.close()
  })
})

Deno.test("25,000 events and a 1 MB value mirror in seconds, twice", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    const insert = db.prepare(`INSERT INTO events (run_id, at, kind, detail) VALUES (?, ?, ?, ?)`)
    db.exec(`BEGIN`)
    for (let index = 0; index < 25_000; index++) {
      insert.run(
        index % 2 ? RUN_ID : OTHER_RUN_ID,
        `2026-11-11T20:55:57.115Z`,
        `tool`,
        `Bash: ${index}`,
      )
    }
    db.exec(`COMMIT`)
    db.prepare(`UPDATE runs SET activity = ?`).run(`x`.repeat(1_000_000))

    const started = performance.now()
    const first = await pass(db, sql)
    const second = await pass(db, sql)
    const seconds = (performance.now() - started) / 1000
    expect(first.events.target).toBe(25_002)
    expect(changed(second)).toEqual([])
    expect(seconds).toBeLessThan(30)
    db.close()
  })
})

/** A database with every sample row, mirrored, with SQLite's days in the servers' zone. */
async function mirroredViews(sql: postgres.Sql): Promise<DatabaseSync> {
  Deno.env.set(`TZ`, TEST_INSTALL.timeZone)
  const db = createOldEngine()
  insertSample(db)
  insertSample(db, VIEW_ROWS)
  await pass(db, sql)
  return db
}

Deno.test("every view gives the same rows in SQLite and in Postgres", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    const result = await compareViews(db, sql)
    expect(result.error).toBeUndefined()
    expect(result.output.map((line) => line.view)).toEqual(ENGINE_VIEWS)
    for (const line of result.output) {
      expect({ view: line.view, onlySqlite: line.onlySqlite, onlyPostgres: line.onlyPostgres })
        .toEqual({ view: line.view, onlySqlite: [], onlyPostgres: [] })
      // A view with no rows would compare nothing.
      expect([line.view, line.sqlite > 0]).toEqual([line.view, true])
      expect(line.postgres).toBe(line.sqlite)
    }
    expect(result.success).toBe(true)
    // The edges the fixtures hold, seen in Postgres: a day in UTC+7, and SQLite's rounding.
    const days = await sql`SELECT day FROM v_daily_spend WHERE kind = 'headless'`
    expect(days.map((row) => row.day)).toEqual([`2026-11-12`])
    const [wait] = await sql`SELECT sec FROM v_slow_steps WHERE summary = 'Wait for CI'`
    expect(wait.sec).toBe(61.6)
    // Red merges per day and repository in merge order, and a day with only a red merge. The
    // renamed repository shows under today's name, which the compare above leaves out.
    const red = await sql`SELECT day, repo, red_merges::int AS n, prs FROM v_red_main`
    expect(red).toEqual([
      {
        day: `2026-11-12`,
        repo: `spy4x/ringmaster`,
        n: 2,
        prs: `https://github.com/spy4x/ringmaster/pull/102,` +
          `https://github.com/spy4x/ringmaster/pull/101`,
      },
      {
        day: `2026-11-03`,
        repo: `spy4x/seed`,
        n: 1,
        prs: `https://github.com/spy4x/seed/pull/105`,
      },
    ])
    const goal = await sql`SELECT day, reverts::int, red_main::int FROM v_goal
      WHERE reverts > 0 OR red_main > 0 ORDER BY day`
    expect(goal).toEqual([
      { day: `2026-11-03`, reverts: 0, red_main: 1 },
      { day: `2026-11-11`, reverts: 1, red_main: 0 },
      // PRs 102 and 101 merge red one after the other: one red period, not two red merges.
      { day: `2026-11-12`, reverts: 0, red_main: 1 },
    ])
    db.close()
  })
})

Deno.test("v_goal counts each day's lead run outcomes as the old engine does", async () => {
  await withSchema(async (sql) => {
    Deno.env.set(`TZ`, TEST_INSTALL.timeZone)
    const db = createOldEngine()
    insertSample(db, OUTCOME_ROWS)
    await pass(db, sql)

    const result = await compareViews(db, sql, [`v_goal`])
    expect(result.error).toBeUndefined()
    expect(result.output[0]).toMatchObject({ onlySqlite: [], onlyPostgres: [] })
    expect(result.output[0].columns).toBeUndefined()
    expect(result.success).toBe(true)

    const counts = `runs_done::int AS done, runs_handed::int AS handed, ` +
      `runs_parked::int AS parked, runs_waiting::int AS waiting, runs_blocked::int AS blocked`
    const expected = [
      { day: LEAD_ONLY_DAY, done: 0, handed: 0, parked: 0, waiting: 0, blocked: 1 },
      { day: OUTCOMES_DAY, done: 2, handed: 2, parked: 6, waiting: 1, blocked: 1 },
    ]
    expect(await sql.unsafe(`SELECT day, ${counts} FROM v_goal ORDER BY day DESC`))
      .toEqual(expected)
    const old = db.prepare(
      `SELECT day, ${counts.replaceAll(`::int`, ``)} FROM v_goal ORDER BY day DESC`,
    ).all()
    expect(old.map((row) => ({ ...row }))).toEqual(expected)
    db.close()
  })
})

Deno.test("a pass copies a run's cause, a link's title and a project's priority", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)

    expect(await sql`SELECT cause FROM engine_runs`).toEqual([{ cause: `merge` }])
    expect(await sql`SELECT title FROM engine_issue_links`).toEqual([{ title: `The first step` }])
    expect(await sql`SELECT * FROM engine_project_priorities`).toEqual([{
      project: `seed`,
      weight: 3,
      focus_until: `2026-11-20`,
      updated_at: new Date(`2026-11-15T12:21:51.145Z`),
    }])
    db.close()
  })
})

Deno.test("a row mirrored before its cause and title existed gets them on the next pass", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    // The state the migration leaves: rows already mirrored, the new columns empty.
    await sql`UPDATE engine_runs SET cause = NULL`
    await sql`UPDATE engine_issue_links SET title = NULL`

    const report = await pass(db, sql)

    expect(report.runs).toMatchObject({ inserted: 0, updated: 1, deleted: 0 })
    expect(report.issue_links).toMatchObject({ inserted: 0, updated: 1, deleted: 0 })
    expect(await sql`SELECT cause FROM engine_runs`).toEqual([{ cause: `merge` }])
    expect(await sql`SELECT title FROM engine_issue_links`).toEqual([{ title: `The first step` }])
    db.close()
  })
})

Deno.test("a value the old engine cleared is cleared on the next pass", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)

    db.exec(`UPDATE runs SET cause = NULL`)
    const report = await pass(db, sql)

    expect(report.runs).toMatchObject({ inserted: 0, updated: 1, deleted: 0 })
    expect(await sql`SELECT cause FROM engine_runs WHERE cause IS NOT NULL`).toEqual([])
    db.close()
  })
})

Deno.test("Postgres refuses a project weight outside 0 to 10, as the old table does", async () => {
  await withSchema(async (sql) => {
    const insert = (weight: number) =>
      sql`INSERT INTO engine_project_priorities (project, weight, updated_at)
        VALUES (${`p${weight}`}, ${weight}, now())`
    await insert(0)
    await insert(10)
    await expect(insert(11)).rejects.toThrow(`engine_project_priorities_weight_check`)
    await expect(insert(-1)).rejects.toThrow(`engine_project_priorities_weight_check`)
  })
})

Deno.test("the comparison reports a row that differs, from both sides", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    await sql`UPDATE engine_tool_calls SET duration_ms = 61700 WHERE id = 'toolu_01ciwait'`
    const result = await compareViews(db, sql)
    expect(result.success).toBe(false)
    const slow = result.output.find((line) => line.view === `v_slow_steps`)!
    expect(slow.onlySqlite.map((row) => row.sec)).toEqual([61.6])
    expect(slow.onlyPostgres.map((row) => row.sec)).toEqual([61.7])
    const untouched = result.output.find((line) => line.view === `v_stalls`)!
    expect(untouched.onlySqlite).toEqual([])
    db.close()
  })
})

Deno.test("a view whose columns differ is a difference of its own, and the next views are still compared", async () => {
  await withFreshSchema(async (sql) => {
    const db = await mirroredViews(sql)
    // An old view with a column Postgres lacks, as v_goal had `red_main` before spy4x/ringmaster#360.
    const [{ sql: text }] = db.prepare(`SELECT sql FROM sqlite_master WHERE name = 'v_goal'`)
      .all() as { sql: string }[]
    db.exec(`DROP VIEW v_goal`)
    db.exec(text.replace(`CREATE VIEW v_goal AS`, `CREATE VIEW v_goal_old AS`))
    db.exec(`CREATE VIEW v_goal AS SELECT *, 0 AS spare FROM v_goal_old`)
    const result = await compareViews(db, sql, [`v_goal`, `v_tool_stats`])
    expect(result.error).toBeUndefined()
    expect(result.success).toBe(false)
    const [goal, tools] = result.output
    expect(goal.columns?.sqlite.at(-1)).toBe(`spare`)
    expect(goal.columns?.postgres).not.toContain(`spare`)
    expect([goal.onlySqlite, goal.onlyPostgres]).toEqual([[], []])
    expect(tools.view).toBe(`v_tool_stats`)
    expect(tools.columns).toBeUndefined()
    expect(tools.onlySqlite).toEqual([])
    db.close()
  })
})

Deno.test("the timer's pass leaves the transcript tables to the import, PR rows to its row set, and keeps import_since", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    insertRow(db, `meta`, { key: `import_since`, value: `2026-11-06T11:27:52.654Z` })
    // Rows only the import wrote: the old file does not have them, and they stay.
    await sql`INSERT INTO engine_messages (uuid, session_id, at, role)
      VALUES ('imported', 's', '2026-11-12T00:00:00Z', 'user')`
    await sql`INSERT INTO engine_pr_stats (url, repo, number, checked_at)
      VALUES ('https://github.com/o/r/pull/1', 'o/r', 1, '2026-11-12T00:00:00Z')`
    const result = await mirrorEngine(db, sql)
    expect(result.success).toBe(true)
    const tables = result.output.map((line) => line.table)
    for (const spec of TRANSCRIPT_TABLES) expect(tables).not.toContain(spec.source)
    // The old file's two PRs are not in Postgres: none is inserted, and the import's own stays.
    expect(result.output.find((line) => line.table === `pr_stats`)).toEqual({
      table: `pr_stats`,
      source: 2,
      target: 1,
      inserted: 0,
      updated: 0,
      deleted: 0,
    })
    const messages = await sql`SELECT uuid FROM engine_messages`
    expect(messages.map((row) => row.uuid)).toEqual([`imported`])
    const prs = await sql`SELECT url FROM engine_pr_stats`
    expect(prs.map((row) => row.url)).toEqual([`https://github.com/o/r/pull/1`])
    const [since] = await sql`SELECT value FROM engine_meta WHERE key = 'import_since'`
    expect(since.value).toBe(`2026-11-06T11:27:52.654Z`)
    db.close()
  })
})

Deno.test("the imported tables compare equal after a copy, and a changed row shows on both sides", async () => {
  await withSchema(async (sql) => {
    const db = createOldEngine()
    insertSample(db)
    insertSample(db, VIEW_ROWS)
    await pass(db, sql)
    const same = await compareTables(db, sql)
    expect(same.error).toBeUndefined()
    expect(same.output.map((line) => line.view)).toEqual(
      IMPORTED_TABLES.map((spec) => spec.target),
    )
    for (const line of same.output) expect(line.postgres).toBe(line.sqlite)
    expect(same.success).toBe(true)

    await sql`UPDATE engine_tool_calls SET duration_ms = 61700 WHERE id = 'toolu_01ciwait'`
    const differs = await compareTables(db, sql)
    expect(differs.success).toBe(false)
    const calls = differs.output.find((line) => line.view === `engine_tool_calls`)!
    expect(calls.onlySqlite.map((row) => row.duration_ms)).toEqual([61650])
    expect(calls.onlyPostgres.map((row) => row.duration_ms)).toEqual([61700])
    db.close()
  })
})

/** The fields the timer's pass fills in `engine_pr_stats`, with `xmin`, in URL order. */
async function prFields(sql: postgres.Sql): Promise<Record<string, unknown>[]> {
  const rows = await sql`SELECT xmin::text AS xmin, url, title, merge_commit, main_ci
    FROM engine_pr_stats ORDER BY url`
  return rows.map((row) => ({ ...row }))
}

const withoutXmin = (rows: Record<string, unknown>[]) => rows.map(({ xmin: _, ...row }) => row)

/** The timer's pass, which must succeed; answers its `pr_stats` line and every line it changed. */
async function timerPass(db: DatabaseSync, sql: postgres.Sql) {
  const result = await mirrorEngine(db, sql)
  if (!result.success) throw new Error(`the pass failed: ${result.error}`)
  const prs = result.output.find((line) => line.table === `pr_stats`)
  return { prs, changed: result.output.filter((l) => l.inserted || l.updated || l.deleted) }
}

/** The views that read the filled fields: `v_red_main`, and `v_goal`'s reverts. */
const PR_VIEWS = [`v_red_main`, `v_goal`]

Deno.test("the timer's pass fills the PR title, merge commit and main CI Postgres lacks, announces them, and red merges and reverts match", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    const full = withoutXmin(await prFields(sql))
    // What the server holds: rows copied before the old engine had these three columns.
    await sql`UPDATE engine_pr_stats SET title = NULL, merge_commit = NULL, main_ci = NULL`
    expect((await compareViews(db, sql, PR_VIEWS)).success).toBe(false)

    const [{ schema }] = await sql`SELECT current_schema() AS schema`
    const announced: number[] = []
    const stop = await listenForEngineChanges(sql, {
      onChange: (change) => void (change.schema === schema && announced.push(change.changed)),
    })
    const { prs } = await timerPass(db, sql).finally(async () => {
      // The hint goes out at commit; give it two seconds to arrive.
      for (let tries = 0; tries < 100 && announced.length === 0; tries++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      await stop()
    })
    const filled = full.filter((row) => row.title ?? row.merge_commit ?? row.main_ci).length
    expect(announced).toEqual([filled])
    expect(filled).toBeGreaterThan(0)
    expect(prs).toEqual({
      table: `pr_stats`,
      source: full.length,
      target: full.length,
      inserted: 0,
      updated: filled,
      deleted: 0,
    })
    expect(withoutXmin(await prFields(sql))).toEqual(full)
    const views = await compareViews(db, sql, PR_VIEWS)
    expect(views.error).toBeUndefined()
    expect(views.success).toBe(true)
    db.close()
  })
})

Deno.test("a second timer's pass fills nothing and rewrites no PR row", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    await sql`UPDATE engine_pr_stats SET title = NULL, merge_commit = NULL, main_ci = NULL`
    await timerPass(db, sql)
    const before = await prFields(sql)
    const second = await timerPass(db, sql)
    expect(second.prs).toMatchObject({ inserted: 0, updated: 0, deleted: 0 })
    expect(second.changed).toEqual([])
    expect(await prFields(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("the timer's pass never overwrites a title, merge commit or main CI that Postgres holds", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    // The import's answer from GitHub, unlike the old file's `fix: a change`, c0ffee101, failure.
    await sql`UPDATE engine_pr_stats
      SET title = 'from GitHub', merge_commit = 'f00d', main_ci = 'success'
      WHERE url = 'https://github.com/spy4x/ringmaster-next/pull/101'`
    const before = await prFields(sql)
    const { prs } = await timerPass(db, sql)
    expect(prs?.updated).toBe(0)
    expect(await prFields(sql)).toEqual(before)
    db.close()
  })
})

Deno.test("a pending main CI takes the old file's final state, never its pending or empty one", async () => {
  await withSchema(async (sql) => {
    const db = await mirroredViews(sql)
    const url = (number: number) => `https://github.com/spy4x/ringmaster-next/pull/${number}`
    // Old states: 101 failure, 103 pending (set here), 104 none.
    db.exec(`UPDATE pr_stats SET main_ci = 'pending' WHERE url = '${url(103)}'`)
    await sql`UPDATE engine_pr_stats SET main_ci = 'pending'
      WHERE url IN (${url(101)}, ${url(103)}, ${url(104)})`
    const { prs } = await timerPass(db, sql)
    expect(prs?.updated).toBe(1)
    const rows = await sql`SELECT url, main_ci FROM engine_pr_stats
      WHERE url IN (${url(101)}, ${url(103)}, ${url(104)}) ORDER BY url`
    expect(rows.map((row) => [row.url, row.main_ci])).toEqual([
      [url(101), `failure`],
      [url(103), `pending`],
      [url(104), `pending`],
    ])
    db.close()
  })
})

Deno.test(`a pass that changes rows notifies once, and an unchanged pass stays silent`, async () => {
  await withSchema(async (sql) => {
    // The raw channel, not the validating listener, so a payload the listener would drop still counts.
    // Only this test's schema: integration files running in parallel announce on the same channel.
    const [{ schema }] = await sql<{ schema: string }[]>`SELECT current_schema() AS schema`
    const heard: number[] = []
    const listener = await sql.listen(ENGINE_CHANGE_CHANNEL, (payload) => {
      const hint = JSON.parse(payload)
      if (hint.schema === schema) heard.push(hint.changed)
    })
    const db = createOldEngine()
    try {
      insertSample(db)
      const first = await mirrorEngine(db, sql)
      if (!first.success) throw new Error(first.error)
      await until(() => heard.length === 1)
      expect(heard[0]).toBeGreaterThan(0)

      const unchanged = await mirrorEngine(db, sql)
      if (!unchanged.success) throw new Error(unchanged.error)
      // A notification is sent on commit; a later one proves the silent pass sent none before it.
      insertRow(db, `meta`, { key: `max_leads`, value: `3` })
      const next = await mirrorEngine(db, sql)
      if (!next.success) throw new Error(next.error)
      await until(() => heard.length >= 2)
      expect(heard).toEqual([heard[0], 1])
    } finally {
      db.close()
      await listener.unlisten()
    }
  })
})

Deno.test("a pass keeps what the owner set here: an answer, a lead limit and an added project", async () => {
  await withSchema(async (sql, app) => {
    const db = createOldEngine()
    insertSample(db)
    await pass(db, sql)
    const now = new Date()
    // A decision's answer, one taken back, an action marked done and a blocked item's note.
    await sql`INSERT INTO ask_answers
        (id, ask_id, issue, blocked_since, kind, option_index, option_label, note, answered_by, undone_at)
      VALUES
        (${uuidV7()}, ${uuidV7()}, NULL, NULL, 'answer', 0, 'Ship today', NULL, 1, NULL),
        (${uuidV7()}, ${uuidV7()}, NULL, NULL, 'answer', 1, 'Wait a week', NULL, 1, ${now}),
        (${uuidV7()}, ${uuidV7()}, NULL, NULL, 'done', NULL, NULL, NULL, 1, NULL),
        (${uuidV7()}, NULL, 'acme/seed#2', ${now}, 'answer', NULL, NULL, 'Try again', 1, NULL)`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
      VALUES ('seed', 6, now())`
    await sql`INSERT INTO projects_added (name, repo)
      VALUES ('seed', 'acme/seed'), ('shop', 'acme/shop')
      ON CONFLICT (name) DO NOTHING`
    const own = async () => [
      await sql`SELECT * FROM ask_answers ORDER BY id`,
      await sql`SELECT * FROM project_lead_limits ORDER BY project`,
      await sql`SELECT * FROM projects_added ORDER BY name`,
    ]
    const before = await own()
    expect(before.map((rows) => rows.length)).toEqual([4, 1, 2])

    insertRow(db, `meta`, { key: `max_leads`, value: `3` })
    expect(changed(await pass(db, sql))).toHaveLength(1)
    expect(await own()).toEqual(before)
    // The page shows the limit set here, not the old file's.
    expect((await readEngineProject(app, now, `seed`))?.leadLimit).toBe(6)
    db.close()
  })
})
