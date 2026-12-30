import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider } from "@domain/engine"
import { readKpis } from "@server/engine-overview/kpis.ts"
import { readAccountMerged } from "@server/engine-overview/account-stats.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { accountInGroup, engineGroup, onAccount, otherGroup } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * `v_session_kind` and `v_goal` count the new engine's own tables (`runs`, `queue_items`) beside
 * the mirror's `engine_*` ones, a run or an issue in both once (docs/engine-mirror.md); `v_output`
 * counts both engines' runs' spend and the PRs they opened or the new one names as headless, each PR
 * once, and the finished issues of both queues; `v_goal` puts an issue on the day
 * its PR merged and counts red periods; `v_pr_stats` maps the repository renamed on 2026-11-28,
 * which `v_red_main` and `v_goal` read (docs/engine-mirror-views.md). The key figures' merged
 * counts, overall and per group, read the same issues as `v_goal`. Needs
 * `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
 */

/** 05:00 UTC is noon on the same engine day (Asia/Ho_Chi_Minh). */
const DAY = `2026-11-20`
const NOON = new Date(`${DAY}T05:00:00.000Z`)

const { withSchema } = migratedSchema({ max: 2 })

/** A run of the new engine; `status` and `mode` as `RunStatus` and `RunMode` number them. */
async function ownRun(
  sql: postgres.Sql,
  over: {
    id?: string
    mode?: number
    status?: number
    costMicros?: number | null
    estimateMicros?: number
    provider?: Provider
    result?: postgres.JSONValue
    issue?: string
    startedAt?: Date
  } = {},
): Promise<string> {
  const id = over.id ?? uuidV7()
  const status = over.status ?? 2
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, cost_micros, estimate_micros, result, issue, provider)
    VALUES (${id}, 'lead', ${over.mode ?? 3}, 'opus', 'medium', '/home/me/sync/code', 600,
      1000000, 10, ${over.startedAt ?? NOON}, ${status === 1 ? null : NOON}, ${status},
      ${over.costMicros === undefined ? 1_000_000 : over.costMicros}, ${over.estimateMicros ?? 0},
      ${over.result === undefined ? null : sql.json(over.result)}, ${over.issue ?? null},
      ${over.provider ?? Provider.Claude})`
  return id
}

/** A run the mirror copied from the old engine. */
async function mirroredRun(
  sql: postgres.Sql,
  over: { id?: string; costMicros?: number; status?: string } = {},
): Promise<string> {
  const id = over.id ?? uuidV7()
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10, '[]',
      ${NOON}, ${NOON}, ${over.status ?? `done`}, ${over.costMicros ?? 1_000_000})`
  return id
}

async function session(
  sql: postgres.Sql,
  id: string,
  over: { parent?: string; subagent?: boolean } = {},
) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, parent_id, is_subagent, project,
      started_at, ended_at)
    VALUES (${id}, ${id}, ${over.parent ?? null}, ${over.subagent ?? false}, 'ringmaster-next',
      ${NOON}, ${NOON})`
}

// A fresh database has no project row (spy4x/issuemill#873); this upserts so that a row already
// there, as on a running installation, takes the shadow flag instead of failing the insert.
const project = (sql: postgres.Sql, name: string, shadow: boolean) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES (${name}, ${shadow}, now())
    ON CONFLICT (project) DO UPDATE SET shadow = EXCLUDED.shadow`

/** A queue item of the new engine; `status` as `QueueStatus` numbers it, 6 done. */
async function ownItem(
  sql: postgres.Sql,
  issue: string,
  over: {
    status?: number
    lastRunStatus?: number | null
    reason?: string
    merges?: unknown
    updatedAt?: Date
  } = {},
) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      merges, last_run_status, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, ${issue.split(`/`)[1].split(`#`)[0]}, 'Own item', 'backlog', 1,
      ${over.status ?? 6}, ${over.reason ?? null},
      ${over.merges === undefined ? null : sql.json(over.merges as postgres.JSONValue)},
      ${over.lastRunStatus === undefined ? 2 : over.lastRunStatus}, ${NOON},
      ${over.updatedAt ?? NOON})`
}

async function mirroredDone(sql: postgres.Sql, issue: string, updatedAt = NOON) {
  await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at)
    VALUES (${issue}, 't', 'backlog', 1, 'done', ${NOON}, ${updatedAt})`
}

/** Noon of an engine day, plus `minutes`: merges of one day keep the order of their minutes. */
const noonOf = (day: string, minutes = 0) =>
  new Date(new Date(`${day}T05:00:00.000Z`).getTime() + minutes * 60_000)

const prUrl = (n: number, repo = `spy4x/ringmaster-next`) => `https://github.com/${repo}/pull/${n}`

/** A PR's row in `engine_pr_stats`, merged at noon of `DAY` with 10 + 2 changed lines. */
async function pr(
  sql: postgres.Sql,
  n: number,
  over: {
    repo?: string
    state?: string
    mergedAt?: Date
    mainCi?: string | null
    checkedAt?: Date
    mergeCommit?: string
  } = {},
) {
  const repo = over.repo ?? `spy4x/ringmaster-next`
  await sql`INSERT INTO engine_pr_stats (url, repo, number, state, merged_at, additions, deletions,
      checked_at, main_ci, merge_commit)
    VALUES (${prUrl(n, repo)}, ${repo}, ${n}, ${over.state ?? `MERGED`},
      ${over.mergedAt ?? NOON}, 10, 2, ${over.checkedAt ?? NOON}, ${over.mainCi ?? null},
      ${over.mergeCommit ?? null})`
}

/** The session that opened a PR, as `engine_session_prs` records it. */
const opened = (sql: postgres.Sql, sessionId: string, url: string) =>
  sql`INSERT INTO engine_session_prs (session_id, url, at) VALUES (${sessionId}, ${url}, ${NOON})`

/** `v_output`'s merged PRs and changed lines on `DAY`, by kind. */
async function output(sql: postgres.Sql) {
  const rows = await sql`SELECT kind, merged_prs::int, changed_lines::int FROM v_output
    WHERE day = ${DAY} AND merged_prs > 0 ORDER BY kind`
  return rows.map((row) => ({ ...row }))
}

/** `v_output`'s finished features, steps and dependencies on `DAY`; `null` without a row. */
async function finished(sql: postgres.Sql) {
  const [row] = await sql`SELECT features_done::int, steps_done::int, dependencies_done::int
    FROM v_output WHERE day = ${DAY} AND kind = 'headless'`
  return row ? { ...row } : null
}

/** One API call of a session on `DAY`, costing `usd`. */
const call = (sql: postgres.Sql, sessionId: string, usd: number) =>
  sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    VALUES (${uuidV7()}, ${sessionId}, ${NOON}, 'opus', 1, 1, 0, 0, 0, ${usd * 1_000_000})`

/** `from` is `blocked_by` `to`, as the new engine records it. */
const ownBlockedBy = (sql: postgres.Sql, from: string, to: string) =>
  sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
    VALUES (${from}, ${to}, 'blocked_by', true, ${NOON})`

/** A link as the old engine recorded it. */
const mirroredLink = (sql: postgres.Sql, from: string, to: string, kind: string) =>
  sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, seen_at)
    VALUES (${from}, ${to}, ${kind}, ${NOON})`

/** `v_goal`'s days with merged issues. */
async function issueDays(sql: postgres.Sql) {
  const rows = await sql`SELECT day, merged_issues::int FROM v_goal WHERE merged_issues > 0
    ORDER BY day`
  return rows.map((row) => ({ ...row }))
}

/** `v_goal`'s days with red mains. */
async function redDays(sql: postgres.Sql) {
  const rows = await sql`SELECT day, red_main::int FROM v_goal WHERE red_main > 0 ORDER BY day`
  return rows.map((row) => ({ ...row }))
}

/** Merges into one repository on `DAY`, one minute apart, with these main CI results. */
async function merges(sql: postgres.Sql, results: (string | null)[], repo?: string, from = 1) {
  for (const [i, mainCi] of results.entries()) {
    await pr(sql, from + i, { repo, mainCi, mergedAt: noonOf(DAY, i) })
  }
}

async function kindOf(sql: postgres.Sql, id: string) {
  const [row] = await sql`SELECT kind, run_id::text FROM v_session_kind WHERE id = ${id}`
  return row
}

async function goal(sql: postgres.Sql) {
  const [row] = await sql`SELECT merged_issues::int, cost_usd, runs_done::int,
      runs_handed::int, runs_parked::int, runs_waiting::int, runs_blocked::int
    FROM v_goal WHERE day = ${DAY}`
  return row ?? null
}

Deno.test(`a session whose id is a new-engine run is headless with that run`, async () => {
  await withSchema(async (sql) => {
    const id = await ownRun(sql)
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `headless`, run_id: id })
    const [row] = await sql`SELECT kind, cost_usd FROM v_sessions WHERE id = ${id}`
    expect(row).toEqual({ kind: `headless`, cost_usd: 0 })
  })
})

Deno.test(`a session whose id is a mirrored run only stays headless`, async () => {
  await withSchema(async (sql) => {
    const id = await mirroredRun(sql)
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `headless`, run_id: id })
  })
})

Deno.test(`a session of neither engine's runs is interactive`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await session(sql, id)
    expect(await kindOf(sql, id)).toEqual({ kind: `interactive`, run_id: null })
  })
})

Deno.test(`a subagent of a new-engine run is a subagent`, async () => {
  await withSchema(async (sql) => {
    const parent = await ownRun(sql)
    await session(sql, parent)
    await session(sql, `${parent}:agent`, { parent, subagent: true })
    expect((await kindOf(sql, `${parent}:agent`)).kind).toBe(`subagent`)
  })
})

Deno.test(`an issue a new-engine run finished in a live project counts as merged on its day`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`an issue dropped as closed with a parked run's merges counts as merged`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    const merges = [{ pr: `https://github.com/spy4x/ringmaster-next/pull/2`, head: `abc` }]
    await ownItem(sql, `spy4x/ringmaster-next#1`, {
      status: 3,
      reason: `closed`,
      lastRunStatus: 3,
      merges,
    })
    // Dropped as closed without merges, or as no longer a candidate: nothing merged.
    await ownItem(sql, `spy4x/ringmaster-next#3`, { status: 3, reason: `closed`, lastRunStatus: 3 })
    await ownItem(sql, `spy4x/ringmaster-next#4`, {
      status: 3,
      reason: `no longer a candidate`,
      lastRunStatus: 3,
      merges,
    })
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

/** The merged issues `v_goal` counts on its day for one live new-engine item dropped with `over`. */
async function droppedCounts(
  over: { reason: string; lastRunStatus: number | null },
): Promise<number> {
  let counted = 0
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`, { status: 3, ...over })
    counted = (await goal(sql))?.merged_issues ?? 0
  })
  return counted
}

Deno.test(`an issue dropped as closed after its last run ended done counts as merged`, async () => {
  expect(await droppedCounts({ reason: `closed`, lastRunStatus: 2 })).toBe(1)
})

Deno.test(`an issue dropped as closed after a parked run without merges is not counted`, async () => {
  expect(await droppedCounts({ reason: `closed`, lastRunStatus: 3 })).toBe(0)
})

Deno.test(`an issue dropped as closed with no run of its own is not counted`, async () => {
  expect(await droppedCounts({ reason: `closed`, lastRunStatus: null })).toBe(0)
})

Deno.test(`an issue dropped as unreadable after a done run is not counted`, async () => {
  expect(await droppedCounts({ reason: `gh could not read it`, lastRunStatus: 2 })).toBe(0)
})

Deno.test(`an issue dropped as no longer a candidate after a done run is not counted`, async () => {
  expect(await droppedCounts({ reason: `no longer a candidate`, lastRunStatus: 2 })).toBe(0)
})

Deno.test(`a done item carried over from the old queue, with no run of its own, is not counted`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`, { lastRunStatus: null })
    expect(await goal(sql)).toBeNull()
  })
})

Deno.test(`a done item of a project in shadow mode is not counted`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `seed`, true)
    await ownItem(sql, `spy4x/seed#1`)
    expect(await goal(sql)).toBeNull()
  })
})

Deno.test(`an issue done in both queues counts once, whatever its letter case`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, `spy4x/ringmaster-next#1`)
    await mirroredDone(sql, `Spy4x/RingMaster-next#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`an issue done in the mirrored queue only counts, as before`, async () => {
  await withSchema(async (sql) => {
    await mirroredDone(sql, `spy4x/seed#1`)
    expect((await goal(sql))?.merged_issues).toBe(1)
  })
})

Deno.test(`a run in both engines' tables costs once, and both engines' runs add up`, async () => {
  await withSchema(async (sql) => {
    const both = await mirroredRun(sql, { costMicros: 2_000_000 })
    await ownRun(sql, { id: both, costMicros: 2_000_000 })
    await ownRun(sql, { costMicros: 500_000 })
    expect((await goal(sql))?.cost_usd).toBe(2.5)
  })
})

Deno.test(`a new-engine run without a final cost counts its estimate`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { costMicros: null, estimateMicros: 750_000 })
    expect((await goal(sql))?.cost_usd).toBe(0.75)
  })
})

Deno.test(`a new-engine lead run parked with a merge list counts as handed`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { status: 3, result: { merge: [{ pr: `p` }] } })
    await ownRun(sql, { status: 3, result: { merge: [] } })
    expect(await goal(sql)).toMatchObject({ runs_handed: 1, runs_parked: 1 })
  })
})

Deno.test(`each new-engine lead run counts under its status, a run in both tables once`, async () => {
  await withSchema(async (sql) => {
    for (const status of [2, 3, 4, 5]) await ownRun(sql, { status })
    const both = await mirroredRun(sql, { status: `done` })
    await ownRun(sql, { id: both, status: 2 })
    expect(await goal(sql)).toMatchObject({
      runs_done: 2,
      runs_parked: 1,
      runs_blocked: 1,
      runs_waiting: 1,
      runs_handed: 0,
    })
  })
})

Deno.test(`a new-engine read or write run is no lead run outcome`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { mode: 1 })
    await ownRun(sql, { mode: 2 })
    expect(await goal(sql)).toMatchObject({ runs_done: 0, runs_parked: 0 })
  })
})

const HEADLESS_ONE = [{ kind: `headless`, merged_prs: 1, changed_lines: 12 }]

Deno.test(`a merged PR a new-engine run opened is headless, counted once`, async () => {
  await withSchema(async (sql) => {
    await opened(sql, await ownRun(sql), prUrl(1))
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a merged PR a mirrored run opened stays headless`, async () => {
  await withSchema(async (sql) => {
    await opened(sql, await mirroredRun(sql), prUrl(1))
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a merged PR opened by a run in both engines' tables counts once`, async () => {
  await withSchema(async (sql) => {
    const both = await mirroredRun(sql)
    await ownRun(sql, { id: both })
    await opened(sql, both, prUrl(1))
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a merged PR no session opened is headless when a new-engine run names it`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { prs: [prUrl(1)] } })
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a merged PR an interactive session opened is headless when a new-engine run names it`, async () => {
  await withSchema(async (sql) => {
    await opened(sql, uuidV7(), prUrl(1))
    await ownRun(sql, { result: { prs: [prUrl(1)] } })
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a merged PR only an interactive session opened is interactive`, async () => {
  await withSchema(async (sql) => {
    await opened(sql, uuidV7(), prUrl(1))
    await pr(sql, 1)
    expect(await output(sql)).toEqual([{ kind: `interactive`, merged_prs: 1, changed_lines: 12 }])
  })
})

Deno.test(`a merged PR no session opened and the new engine never names is not counted`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { prs: [prUrl(2)] } })
    await pr(sql, 1)
    expect(await output(sql)).toEqual([])
  })
})

Deno.test(`a PR a new-engine run names that is not merged is not counted`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { state: `OPEN` })
    expect(await output(sql)).toEqual([])
  })
})

Deno.test(`a run's PR URL matches whatever its letter case and surrounding spaces`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { prs: [` HTTPS://github.com/Spy4x/RingMaster-next/pull/1 `] } })
    await pr(sql, 1)
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

Deno.test(`a PR a run's or a queue item's merge list names as owner/repo#n is headless`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { merge: [{ pr: `spy4x/ringmaster-next#1`, head: `a` }] } })
    await ownItem(sql, `spy4x/ringmaster-next#9`, {
      status: 3,
      merges: [{ pr: `Spy4x/RingMaster-next#2`, head: `b` }],
    })
    await pr(sql, 1)
    await pr(sql, 2)
    expect(await output(sql)).toEqual([{ kind: `headless`, merged_prs: 2, changed_lines: 24 }])
  })
})

Deno.test(`v_goal shows the day's headless merged PRs and changed lines, not interactive ones`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { result: { prs: [prUrl(1), prUrl(2)] } })
    await opened(sql, uuidV7(), prUrl(3))
    for (const n of [1, 2, 3]) await pr(sql, n)
    const [row] = await sql`SELECT merged_prs::int, changed_lines::int FROM v_goal
      WHERE day = ${DAY}`
    expect({ ...row }).toEqual({ merged_prs: 2, changed_lines: 24 })
  })
})

const ISSUE = `spy4x/ringmaster-next#1`

// Only the test simulates expiry. The future cleanup owns deletion in the same transaction.
async function expire(sql: postgres.Sql) {
  await sql.begin(async (tx) => {
    await tx`SELECT retain_run_report(id) FROM runs`
    await tx`DELETE FROM runs WHERE ended_at IS NOT NULL`
  })
}

Deno.test(`run retention rolls back with expiry, skips active runs and counts overlap once`, async () => {
  await withSchema(async (sql) => {
    const id = await ownRun(sql, {
      issue: ISSUE,
      result: { answer: `private`, prs: [prUrl(1), prUrl(1)] },
    })
    await sql`UPDATE runs SET name = 'chat', activity = 'private', cause = 'merge'`
    const active = await ownRun(sql, { status: 1 })
    await expect(sql.begin(async (tx) => {
      await tx`SELECT retain_run_report(${id})`
      await tx`DELETE FROM runs WHERE id = ${id}`
      throw new Error(`abort expiry`)
    })).rejects.toThrow(`abort expiry`)
    expect(await sql`SELECT id FROM runs WHERE id = ${id}`).toHaveLength(1)
    expect(await sql`SELECT * FROM retained_runs`).toHaveLength(0)
    await sql`SELECT retain_run_report(id) FROM runs`
    expect(await sql`SELECT * FROM v_run_reports`).toHaveLength(2)
    expect(await sql`SELECT * FROM v_run_prs`).toHaveLength(2)
    await expire(sql)
    await sql`SELECT retain_run_report(${id})`
    expect([...await sql`SELECT id FROM runs`]).toEqual([{ id: active }])
    expect([...await sql`SELECT * FROM retained_runs`]).toEqual([{
      id,
      issue: ISSUE,
      cwd: `/home/me/sync/code`,
      account: `personal`,
      mode: 3,
      status: 2,
      provider: 1,
      started_at: NOON,
      ended_at: NOON,
      cost_micros: `1000000`,
      estimate_micros: `0`,
      cause: `merge`,
      is_chat: true,
      has_merge: false,
    }])
    expect(await sql`SELECT * FROM v_run_prs`).toHaveLength(1)
  })
})

Deno.test(`run retention preserves mirror precedence, handoffs, session kind and provider costs`, async () => {
  await withSchema(async (sql) => {
    const id = await ownRun(sql, { status: 3, result: { merge: [{ pr: `o/r#1` }] } })
    await session(sql, id)
    await call(sql, id, 2)
    await call(sql, `${id}:agent`, 3)
    const codex = await ownRun(sql, {
      status: 3,
      provider: Provider.Codex,
      costMicros: 4_000_000,
      estimateMicros: 9_000_000,
      result: { merge: [] },
    })
    const other = await ownRun(sql, {
      status: 3,
      provider: Provider.Antigravity,
      costMicros: null,
      estimateMicros: 8_000_000,
      result: { merge: `invalid` },
    })
    await call(sql, codex, 16)
    await call(sql, other, 32)
    await mirroredRun(sql, { id: await ownRun(sql, { status: 3 }), costMicros: 2_000_000 })
    const check = async () => {
      expect(await kindOf(sql, id)).toEqual({ kind: `headless`, run_id: id })
      expect(await goal(sql)).toMatchObject({
        cost_usd: 15,
        runs_done: 1,
        runs_handed: 1,
        runs_parked: 2,
      })
      expect([...await sql`SELECT kind, cost_usd, start_cost_usd FROM v_output`])
        .toEqual([{ kind: `headless`, cost_usd: 17, start_cost_usd: 2 }])
    }
    await check()
    await expire(sql)
    await check()
  })
})

Deno.test(`run retention keeps dot and hyphen repository names for queue recovery`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, { issue: ISSUE, result: { prs: [`o/.github#1`, `o/-repo#2`] } })
    const check = async () => {
      expect([...await sql`SELECT repo FROM v_run_prs ORDER BY number`])
        .toEqual([{ repo: `o/.github` }, { repo: `o/-repo` }])
      expect([...await sql`SELECT issue, url FROM v_own_prs ORDER BY right(url, 1)`]).toEqual([
        { issue: ISSUE, url: prUrl(1, `o/.github`) },
        { issue: ISSUE, url: prUrl(2, `o/-repo`) },
      ])
    }
    await check()
    await expire(sql)
    await check()
  })
})

const lateMerges: [string, postgres.JSONValue][] = [
  [`prs`, {
    prs: [prUrl(1), prUrl(1).toUpperCase(), `private`, 12, `--flag/r#1`, `o/r#0`, `o/r#1234567890`],
  }],
  [`merge`, { merge: [{ pr: ISSUE, head: `private` }, { pr: `invalid` }] }],
]
for (const [source, result] of lateMerges) {
  Deno.test(`run retention credits a late merge from ${source} once to output, issue and account`, async () => {
    await withSchema(async (sql) => {
      await project(sql, `ringmaster-next`, false)
      await ownItem(sql, ISSUE)
      const id = await ownRun(sql, { issue: ISSUE, result })
      await expire(sql)
      expect([...await sql`SELECT run_id, lower(repo) AS repo, number FROM retained_run_prs`])
        .toEqual([
          { run_id: id, repo: NEXT, number: 1 },
        ])
      expect(await readAccountMerged(sql, NOON)).toHaveLength(0)
      const day = `2026-12-21`
      await pr(sql, 1, { mergedAt: noonOf(day) })
      expect(await issueDays(sql)).toEqual([{ day, merged_issues: 1 }])
      expect([...await readAccountMerged(sql, noonOf(day))])
        .toEqual([{ account: `personal`, today: 1, week: 1 }])
      expect([
        ...await sql`SELECT kind, merged_prs::int, changed_lines::int FROM v_output
        WHERE day = ${day}`,
      ]).toEqual(HEADLESS_ONE)
    })
  })
}

Deno.test(`a new-engine issue lands on the day its PR merged, not the day its row changed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE, { updatedAt: noonOf(`2026-11-22`) })
    await ownRun(sql, { issue: ISSUE, result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { mergedAt: noonOf(`2026-11-21`) })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-21`, merged_issues: 1 }])
  })
})

Deno.test(`an issue with two merged PRs lands on the later merge's day`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE, { updatedAt: noonOf(`2026-11-24`) })
    await ownRun(sql, { issue: ISSUE, result: { prs: [prUrl(2)] } })
    await ownRun(sql, { issue: ISSUE, result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { mergedAt: noonOf(`2026-11-21`) })
    await pr(sql, 2, { mergedAt: noonOf(`2026-11-23`) })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-23`, merged_issues: 1 }])
  })
})

Deno.test(`an issue whose runs name only an unmerged PR lands on its row's day`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE, { updatedAt: noonOf(`2026-11-22`) })
    await ownRun(sql, { issue: ISSUE, result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { state: `OPEN`, mergedAt: noonOf(`2026-11-21`) })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-22`, merged_issues: 1 }])
  })
})

Deno.test(`an issue with no PR at all lands on its row's day`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE, { updatedAt: noonOf(`2026-11-22`) })
    await ownRun(sql, { issue: ISSUE })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-22`, merged_issues: 1 }])
  })
})

Deno.test(`an issue finds its runs' PRs whatever the issue's letter case`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE, { updatedAt: noonOf(`2026-11-22`) })
    await ownRun(sql, { issue: `Spy4x/RingMaster-next#1`, result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { mergedAt: noonOf(`2026-11-21`) })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-21`, merged_issues: 1 }])
  })
})

Deno.test(`a mirrored done item stays on its row's day, whatever PR a run names`, async () => {
  await withSchema(async (sql) => {
    await mirroredDone(sql, ISSUE, noonOf(`2026-11-22`))
    await ownRun(sql, { issue: ISSUE, result: { prs: [prUrl(1)] } })
    await pr(sql, 1, { mergedAt: noonOf(`2026-11-21`) })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-22`, merged_issues: 1 }])
  })
})

Deno.test(`one red merge is one red main on its day`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`failure`])
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 1 }])
  })
})

Deno.test(`red merges after a green one are one red period`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`success`, `failure`, `error`])
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 1 }])
  })
})

Deno.test(`a green merge between two red ones ends the period, so the second starts another`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`failure`, `success`, `failure`])
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 2 }])
  })
})

Deno.test(`a canceled main CI neither ends nor starts a red period`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`failure`, `canceled`, `failure`])
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 1 }])
  })
})

Deno.test(`an unsettled main CI (none, pending or empty) neither ends nor starts a red period`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`failure`, `none`, `pending`, null, `failure`])
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 1 }])
  })
})

Deno.test(`red merges in two repositories are two red periods`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`failure`], `spy4x/seed`)
    await merges(sql, [`failure`], `spy4x/ringmaster-next`, 2)
    expect(await redDays(sql)).toEqual([{ day: DAY, red_main: 2 }])
  })
})

Deno.test(`a red period spanning two days counts once, on the day it started`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { mainCi: `failure`, mergedAt: noonOf(`2026-11-21`) })
    await pr(sql, 2, { mainCi: `failure`, mergedAt: noonOf(`2026-11-22`) })
    expect(await redDays(sql)).toEqual([{ day: `2026-11-21`, red_main: 1 }])
  })
})

Deno.test(`green merges alone are no red main`, async () => {
  await withSchema(async (sql) => {
    await merges(sql, [`success`, `success`])
    expect(await redDays(sql)).toEqual([])
  })
})

const NEXT = `spy4x/ringmaster-next`
const RINGMASTER = `spy4x/ringmaster`
const PROTOTYPE = `spy4x/ringmaster-prototype`
/** The last instant before the cutover, and the cutover itself (2026-11-28 00:00 UTC). */
const BEFORE_CUTOVER = new Date(`2026-11-27T23:59:59.999Z`)
const CUTOVER = new Date(`2026-11-28T00:00:00.000Z`)

/** `v_pr_stats`'s rows of PR `n`, by repository. */
async function renamed(sql: postgres.Sql, n: number) {
  const rows = await sql`SELECT repo, url, state FROM v_pr_stats WHERE number = ${n}
    ORDER BY repo`
  return rows.map((row) => ({ ...row }))
}

const row = (repo: string, n: number, state = `MERGED`) => ({ repo, url: prUrl(n, repo), state })

Deno.test(`a spy4x/ringmaster-next row is spy4x/ringmaster's`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: NEXT, checkedAt: CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(RINGMASTER, 1)])
  })
})

Deno.test(`a spy4x/ringmaster row checked before the cutover is the prototype's`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: RINGMASTER, checkedAt: BEFORE_CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(PROTOTYPE, 1)])
  })
})

Deno.test(`a spy4x/ringmaster row checked from the cutover on is spy4x/ringmaster's`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: RINGMASTER, checkedAt: CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(RINGMASTER, 1)])
  })
})

Deno.test(`one PR under both names is one row, as its latest check has it`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: NEXT, state: `OPEN`, checkedAt: NOON })
    await pr(sql, 1, { repo: RINGMASTER, checkedAt: CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(RINGMASTER, 1)])
  })
})

Deno.test(`the prototype's PR and this repository's PR of one number stay two rows`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: RINGMASTER, checkedAt: BEFORE_CUTOVER })
    await pr(sql, 1, { repo: NEXT, checkedAt: CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(RINGMASTER, 1), row(PROTOTYPE, 1)])
  })
})

Deno.test(`any other repository keeps its name and URL`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: `spy4x/seed`, checkedAt: BEFORE_CUTOVER })
    expect(await renamed(sql, 1)).toEqual([row(`spy4x/seed`, 1)])
  })
})

Deno.test(`v_red_main shows one row a day for this repository under both names`, async () => {
  await withSchema(async (sql) => {
    const day = `2026-11-28`
    await pr(sql, 1, { repo: NEXT, mainCi: `failure`, mergedAt: noonOf(day), checkedAt: CUTOVER })
    const after = { mainCi: `error`, mergedAt: noonOf(day, 1), checkedAt: noonOf(day, 2) }
    await pr(sql, 2, { repo: RINGMASTER, ...after })
    await pr(sql, 3, { repo: RINGMASTER, mainCi: `failure`, checkedAt: BEFORE_CUTOVER })
    const rows = await sql`SELECT day, repo, red_merges::int, prs FROM v_red_main ORDER BY day`
    expect(rows.map((one) => ({ ...one }))).toEqual([
      { day: DAY, repo: PROTOTYPE, red_merges: 1, prs: prUrl(3, PROTOTYPE) },
      {
        day,
        repo: RINGMASTER,
        red_merges: 2,
        prs: `${prUrl(1, RINGMASTER)},${prUrl(2, RINGMASTER)}`,
      },
    ])
  })
})

Deno.test(`red main that continues across the rename is one red period`, async () => {
  await withSchema(async (sql) => {
    await pr(sql, 1, { repo: NEXT, mainCi: `failure`, mergedAt: noonOf(`2026-11-25`) })
    const after = { mainCi: `failure`, mergedAt: noonOf(`2026-11-29`), checkedAt: CUTOVER }
    await pr(sql, 2, { repo: RINGMASTER, ...after })
    expect(await redDays(sql)).toEqual([{ day: `2026-11-25`, red_main: 1 }])
  })
})

Deno.test(`an issue naming spy4x/ringmaster#n lands on this repository's #n, not the prototype's`, async () => {
  await withSchema(async (sql) => {
    const issue = `spy4x/ringmaster#1`
    await project(sql, `ringmaster`, false)
    await ownItem(sql, issue, { updatedAt: noonOf(`2026-11-29`) })
    await ownRun(sql, { issue, result: { prs: [prUrl(7, RINGMASTER)] } })
    await pr(sql, 7, { repo: NEXT, mergedAt: noonOf(`2026-11-25`) })
    const prototype = { repo: RINGMASTER, mergedAt: noonOf(`2026-11-17`) }
    await pr(sql, 7, { ...prototype, checkedAt: BEFORE_CUTOVER })
    expect(await issueDays(sql)).toEqual([{ day: `2026-11-25`, merged_issues: 1 }])
  })
})

/** The merged counts Spend shows someone in `groups`; `null` is the host, who sees everything. */
async function spendMerged(app: postgres.Sql, now: Date, groups: string[] | null) {
  const scope = groups === null ? null : { groups: new Set(groups), unassigned: false }
  const { kpis } = await readEngineSpend(app, now, null, scope)
  return { merged7: kpis.merged7, merged30: kpis.merged30 }
}

/** An hour after `NOON`, the instant the key figures below are read. */
const LATER = new Date(NOON.getTime() + 3_600_000)

/** A live item dropped as closed with a parked run's merges: the engine merged, no later run. */
async function engineMerged(sql: postgres.Sql, issue: string) {
  await ownRun(sql, { issue, status: 3 })
  const merges = [{ pr: prUrl(1), head: `abc` }]
  await ownItem(sql, issue, { status: 3, reason: `closed`, lastRunStatus: 3, merges })
}

Deno.test(`a parked run's PR the engine merged, with no later run, counts for the issue's group`, async () => {
  await withSchema(async (sql, app) => {
    await project(sql, `ringmaster-next`, false)
    await onAccount(sql, `ringmaster-next`, `personal`)
    await engineMerged(sql, `spy4x/ringmaster-next#1`)
    const one = { merged7: 1, merged30: 1 }
    expect(await spendMerged(app, LATER, [await engineGroup(sql)])).toEqual(one)
    expect(await readKpis(app, LATER, (name) => name === `ringmaster-next`)).toMatchObject(one)
    expect(await readKpis(app, LATER)).toMatchObject(one)
    expect(await readKpis(app, LATER, (name) => name === `seed`))
      .toMatchObject({ merged7: 0, merged30: 0 })
  })
})

Deno.test(`with every issue in some group, the groups' merged counts add up to the overall ones`, async () => {
  await withSchema(async (sql, app) => {
    const mine = await engineGroup(sql)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `client`, client)
    await onAccount(sql, `ringmaster-next`, `personal`)
    await onAccount(sql, `seed`, `client`)
    await project(sql, `ringmaster-next`, false)
    await project(sql, `seed`, false)
    await engineMerged(sql, `spy4x/ringmaster-next#1`)
    // In both queues, in another letter case: once, under the new queue's project name.
    await ownRun(sql, { issue: `spy4x/ringmaster-next#2` })
    await ownItem(sql, `spy4x/ringmaster-next#2`)
    await mirroredDone(sql, `Spy4x/RingMaster-next#2`)
    // A run that ended done whose issue is still queued: merged for nobody.
    await ownRun(sql, { issue: `spy4x/ringmaster-next#3` })
    await ownItem(sql, `spy4x/ringmaster-next#3`, { status: 1 })
    await mirroredDone(sql, `spy4x/seed#1`)
    await engineMerged(sql, `spy4x/seed#2`)
    expect({
      overall: await spendMerged(app, LATER, null),
      mine: await spendMerged(app, LATER, [mine]),
      client: await spendMerged(app, LATER, [client]),
    }).toEqual({
      overall: { merged7: 4, merged30: 4 },
      mine: { merged7: 2, merged30: 2 },
      client: { merged7: 2, merged30: 2 },
    })
  })
})

Deno.test(`an issue of a project in no group counts overall and for no group, but for an administrator's "no group"`, async () => {
  await withSchema(async (sql, app) => {
    const mine = await engineGroup(sql)
    await onAccount(sql, `ringmaster-next`, `personal`)
    await mirroredDone(sql, `spy4x/seed#1`)
    const counted = async (groups: Set<string>, unassigned: boolean) =>
      (await readEngineSpend(app, LATER, null, { groups, unassigned })).kpis.merged7
    expect([
      (await readKpis(app, LATER)).merged7,
      await counted(new Set([mine]), false),
      await counted(new Set(), true),
    ]).toEqual([1, 0, 1])
  })
})

Deno.test(`a group's merged counts and cost cover the same 7 and 30 engine days as the overall ones`, async () => {
  await withSchema(async (sql, app) => {
    await project(sql, `ringmaster-next`, false)
    await onAccount(sql, `ringmaster-next`, `personal`)
    // The first of the 7 and of the 30 engine days that end on `DAY`, and the day before each.
    const days = [`2026-11-14`, `2026-11-13`, `2026-10-22`, `2026-10-21`]
    for (const [i, day] of days.entries()) {
      await ownItem(sql, `spy4x/ringmaster-next#${i + 1}`, { updatedAt: noonOf(day) })
    }
    // A run at the first instant of each first day, and a minute before it: that minute is still
    // inside the last 7 or 30 × 24 hours.
    const starts = [
      `2026-11-13T17:00:00.000Z`,
      `2026-11-13T16:59:00.000Z`,
      `2026-10-21T17:00:00.000Z`,
      `2026-10-21T16:59:00.000Z`,
    ]
    for (const [i, start] of starts.entries()) {
      await ownRun(sql, {
        issue: `spy4x/ringmaster-next#9`,
        startedAt: new Date(start),
        costMicros: 10 ** i,
      })
    }
    const expected = { merged7: 1, cost7Micros: 1, merged30: 3, cost30Micros: 111 }
    const scope = { groups: new Set([await engineGroup(sql)]), unassigned: false }
    expect((await readEngineSpend(app, NOON, null, scope)).kpis).toMatchObject(expected)
    expect(await readKpis(app, NOON, () => true)).toMatchObject(expected)
    expect(await readKpis(app, NOON)).toMatchObject(expected)
  })
})

Deno.test(`a call of either engine's run or its subagent is headless, a run in both once`, async () => {
  await withSchema(async (sql) => {
    const own = await ownRun(sql)
    const old = await mirroredRun(sql)
    const both = await mirroredRun(sql)
    await ownRun(sql, { id: both })
    await call(sql, own, 1)
    await call(sql, `${own}:agent`, 2)
    await call(sql, old, 4)
    await call(sql, both, 8)
    await call(sql, uuidV7(), 16)
    const rows = await sql`SELECT kind, cost_usd, start_cost_usd FROM v_output
      WHERE day = ${DAY} ORDER BY kind`
    expect(rows.map((one) => ({ ...one }))).toEqual([
      { kind: `headless`, cost_usd: 15, start_cost_usd: 13 },
      { kind: `interactive`, cost_usd: 16, start_cost_usd: 16 },
    ])
  })
})

// https://github.com/spy4x/issuemill/issues/2557
Deno.test(`v_output adds Codex runs to Claude calls once per day and per PR`, async () => {
  await withSchema(async (sql) => {
    const claude = await ownRun(sql, { costMicros: 3_000_000 })
    await call(sql, claude, 1)
    await call(sql, `${claude}:agent`, 2)
    const codex = await ownRun(sql, {
      provider: Provider.Codex,
      costMicros: 4_000_000,
      estimateMicros: 8_000_000,
    })
    await pr(sql, 1)
    await opened(sql, claude, prUrl(1))
    await pr(sql, 2)
    await opened(sql, codex, prUrl(2))
    const spend = () =>
      sql`SELECT kind, cost_usd, cost_per_pr, start_cost_usd FROM v_output WHERE day = ${DAY}`
    const expected = [{ kind: `headless`, cost_usd: 7, cost_per_pr: 3.5, start_cost_usd: 1 }]
    expect((await spend()).map((row) => ({ ...row }))).toEqual(expected)
    expect(await goal(sql)).toMatchObject({ cost_usd: 7 })
    await call(sql, codex, 16)
    await call(sql, `${codex}:agent`, 32)
    expect((await spend()).map((row) => ({ ...row }))).toEqual(expected)
  })
})

Deno.test(`v_output counts runs without calls on the local start day and estimates only missing costs`, async () => {
  await withSchema(async (sql) => {
    await ownRun(sql, {
      provider: Provider.Antigravity,
      startedAt: new Date(`2026-11-19T17:00:00Z`),
      costMicros: null,
      estimateMicros: 2_000_000,
    })
    await ownRun(sql, { provider: Provider.Codex, costMicros: 0, estimateMicros: 4_000_000 })
    const rows = await sql`SELECT day, kind, cost_usd, cost_per_pr, start_cost_usd FROM v_output`
    expect(rows.map((row) => ({ ...row }))).toEqual([
      { day: DAY, kind: `headless`, cost_usd: 2, cost_per_pr: null, start_cost_usd: 0 },
    ])
  })
})

const OLD_NAME = `spy4x/ringmaster`
const NEW_NAME = `spy4x/issuemill`

Deno.test(`a PR stored under two repository names counts once, headless when one name is known`, async () => {
  await withSchema(async (sql) => {
    await opened(sql, uuidV7(), prUrl(1, OLD_NAME))
    await ownRun(sql, { result: { prs: [prUrl(1, NEW_NAME)] } })
    await pr(sql, 1, { repo: OLD_NAME, mergeCommit: `abc` })
    await pr(sql, 1, { repo: NEW_NAME, mergeCommit: `abc` })
    expect(await output(sql)).toEqual(HEADLESS_ONE)
  })
})

/** Two stored rows without a session, both named by a run, and how many PRs they are. */
const PAIRS: [string, [number, string, string?][], number][] = [
  [`two PRs merged in one commit count twice`, [[1, NEW_NAME, `abc`], [2, NEW_NAME, `abc`]], 2],
  [`one number in two repositories without a merge commit counts twice`, [
    [1, NEW_NAME],
    [1, `spy4x/seed`],
  ], 2],
  [`one PR under one repository in two letter cases, no merge commit, counts once`, [
    [1, NEW_NAME],
    [1, `Spy4x/IssueMill`],
  ], 1],
]

for (const [name, rows, count] of PAIRS) {
  Deno.test(name, async () => {
    await withSchema(async (sql) => {
      await ownRun(sql, { result: { prs: rows.map(([n, repo]) => prUrl(n, repo)) } })
      for (const [n, repo, mergeCommit] of rows) await pr(sql, n, { repo, mergeCommit })
      expect(await output(sql)).toEqual([
        { kind: `headless`, merged_prs: count, changed_lines: 12 * count },
      ])
    })
  })
}

const OTHER = `spy4x/ringmaster-next#2`
/** `ISSUE` in other letter case. */
const CASED = `Spy4x/RingMaster-next#1`
/** An item that has not run yet, or was dropped (status 3): only a dependent, never merged. */
const waiting = (sql: postgres.Sql, issue: string, status = 1) =>
  ownItem(sql, issue, { status, lastRunStatus: null })
const FEATURE = { features_done: 1, steps_done: 0, dependencies_done: 0 }
const DEPENDENCY = { features_done: 0, steps_done: 0, dependencies_done: 1 }
const HELD_STEP = { features_done: 0, steps_done: 1, dependencies_done: 0 }

/** What the live project `ringmaster-next` holds, and what `v_output` counts as finished. */
const FINISHED: [string, (sql: postgres.Sql) => Promise<unknown>, typeof FEATURE][] = [
  [`a new-queue issue nothing waits on is a feature`, (sql) => ownItem(sql, ISSUE), FEATURE],
  [`a new-queue issue a new-queue item is blocked by is a dependency`, async (sql) => {
    await ownItem(sql, ISSUE)
    await waiting(sql, OTHER)
    await ownBlockedBy(sql, OTHER.toUpperCase(), CASED)
  }, DEPENDENCY],
  [`a new-queue issue only a dropped item waits on is a feature`, async (sql) => {
    await ownItem(sql, ISSUE)
    await waiting(sql, OTHER, 3)
    await ownBlockedBy(sql, OTHER, ISSUE)
  }, FEATURE],
  [`a held issue a step_of link starts at is a step, not a dependency`, async (sql) => {
    await ownItem(sql, ISSUE)
    await waiting(sql, OTHER)
    await ownBlockedBy(sql, OTHER, ISSUE)
    await mirroredLink(sql, CASED, `spy4x/ringmaster-next#3`, `step_of`)
  }, HELD_STEP],
  [`a held issue a step_of link ends at is a step, not a dependency`, async (sql) => {
    await ownItem(sql, ISSUE)
    await waiting(sql, OTHER)
    await ownBlockedBy(sql, OTHER, ISSUE)
    await mirroredLink(sql, `spy4x/ringmaster-next#3`, CASED, `step_of`)
  }, HELD_STEP],
  [`a shadow project's and a carried-over issue are not finished features`, async (sql) => {
    await project(sql, `seed`, true)
    await ownItem(sql, ISSUE)
    await ownItem(sql, `spy4x/seed#1`)
    await ownItem(sql, OTHER, { lastRunStatus: null })
  }, FEATURE],
  [
    `an issue dropped as closed with a parked run's merges is a feature`,
    (sql) =>
      ownItem(sql, ISSUE, {
        status: 3,
        reason: `closed`,
        lastRunStatus: 3,
        merges: [{ pr: prUrl(1), head: `abc` }],
      }),
    FEATURE,
  ],
  [`an issue done in both queues is one finished feature`, async (sql) => {
    await ownItem(sql, ISSUE)
    await mirroredDone(sql, CASED)
  }, FEATURE],
  [`a mirrored-queue issue counts with its dependents, a dropped one aside`, async (sql) => {
    await mirroredDone(sql, `spy4x/seed#1`)
    await mirroredDone(sql, `spy4x/seed#2`)
    for (const [issue, status] of [[`spy4x/seed#3`, `queued`], [`spy4x/seed#4`, `dropped`]]) {
      await sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at,
          updated_at)
        VALUES (${issue}, 't', 'backlog', 1, ${status}, ${NOON}, ${NOON})`
    }
    await mirroredLink(sql, `spy4x/seed#3`, `spy4x/seed#1`, `blocked_by`)
    await mirroredLink(sql, `spy4x/seed#4`, `spy4x/seed#2`, `blocked_by`)
  }, { features_done: 1, steps_done: 0, dependencies_done: 1 }],
  [`a mirrored-queue issue a new-queue item is blocked by is a dependency`, async (sql) => {
    await mirroredDone(sql, `spy4x/seed#1`)
    await waiting(sql, OTHER)
    await ownBlockedBy(sql, OTHER, `spy4x/seed#1`)
  }, DEPENDENCY],
]

for (const [name, arrange, expected] of FINISHED) {
  Deno.test(name, async () => {
    await withSchema(async (sql) => {
      await project(sql, `ringmaster-next`, false)
      await arrange(sql)
      expect(await finished(sql)).toEqual(expected)
    })
  })
}

Deno.test(`v_goal counts a new-queue feature and the start cost of its new-engine run`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `ringmaster-next`, false)
    await ownItem(sql, ISSUE)
    await call(sql, await ownRun(sql, { issue: ISSUE }), 3)
    const [row] = await sql`SELECT features_done::int, start_cost_usd FROM v_goal
      WHERE day = ${DAY}`
    expect({ ...row }).toEqual({ features_done: 1, start_cost_usd: 3 })
  })
})
