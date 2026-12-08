import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readKpis } from "@server/engine-overview/kpis.ts"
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
