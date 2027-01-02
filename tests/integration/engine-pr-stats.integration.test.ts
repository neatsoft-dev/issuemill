import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { compareTables } from "@server/engine-mirror/compare.ts"
import { createOldEngine, insertRow } from "@server/engine-mirror/testing/old-engine.ts"
import {
  type Gh,
  importTranscripts,
  MAIN_CI_WINDOW_MS,
  NO_CI_AFTER_MS,
  PR_STATS_TABLE,
  refreshMainCi,
  refreshPrStats,
} from "@server/engine-import/+lib.ts"
import { memoryFiles } from "@server/engine-import/testing/memory-files.ts"
import { ROOT, SINCE } from "@server/engine-import/testing/fixture.ts"
import {
  fixtureGh,
  type GhAnswer,
  MAIN_CI_LIMIT,
  PR_LIMIT,
  PR_LINKS,
  PR_PASSES,
  THROW,
} from "@server/engine-import/testing/pr-fixture.ts"
import {
  OLD_GH_CALLS,
  OLD_MAIN_CI,
  OLD_PR_STATS,
  OLD_STORED,
} from "@server/engine-import/testing/old-pr-stats.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The PR stats refresh (docs/engine-import.md, "PR stats") against a real Postgres with every
 * migration applied, over a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const SESSION = `01a1d300-0000-7000-8000-000000000001`
const OPEN = {
  state: `OPEN`,
  mergedAt: null,
  additions: 0,
  deletions: 0,
  title: `T`,
  mergeCommit: null,
}

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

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
  extra: { limit?: number; ghTimeoutMs?: number; recheckMs?: number } = {},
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

/** The main CI refresh's time: an hour after `at(0)`. */
const NOW = at(60)

/** A full commit sha made of one character. */
const sha = (digit: string) => digit.repeat(40)
const SHA = sha(`a`)

/** A combined commit status with one status per `[state, description, context?]`. */
const status = (state: string, ...statuses: [string, string | null, string?][]) => ({
  state,
  total_count: statuses.length,
  statuses: statuses.map(([state, description, context]) => ({ state, description, context })),
})

/** A MERGED row of `o/r#<number>` whose merge commit is `sha(<number>)`, unless `extra` says else. */
async function mergedRow(
  sql: postgres.Sql,
  number: number,
  mergedAt: Date,
  extra: { repo?: string; state?: string; merge_commit?: string | null; main_ci?: string } = {},
) {
  const repo = extra.repo ?? `o/r`
  const commit = extra.merge_commit === undefined ? sha(String(number)) : extra.merge_commit
  await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, checked_at,
      merge_commit, main_ci)
    VALUES (${`https://github.com/${repo}/pull/${number}`}, ${repo}, ${number},
      ${extra.state ?? `MERGED`}, ${mergedAt.toISOString()}, ${at(0).toISOString()}, ${commit},
      ${extra.main_ci ?? null})`
}

/** One main CI refresh at {@link NOW}; it must succeed. */
async function ciRefresh(
  sql: postgres.Sql,
  fake: Gh,
  extra: { limit?: number; ghTimeoutMs?: number } = {},
) {
  const result = await refreshMainCi({ sql, gh: fake, now: NOW, ...extra })
  if (!result.success) throw new Error(`the main CI refresh failed: ${result.error}`)
  return result.output
}

/** Every row's `main_ci`, by PR number. */
async function ciStates(sql: postgres.Sql) {
  const rows = await sql<{ main_ci: string | null }[]>`
    SELECT main_ci FROM engine_pr_stats ORDER BY number`
  return rows.map((row) => row.main_ci)
}

Deno.test("PR stats are read until a PR is merged or closed, then never again", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3]) await linkPr(sql, `o/r`, n, n)
    await linkPr(sql, `o/r`, 1, 9, `${SESSION}:imp`)
    const calls: string[] = []
    const fake = gh({
      "o/r#1": {
        ...OPEN,
        state: `MERGED`,
        mergedAt: `2026-01-01T12:30:00Z`,
        additions: 10,
        deletions: 5,
      },
      "o/r#2": { ...OPEN, state: `CLOSED`, additions: 1, deletions: 1 },
      "o/r#3": OPEN,
    }, calls)
    expect(await refresh(sql, fake, 10)).toEqual({ stored: 3, changed: 3 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`, `o/r#3`])
    // An hour later the open PR is read again and only its checked_at moves: nothing changed.
    expect(await refresh(sql, fake, 70)).toEqual({ stored: 1, changed: 0 })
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
      "o/r#1": {
        ...OPEN,
        state: `MERGED`,
        mergedAt: `2026-01-01T12:30:00Z`,
        additions: 1,
        deletions: 1,
      },
      "o/r#2": { ...OPEN, state: `CLOSED`, additions: 1, deletions: 1 },
    }, calls)
    await refresh(sql, fake, 10)
    const before = await prRows(sql)
    expect(await refresh(sql, fake, 20)).toEqual({ stored: 0, changed: 0 })
    expect(await refresh(sql, fake, 30)).toEqual({ stored: 0, changed: 0 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`])
    expect(await prRows(sql)).toEqual(before)
  })
})

Deno.test("a gh error or bad output skips a PR until a pass an hour later, behind the unread ones", async () => {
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
    expect(await refresh(sql, fake, 70, { limit: 2 })).toEqual({ stored: 2, changed: 2 })
    expect(calls).toEqual([`o/r#1`, `o/r#2`, `o/r#3`, `o/r#1`])
    // A throwing gh keeps what was read: COALESCE leaves the old values.
    const throwing: Gh = () => Promise.reject(new Error(`gh: not found`))
    expect(await refresh(sql, throwing, 130)).toEqual({ stored: 0, changed: 0 })
    const open = await sql`SELECT url, checked_at FROM engine_pr_stats WHERE state = 'OPEN'
      ORDER BY url`
    expect(open).toEqual([
      { url: `https://github.com/o/r/pull/1`, checked_at: at(130) },
      { url: `https://github.com/o/r/pull/3`, checked_at: at(130) },
    ])
  })
})

/** A PR's stats row before a refresh at minute 120, and whether that refresh reads it. */
const RECHECK: { state?: string | null; age?: number; read: boolean }[] = [
  { read: true },
  { state: `OPEN`, age: 10, read: false },
  { state: `OPEN`, age: 60, read: true },
  { state: `OPEN`, age: 90, read: true },
  { state: null, age: 10, read: false },
  { state: null, age: 60, read: true },
  { state: `MERGED`, age: 120, read: false },
  { state: `CLOSED`, age: 120, read: false },
]

for (const { state, age = 0, read } of RECHECK) {
  const pr = state === undefined
    ? `a PR without a stats row`
    : `a PR in state ${state ?? `NULL`} checked ${age} minutes ago`
  Deno.test(`${pr} is ${read ? `read` : `not read and its row not written`}`, async () => {
    await withSchema(async (sql) => {
      await linkPr(sql, `o/r`, 1, 0)
      if (state !== undefined) {
        await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at)
          VALUES ('https://github.com/o/r/pull/1', 'o/r', 1, ${state},
            ${at(120 - age).toISOString()})`
      }
      const before = await prRows(sql)
      const calls: string[] = []
      await refresh(sql, gh({ "o/r#1": OPEN }, calls), 120)
      expect(calls).toEqual(read ? [`o/r#1`] : [])
      if (!read) expect(await prRows(sql)).toEqual(before)
    })
  })
}

Deno.test("open PRs checked under an hour ago make no gh call, then 50 are read at the hour and the other 10 after", async () => {
  await withSchema(async (sql) => {
    const numbers = Array.from({ length: 60 }, (_, i) => i + 1)
    for (const n of numbers) {
      await linkPr(sql, `o/r`, n, 0)
      await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at)
        VALUES (${`https://github.com/o/r/pull/${n}`}, 'o/r', ${n}, 'OPEN',
          ${at(0).toISOString()})`
    }
    const answers = Object.fromEntries(numbers.map((n) => [`o/r#${n}`, OPEN]))
    const before = await prRows(sql)
    const quiet: string[] = []
    expect(await refresh(sql, gh(answers, quiet), 10)).toEqual({ stored: 0, changed: 0 })
    expect(quiet).toEqual([])
    expect(await prRows(sql)).toEqual(before)

    const first: string[] = []
    expect((await refresh(sql, gh(answers, first), 60)).stored).toBe(50)
    const second: string[] = []
    expect((await refresh(sql, gh(answers, second), 70)).stored).toBe(10)
    expect(second.filter((call) => first.includes(call))).toEqual([])
    expect(new Set([...first, ...second]).size).toBe(60)
  })
})

Deno.test("PR stats and main CI accept repository prefixes only in safe owner/name paths", async () => {
  await withSchema(async (sql) => {
    const valid = [`o/tools`, `o/.github`, `o/-tools`]
    const invalid = [
      `/tools`,
      `o/`,
      `o/r/x`,
      `o/.`,
      `o/..`,
      `o/r?`,
      `o/r x`,
      `--web/x`,
      `.owner/x`,
      `o!/x`,
    ]
    for (const [i, repo] of [...valid, ...invalid].entries()) {
      await linkPr(sql, repo, 1, i)
      await mergedRow(sql, 2, at(i), { repo, merge_commit: SHA })
    }
    const calls: string[] = []
    const fake = gh({}, calls)
    await refresh(sql, fake, 30)
    await ciRefresh(sql, fake)
    expect(calls).toEqual([
      ...valid.map((repo) => `${repo}#1`),
      ...valid.map((repo) => `${repo}@${SHA}`),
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
  await withFreshSchema(async (sql) => {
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
    // views over the column go first (not v_run_prs, which the refresh reads); this schema is
    // thrown away.
    await sql`DO $$ DECLARE v record; BEGIN
      FOR v IN SELECT viewname FROM pg_views
        WHERE schemaname = current_schema() AND viewname <> 'v_run_prs' LOOP
        EXECUTE format('DROP VIEW IF EXISTS %I CASCADE', v.viewname);
      END LOOP; END $$`
    await sql`ALTER TABLE engine_session_prs ALTER COLUMN url TYPE TEXT COLLATE "und-x-icu"`
    await linkPr(sql, `o/r`, 4, 7)
    await linkPr(sql, `O/r`, 5, 7)
    // This test is about order, not the hour between reads.
    const calls: string[] = []
    await refresh(sql, gh({}, calls), 30, { recheckMs: 0 })
    expect(calls).toEqual([`o/r#3`, `O/r#5`, `o/r#4`, `o/r#2`, `o/r#1`])

    const limited: string[] = []
    await refresh(sql, gh({}, limited), 40, { limit: 2, recheckMs: 0 })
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

Deno.test("a new title alone counts as a change", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    const answers: Record<string, GhAnswer> = { "o/r#1": OPEN }
    expect(await refresh(sql, gh(answers), 10)).toEqual({ stored: 1, changed: 1 })
    expect(await refresh(sql, gh(answers), 70)).toEqual({ stored: 1, changed: 0 })
    answers[`o/r#1`] = { ...OPEN, title: `Revert "x"` }
    expect(await refresh(sql, gh(answers), 130)).toEqual({ stored: 1, changed: 1 })
    answers[`o/r#1`] = {
      ...OPEN,
      title: `Revert "x"`,
      state: `MERGED`,
      mergedAt: `2026-11-02T08:30:00Z`,
      mergeCommit: { oid: SHA },
    }
    expect(await refresh(sql, gh(answers), 190)).toEqual({ stored: 1, changed: 1 })
    const [row] = await sql`SELECT title, merge_commit FROM engine_pr_stats`
    expect(row).toEqual({ title: `Revert "x"`, merge_commit: SHA })
  })
})

Deno.test("an answer without a title is bad output and stores no field", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await linkPr(sql, `o/r`, 2, 2)
    const { title: _, ...untitled } = OPEN
    const { mergeCommit: __, ...uncommitted } = OPEN
    const answers = { "o/r#1": untitled, "o/r#2": uncommitted }
    expect(await refresh(sql, gh(answers), 10)).toEqual({ stored: 0, changed: 0 })
    const [rows] = await sql`SELECT count(*)::int AS n FROM engine_pr_stats WHERE state IS NULL`
    expect(rows.n).toBe(2)
  })
})

Deno.test("a merge commit GitHub gives as null keeps the stored one", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at, title,
        merge_commit, main_ci)
      VALUES ('https://github.com/o/r/pull/1', 'o/r', 1, 'OPEN', ${at(0).toISOString()},
        'Revert "x"', 'abc123', 'failure')`
    const read = () => sql`SELECT title, merge_commit, main_ci FROM engine_pr_stats`
    // gh fails: everything stays.
    await refresh(sql, gh({}), 70)
    expect(await read()).toEqual([
      { title: `Revert "x"`, merge_commit: `abc123`, main_ci: `failure` },
    ])
    // GitHub's title wins; its null merge commit keeps the stored one.
    await refresh(sql, gh({ "o/r#1": OPEN }), 130)
    expect(await read()).toEqual([{ title: `T`, merge_commit: `abc123`, main_ci: `failure` }])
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
    expect(await refresh(sql, gh(answers), 70)).toEqual({ stored: 0, changed: 0 })
    const rows = await sql`SELECT state, additions, checked_at FROM engine_pr_stats ORDER BY url`
    expect(rows).toEqual([
      { state: `OPEN`, additions: 0, checked_at: at(70) },
      { state: `OPEN`, additions: 0, checked_at: at(70) },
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

Deno.test("an import pass whose PR stats step fails still reads main CI and succeeds", async () => {
  await withFreshSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    const files = memoryFiles()
    const pass = (fake: Gh, minutes = 0) =>
      importTranscripts({
        files,
        sql,
        projectsDir: ROOT,
        now: () => new Date(Date.parse(SINCE) + minutes * 60_000),
        gh: fake,
      })

    let beforeGh: Date | undefined
    const throwing: Gh = async () => {
      const [row] = await sql`SELECT completed_at FROM engine_import_completion`
      beforeGh = row?.completed_at
      throw new Error(`gh: not found`)
    }
    expect(await pass(throwing)).toEqual({
      success: true,
      output: { files: 0, lines: 0, changed: 0, prs: 0, mainCi: 0 },
    })

    expect(beforeGh).toEqual(new Date(SINCE))

    // An hour later the main CI step cannot read its column: the PR stats still run, and the pass
    // succeeds.
    await sql`ALTER TABLE engine_pr_stats RENAME COLUMN main_ci TO main_ci_gone`
    expect(await pass(gh({ "o/r#1": OPEN }), 60)).toEqual({
      success: true,
      output: { files: 0, lines: 0, changed: 1, prs: 1, mainCi: 0 },
      mainCiError: expect.stringContaining(`main_ci`),
    })
    const [completion] = await sql`SELECT completed_at FROM engine_import_completion`
    expect(completion.completed_at).toEqual(new Date(Date.parse(SINCE) + 3600_000))
    await sql`ALTER TABLE engine_pr_stats RENAME COLUMN main_ci_gone TO main_ci`

    // The PR stats step cannot read the links: main CI still runs, and its change counts.
    await mergedRow(sql, 7, new Date(Date.parse(SINCE) - 3600_000))
    await sql`ALTER TABLE engine_session_prs RENAME TO engine_session_prs_gone`
    const broken = await pass(gh({ [`o/r@${sha(`7`)}`]: status(`success`, [`success`, null]) }))
    expect(broken).toEqual({
      success: true,
      output: { files: 0, lines: 0, changed: 1, prs: 0, mainCi: 1 },
      prStatsError: expect.stringContaining(`engine_session_prs`),
    })

    // Without gh neither step runs.
    await sql`ALTER TABLE engine_session_prs_gone RENAME TO engine_session_prs`
    expect(
      await importTranscripts({ files, sql, projectsDir: ROOT, now: () => new Date(SINCE) }),
    ).toEqual({ success: true, output: { files: 0, lines: 0, changed: 0 } })
  })
})

Deno.test("for the same linked PRs and gh answers, the PR stats and main CI equal the old engine's", async () => {
  await withSchema(async (sql) => {
    const insertLinks = async (links: typeof PR_LINKS) => {
      for (const pr of links) {
        await sql`INSERT INTO engine_session_prs (session_id, url, repo, number, at)
          VALUES (${pr.session_id}, ${pr.url}, ${pr.repo}, ${pr.number}, ${pr.at})`
      }
    }
    await insertLinks(PR_LINKS)
    const calls: string[] = []
    const stored: number[] = []
    const mainCi: number[] = []
    for (const pass of PR_PASSES) {
      await insertLinks(pass.links ?? [])
      const fake = gh(pass.answers, calls)
      const now = new Date(pass.now)
      // The old engine read every open PR each pass, and the fixture's passes are 10 minutes apart.
      const prs = await refreshPrStats({ sql, gh: fake, now, limit: PR_LIMIT, recheckMs: 0 })
      const ci = await refreshMainCi({ sql, gh: fake, now, limit: MAIN_CI_LIMIT })
      expect([prs.success, ci.success]).toEqual([true, true])
      stored.push(prs.output.stored)
      mainCi.push(ci.output.stored)
    }
    expect(calls).toEqual(OLD_GH_CALLS)
    expect(stored).toEqual(OLD_STORED)
    expect(mainCi).toEqual(OLD_MAIN_CI)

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
    expect(line.postgres).toBe(17)
    expect(result.success).toBe(true)
  })
})

Deno.test("main CI reads merges of the last 3 days, its first millisecond included, and none older", async () => {
  await withSchema(async (sql) => {
    // Inside the window, its very start included; one millisecond older is outside.
    await mergedRow(sql, 1, new Date(NOW.getTime() - MAIN_CI_WINDOW_MS))
    await mergedRow(sql, 2, new Date(NOW.getTime() - MAIN_CI_WINDOW_MS - 1))
    // Final states, and a merge without a commit or not merged: never read.
    await mergedRow(sql, 3, at(0), { main_ci: `success` })
    await mergedRow(sql, 4, at(0), { main_ci: `none` })
    await mergedRow(sql, 5, at(0), { merge_commit: null })
    await mergedRow(sql, 6, at(0), { state: `CLOSED` })
    // Pending is read again.
    await mergedRow(sql, 7, at(0), { main_ci: `pending` })
    const calls: string[] = []
    const fake = gh({
      [`o/r@${sha(`1`)}`]: status(`failure`, [`failure`, `Pipeline failed`]),
      [`o/r@${sha(`7`)}`]: status(`success`, [`success`, null]),
    }, calls)
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 2, changed: 2 })
    expect(calls).toEqual([`o/r@${sha(`1`)}`, `o/r@${sha(`7`)}`])
    expect(await ciStates(sql)).toEqual([`failure`, null, `success`, `none`, null, null, `success`])
    // Both are final now: a second run reads nothing and changes nothing.
    const before = await sql`SELECT xmin::text, url FROM engine_pr_stats ORDER BY url`
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 0, changed: 0 })
    expect(calls).toHaveLength(2)
    expect(await sql`SELECT xmin::text, url FROM engine_pr_stats ORDER BY url`).toEqual(before)
  })
})

Deno.test("a canceled pipeline counts as canceled, not red", async () => {
  await withSchema(async (sql) => {
    await mergedRow(sql, 1, at(0))
    await mergedRow(sql, 2, at(0))
    const fake = gh({
      [`o/r@${sha(`1`)}`]: status(
        `failure`,
        [`failure`, ` Pipeline was CANCELED `],
        [`success`, `Pipeline was successful`],
      ),
      [`o/r@${sha(`2`)}`]: status(
        `error`,
        [`error`, `Pipeline was canceled`],
        [`failure`, `Pipeline failed`],
      ),
    })
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 2, changed: 2 })
    // The errored status was canceled, leaving the real failure as the worst state.
    expect(await ciStates(sql)).toEqual([`canceled`, `failure`])
  })
})

Deno.test("a skipped push pipeline counts as canceled, and a failed cron run not at all", async () => {
  await withSchema(async (sql) => {
    await mergedRow(sql, 1, at(0))
    await mergedRow(sql, 2, at(0))
    const fake = gh({
      [`o/r@${sha(`1`)}`]: status(`error`, [
        `error`,
        `Pipeline was skipped`,
        `ci/woodpecker/push/ci`,
      ]),
      [`o/r@${sha(`2`)}`]: status(
        `failure`,
        [`success`, `Pipeline was successful`, `ci/woodpecker/push/ci`],
        [`failure`, `Pipeline failed`, `ci/woodpecker/cron/ci-browser`],
      ),
    })
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 2, changed: 2 })
    expect(await ciStates(sql)).toEqual([`canceled`, `success`])
  })
})

Deno.test("a merge with no status counts as having no CI 2 hours after the merge", async () => {
  await withSchema(async (sql) => {
    await mergedRow(sql, 1, new Date(NOW.getTime() - NO_CI_AFTER_MS + 1))
    await mergedRow(sql, 2, new Date(NOW.getTime() - NO_CI_AFTER_MS))
    const fake = gh({
      [`o/r@${sha(`1`)}`]: status(`pending`),
      [`o/r@${sha(`2`)}`]: status(`pending`),
    })
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 2, changed: 2 })
    expect(await ciStates(sql)).toEqual([`pending`, `none`])
    // Pending again: stored, but no change.
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 1, changed: 0 })
  })
})

Deno.test("a merge commit that is no full lowercase sha never reaches gh", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3, 4, 5]) await mergedRow(sql, n, at(n))
    await mergedRow(sql, 6, at(6), { repo: `--web/x` })
    await mergedRow(sql, 7, at(7), { merge_commit: `--paginate` })
    await mergedRow(sql, 8, at(8), { merge_commit: sha(`A`) })
    await mergedRow(sql, 9, at(9), { merge_commit: `${sha(`9`)}/../x` })
    const calls: string[] = []
    const fake = gh({
      // o/r@1… is not listed: gh fails.
      [`o/r@${sha(`2`)}`]: THROW,
      [`o/r@${sha(`3`)}`]: `{`,
      [`o/r@${sha(`4`)}`]: { state: `success` },
      [`o/r@${sha(`5`)}`]: status(`skipped`, [`skipped`, null]),
    }, calls)
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 0, changed: 0 })
    expect(calls).toEqual([1, 2, 3, 4, 5].map((n) => `o/r@${sha(String(n))}`))
    expect(await ciStates(sql)).toEqual(Array(9).fill(null))
  })
})

Deno.test("main CI breaks a tie of merge times by URL in byte order", async () => {
  await withFreshSchema(async (sql) => {
    // The same merge time: `O` (0x4F) before `o` (0x6F) by bytes. The column takes ICU's collation,
    // which puts `o` first, so only `COLLATE "C"` gives the bytes' order; the views go first.
    await sql`DO $$ DECLARE v record; BEGIN
      FOR v IN SELECT viewname FROM pg_views
        WHERE schemaname = current_schema() AND viewname <> 'v_run_prs' LOOP
        EXECUTE format('DROP VIEW IF EXISTS %I CASCADE', v.viewname);
      END LOOP; END $$`
    await sql`ALTER TABLE engine_pr_stats ALTER COLUMN url TYPE TEXT COLLATE "und-x-icu"`
    await mergedRow(sql, 1, at(5))
    await mergedRow(sql, 2, at(1), { repo: `o/r` })
    await mergedRow(sql, 3, at(1), { repo: `O/r` })
    await mergedRow(sql, 4, at(3))
    const calls: string[] = []
    const fake = gh({}, calls)
    await ciRefresh(sql, fake, { limit: 3 })
    expect(calls).toEqual([`O/r@${sha(`3`)}`, `o/r@${sha(`2`)}`, `o/r@${sha(`4`)}`])
  })
})

Deno.test("a status call that hangs is aborted by its timeout and the merge stays unread", async () => {
  await withSchema(async (sql) => {
    await mergedRow(sql, 1, at(0))
    const signals: AbortSignal[] = []
    const hanging: Gh = (_args, signal) => {
      signals.push(signal)
      return new Promise((resolve) => {
        const late = setTimeout(
          () => resolve({ success: true, stdout: JSON.stringify(status(`success`, [`x`, null])) }),
          2000,
        )
        signal.addEventListener(`abort`, () => {
          clearTimeout(late)
          resolve({ success: false, stdout: `` })
        })
      })
    }
    expect(await ciRefresh(sql, hanging, { ghTimeoutMs: 50 })).toEqual({ stored: 0, changed: 0 })
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
    expect(await ciStates(sql)).toEqual([null])
  })
})

Deno.test("a main CI refresh that cannot read its table reports the error", async () => {
  await withFreshSchema(async (sql) => {
    await sql`ALTER TABLE engine_pr_stats RENAME TO engine_pr_stats_gone`
    const result = await refreshMainCi({ sql, gh: gh({}), now: NOW })
    expect(result.success).toBe(false)
    expect(result.error).toContain(`engine_pr_stats`)
    expect(result.output).toEqual({ stored: 0, changed: 0 })
  })
})

/** A run of the new engine with `result`, ended `ended` (`null`: still running). */
async function runNaming(
  sql: postgres.Sql,
  result: postgres.JSONValue,
  ended: Date | null = at(0),
) {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10,
      ${at(0)}, ${ended}, ${ended === null ? 1 : 3}, ${sql.json(result)})`
}

const daysBefore = (days: number) => new Date(at(0).getTime() - days * 24 * 3600_000)

const storedRows = async (sql: postgres.Sql) =>
  await sql`SELECT url, state FROM engine_pr_stats ORDER BY url COLLATE "C"`

Deno.test("a PR only a run names, with no transcript link, gets its state from GitHub", async () => {
  await withSchema(async (sql) => {
    await runNaming(sql, { prs: [`https://github.com/o/r/pull/1`], merge: [{ pr: `o/r#2` }] })
    const calls: string[] = []
    await refresh(sql, gh({ "o/r#1": OPEN, "o/r#2": OPEN }, calls), 10)
    expect(calls).toEqual([`o/r#1`, `o/r#2`])
    expect(await storedRows(sql)).toEqual([
      { url: `https://github.com/o/r/pull/1`, state: `OPEN` },
      { url: `https://github.com/o/r/pull/2`, state: `OPEN` },
    ])
  })
})

Deno.test("after 14 days a run's PR is followed only when its stored state is not final", async () => {
  await withSchema(async (sql) => {
    await runNaming(sql, { prs: [`o/r#1`, `o/r#2`] }, daysBefore(15))
    await runNaming(sql, { prs: [`o/r#3`] }, daysBefore(13))
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at)
      VALUES ('https://github.com/o/r/pull/2', 'o/r', 2, 'OPEN', ${daysBefore(15)})`
    const calls: string[] = []
    await refresh(sql, gh({}, calls), 10)
    expect(calls).toEqual([`o/r#3`, `o/r#2`])
  })
})

Deno.test("a PR named by a session and runs in other letter cases is read once", async () => {
  await withSchema(async (sql) => {
    await linkPr(sql, `o/r`, 1, 1)
    await runNaming(sql, { prs: [`O/R#1`], merge: [{ pr: `https://github.com/o/R/pull/1` }] })
    await runNaming(sql, { prs: [`O/r#2`] })
    await sql`INSERT INTO engine_pr_stats (url, repo, number, state, checked_at)
      VALUES ('https://github.com/o/r/pull/2', 'o/r', 2, 'OPEN', ${daysBefore(1)})`
    const calls: string[] = []
    await refresh(sql, gh({ "o/r#1": OPEN, "O/r#2": OPEN }, calls), 10)
    expect(calls).toEqual([`o/r#1`, `O/r#2`])
    expect(await storedRows(sql)).toEqual([
      { url: `https://github.com/o/r/pull/1`, state: `OPEN` },
      { url: `https://github.com/o/r/pull/2`, state: `OPEN` },
    ])
  })
})

Deno.test("a final stored PR is not read again when a run spells it in another case", async () => {
  await withSchema(async (sql) => {
    await mergedRow(sql, 1, at(0))
    await runNaming(sql, { prs: [`O/R#1`] })
    const calls: string[] = []
    await refresh(sql, gh({}, calls), 120)
    expect(calls).toEqual([])
    expect(await storedRows(sql)).toHaveLength(1)
  })
})

Deno.test("a running run's PRs are not read", async () => {
  await withSchema(async (sql) => {
    await runNaming(sql, { prs: [`o/r#1`] }, null)
    const calls: string[] = []
    await refresh(sql, gh({}, calls), 10)
    expect(calls).toEqual([])
  })
})

Deno.test("untrusted repository text from a run reaches no gh call and stops no pass", async () => {
  await withSchema(async (sql) => {
    // Too long for the url key's index, in text that does not compress.
    const long = Array.from({ length: 200 }, () => uuidV7()).join(``)
    await runNaming(sql, { prs: [`--web/x#1`, `o/${long}#1`, `o/r#0`, `o/r#3`] })
    const calls: string[] = []
    await refresh(sql, gh({ "o/r#3": OPEN }, calls), 10)
    expect(calls).toEqual([`o/r#3`])
  })
})

/** One GraphQL `statusCheckRollup` page response. */
const rollupPage = (
  state: string | null,
  nodes: Record<string, unknown>[],
  hasNextPage = false,
  endCursor: string | null = null,
) => ({
  data: {
    repository: {
      object: {
        statusCheckRollup: {
          state,
          contexts: { pageInfo: { hasNextPage, endCursor }, nodes },
        },
      },
    },
  },
})

const checkNode = (
  status: string,
  conclusion: string | null,
  event: string | null = `push`,
  name = `ci`,
) => ({
  __typename: `CheckRun`,
  name,
  status,
  conclusion,
  checkSuite: { workflowRun: event === null ? null : { event } },
})

const statusNode = (state: string, description: string | null, context: string) => ({
  __typename: `StatusContext`,
  context,
  state,
  description,
})

Deno.test("Actions push failures, canceled, skipped, scheduled and mixed checks map to main_ci", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3, 4, 5, 6]) await mergedRow(sql, n, at(0))
    const fake = gh({
      // Actions push failure alone -> failure.
      [`o/r@${sha(`1`)}`]: rollupPage(`FAILURE`, [checkNode(`COMPLETED`, `FAILURE`, `push`)]),
      // Actions push canceled -> canceled.
      [`o/r@${sha(`2`)}`]: rollupPage(`FAILURE`, [
        checkNode(`COMPLETED`, `CANCELLED`, `push`),
        checkNode(`COMPLETED`, `SUCCESS`, `push`),
      ]),
      // Actions push all skipped -> canceled.
      [`o/r@${sha(`3`)}`]: rollupPage(`SUCCESS`, [checkNode(`COMPLETED`, `SKIPPED`, `push`)]),
      // Actions push success + skipped -> success.
      [`o/r@${sha(`4`)}`]: rollupPage(`SUCCESS`, [
        checkNode(`COMPLETED`, `SUCCESS`, `push`),
        checkNode(`COMPLETED`, `SKIPPED`, `push`),
      ]),
      // Actions scheduled failure beside green push -> success.
      [`o/r@${sha(`5`)}`]: rollupPage(`FAILURE`, [
        checkNode(`COMPLETED`, `FAILURE`, `schedule`),
        checkNode(`COMPLETED`, `SUCCESS`, `push`),
      ]),
      // Mixed Woodpecker canceled status + Actions push failure -> failure.
      [`o/r@${sha(`6`)}`]: rollupPage(`FAILURE`, [
        statusNode(`FAILURE`, `Pipeline was canceled`, `ci/woodpecker/push/ci`),
        checkNode(`COMPLETED`, `FAILURE`, `push`),
      ]),
    })
    expect(await ciRefresh(sql, fake)).toEqual({ stored: 6, changed: 6 })
    expect(await ciStates(sql)).toEqual([
      `failure`,
      `canceled`,
      `canceled`,
      `success`,
      `success`,
      `failure`,
    ])
  })
})

Deno.test("main CI paginates statusCheckRollup contexts and stops on missing cursor, >10 pages, or null object", async () => {
  await withSchema(async (sql) => {
    for (const n of [1, 2, 3, 4]) await mergedRow(sql, n, at(0))
    const answers: Record<string, GhAnswer> = {
      // 2 pages: page 1 has 100 green checks, page 2 has 1 failure -> failure.
      [`o/r@${sha(`1`)}`]: rollupPage(
        `SUCCESS`,
        Array.from({ length: 100 }, (_, i) => checkNode(`COMPLETED`, `SUCCESS`, `push`, `j${i}`)),
        true,
        `c1`,
      ),
      [`o/r@${sha(`1`)}#c1`]: rollupPage(`SUCCESS`, [checkNode(`COMPLETED`, `FAILURE`, `push`)]),
      // hasNextPage without endCursor -> unread.
      [`o/r@${sha(`2`)}`]: rollupPage(`SUCCESS`, [checkNode(`COMPLETED`, `SUCCESS`, `push`)], true),
      // More than 10 pages -> unread.
      [`o/r@${sha(`3`)}`]: rollupPage(
        `SUCCESS`,
        [checkNode(`COMPLETED`, `SUCCESS`, `push`)],
        true,
        `p1`,
      ),
      // Missing commit object -> unread.
      [`o/r@${sha(`4`)}`]: { data: { repository: { object: null } } },
    }
    for (let i = 1; i <= 10; i++) {
      answers[`o/r@${sha(`3`)}#p${i}`] = rollupPage(
        `SUCCESS`,
        [checkNode(`COMPLETED`, `SUCCESS`, `push`)],
        true,
        `p${i + 1}`,
      )
    }
    const calls: string[] = []
    expect(await ciRefresh(sql, gh(answers, calls))).toEqual({ stored: 1, changed: 1 })
    expect(await ciStates(sql)).toEqual([`failure`, null, null, null])
    expect(calls.filter((c) => c.startsWith(`o/r@${sha(`3`)}`))).toHaveLength(10)
  })
})
