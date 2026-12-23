import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { setInstall } from "@server/engine-settings/install.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { zonedDateTime } from "@spy4x/time/tz"
import { readDailyIn } from "@server/engine-overview/daily.ts"
import { viewDaily } from "./daily-spend.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * `engine_api_call_bins`, the rollup the overview's daily spend reads (spy4x/issuemill#1265), stays
 * equal to the API calls it sums through every kind of write: inserts, the importer's and the
 * mirror's upserts, the mirror's deletes, a TRUNCATE, and the migration's backfill. Each test
 * compares the daily spend with `v_daily_spend`, which sums the calls themselves, and the rollup
 * with a recount of the calls. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when
 * they are missing rather than skipping.
 */

const MIGRATION = `t_2026_12_22_074650_engine_api_call_bins.sql`
const TZ = TEST_INSTALL.timeZone
const DAYS = [`2026-11-28`, `2026-11-29`, `2026-11-30`]

/** A schema of its own with `names` applied (every migration by default), dropped afterwards. */
async function withSchema(
  body: (sql: postgres.Sql) => Promise<void>,
  names?: readonly string[],
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_api_call_bins_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 1,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, names)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A session that is interactive, or a subagent's when `subagent`; answers its id. */
async function addSession(sql: postgres.Sql, subagent = false): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
    VALUES (${id}, ${id}, ${subagent}, 'p')`
  return id
}

/** Makes session `id` a mirrored engine's run, so it is headless. */
async function makeRun(sql: postgres.Sql, id: string) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status)
    VALUES (${id}::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 600, 1000000, 10, '[]',
      now(), 'done')`
}

/** One API call to write: `cost` in micros, `null` when unpriced. */
interface Call {
  id: string
  session: string
  at: Date
  cost: number | null
}

/** The calls as one JSON recordset, the way both writers send their rows. */
const recordset = (sql: postgres.Sql, calls: readonly Call[]) =>
  sql`jsonb_to_recordset(${JSON.stringify(calls)}::text::jsonb)
    AS r(id text, session text, at timestamptz, cost int8)`

/** Inserts `calls`, each a new message id, in one statement. */
async function insert(sql: postgres.Sql, calls: readonly Call[]) {
  await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    SELECT id, session, at, 'opus', 1, 1, 0, 0, 0, cost FROM ${recordset(sql, calls)}`
}

/** `local` (`HH:MM`) on `day` in `tz`, moved by `minutes`. */
const at = (day: string, local: string, minutes = 0, tz = TZ) =>
  new Date(zonedDateTime(day, local, tz).getTime() + minutes * 60_000)

/** The rollup's rows, in key order. */
async function bins(sql: postgres.Sql) {
  const rows = await sql`SELECT session_id, bin, calls::int8::text, micros::int8::text
    FROM engine_api_call_bins ORDER BY session_id, bin`
  return rows.map((row) => ({ ...row }))
}

/** The rollup as the calls give it now: per session and 15-minute slot, as the design says. */
async function recount(sql: postgres.Sql) {
  const rows = await sql`
    SELECT session_id, date_bin('15 minutes', at, TIMESTAMPTZ '2000-01-01 00:00Z') AS bin,
      COUNT(*)::int8::text AS calls, SUM(COALESCE(cost_micros, 0))::int8::text AS micros
    FROM engine_api_calls GROUP BY 1, 2 ORDER BY 1, 2`
  return rows.map((row) => ({ ...row }))
}

/** The daily spend equals `v_daily_spend` on `days`, and the rollup equals a recount of calls. */
async function expectParity(sql: postgres.Sql, days = DAYS) {
  expect(await readDailyIn(sql, days)).toEqual(await viewDaily(sql, days, days.at(-1)!))
  expect(await bins(sql)).toEqual(await recount(sql))
}

/** Three sessions, one of each kind, with priced calls over {@link DAYS}. */
async function seed(sql: postgres.Sql) {
  const interactive = await addSession(sql)
  const subagent = await addSession(sql, true)
  const headless = await addSession(sql)
  await makeRun(sql, headless)
  const sessions = [interactive, subagent, headless]
  const calls: Call[] = DAYS.flatMap((day, d) =>
    sessions.flatMap((session, s) =>
      [0, 5, 20, 600].map((minutes, m) => ({
        id: `c-${d}-${s}-${m}`,
        session,
        at: at(day, `08:00`, minutes),
        cost: 1000 * (d + 1) + 100 * s + m,
      }))
    )
  )
  await insert(sql, calls)
  return { interactive, subagent, headless, calls }
}

Deno.test(`the daily spend of inserted calls equals v_daily_spend`, async () => {
  await withSchema(async (sql) => {
    await seed(sql)
    const { kinds } = await readDailyIn(sql, DAYS)
    expect(Object.keys(kinds).sort()).toEqual([`headless`, `interactive`, `subagent`])
    await expectParity(sql)
  })
})

Deno.test(`a day whose only call is unpriced gives its kind a 0, as v_daily_spend does`, async () => {
  await withSchema(async (sql) => {
    const session = await addSession(sql)
    await insert(sql, [{ id: `free`, session, at: at(DAYS[1], `09:00`), cost: null }])
    expect(await readDailyIn(sql, DAYS)).toEqual({ days: DAYS, kinds: { interactive: [0, 0, 0] } })
    await expectParity(sql)
  })
})

Deno.test(`a call upserted with a new cost counts its new cost once`, async () => {
  await withSchema(async (sql) => {
    const { calls } = await seed(sql)
    const repriced = calls.slice(0, 4).map((call) => ({ ...call, cost: call.cost! * 7 }))
    // The mirror's upsert: a row whose key exists takes the new values when they differ.
    await sql`INSERT INTO engine_api_calls AS o (message_id, session_id, at, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
        cost_micros)
      SELECT id, session, at, 'opus', 1, 1, 0, 0, 0, cost FROM ${recordset(sql, repriced)}
      ON CONFLICT (message_id) DO UPDATE SET cost_micros = excluded.cost_micros
      WHERE o.cost_micros IS DISTINCT FROM excluded.cost_micros`
    await expectParity(sql)
  })
})

Deno.test(`a call re-imported into another session moves its spend and leaves no empty bin`, async () => {
  await withSchema(async (sql) => {
    const { interactive, subagent } = await seed(sql)
    const lone = { id: `lone`, session: interactive, at: at(DAYS[0], `20:00`), cost: 900 }
    await insert(sql, [lone])
    const before = await bins(sql)
    // The importer's upsert of a session's own calls (`writeOwned`): the call takes the new
    // session.
    await sql`INSERT INTO engine_api_calls AS o (message_id, session_id, at, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
        cost_micros)
      SELECT id, session, at, 'opus', 1, 1, 0, 0, 0, cost
      FROM ${recordset(sql, [{ ...lone, session: subagent }])}
      ON CONFLICT (message_id) DO UPDATE SET session_id = excluded.session_id
      WHERE o.session_id IS DISTINCT FROM excluded.session_id`
    await expectParity(sql)
    const after = await bins(sql)
    const loneBin = (rows: typeof after, session: string) =>
      rows.filter((row) =>
        row.session_id === session && (row.bin as Date).getTime() === lone.at.getTime()
      )
    expect(loneBin(before, interactive).length).toBe(1)
    expect(loneBin(after, interactive)).toEqual([])
    expect(loneBin(after, subagent).map((row) => row.calls)).toEqual([`1`])
  })
})

Deno.test(`an insert that skips a call it already has leaves the rollup as it was`, async () => {
  await withSchema(async (sql) => {
    const { calls } = await seed(sql)
    const before = await bins(sql)
    await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
        cost_micros)
      SELECT id, session, at, 'opus', 1, 1, 0, 0, 0, cost * 3
      FROM ${recordset(sql, calls.slice(0, 6))}
      ON CONFLICT DO NOTHING`
    expect(await bins(sql)).toEqual(before)
    await expectParity(sql)
  })
})

Deno.test(`deleted calls leave the daily spend and drop the bins they emptied`, async () => {
  await withSchema(async (sql) => {
    const { calls } = await seed(sql)
    const kept = calls.filter((_, i) => i % 3 !== 0).map((call) => ({ id: call.id }))
    // The mirror's delete: every row whose key is not in the snapshot.
    await sql`DELETE FROM engine_api_calls WHERE message_id NOT IN
      (SELECT id FROM jsonb_to_recordset(${JSON.stringify(kept)}::text::jsonb) AS k(id text))`
    await expectParity(sql)
    const [{ empty }] = await sql<{ empty: number }[]>`
      SELECT COUNT(*)::int AS empty FROM engine_api_call_bins WHERE calls = 0`
    expect(empty).toBe(0)
  })
})

Deno.test(`a TRUNCATE of the API calls empties the rollup`, async () => {
  await withSchema(async (sql) => {
    await seed(sql)
    expect((await bins(sql)).length).toBeGreaterThan(0)
    await sql`TRUNCATE engine_api_calls`
    expect(await bins(sql)).toEqual([])
    await expectParity(sql)
  })
})

Deno.test(`a call whose time moves into another bin and day counts there`, async () => {
  await withSchema(async (sql) => {
    await seed(sql)
    await sql`UPDATE engine_api_calls SET at = at + interval '1 day 50 minutes'
      WHERE message_id IN ('c-0-0-0', 'c-0-1-1')`
    await expectParity(sql)
  })
})

Deno.test(`calls within 15 minutes of midnight in a +05:45 zone count on their own day`, async () => {
  await withSchema(async (sql) => {
    const kathmandu = `Asia/Kathmandu`
    await sql`INSERT INTO engine_time_zone (zone) VALUES (${kathmandu})
      ON CONFLICT (id) DO UPDATE SET zone = EXCLUDED.zone`
    setInstall({ ...TEST_INSTALL, timeZone: kathmandu })
    try {
      const session = await addSession(sql)
      const calls = DAYS.slice(1).flatMap((day, d) =>
        [-14, -1, 0, 14].map((minutes, m) => ({
          id: `k-${d}-${m}`,
          session,
          at: at(day, `00:00`, minutes, kathmandu),
          cost: 10 ** m,
        }))
      )
      await insert(sql, calls)
      const daily = await readDailyIn(sql, DAYS)
      expect(daily.kinds.interactive).toEqual([11, 1111, 1100])
      await expectParity(sql)
    } finally {
      setInstall(TEST_INSTALL)
    }
  })
})

Deno.test(`the migration counts the calls written before it`, async () => {
  const names = migrationNames()
  expect(names).toContain(MIGRATION)
  const before = names.slice(0, names.indexOf(MIGRATION))
  await withSchema(async (sql) => {
    await seed(sql)
    await applyMigrations(sql, names.slice(names.indexOf(MIGRATION)))
    expect((await bins(sql)).length).toBeGreaterThan(0)
    await expectParity(sql)
    // Run again on a database that has it, the migration counts each call once still.
    const counted = await bins(sql)
    await applyMigrations(sql, [MIGRATION])
    expect(await bins(sql)).toEqual(counted)
  }, before)
})

Deno.test(`a session that becomes a run after its calls were written counts as headless`, async () => {
  await withSchema(async (sql) => {
    const session = await addSession(sql)
    await insert(sql, [{ id: `late`, session, at: at(DAYS[2], `10:00`), cost: 500 }])
    expect(Object.keys((await readDailyIn(sql, DAYS)).kinds)).toEqual([`interactive`])
    await makeRun(sql, session)
    expect(await readDailyIn(sql, DAYS)).toEqual({
      days: DAYS,
      kinds: { headless: [0, 0, 500] },
    })
    await expectParity(sql)
  })
})
