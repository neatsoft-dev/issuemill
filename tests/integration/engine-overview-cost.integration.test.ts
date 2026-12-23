import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { DAILY_DAYS } from "@domain/engine"
import { setInstall } from "@server/engine-settings/install.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { addDays, zonedDateTime } from "@spy4x/time/tz"
import { readKpis } from "@server/engine-overview/kpis.ts"
import { readDaily, readDailyIn, readSessionSpend } from "@server/engine-overview/daily.ts"
import { localDays } from "@server/engine-overview/days.ts"
import { readStalls } from "@server/engine-overview/banner.ts"
import { readRunStats } from "@server/engine-overview/runs.ts"
import { readCiWaitsIn } from "@server/engine-overview/time-lost.ts"
import { readSlowStepsIn, type StepRecord, toSlowStep } from "@server/engine-overview/slow-steps.ts"
import { acrossSpan } from "@server/engine-overview/since.ts"
import { readSlugSpendIn } from "@server/engine-overview/spend.ts"
import { viewDaily } from "./daily-spend.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"

/**
 * The overview's key figures stay cheap on an instance's real number of rows
 * (spy4x/ringmaster#875): 1,500 queue items, 500 runs, 2,400 pull requests (300 of them named by
 * an issue) and 1,000 mirrored queue rows. `v_goal` once worked out each queue item's own pull requests in a subquery per item, and
 * the overview took up to 54 seconds. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails
 * when they are missing rather than skipping.
 */

/** 05:00 UTC is noon of the engine day (UTC+7). */
const NOW = new Date(`2026-11-30T05:00:00.000Z`)
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)
/** Inside the last 7 engine days. */
const RECENT = daysAgo(2)
/** Inside the last 30 engine days, not the last 7. */
const OLD = daysAgo(15)
/** Outside the last 30 engine days. */
const ANCIENT = daysAgo(40)

/** The migration that moves `v_goal`'s merged issues into `v_goal_merged`. */
const GOAL_MERGED = `t_2026_12_04_221358_goal_merged_view.sql`

/**
 * A schema of its own with `names` applied (every migration by default), dropped afterwards. A
 * statement that runs past `statementTimeoutMs` (0: no limit) fails, so a slow read fails the test
 * in seconds instead of minutes.
 */
async function withSchema(
  body: (sql: postgres.Sql) => Promise<void>,
  names?: readonly string[],
  statementTimeoutMs = 0,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_overview_cost_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 2,
    connection: {
      options: `-c search_path=${schema} -c statement_timeout=${statementTimeoutMs}`,
    },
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

/**
 * Gathers planner statistics for this test's schema only. A bare `ANALYZE` also takes the system
 * catalogs, where it deadlocks with parallel files creating and dropping their schemas.
 */
async function analyze(sql: postgres.Sql) {
  const tables = await sql<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`
  // postgres.js renders an empty list as nothing, which would be the bare ANALYZE again.
  if (!tables.length) throw new Error(`no tables to analyze in the test schema`)
  await sql`ANALYZE ${sql(tables.map(({ name }) => name))}`
}

/**
 * The rows, each table in one statement. Issue `spy4x/ringmaster#i` names PR `i` of
 * `spy4x/ringmaster-next`: runs 1 to 500 in `result.prs` and `result.merge`, and queue items with
 * `i % 4` 1 or 2 in `merges`. Only PRs 1 to 300 have a row: 1 to 100 merged `RECENT`, 101 to 200
 * `OLD`, 201 to 300 `ANCIENT`. `others` PRs of `spy4x/seed` that no issue names fill
 * `engine_pr_stats`: 2,100 bring it to this instance's size, about 2,400 rows. Queue items, all
 * updated `OLD`, by `i % 4`: 0 done, 1 dropped as closed with merges (both count), 2 queued, 3
 * done with no run of its own (neither counts). Mirrored rows 1 to 1,000, updated `RECENT`, are
 * done when even; those with `i % 4` 0 are the same issues as counted queue items, upper case, and
 * count once.
 */
async function seed(sql: postgres.Sql, others: number) {
  // Registered, as on the live installation, so a later migration keeps its queue row (#873).
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('ringmaster', 'spy4x/ringmaster', now(), 1) ON CONFLICT (name) DO NOTHING`
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('ringmaster', false, now())
    ON CONFLICT (project) DO UPDATE SET shadow = false`
  await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, additions,
      deletions, checked_at, main_ci)
    SELECT 'https://github.com/spy4x/ringmaster-next/pull/' || n, 'spy4x/ringmaster-next', n,
      'MERGED', CASE WHEN n <= 100 THEN ${RECENT}::timestamptz
        WHEN n <= 200 THEN ${OLD}::timestamptz ELSE ${ANCIENT}::timestamptz END,
      10, 2, ${RECENT}, 'success'
    FROM generate_series(1, 300) n`
  await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, additions,
      deletions, checked_at, main_ci)
    SELECT 'https://github.com/spy4x/seed/pull/' || n, 'spy4x/seed', n, 'MERGED', ${ANCIENT},
      10, 2, ${ANCIENT}, 'success'
    FROM generate_series(1, ${others}::int4) n`
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, cost_micros, estimate_micros, result, issue)
    SELECT uuidv7(), 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10,
      ${OLD}, ${OLD}, CASE WHEN r % 2 = 0 THEN 2 ELSE 3 END, 1000, 0,
      jsonb_build_object(
        'prs', jsonb_build_array('https://github.com/spy4x/ringmaster-next/pull/' || r),
        'merge', jsonb_build_array(jsonb_build_object('pr', 'spy4x/ringmaster-next#' || r))),
      'spy4x/ringmaster#' || r
    FROM generate_series(1, 500) r`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      merges, last_run_status, planned_at, updated_at)
    SELECT uuidv7(), 'spy4x/ringmaster#' || i, 'ringmaster', 'Item', 'backlog', 1,
      CASE i % 4 WHEN 1 THEN 3 WHEN 2 THEN 1 ELSE 6 END,
      CASE WHEN i % 4 = 1 THEN 'closed' END,
      CASE WHEN i % 4 IN (1, 2) THEN jsonb_build_array(
        jsonb_build_object('pr', 'spy4x/ringmaster-next#' || i, 'head', 'abc')) END,
      CASE WHEN i % 4 = 3 THEN NULL ELSE 2 END, ${OLD}, ${OLD}
    FROM generate_series(1, 1500) i`
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
    SELECT 'SPY4X/RINGMASTER#' || j, 'Item', 'backlog', 1,
      CASE WHEN j % 2 = 0 THEN 'done' ELSE 'queued' END, ${RECENT}, ${RECENT}
    FROM generate_series(1, 1000) j`
}

/**
 * The rows `body` reads from this schema's tables, counted by Postgres for its own transaction
 * (`pg_stat_xact_user_tables`): every row a scan returns, once per scan, so a read that scans a
 * table once per row of another counts the product of their sizes. Unlike a stopwatch, the count
 * does not change with the machine's load.
 */
async function rowsRead<T>(
  sql: postgres.Sql,
  body: (sql: postgres.Sql) => Promise<T>,
): Promise<{ result: T; rows: number }> {
  return await sql.begin(async (tx) => {
    const result = await body(tx as unknown as postgres.Sql)
    const [{ rows }] = await tx<{ rows: number }[]>`
      SELECT COALESCE(SUM(seq_tup_read + COALESCE(idx_tup_fetch, 0)), 0)::float8 AS rows
      FROM pg_stat_xact_user_tables WHERE schemaname = current_schema()`
    return { result, rows }
  }) as { result: T; rows: number }
}

Deno.test(`the key figures read each seeded row a few times at most`, async () => {
  await withSchema(
    async (sql) => {
      await seed(sql, 2100)
      const { result: kpis, rows } = await rowsRead(sql, (tx) => readKpis(tx, NOW))
      // 1,500 queue items, 500 runs, 2,400 PRs and 1,000 mirrored rows: 5,400 in all. A read
      // that matches each queue item against every PR, as `v_goal` did before #875, reads millions.
      expect(rows).toBeLessThan(3 * 5_400)
      // RECENT: 50 queue items whose PR merged then (i ≤ 100, i % 4 of 0 or 1) and 250 mirrored done
      // rows of no counted queue item (j % 4 = 2). OLD adds 50 (101 ≤ i ≤ 200) and the 600 counted
      // items that name no PR with a row (i > 300), on the day they were updated.
      expect({ merged7: kpis.merged7, merged30: kpis.merged30 }).toEqual({
        merged7: 300,
        merged30: 950,
      })
    },
    undefined,
    10_000,
  )
})

Deno.test(`v_goal_merged and the new v_goal count the merged issues per day the old v_goal did`, async () => {
  const names = migrationNames()
  expect(names).toContain(GOAL_MERGED)
  const before = names.slice(0, names.indexOf(GOAL_MERGED))
  await withSchema(async (sql) => {
    // The old v_goal reads 2,400 PRs in minutes, so this compares on the named 300 alone.
    await seed(sql, 0)
    const days = (view: string) =>
      sql`SELECT day, merged_issues::int FROM ${sql(view)} WHERE merged_issues > 0 ORDER BY day`
        .then((rows) => rows.map((row) => ({ ...row })))
    const old = await days(`v_goal`)
    expect(old.map((row) => row.merged_issues)).toEqual([50, 650, 300])
    await applyMigrations(sql, names.slice(names.indexOf(GOAL_MERGED)))
    expect(await days(`v_goal_merged`)).toEqual(old)
    expect(await days(`v_goal`)).toEqual(old)
  }, before)
})

/**
 * 3,000 sessions, by `n % 3`: 0 a subagent, 1 headless (a run of the mirror's engine), 2
 * interactive; and `calls` API calls 100 seconds apart back from `NOW`, every 50th unpriced, in
 * runs of 18 calls of one session. 340,000 calls, this instance's size, span 393 days; its 32 last
 * days hold about 6 calls per session and 15-minute bin, a third of the live instance's 18.
 */
async function seedCalls(sql: postgres.Sql, calls: number) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
    SELECT md5('s' || n)::uuid::text, 't' || n, n % 3 = 0, 'p' FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status)
    SELECT md5('s' || n)::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 600, 1000000, 10, '[]',
      ${NOW}, 'done'
    FROM generate_series(1, 2999, 3) n`
  await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    SELECT 'm' || i, md5('s' || (i / 18 % 3000))::uuid::text,
      ${NOW}::timestamptz - make_interval(secs => i * 100), 'opus', 1, 1, 0, 0, 0,
      CASE WHEN i % 50 = 0 THEN NULL ELSE i % 997 END
    FROM generate_series(1, ${calls}::int4) i`
}

/** One call of a dollar for each kind at each of `times`, in milliseconds since the epoch. */
async function insertCalls(sql: postgres.Sql, times: readonly number[]) {
  await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    SELECT 'edge-' || e.ms || '-' || n, md5('s' || n)::uuid::text, to_timestamp(e.ms / 1000.0),
      'opus', 1, 1, 0, 0, 0, 1000000
    FROM unnest(${times}::float8[]) e(ms), generate_series(0, 2) n`
}

/**
 * {@link insertCalls} at the first instant of each of `days` in `tz` and a millisecond before it,
 * so a day's edge that moves by a millisecond changes a sum.
 */
async function insertEdges(sql: postgres.Sql, days: readonly string[], tz: string) {
  await insertCalls(
    sql,
    days.flatMap((day) => {
      const start = zonedDateTime(day, `00:00`, tz).getTime()
      return [start, start - 1]
    }),
  )
}

Deno.test(`the daily spend reads no API call, only its days' bins, and sums what v_daily_spend does`, async () => {
  await withSchema(async (sql) => {
    const tz = TEST_INSTALL.timeZone
    await sql`INSERT INTO engine_time_zone (zone) VALUES (${tz})
      ON CONFLICT (id) DO UPDATE SET zone = EXCLUDED.zone`
    await seedCalls(sql, 340_000)
    const days = localDays(NOW, DAILY_DAYS, tz)
    const week = days.slice(5, 12)
    await insertEdges(sql, [days[0], week[0], addDays(week[6], 1, tz)], tz)
    await analyze(sql)
    const { result, rows } = await rowsRead(sql, async (tx) => {
      await tx`SET LOCAL statement_timeout = 2000`
      // A parallel scan's workers count their rows apart from this transaction's statistics.
      await tx`SET LOCAL max_parallel_workers_per_gather = 0`
      const daily = await readDaily(tx, NOW)
      await tx`SELECT pg_stat_force_next_flush()`
      const [{ calls }] = await tx<{ calls: number }[]>`
        SELECT COALESCE(SUM(seq_tup_read + COALESCE(idx_tup_fetch, 0)), 0)::float8 AS calls
        FROM pg_stat_xact_user_tables
        WHERE schemaname = current_schema() AND relname = 'engine_api_calls'`
      return { daily, calls }
    })
    // Summing the calls themselves reads the 27,600 of the 30 days and the two before them at
    // least, and `v_daily_spend` all 340,000.
    expect(result.calls).toBe(0)
    // 4,626 bins hold those 27,600 calls, read by index, each with its session and runs by index:
    // 17,375 rows measured. The same join over the calls reads some 85,000.
    expect(rows).toBeLessThan(25_000)
    expect(result.daily).toEqual(await viewDaily(sql, days, null))
    expect(await readDailyIn(sql, week)).toEqual(await viewDaily(sql, week, week[6]))
  })
})

Deno.test(`the daily spend matches v_daily_spend across a daylight saving change and another database zone`, async () => {
  await withSchema(async (sql) => {
    await seedCalls(sql, 40_000)
    const berlin = `Europe/Berlin`
    // Berlin's clocks go back an hour on 25 October 2026.
    const change = [`2026-10-24`, `2026-10-25`, `2026-10-26`]
    await insertEdges(sql, [...change, `2026-10-27`], berlin)
    await sql`INSERT INTO engine_time_zone (zone) VALUES (${berlin})
      ON CONFLICT (id) DO UPDATE SET zone = EXCLUDED.zone`
    setInstall({ ...TEST_INSTALL, timeZone: berlin })
    try {
      expect(await readDailyIn(sql, change)).toEqual(await viewDaily(sql, change, change[2]))
      expect(await readDailyIn(sql, change, null)).toEqual(await viewDaily(sql, change, null))
      // Calls just outside two days with none of their own give no kind, as the view's read did.
      const quiet = [`2026-09-01`, `2026-09-02`]
      const after = zonedDateTime(`2026-09-03`, `00:00`, berlin).getTime()
      await insertCalls(sql, [zonedDateTime(quiet[0], `00:00`, berlin).getTime() - 1, after])
      const { kinds } = await readDailyIn(sql, quiet)
      expect({ kinds }).toEqual({ kinds: {} })
      expect(await readDailyIn(sql, quiet)).toEqual(await viewDaily(sql, quiet, quiet[1]))
    } finally {
      setInstall(TEST_INSTALL)
    }
    // The database counts UTC days while the code's are UTC+7: the sums are still the view's.
    await sql`DELETE FROM engine_time_zone`
    const days = localDays(NOW, DAILY_DAYS)
    const week = days.slice(5, 12)
    await insertEdges(sql, [week[0], addDays(week[6], 1, `UTC`)], `UTC`)
    expect(await readDaily(sql, NOW)).toEqual(await viewDaily(sql, days, null))
    expect(await readDailyIn(sql, week)).toEqual(await viewDaily(sql, week, week[6]))
  })
})

/**
 * 3,000 headless runs' sessions, each with a reviewer subagent, 100 messages a minute apart 40
 * days back and 100 Bash calls that wait on CI: 300,000 messages and 300,000 tool calls, about
 * this instance's size. The first `recent` sessions also have 50 messages in the last day, 700
 * seconds apart: 50 stalls each, the first since their old messages.
 */
async function seedTranscripts(sql: postgres.Sql, recent: number) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
    SELECT md5('t' || n)::uuid::text, 't' || n, false, 'p' FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_sessions (id, transcript_session, parent_id, is_subagent,
      agent_type, project)
    SELECT 't' || n || ':r', 't' || n, md5('t' || n)::uuid::text, true, 'reviewer', 'p'
    FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status)
    SELECT md5('t' || n)::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 600, 1000000, 10, '[]',
      ${ANCIENT}, 'done'
    FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_messages (uuid, session_id, at, role)
    SELECT 'm' || n || '-' || i, md5('t' || n)::uuid::text,
      ${ANCIENT}::timestamptz - make_interval(mins => i), 'assistant'
    FROM generate_series(0, 2999) n, generate_series(1, 100) i`
  await sql`INSERT INTO engine_messages (uuid, session_id, at, role)
    SELECT 'r' || n || '-' || i, md5('t' || n)::uuid::text,
      ${NOW}::timestamptz - make_interval(secs => i * 700), 'assistant'
    FROM generate_series(0, ${recent - 1}::int4) n, generate_series(0, 49) i`
  await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, duration_ms)
    SELECT 'c' || n || '-' || i, md5('t' || n)::uuid::text, 'Bash',
      '{"command":"gh pr checks 1 --watch"}', ${ANCIENT}, 1000
    FROM generate_series(0, 2999) n, generate_series(1, 100) i`
}

Deno.test(`the stall and run stats reads touch only the sessions they answer for`, async () => {
  await withSchema(async (sql) => {
    await seedTranscripts(sql, 20)
    await analyze(sql)
    const read = <T>(body: (tx: postgres.Sql) => Promise<T>) =>
      rowsRead(sql, async (tx) => {
        // A parallel scan's workers count their rows apart from this transaction's statistics.
        await tx`SET LOCAL max_parallel_workers_per_gather = 0`
        const result = await body(tx)
        await tx`SELECT pg_stat_force_next_flush()`
        return result
      })
    const stalls = await read((tx) => readStalls(tx, daysAgo(1)))
    expect(stalls.result.length).toBe(20 * 50)
    // The 6,000 sessions and 3,000 runs once, each session's newest message by index, and the 20
    // recent sessions' 3,000 messages: some 18,000 rows. The windowed view reads all 301,000
    // messages.
    expect(stalls.rows).toBeLessThan(25_000)
    const [{ sessionIds }] = await sql<{ sessionIds: string[] }[]>`
      SELECT array_agg(md5('t' || n)::uuid::text) AS "sessionIds"
      FROM generate_series(0, 49) n`
    const stats = await read((tx) => readRunStats(tx, sessionIds))
    expect(stats.result.get(sessionIds[0])).toEqual({
      id: sessionIds[0],
      reviewRounds: 1,
      ciWaitSec: 100,
    })
    // The 50 sessions' 5,000 tool calls, read for the CI wait and again for resumes, and their
    // subagents; `v_sessions` sums all 300,000 tool calls first.
    expect(stats.rows).toBeLessThan(15_000)
  })
})

Deno.test(`the spend read touches only the API calls of its span's sessions`, async () => {
  await withSchema(async (sql) => {
    // 3,000 sessions with 20 API calls each, 50 of them started in the span.
    await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project,
        started_at)
      SELECT 's' || n, 's' || n, false, 'p',
        CASE WHEN n < 50 THEN ${RECENT}::timestamptz ELSE ${ANCIENT}::timestamptz END
      FROM generate_series(0, 2999) n`
    await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
        cost_micros)
      SELECT 'm' || n || '-' || i, 's' || n, ${ANCIENT}, 'opus', 1, 1, 0, 0, 0, 10
      FROM generate_series(0, 2999) n, generate_series(1, 20) i`
    await analyze(sql)
    const spend = await rowsRead(sql, async (tx) => {
      await tx`SET LOCAL max_parallel_workers_per_gather = 0`
      const result = await readSlugSpendIn(tx, { since: daysAgo(7), until: null })
      await tx`SELECT pg_stat_force_next_flush()`
      return result
    })
    expect(spend.result).toEqual([{ project: `p`, micros: 10_000, sessions: 50 }])
    // The 3,000 sessions once and the 50 recent ones' 1,000 calls. `v_sessions` sums all 60,000.
    expect(spend.rows).toBeLessThan(6_000)
  })
})

Deno.test(`the session spend read reads no API call, only sessions and bins`, async () => {
  await withSchema(async (sql) => {
    // 3,000 sessions with 20 API calls each in two bins, 50 of them started in the span.
    await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project,
        started_at)
      SELECT 's' || n, 's' || n, false, 'p',
        CASE WHEN n < 50 THEN ${RECENT}::timestamptz ELSE ${ANCIENT}::timestamptz END
      FROM generate_series(0, 2999) n`
    await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
        output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
        cost_micros)
      SELECT 'm' || n || '-' || i, 's' || n,
        ${ANCIENT}::timestamptz + make_interval(hours => i % 2), 'opus', 1, 1, 0, 0, 0, 10
      FROM generate_series(0, 2999) n, generate_series(1, 20) i`
    await analyze(sql)
    const { result, rows } = await rowsRead(sql, async (tx) => {
      await tx`SET LOCAL max_parallel_workers_per_gather = 0`
      const sessions = await readSessionSpend(tx, { since: daysAgo(7), until: null })
      await tx`SELECT pg_stat_force_next_flush()`
      const [{ calls }] = await tx<{ calls: number }[]>`
        SELECT COALESCE(SUM(seq_tup_read + COALESCE(idx_tup_fetch, 0)), 0)::float8 AS calls
        FROM pg_stat_xact_user_tables
        WHERE schemaname = current_schema() AND relname = 'engine_api_calls'`
      return { sessions, calls }
    })
    expect(result.sessions.map((session) => session.micros)).toEqual(Array(50).fill(200))
    // The 3,000 sessions twice (once for their kind) and the 6,000 bins once: 12,008 measured.
    // `v_sessions` sums all 60,000 calls: 126,004.
    expect(rows).toBeLessThan(15_000)
    expect(result.calls).toBe(0)
  })
})

/**
 * 3,000 sessions with 100 old tool calls each, 40 days back: 300,000 timed calls, every other one
 * a Bash CI wait. Each session also has one call in the last 7 days, of a distinct duration, every
 * tenth a CI wait followed by an API call: 3,000 recent calls, 300 of them waits.
 */
async function seedToolCalls(sql: postgres.Sql) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project)
    SELECT 's' || n, 's' || n, false, 'p' FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, ended_at,
      duration_ms)
    SELECT 'c' || n || '-' || i, 's' || n, CASE WHEN i % 2 = 0 THEN 'Bash' ELSE 'Read' END,
      CASE WHEN i % 2 = 0 THEN '{"command":"gh pr checks 1 --watch"}' ELSE '{"file_path":"a"}' END,
      ${ANCIENT}::timestamptz - make_interval(mins => i), ${ANCIENT}, 1000 + i * 1000
    FROM generate_series(0, 2999) n, generate_series(1, 100) i`
  await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, ended_at,
      duration_ms)
    SELECT 'r' || n, 's' || n, CASE WHEN n % 10 = 0 THEN 'Bash' ELSE 'Read' END,
      CASE WHEN n % 10 = 0 THEN '{"command":"gh run watch 7"}' ELSE '{"file_path":"a"}' END,
      ${RECENT}::timestamptz - make_interval(secs => n), ${RECENT}::timestamptz - make_interval(secs => n),
      1000 + n * 7
    FROM generate_series(0, 2999) n`
  await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    SELECT 'a' || n, 's' || n, ${RECENT}, 'opus', 1, 1, 0, 0, 0, 100 + n
    FROM generate_series(0, 2999, 10) n`
}

Deno.test(`the CI-wait and slow-step reads touch only their span's tool calls and give their views' figures`, async () => {
  await withSchema(async (sql) => {
    await seedToolCalls(sql)
    await analyze(sql)
    const read = <T>(body: (tx: postgres.Sql) => Promise<T>) =>
      rowsRead(sql, async (tx) => {
        // A parallel scan's workers count their rows apart from this transaction's statistics.
        await tx`SET LOCAL max_parallel_workers_per_gather = 0`
        await tx`SET LOCAL track_functions = 'pl'`
        const result = await body(tx)
        await tx`SELECT pg_stat_force_next_flush()`
        const [{ rounds }] = await tx<{ rounds: number }[]>`
          SELECT COALESCE(SUM(calls), 0)::float8 AS rounds FROM pg_stat_xact_user_functions
          WHERE schemaname = current_schema() AND funcname = 'engine_round'`
        return { result, rounds }
      })
    const span = acrossSpan(NOW)
    // Both reads before the views: a connection's statistics not yet sent count in its next
    // transaction's figures, and a view reads every tool call.
    const ci = await read((tx) => readCiWaitsIn(tx, span))
    const steps = await read((tx) => readSlowStepsIn(tx, span, []))
    const [view] = await sql<{ waits: number; sec: number; micros: string }[]>`
      SELECT COUNT(*)::int4 AS waits, SUM(sec)::float8 AS sec,
        SUM(ROUND(cost_usd * 1e6)::int8)::int8 AS micros
      FROM v_ci_waits WHERE at >= ${span.since}`
    const { sec, ...counts } = ci.result.result
    expect(counts).toEqual({ waits: 300, micros: Number(view.micros) })
    expect(view.waits).toBe(300)
    // A sum of doubles depends on the order Postgres adds the rows in.
    expect(sec).toBeCloseTo(view.sec, 6)
    // The 300 recent waits by the partial index, each with its session and its next API call:
    // 1,804 rows measured. Filtering the commands' JSON alone reads all 303,000 tool calls.
    expect(ci.rows).toBeLessThan(3_000)
    const viewSteps = await sql<StepRecord[]>`
      SELECT left(tool, 100) AS tool, project, run_id::text AS "runId",
        run_issue AS "runIssue", sec::float8 AS sec, is_error AS "isError"
      FROM v_slow_steps WHERE at >= ${span.since}
      ORDER BY sec DESC, at DESC, session_id LIMIT 5`
    expect(steps.result.result).toEqual(viewSteps.map((row) => toSlowStep(row, [])))
    expect(steps.result.result.map((step) => step.sec)).toEqual([22, 22, 22, 22, 22])
    // The 3,000 recent calls by the timed index, twice, and the 3,000 sessions twice: about
    // 12,000 rows. `v_slow_steps` reads all 303,000 tool calls.
    expect(steps.rows).toBeLessThan(20_000)
    // The calls within a second of the fifth longest (the 1,000 ms margin, 7 ms apart): about
    // 150. Rounding every recent call's seconds would take 3,000.
    expect(steps.result.rounds).toBeLessThan(300)
  })
})
