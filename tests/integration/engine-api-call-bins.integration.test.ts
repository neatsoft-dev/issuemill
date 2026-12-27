import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { setInstall } from "@server/engine-settings/install.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { zonedDateTime } from "@spy4x/time/tz"
import { readDailyIn, readSessionSpend } from "@server/engine-overview/daily.ts"
import { viewDaily } from "./daily-spend.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `engine_api_call_bins`, the rollup the overview's daily spend reads (spy4x/issuemill#1265), stays
 * equal to the API calls it sums through every kind of write: inserts, the importer's and the
 * mirror's upserts, the mirror's deletes, a TRUNCATE, and the migration's backfill. Two
 * transactions writing at once both commit, and `engine_api_call_bins_rebuild()` recounts a rollup
 * that missed writes. Parity is the daily spend against `v_daily_spend`, which sums the calls
 * themselves, and the rollup against a recount of the calls. Needs `DB_HOST`, `DB_USER`,
 * `DB_PASS` and `DB_NAME`; it fails when they are missing rather than skipping.
 */

const MIGRATION = `t_2026_12_22_074650_engine_api_call_bins.sql`
const TZ = TEST_INSTALL.timeZone
const DAYS = [`2026-11-28`, `2026-11-29`, `2026-11-30`]

const { withSchema, withFreshSchema } = migratedSchema({ max: 1 })

/** {@link withSchema}, whose `connect` opens one more connection on the case's schema. */
async function withConnections(
  body: (sql: postgres.Sql, connect: () => postgres.Sql) => Promise<void>,
): Promise<void> {
  await withSchema(async (sql, _app, schema) => {
    const clients: postgres.Sql[] = []
    const connect = () => {
      const client = postgres({
        ...buildPostgresOptions(requireDbConnection()),
        database: schema,
        max: 1,
        connection: { options: `-c search_path=${schema}` },
        onnotice: () => {},
      })
      clients.push(client)
      return client
    }
    try {
      await body(sql, connect)
    } finally {
      for (const client of clients) await client.end({ timeout: 5 })
    }
  })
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

/** Upserts `calls` in one statement; a call already there costs its new cost more. */
async function upsert(sql: postgres.Sql, calls: readonly Call[]) {
  await sql`INSERT INTO engine_api_calls AS o (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    SELECT id, session, at, 'opus', 1, 1, 0, 0, 0, cost FROM ${recordset(sql, calls)}
    ON CONFLICT (message_id) DO UPDATE SET cost_micros = o.cost_micros + excluded.cost_micros`
}

const rebuild = async (sql: postgres.Sql) => {
  await sql`SELECT engine_api_call_bins_rebuild()`
}

/**
 * Waits until `statement`, sent by the backend `pid`, has either ended or waits on a lock, and
 * answers which.
 */
async function endedOrWaiting(observer: postgres.Sql, pid: number, statement: Promise<unknown>) {
  let ended = false
  const end = () => {
    ended = true
  }
  statement.then(end, end)
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (ended) return `ended`
    const rows = await observer`SELECT 1 FROM pg_stat_activity
      WHERE pid = ${pid} AND wait_event_type = 'Lock'`
    if (rows.length) return `waiting`
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`the statement neither ended nor waited on a lock within 10 seconds`)
}

/**
 * Two open transactions that `write` one call per statement: the first writes `a1`, the second
 * `b1`, then the first `a2` and the second `b2`. Answers how each ended.
 */
async function crossWrites(
  observer: postgres.Sql,
  connect: () => postgres.Sql,
  write: (sql: postgres.Sql, calls: readonly Call[]) => Promise<void>,
  [a1, a2]: readonly [Call, Call],
  [b1, b2]: readonly [Call, Call],
) {
  const a = connect()
  const b = connect()
  const [{ pid }] = await b<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
  await a`BEGIN`
  await b`BEGIN`
  await write(a, [a1])
  const bFirst = write(b, [b1])
  await endedOrWaiting(observer, pid, bFirst)
  const ends = await Promise.allSettled([
    write(a, [a2]).then(() => a`COMMIT`),
    bFirst.then(() => write(b, [b2])).then(() => b`COMMIT`),
  ])
  return ends.map((end) => end.status === `fulfilled` ? `committed` : String(end.reason))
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

Deno.test(`a nightly docs run is a kind of its own in the daily spend`, async () => {
  await withSchema(async (sql) => {
    const { headless } = await seed(sql)
    const before = (await readDailyIn(sql, DAYS)).kinds
    await sql`INSERT INTO docs_runs (id, project, kind, state, merged_until, created_at)
      VALUES (${headless}, 'shop', 1, 1, now(), now())`
    expect((await readDailyIn(sql, DAYS)).kinds).toEqual({
      interactive: before.interactive,
      subagent: before.subagent,
      docs: before.headless,
    })
    await sql`UPDATE engine_sessions SET started_at = ${at(DAYS[0], `08:00`)}`
    const sessions = await readSessionSpend(sql, { since: at(DAYS[0], `00:00`), until: null })
    expect(sessions.map(({ kind }) => kind).sort()).toEqual([`docs`, `interactive`, `subagent`])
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
  await withFreshSchema(async (sql) => {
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

/** Two calls of one new session, an hour apart, so each is in a bin of its own. */
async function twoCalls(sql: postgres.Sql): Promise<[Call, Call]> {
  const session = await addSession(sql)
  return [
    { id: `one`, session, at: at(DAYS[0], `09:00`), cost: 100 },
    { id: `two`, session, at: at(DAYS[0], `10:00`), cost: 200 },
  ]
}

Deno.test(`two transactions inserting a session's calls in opposite order both commit`, async () => {
  await withConnections(async (sql, connect) => {
    const [one, two] = await twoCalls(sql)
    // Other calls in the same two bins, so the two share only rows of the rollup.
    const others = [{ ...two, id: `two-b` }, { ...one, id: `one-b` }] as const
    expect(await crossWrites(sql, connect, insert, [one, two], others))
      .toEqual([`committed`, `committed`])
    await expectParity(sql)
  })
})

Deno.test(`two transactions upserting the same calls in opposite order both commit`, async () => {
  await withConnections(async (sql, connect) => {
    const calls = await twoCalls(sql)
    await insert(sql, calls)
    const [one, two] = calls
    expect(await crossWrites(sql, connect, upsert, calls, [two, one]))
      .toEqual([`committed`, `committed`])
    await expectParity(sql)
  })
})

Deno.test(`a rebuild repairs a rollup that missed writes, and a rerun leaves it`, async () => {
  await withSchema(async (sql) => {
    const { interactive, headless } = await seed(sql)
    // A replica's writes fire no triggers, so none of these reach the rollup.
    await sql`BEGIN`
    await sql`SET LOCAL session_replication_role = replica`
    await sql`UPDATE engine_api_calls SET cost_micros = cost_micros * 3
      WHERE message_id = 'c-0-0-0'`
    // Every call of one session, so its bins are stale.
    await sql`DELETE FROM engine_api_calls WHERE session_id = ${headless}`
    await insert(sql, [{ id: `missed`, session: interactive, at: at(DAYS[1], `22:00`), cost: 70 }])
    await sql`COMMIT`
    expect(await bins(sql)).not.toEqual(await recount(sql))

    await rebuild(sql)
    await expectParity(sql)
    const rebuilt = await bins(sql)
    await rebuild(sql)
    expect(await bins(sql)).toEqual(rebuilt)

    // With no calls left, the rebuild leaves no bins.
    await sql`BEGIN`
    await sql`SET LOCAL session_replication_role = replica`
    await sql`DELETE FROM engine_api_calls`
    await sql`COMMIT`
    await rebuild(sql)
    expect(await bins(sql)).toEqual([])
  })
})

Deno.test(`a rebuild waits for an open writer and counts its calls`, async () => {
  await withConnections(async (sql, connect) => {
    const [one, two] = await twoCalls(sql)
    await insert(sql, [one])
    const writer = connect()
    const rebuilder = connect()
    const [{ pid }] = await rebuilder<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    await writer`BEGIN`
    // Into a bin of its own, so only the rebuild's table lock can make it wait.
    await insert(writer, [two])
    const rebuilding = rebuild(rebuilder)
    const state = await endedOrWaiting(sql, pid, rebuilding)
    await writer`COMMIT`
    await rebuilding
    expect(state).toBe(`waiting`)
    await expectParity(sql)
  })
})
