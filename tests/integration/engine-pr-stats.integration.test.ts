/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { compareTables } from "@server/engine-mirror/compare.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import { PR_STATS_TABLE } from "@server/engine-mirror/tables.ts"
import { importTranscripts } from "@server/engine-import/import.ts"
import { type Gh, refreshPrStats } from "@server/engine-import/pr-stats.ts"
import { memoryFiles } from "@server/engine-import/testing/memory-files.ts"
import { ROOT, SINCE } from "@server/engine-import/testing/fixture.ts"
import {
  fixtureGh,
  type GhAnswer,
  PR_LIMIT,
  PR_LINKS,
  PR_PASSES,
} from "@server/engine-import/testing/pr-fixture.ts"
import {
  OLD_GH_CALLS,
  OLD_PR_STATS,
  OLD_STORED,
} from "@server/engine-import/testing/old-pr-stats.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * The PR stats refresh (docs/engine-import.md, "PR stats") against a real Postgres with the engine
 * migrations applied, over a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const ENGINE_MIGRATIONS = [
  `2026_12_16_0004_engine_tables.sql`,
  `2026_12_16_0005_engine_transcripts.sql`,
  `2026_12_16_0019_engine_red_main.sql`,
]

const SESSION = `01a1d300-0000-7000-8000-000000000001`
const OPEN = { state: `OPEN`, mergedAt: null, additions: 0, deletions: 0 }

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_pr_stats_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, ENGINE_MIGRATIONS)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** `minute` past 08:00 on 2026-11-02. */
const at = (minute: number) => new Date(Date.parse(`2026-11-02T08:00:00.000Z`) + minute * 60_000)

async function linkPr(
  sql: postgres.Sql,
  repo: string,
  number: number,
  minute: number,
  session = SESSION,
) {
  await sql`INSERT INTO engine_session_prs (session_id, url, repo, number, at)
    VALUES (${session}, ${`https://github.com/${repo}/pull/${number}`}, ${repo}, ${number},
      ${at(minute).toISOString()})`
}

/** One refresh at `minute`; it must succeed. */
async function refresh(
  sql: postgres.Sql,
  gh: Gh,
  minute: number,
  extra: { limit?: number; ghTimeoutMs?: number } = {},
) {
  const result = await refreshPrStats({ sql, gh, now: at(minute), ...extra })
  if (!result.success) throw new Error(`the refresh failed: ${result.error}`)
  return result.output
}

/** Every PR stats row with the transaction that last wrote it, by URL. */
async function prRows(sql: postgres.Sql) {
  return await sql`SELECT xmin::text AS xmin, url, state, merged_at, additions, deletions,
    checked_at FROM engine_pr_stats ORDER BY url COLLATE "C"`
}

const gh = (answers: Record<string, GhAnswer>, calls: string[] = []) =>
  fixtureGh(answers, calls) as Gh

Deno.test("PR stats are read until a PR is merged or closed, then never again", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3]) await linkPr(sql, `o/r`, n, n)
    await linkPr(sql, `o/r`, 1, 9, `${SESSION}:imp`)
    const calls: string[] = []
    const fake = gh({
      "o/r#1": { state: `MERGED`, mergedAt: `2026-01-01T12:30:00Z`, additions: 10, deletions: 5 },
      "o/r#2": { state: `CLOSED`, mergedAt: null, additions: 1, deletions: 1 },
      "o/r#3": OPEN,
    }, calls)
    expect(await refresh(sql, fake, 10)).toEqual({ stored: 3, changed: 3 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`, `o/r#3`])
    // The open PR is read again and only its checked_at moves: nothing changed.
    expect(await refresh(sql, fake, 20)).toEqual({ stored: 1, changed: 0 })
    expect(calls.slice(3)).toEqual([`o/r#3`])
    const [row] = await sql`SELECT repo, number, state, merged_at, additions, deletions,
      checked_at FROM engine_pr_stats WHERE number = 1`
    expect(row).toEqual({
      repo: `o/r`,
      number: 1,
      state: `MERGED`,
      merged_at: new Date(`2026-01-01T12:30:00Z`),
      additions: 10,
      deletions: 5,
      checked_at: at(10),
    })
  })
})

Deno.test("running the refresh twice over final PRs calls gh for none and writes no row", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await linkPr(sql, `o/r`, 2, 2)
    const calls: string[] = []
    const fake = gh({
      "o/r#1": { state: `MERGED`, mergedAt: `2026-01-01T12:30:00Z`, additions: 1, deletions: 1 },
      "o/r#2": { state: `CLOSED`, mergedAt: null, additions: 1, deletions: 1 },
    }, calls)
    await refresh(sql, fake, 10)
    const before = await prRows(sql)
    expect(await refresh(sql, fake, 20)).toEqual({ stored: 0, changed: 0 })
    expect(await refresh(sql, fake, 30)).toEqual({ stored: 0, changed: 0 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`])
    expect(await prRows(sql)).toEqual(before)
  })
})

Deno.test("a gh error or bad output skips a PR until the next pass, behind the unread ones", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3]) await linkPr(sql, `o/r`, n, n)
    const calls: string[] = []
    const answers: Record<string, GhAnswer> = { "o/r#2": { state: `OPEN` } }
    const fake = gh(answers, calls)
    // #1 fails, #2 prints JSON without its numbers: neither is stored, the call does not throw.
    expect(await refresh(sql, fake, 10, { limit: 2 })).toEqual({ stored: 0, changed: 0 })
    const [unread] = await sql`SELECT count(*)::int AS n FROM engine_pr_stats
      WHERE state IS NOT NULL`
    expect(unread.n).toBe(0)
    // Never-read #3 goes first; then #1, the least recently tried, before #2 by its first link.
    answers[`o/r#1`] = OPEN
    answers[`o/r#3`] = OPEN
    expect(await refresh(sql, fake, 20, { limit: 2 })).toEqual({ stored: 2, changed: 2 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`, `o/r#3`, `o/r#1`])
    // A throwing gh keeps what was read: COALESCE leaves the old values.
    const throwing: Gh = () => Promise.reject(new Error(`gh: not found`))
    expect(await refresh(sql, throwing, 30)).toEqual({ stored: 0, changed: 0 })
    const open = await sql`SELECT url, checked_at FROM engine_pr_stats WHERE state = 'OPEN'
      ORDER BY url`
    expect(open).toEqual([
      { url: `https://github.com/o/r/pull/1`, checked_at: at(30) },
      { url: `https://github.com/o/r/pull/3`, checked_at: at(30) },
    ])
  })
})

Deno.test("a repository name that could pass as a gh flag, or a number that is no PR, never reaches gh", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `--web/x`, 1, 1)
    await linkPr(sql, `o/r x`, 2, 2)
    await linkPr(sql, `o/r`, 0, 3)
    await linkPr(sql, `o/r`, -4, 4)
    const calls: string[] = []
    expect(await refresh(sql, gh({}, calls), 10)).toEqual({ stored: 0, changed: 0 })
    expect(calls).toEqual([])
    // Each is still recorded as checked, so it waits behind the others.
    const [rows] = await sql`SELECT count(*)::int AS n FROM engine_pr_stats
      WHERE state IS NULL AND checked_at = ${at(10)}`
    expect(rows.n).toBe(4)
  })
})

Deno.test("never-read PRs go first by first link then URL in byte order, then the least recently read, up to the limit", async () => {
  await withSchema(async (sql) => {
    // Read once already, #1 before #2.
    await linkPr(sql, `o/r`, 1, 0)
    await linkPr(sql, `o/r`, 2, 0)
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at) VALUES
      ('https://github.com/o/r/pull/1', 'o/r', 1, 'OPEN', ${at(20).toISOString()}),
      ('https://github.com/o/r/pull/2', 'o/r', 2, 'OPEN', ${at(15).toISOString()})`
    // Never read: #3's first link, from another session, is earlier than its own.
    await linkPr(sql, `o/r`, 3, 9)
    await linkPr(sql, `o/r`, 3, 5, `${SESSION}:a`)
    // The same minute: `O` (0x4F) before `o` (0x6F) by bytes. The image's default collation sorts
    // by bytes too, so the column takes ICU's, which puts `o/r/pull/4` first, as glibc's would. The
    // views over the column go first; this schema is thrown away.
    await sql`DO $$ DECLARE v record; BEGIN
      FOR v IN SELECT viewname FROM pg_views WHERE schemaname = current_schema() LOOP
        EXECUTE format('DROP VIEW IF EXISTS %I CASCADE', v.viewname);
      END LOOP; END $$`
    await sql`ALTER TABLE engine_session_prs ALTER COLUMN url TYPE TEXT COLLATE "und-x-icu"`
    await linkPr(sql, `o/r`, 4, 7)
    await linkPr(sql, `O/r`, 5, 7)
    const calls: string[] = []
    await refresh(sql, gh({}, calls), 30)
    expect(calls).toEqual([`o/r#3`, `O/r#5`, `o/r#4`, `o/r#2`, `o/r#1`])

    const limited: string[] = []
    await refresh(sql, gh({}, limited), 40, { limit: 2 })
    // All were read at minute 30 now: by first link, then URL.
    expect(limited).toEqual([`o/r#1`, `o/r#2`])
  })
})

Deno.test("an empty mergedAt is stored as no merge time", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await refresh(sql, gh({ "o/r#1": { ...OPEN, mergedAt: `` } }), 10)
    const [row] = await sql`SELECT state, merged_at FROM engine_pr_stats`
    expect(row).toEqual({ state: `OPEN`, merged_at: null })
  })
})

Deno.test("a refresh keeps the title, merge commit and main CI state it does not read", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at, title,
        merge_commit, main_ci)
      VALUES ('https://github.com/o/r/pull/1', 'o/r', 1, 'OPEN', ${at(0).toISOString()},
        'Revert "x"', 'abc123', 'failure')`
    await refresh(sql, gh({ "o/r#1": OPEN }), 10)
    const [row] = await sql`SELECT title, merge_commit, main_ci FROM engine_pr_stats`
    expect(row).toEqual({ title: `Revert "x"`, merge_commit: `abc123`, main_ci: `failure` })
  })
})

Deno.test("a value the column refuses counts as bad output and only moves checked_at", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await linkPr(sql, `o/r`, 2, 2)
    await refresh(sql, gh({ "o/r#1": OPEN, "o/r#2": OPEN }), 10)
    const answers = {
      "o/r#1": { ...OPEN, state: `MERGED`, mergedAt: `yesterday` },
      "o/r#2": { ...OPEN, additions: 2 ** 31 },
    }
    expect(await refresh(sql, gh(answers), 20)).toEqual({ stored: 0, changed: 0 })
    const rows = await sql`SELECT state, additions, checked_at FROM engine_pr_stats ORDER BY url`
    expect(rows).toEqual([
      { state: `OPEN`, additions: 0, checked_at: at(20) },
      { state: `OPEN`, additions: 0, checked_at: at(20) },
    ])
  })
})

Deno.test("a gh call that hangs is aborted by its timeout and the PR waits for a later pass", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    const signals: AbortSignal[] = []
    // Answers only when aborted; a signal that never aborts gets an answer after 2 s instead, which
    // the refresh would store, so the test fails rather than hangs.
    const hanging: Gh = (_args, signal) => {
      signals.push(signal)
      return new Promise((resolve) => {
        const late = setTimeout(
          () => resolve({ success: true, stdout: JSON.stringify(OPEN) }),
          2000,
        )
        signal.addEventListener(`abort`, () => {
          clearTimeout(late)
          resolve({ success: false, stdout: `` })
        })
      })
    }
    expect(await refresh(sql, hanging, 10, { ghTimeoutMs: 50 })).toEqual({
      stored: 0,
      changed: 0,
    })
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
    const [row] = await sql`SELECT state, checked_at FROM engine_pr_stats`
    expect(row).toEqual({ state: null, checked_at: at(10) })
  })
})

Deno.test("an import pass given gh reads the PRs, and one whose gh or PR stats step fails still succeeds", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    const files = memoryFiles()
    const pass = (fake: Gh) =>
      importTranscripts({ files, sql, projectsDir: ROOT, now: () => new Date(SINCE), gh: fake })

    const throwing: Gh = () => Promise.reject(new Error(`gh: not found`))
    expect(await pass(throwing)).toEqual({
      success: true,
      output: { files: 0, lines: 0, changed: 0, prs: 0 },
    })
    expect(await pass(gh({ "o/r#1": OPEN }))).toEqual({
      success: true,
      output: { files: 0, lines: 0, changed: 1, prs: 1 },
    })

    // A step that cannot read its table: the pass reports it and succeeds.
    await sql`ALTER TABLE engine_pr_stats RENAME TO engine_pr_stats_gone`
    const broken = await pass(gh({ "o/r#1": OPEN }))
    expect(broken.success).toBe(true)
    expect(broken.output).toEqual({ files: 0, lines: 0, changed: 0, prs: 0 })
    expect(broken.prStatsError).toContain(`engine_pr_stats`)

    // Without gh the step does not run.
    await sql`ALTER TABLE engine_pr_stats_gone RENAME TO engine_pr_stats`
    expect(
      await importTranscripts({ files, sql, projectsDir: ROOT, now: () => new Date(SINCE) }),
    ).toEqual({ success: true, output: { files: 0, lines: 0, changed: 0 } })
  })
})

Deno.test("for the same linked PRs and gh answers, the PR stats equal the old engine's", async () => {
  await withSchema(async (sql) => {
    for (const pr of PR_LINKS) {
      await sql`INSERT INTO engine_session_prs (session_id, url, repo, number, at)
        VALUES (${pr.session_id}, ${pr.url}, ${pr.repo}, ${pr.number}, ${pr.at})`
    }
    const calls: string[] = []
    const stored: number[] = []
    for (const pass of PR_PASSES) {
      const fake = gh(pass.answers, calls)
      const result = await refreshPrStats({
        sql,
        gh: fake,
        now: new Date(pass.now),
        limit: PR_LIMIT,
      })
      stored.push(result.output.stored)
    }
    expect(calls).toEqual(OLD_GH_CALLS)
    expect(stored).toEqual(OLD_STORED)

    const old = createOldEngine()
    for (const row of OLD_PR_STATS) {
      insertRow(old, `pr_stats`, row as Parameters<typeof insertRow>[2])
    }
    const result = await compareTables(old, sql, [PR_STATS_TABLE])
    old.close()
    expect(result.error).toBeUndefined()
    const [line] = result.output
    expect({ onlyOld: line.onlySqlite, onlyNew: line.onlyPostgres }).toEqual({
      onlyOld: [],
      onlyNew: [],
    })
    expect(line.postgres).toBe(8)
    expect(result.success).toBe(true)
  })
})
