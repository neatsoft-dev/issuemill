import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { main } from "@server/engine-queue/cli.ts"
import { failureHold, limitHold } from "@domain/engine"
import { ghCli, type GitHub } from "@server/engine-queue/github.ts"
import { hostLiveRedDeps, liveRedMains } from "@server/engine-queue/live-red-main.ts"
import {
  accountHeld,
  emptyParkHeld,
  groupHeld,
  HOLD_UNTIL_UNPAUSED,
  projectHeld,
  projectStopped,
} from "@server/engine-queue/holds.ts"
import { readInputs, readParked, USAGE_MAX_AGE_MS } from "@server/engine-queue/mirror.ts"
import { MANUAL_CHILDREN } from "@server/engine-queue/manual-children.ts"
import { unreadClosing } from "@server/engine-queue/overlap.ts"
import {
  anotherRunWorks,
  DecisionKind,
  MERGING,
  notRegistered,
  oldQueueHolds,
  QueueStatus,
  RED_MAIN_KINDS,
  RELEASE_KINDS,
  RELEASING,
  waitsInQueue,
  WATCHING,
} from "@server/engine-queue/queue.ts"
import type { LoadSignals } from "@server/engine-queue/load-hold.ts"
import { AFTER_MERGE, RELEASE_RECORDED, RELEASE_STOPPED } from "@server/engine-queue/landed.ts"
import { PLAN_MAX_AGE_MS, PLAN_MIN_GAP_MS } from "@server/engine-queue/plan.ts"
import { leadBriefText, NO_WHY } from "@server/engine-queue/starter.ts"
import { ownInputs } from "@server/engine-queue/own-settings.ts"
import { readPriorities } from "@server/engine-settings/priorities.ts"
import { NO_FOCUS } from "@server/engine-queue/stops.ts"
import {
  claimParked,
  claimPlan,
  readBriefItem,
  saveRedStreaks,
} from "@server/engine-queue/store.ts"
import { STALE_NOTE, tick, type TickResult, UNREAD_PULLS } from "@server/engine-queue/tick.ts"
import { type ConditionReads, MAX_WATCH_MS } from "@server/engine-queue/wakes.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { applyMigrations, migrationNames } from "./migrations.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"
import { accountInGroup, engineGroup, onAccount, OTHER_GROUP, otherGroup } from "./engine-groups.ts"

/**
 * The shadow tick (docs/engine-queue.md) on a real Postgres with the mirror's tables and its own,
 * with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

const RED_MAINS_MIGRATION = `2026_12_16_0026_tick_red_mains.sql`
const RELEASES_MIGRATION = `2026_12_16_0028_tick_releases.sql`
const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const SHOP = `acme/shop`

async function withSchema(
  body: (sql: postgres.Sql) => Promise<void>,
  migrations: readonly string[] = migrationNames(),
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_queue_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql, migrations)
    // A gate sweep that just ran, so a test not about the sweep sees no `gh search prs`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    // A waiting read that just ran, so a test not about it sees no `gh` call from `checkWaiting`.
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** Registers `repo` on `personal` with a lead limit of `leads`, as the mirror copies it. */
async function project(sql: postgres.Sql, repo: string, leads: number, position = 0) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, ${position})`
  await onAccount(sql, name, `personal`)
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES (${name}, ${leads}, ${NOW})`
}

const meta = (sql: postgres.Sql, key: string, value: string) =>
  sql`INSERT INTO engine_meta (key, value) VALUES (${key}, ${value})`

/**
 * The new engine's own usage reading of `account` (`personal` by default), which the host also
 * has a sign-in for: by default low, and taken a minute before {@link NOW}.
 */
async function ownUsage(
  sql: postgres.Sql,
  over: { session?: number; weekly?: number; readAt?: Date; account?: string } = {},
) {
  const account = over.account ?? `personal`
  await signedIn(sql, account)
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES (${account}, ${over.session ?? 10}, ${over.weekly ?? 10},
      ${over.readAt ?? new Date(NOW.getTime() - 60_000)})`
}

/** Records that the host has a token file for `account`, as the dispatcher does. */
const signedIn = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_accounts (account) VALUES (${account}) ON CONFLICT DO NOTHING`

/**
 * Records that the old engine just gave `repo`'s planning run its issues 1 to 100, so no test that
 * is not about planning decides a planning run.
 */
const planned = (sql: postgres.Sql, repo = SHOP) =>
  meta(
    sql,
    `planner_input:${repo}`,
    JSON.stringify({
      at: NOW.toISOString(),
      refs: Array.from({ length: 100 }, (_, i) => `${repo}#${i + 1}`),
    }),
  )

/** Adds a run of the old engine, running unless `status` says otherwise. */
async function run(
  sql: postgres.Sql,
  over: { mode?: number; issue?: string | null; cost?: number; status?: string; at?: Date } = {},
) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, cost_micros, project)
    VALUES (${uuidV7()}, 'tick', ${over.mode ?? 3}, 'opus', 'medium', '/home/u/sync/code',
      ${over.issue ?? null}, 600, 1000000, 10, '[]', ${over.at ?? NOW},
      ${over.status ?? `running`}, ${over.cost ?? null}, 'shop')`
}

/** Adds a lead run of the old engine that ended parked, with `over` laid over a continuable one. */
async function parked(
  sql: postgres.Sql,
  over: {
    id?: string
    name?: string
    mode?: number
    issue?: string | null
    cwd?: string
    parent?: string | null
    status?: string
    result?: unknown
    at?: Date
  } = {},
): Promise<string> {
  const id = over.id ?? uuidV7()
  const result = over.result === undefined ? { handoff: `Next: open the PR.` } : over.result
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, parent, issue,
      deadline_sec, budget_micros, max_turns, allow, started_at, status, result)
    VALUES (${id}, ${over.name ?? `lead`}, ${over.mode ?? 3}, 'opus', 'medium',
      ${over.cwd ?? `/home/u/sync/code/worktrees/shop/feat/x`}, ${over.parent ?? null},
      ${over.issue ?? null}, 7200, 20000000, 300, '[]', ${over.at ?? NOW},
      ${over.status ?? `parked`}, ${result === null ? null : sql.json(result as never)})`
  return id
}

/** Adds an event of the old engine to run `id`. */
let rowid = 0
const event = (sql: postgres.Sql, id: string, kind: string, detail = `x`) =>
  sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
    VALUES (${++rowid}, ${id}, ${NOW}, ${kind}, ${detail})`

/** The fake `gh` with `issues` open in acme/shop, viewable, and empty tooling repositories. */
function github(...issues: ReturnType<typeof issue>[]): FakeGh {
  const fake = fakeGh()
  fake.issues.set(SHOP, issues)
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  for (const each of issues) fake.views.set(`${SHOP}#${each.number}`, fake.view(each, SHOP))
  return fake
}

const deps = (
  sql: postgres.Sql,
  fake: FakeGh,
  load: LoadSignals = signals(),
  reads: ConditionReads = conditions(),
) => ({
  sql,
  github: ghCli(fake.exec),
  now: () => NOW,
  signals: load,
  conditions: reads,
  scan: () => Promise.resolve(true),
})

async function decisions(sql: postgres.Sql) {
  return await sql`SELECT kind, issue, project, reason, rank, waits_on FROM tick_decisions
    ORDER BY id`
}

async function items(sql: postgres.Sql) {
  return await sql`SELECT issue, status, reason, rank, source, waits_on FROM queue_items
    ORDER BY issue`
}

Deno.test(`each stop records one stopped row, asks GitHub nothing and builds no queue`, async () => {
  const cases: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
    [`paused: owner away`, (sql) => meta(sql, `paused`, `owner away`)],
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
    [
      `no registered project has a lead limit above 0; set one on the dashboard`,
      (sql) => sql`UPDATE engine_project_limits SET max_leads = 0`,
    ],
  ]
  for (const [reason, arrange] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      await arrange(sql)
      const fake = github(issue(1, [`p1-critical`]))
      const result = await tick(deps(sql, fake))
      expect(result?.decisions.length).toBe(1)
      expect(await decisions(sql)).toEqual([{
        kind: DecisionKind.Stopped,
        issue: null,
        project: null,
        reason,
        rank: null,
        waits_on: [],
      }])
      expect(fake.calls).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`today's spend over the old engine's budget and its fresh usage at 99% stop nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `daily_budget_usd`, `5`)
    await run(sql, { mode: 1, status: `done`, cost: 9_000_000 })
    await meta(
      sql,
      `usage_cache`,
      JSON.stringify({ at: NOW.getTime() - 60_000, usage: { session: 99, weekly: 99 } }),
    )
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect(result?.decisions.map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`each queued item is skipped, dropped, waiting or would start, by rank`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#9` })
    const p1 = (n: number) => issue(n, [`p1-critical`])
    const fake = github(p1(1), p1(2), p1(3), p1(4), p1(5), p1(6), p1(7), p1(8), p1(9), p1(10))
    // 1 waits on an open issue in another repository; 2 is closed; 3 is gone.
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`${SHOP}#2`, { ...fake.view(p1(2), SHOP), state: `CLOSED` })
    fake.views.delete(`${SHOP}#3`)
    // 4: what blocks it is unreadable. 5 needs 11 first, open. 6 lost its claim to candidacy.
    fake.raw.set(`api repos/${SHOP}/issues/4/dependencies/blocked_by?per_page=100`, `oops`)
    fake.views.set(`${SHOP}#5`, { ...fake.view(p1(5), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    fake.views.set(`${SHOP}#6`, fake.view(issue(6, [`p1-critical`, `in-progress`]), SHOP))
    const result = await tick(deps(sql, fake))
    // 1 waits from the plan on, so the pass never reaches it; 4's unreadable list keeps it queued.
    expect(result?.lines).toContain(`${SHOP}#1 waits: blocked by acme/seed#4`)
    expect(result?.decisions.length).toBe(10)
    const rows = await decisions(sql)
    const row = (kind: DecisionKind, n: number, reason: string, waitsOn: string[] = []) => ({
      kind,
      issue: `${SHOP}#${n}`,
      project: `shop`,
      reason,
      rank: n,
      waits_on: waitsOn,
    })
    expect(rows).toEqual([
      row(DecisionKind.Skipped, 1, `it waits in the new queue on acme/seed#4`),
      row(DecisionKind.Dropped, 2, `closed`),
      row(DecisionKind.Skipped, 3, `gh could not read it`),
      row(DecisionKind.Skipped, 4, `gh could not read what blocks it`),
      row(DecisionKind.Waiting, 5, `blocked by acme/shop#11`, [`acme/shop#11`]),
      row(DecisionKind.Dropped, 6, `no longer a candidate`),
      row(DecisionKind.WouldStart, 7, `next in the queue: p1`),
      row(DecisionKind.WouldStart, 8, `next in the queue: p1`),
      row(DecisionKind.Skipped, 9, `shop has 2 of 2 lead runs`),
      row(DecisionKind.Skipped, 10, `shop has 2 of 2 lead runs`),
    ])
    const queue = await items(sql)
    expect(queue.map((q) => [q.issue, q.status])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting],
      [`${SHOP}#10`, QueueStatus.Queued],
      [`${SHOP}#2`, QueueStatus.Dropped],
      [`${SHOP}#3`, QueueStatus.Queued],
      [`${SHOP}#4`, QueueStatus.Queued],
      [`${SHOP}#5`, QueueStatus.Waiting],
      [`${SHOP}#6`, QueueStatus.Dropped],
      [`${SHOP}#7`, QueueStatus.Queued],
      [`${SHOP}#8`, QueueStatus.Queued],
      [`${SHOP}#9`, QueueStatus.Queued],
    ])
  })
})

Deno.test(`an issue another run works on is skipped, and a pass that starts nothing says so`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await run(sql, { mode: 1, issue: `${SHOP}#1` })
    await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Skipped, `another run works on acme/shop#1`],
      [DecisionKind.Stopped, `1 queued item(s) skipped, none started`],
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await tick(deps(sql, github()))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Stopped, `no queued item`],
    ])
  })
})

Deno.test(`an issue whose closing PR a run works on is skipped, and a failed read skips it too`, async () => {
  const closing = [{ number: 1, repository: { name: `shop`, owner: { login: `acme` } } }]
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#12` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.closing.set(`${SHOP}#12`, closing)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      anotherRunWorks(`${SHOP}#12`),
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#12` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.closing.set(`${SHOP}#12`, closing)
    fake.failing.add(`${SHOP}#12`)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      unreadClosing(`${SHOP}#12`),
    ])
  })
})

Deno.test(`an item naming over 50 issues it needs first is skipped without asking about each`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const needs = Array.from({ length: 51 }, (_, i) => `#${i + 100}`).join(` `)
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: ${needs}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      `it names 51 issues it needs first, over 50`,
    ])
    expect(fake.calls.filter((argv) => argv.includes(`state,url`))).toEqual([])
  })
})

Deno.test(`an issue under its repository's new name is queued once, under the registered name`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // GitHub renamed shop to store. A stale row holds shop#2 under the new name, and shop#1 needs
    // it first under that name too.
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, 'acme/store#2', 'store', 't', 'p1', 2, ${QueueStatus.Queued}, ${NOW},
        ${NOW})`
    const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
    fake.renames.set(SHOP, `acme/store`)
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: acme/store#2`,
    })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`renamed acme/store#2 to ${SHOP}#2`)
    expect((await items(sql)).map((row) => row.issue)).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    const rows = await decisions(sql)
    expect(rows.filter((row) => row.issue === `${SHOP}#1`).map((row) => row.waits_on)).toEqual([
      [`${SHOP}#2`],
    ])
    expect(rows.filter((row) => !String(row.issue).startsWith(`${SHOP}#`))).toEqual([])
  })
})

Deno.test(`an item whose "Needs first" issue cannot be read is skipped, never started`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
    // 1 needs 11, whose read fails; 2 needs 12, which is closed.
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: #11`,
    })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    fake.failing.add(`${SHOP}#11`)
    fake.views.set(`${SHOP}#2`, {
      ...fake.view(issue(2, [`p1-critical`]), SHOP),
      body: `Needs first: #12`,
    })
    fake.views.set(`${SHOP}#12`, { ...fake.view(issue(12), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake))
    const rows = (await decisions(sql)).filter((d) => String(d.issue).startsWith(`${SHOP}#`))
    expect(rows.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
    expect(rows[0].reason).toBe(`gh could not read ${SHOP}#11`)
  })
})

Deno.test(`an item whose "Needs first" names its open parent epic is not held by it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: #50`,
    })
    fake.views.set(`${SHOP}#50`, fake.view(issue(50, [`epic`]), SHOP))
    fake.parents.set(`${SHOP}#1`, {
      number: 50,
      state: `open`,
      repository_url: `https://api.github.com/repos/${SHOP}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.waits_on])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, []],
    ])
  })
})

/**
 * A queue of the umbrella `#1`, whose task list names `#60` and whose sub-issue is `#61`, each
 * open with `labels`, or closed when `labels` is `null`.
 */
async function umbrella(sql: postgres.Sql, labels60: string[] | null, labels61: string[] | null) {
  await project(sql, SHOP, 1)
  const fake = github(issue(1, [`p1-critical`]))
  fake.views.set(`${SHOP}#1`, {
    ...fake.view(issue(1, [`p1-critical`]), SHOP),
    body: `## Children\n\n- [ ] #60 Home (screen demo)\n\nDone when #70 is fixed.`,
  })
  fake.views.set(`${SHOP}#60`, {
    ...fake.view(issue(60, labels60 ?? [`manual`]), SHOP),
    state: labels60 ? `OPEN` : `CLOSED`,
  })
  fake.subIssues.set(`${SHOP}#1`, [{
    number: 61,
    state: labels61 ? `open` : `closed`,
    repository_url: `https://api.github.com/repos/${SHOP}`,
    labels: (labels61 ?? []).map((name) => ({ name })),
  }])
  await tick(deps(sql, fake))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])
}

Deno.test(`an umbrella whose open children are all manual waits, naming them`, async () => {
  await withSchema(async (sql) => {
    expect(await umbrella(sql, [`manual`], [`manual`, `p2`])).toEqual([
      [
        DecisionKind.Waiting,
        `${SHOP}#1`,
        `${MANUAL_CHILDREN}${SHOP}#60, ${SHOP}#61`,
        [`${SHOP}#60`, `${SHOP}#61`],
      ],
      // Nothing else is queued, so the pass stops after it.
      [DecisionKind.Stopped, null, `no queued item`, []],
    ])
  })
})

Deno.test(`an umbrella with an open child without manual would start`, async () => {
  await withSchema(async (sql) => {
    const rows = await umbrella(sql, [`manual`], [`p2`])
    expect(rows.map(([kind, issue]) => [kind, issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
  })
})

Deno.test(`an umbrella with no open children would start as before`, async () => {
  await withSchema(async (sql) => {
    const rows = await umbrella(sql, null, null)
    expect(rows.map(([kind, issue]) => [kind, issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
  })
})

/** The owner's open pull request `acme/shop#20`, updated a day before `NOW`, closing `#99`. */
const OPEN_PULL = {
  state: `OPEN`,
  author: { login: `acme` },
  updatedAt: `2026-11-11T05:00:00Z`,
  closingIssuesReferences: { nodes: [{ number: 99, repository: { nameWithOwner: SHOP } }] },
}

/** Whether `argv` is the start check's read of the pull requests an item names. */
const readsNamedPulls = (argv: string[]) => argv.some((arg) => arg.includes(`p0: repository(`))

Deno.test(`an item naming the owner's fresh open PR waits on it and is queued again once it merges`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Base PR: #20`,
    })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    // The wake reads the waited-on ref with `issueOrPullRequest`, answered from `views`.
    fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])[0]).toEqual(
      [DecisionKind.Waiting, `${SHOP}#1`, `blocked by ${SHOP}#20`, [`${SHOP}#20`]],
    )
    fake.views.set(`${SHOP}#20`, { ...fake.view(issue(20), SHOP), state: `MERGED` })
    fake.namedPulls.set(`${SHOP}#20`, { ...OPEN_PULL, state: `MERGED` })
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, []],
    ])
  })
})

Deno.test(`an item waiting on the owner's open PR is queued again and starts once the PR is 8 days untouched`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Base PR: #20`,
    })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#20`]],
    ])
    // The PR stays open, last updated a day before `NOW`, and the clock moves 8 days.
    const later = new Date(NOW.getTime() + 8 * 86_400_000)
    await tick({ ...deps(sql, fake), now: () => later })
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, []],
    ])
    expect((await decisions(sql)).filter((d) => d.issue === `${SHOP}#1`).map((d) => d.kind).at(-1))
      .toBe(DecisionKind.WouldStart)
  })
})

Deno.test(`an item naming no issue or pull request makes no read of named pull requests`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
    expect(fake.calls.filter(readsNamedPulls)).toEqual([])
  })
})

Deno.test(`an item whose named pull requests gh cannot read is skipped with a reason`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, { ...fake.view(issue(1, [`p1-critical`]), SHOP), body: `See #20` })
    fake.failing.add(`${SHOP}#20`)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      UNREAD_PULLS,
    ])
  })
})

Deno.test(`the queue keeps its order until the old engine would plan again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // A is queued; the older X loses `needs-decision` after the plan.
    const a = issue(5)
    const fake = github(a, issue(1, [`needs-decision`]))
    const first = await tick(deps(sql, fake))
    expect(first?.lines).toEqual([`planned 1 item(s): no queued item`])
    const raised = issue(1)
    fake.issues.set(SHOP, [a, raised])
    fake.views.set(`${SHOP}#1`, fake.view(raised, SHOP))
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#5`],
    ])
    expect(second?.lines).toEqual([])
    // A new p1-critical issue plans again, and the freed X joins the plan with it.
    const urgent = issue(9, [`p1-critical`])
    fake.issues.set(SHOP, [a, raised, urgent])
    fake.views.set(`${SHOP}#9`, fake.view(urgent, SHOP))
    const third = await tick(deps(sql, fake))
    expect(third?.lines).toEqual([`planned 3 item(s): the p1-critical or tooling issues changed`])
    expect(third?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#9`],
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SHOP}#5`],
    ])
    expect(await sql`SELECT planned_at FROM queue_plan`).toEqual([{ planned_at: NOW }])
  })
})

Deno.test(`p2-high fixes in acme/dotfiles and acme/ringmaster are queued as tooling`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github()
    fake.issues.set(`acme/dotfiles`, [issue(2, [`p2-high`])])
    fake.issues.set(`acme/ringmaster`, [issue(3, [`p2-high`])])
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.source])).toEqual([
      [`acme/dotfiles#2`, `tooling`],
      [`acme/ringmaster#3`, `tooling`],
    ])
  })
})

/** acme/shop with milestone `Now` (#1, and #3 at `p1-tooling`) and #2 at `p1-tooling`. */
function withMilestone(): FakeGh {
  const fake = github(
    issue(1, [], `Now`),
    issue(2, [`p1-tooling`]),
    issue(3, [`p1-tooling`], `Now`),
  )
  fake.milestones.set(SHOP, [{
    number: 1,
    title: `Now`,
    due_on: null,
    open_issues: 1,
    closed_issues: 0,
  }])
  return fake
}

Deno.test(`a p1-tooling item waits while its project's milestone has work, unless it is in it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await tick(deps(sql, withMilestone()))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#2`, `tooling waits while acme/shop#3 is open`],
      [DecisionKind.WouldStart, `${SHOP}#3`, `next in the queue: milestone:Now`],
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: milestone:Now`],
    ])
  })
})

Deno.test(`a milestone issue the old engine finished holds no tooling, one it claims does`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const fake = github(issue(2, [`p1-tooling`]))
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
        updated_at) VALUES (${`${SHOP}#3`}, 't', 'milestone:Now', 1, 'done', ${uuidV7()},
        ${NOW}, ${NOW})`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at) VALUES (${uuidV7()}, ${`${SHOP}#3`}, 'shop', 't', 'milestone:Now', 1,
        ${QueueStatus.Dropped}, ${NOW}, ${NOW})`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
    await sql`UPDATE engine_queue SET status = 'claimed'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#2`, `tooling waits while acme/shop#3 is open`],
    )
  })
})

Deno.test(`a held tooling item gives the milestone as its reason even with no lead slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await run(sql)
    await tick(deps(sql, withMilestone()))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#2`, `tooling waits while acme/shop#3 is open`],
    )
  })
})

Deno.test(`a would-start fills the ceiling and the pass stops there`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await meta(sql, `max_leads`, `1`)
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an exclusive item holds its project: the next item is skipped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await tick(deps(sql, github(issue(1, [`p1-critical`, `exclusive`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop runs alone: acme/shop#1`],
    ])
  })
})

/** Adds an item of the old engine's queue on `ref`, `queued` unless `status` says otherwise. */
const oldItem = (
  sql: postgres.Sql,
  ref: string,
  over: {
    status?: string
    merges?: unknown
    waitsOn?: string[]
    handoff?: string
    watches?: unknown
    rank?: number
    mergeAfter?: boolean
    mergeStopped?: boolean
    source?: string
  } = {},
) =>
  sql`INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at, merges,
      waits_on, handoff, watches, merge_after, merge_stopped)
    VALUES (${ref}, 't', ${over.source ?? `p1`}, ${over.rank ?? 1}, ${over.status ?? `queued`},
      ${NOW}, ${NOW},
      ${over.merges === undefined ? null : sql.json(over.merges as never)},
      ${over.waitsOn === undefined ? null : sql.json(over.waitsOn)}, ${over.handoff ?? null},
      ${over.watches === undefined ? null : sql.json(over.watches as never)},
      ${over.mergeAfter ?? false}, ${over.mergeStopped ?? false})`

Deno.test(`an item the old tick merges in code is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an item the old tick merges in code is skipped before a full ceiling ends the pass`, async () => {
  await withSchema(async (sql) => {
    // No planning input: the planning run takes the only slot under the ceiling.
    await project(sql, SHOP, 5)
    await meta(sql, `max_leads`, `1`)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldPlan, null, `plan ${SHOP}: 2 candidates`],
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an item whose last run parked with nothing done is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // One empty park after a done run: the done run ends the streak, so the hold is 1 hour.
    // Named `tick`, so no continuation of the park is decided.
    const before = new Date(NOW.getTime() - 30 * 60_000)
    await parked(sql, { name: `tick`, issue: `${SHOP}#1`, at: before })
    await parked(sql, {
      name: `tick`,
      issue: `${SHOP}#1`,
      status: `done`,
      at: new Date(before.getTime() - 60_000),
    })
    // A park with a PR on issue 2 holds nothing.
    await parked(sql, { issue: `${SHOP}#2`, at: before, result: { prs: [`acme/shop#9`] } })
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1), p1(2))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [
        DecisionKind.Skipped,
        `${SHOP}#1`,
        emptyParkHeld(new Date(before.getTime() + 3600_000)),
      ],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an item of an idle-held project is skipped; another project's hold or an ended one is not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await meta(sql, `idle_hold:seed`, HOLD_UNTIL_UNPAUSED)
    await meta(sql, `idle_hold:shop`, new Date(NOW.getTime() - 1).toISOString())
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
    await sql`UPDATE engine_meta SET value = ${HOLD_UNTIL_UNPAUSED} WHERE key = 'idle_hold:shop'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, github(p1(1))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, projectHeld(HOLD_UNTIL_UNPAUSED)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`the inputs hold each issue's last six ended runs, newest first, and each idle hold`, async () => {
  await withSchema(async (sql) => {
    const ref = `${SHOP}#1`
    for (let n = 0; n < 7; n++) {
      await parked(sql, { issue: ref, at: new Date(NOW.getTime() - n * 60_000) })
    }
    await parked(sql, { issue: ref, status: `running`, at: new Date(NOW.getTime() + 60_000) })
    await parked(sql, { issue: `${SHOP}#2`, result: null })
    await meta(sql, `idle_hold:seed`, HOLD_UNTIL_UNPAUSED)
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    const runs = inputs.endedRuns.get(ref)!
    expect(runs.map((run) => run.startedAt.getTime())).toEqual(
      [0, 1, 2, 3, 4, 5].map((n) => NOW.getTime() - n * 60_000),
    )
    expect(runs[0]).toEqual({
      status: `parked`,
      startedAt: NOW,
      endedAt: null,
      result: { handoff: `Next: open the PR.` },
    })
    expect(inputs.endedRuns.get(`${SHOP}#2`)?.[0].result).toBe(null)
    expect(inputs.idleHolds).toEqual(new Map([[`seed`, HOLD_UNTIL_UNPAUSED]]))
  })
})

Deno.test(`an item the old queue holds done, blocked or waiting is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `done` })
    await oldItem(sql, `${SHOP}#2`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting` })
    await oldItem(sql, `${SHOP}#4`)
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1), p1(2), p1(3), p1(4), p1(5))))
    // 4's old row is queued and 5 has none: both take the project's two slots.
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`done`)],
      [DecisionKind.Skipped, `${SHOP}#2`, oldQueueHolds(`blocked`)],
      [DecisionKind.Skipped, `${SHOP}#3`, oldQueueHolds(`waiting`)],
      [DecisionKind.WouldStart, `${SHOP}#4`, `next in the queue: p1`],
      [DecisionKind.WouldStart, `${SHOP}#5`, `next in the queue: p1`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status])).toEqual(
      [1, 2, 3, 4, 5].map((n) => [`${SHOP}#${n}`, QueueStatus.Queued]),
    )
  })
})

/**
 * The decisions of one tick with shop at one lead, issue 1 planned and the old queue holding it
 * `waiting` on `acme/seed#4`, whose state is `seed4`; `edited` moves issue 1's `updatedAt` past
 * the old row's `updated_at`.
 */
async function oldWaiting(sql: postgres.Sql, seed4: `OPEN` | `CLOSED`, edited = false) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
  const one = issue(1, [`p1-critical`])
  const fake = github(edited ? { ...one, updatedAt: `2026-11-12T05:01:00Z` } : one)
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: seed4 })
  await tick(deps(sql, fake))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])
}

Deno.test(`an old waiting item whose issue changed since its row is not skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `OPEN`, true)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an old waiting item whose blocker closed is not skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `CLOSED`)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an old waiting item, unchanged, with an open blocker is skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `OPEN`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`the inputs hold each old item done, blocked or waiting with its status, no other`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`)
    await oldItem(sql, `${SHOP}#4`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#5`, { status: `claimed` })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    const held = (n: number, status: string, waitsOn: string[] = []) =>
      [`${SHOP}#${n}`, {
        issue: `${SHOP}#${n}`,
        title: `t`,
        source: `p1`,
        rank: 1,
        status,
        reason: null,
        updatedAt: NOW,
        waitsOn,
      }] as const
    expect(inputs.held).toEqual(
      new Map([held(1, `waiting`, [`acme/seed#4`]), held(2, `done`), held(4, `blocked`)]),
    )
    expect(inputs.blockedOrDone).toEqual([`${SHOP}#2`, `${SHOP}#4`])
  })
})

/** Shop's issue 9, which other items wait on, `OPEN` or `CLOSED`. */
const BLOCKER = `${SHOP}#9`

/** Shop live at `leads` with own usage; answers a fake `gh` with `issues` open and 9 in `state`. */
async function liveShopWith(sql: postgres.Sql, leads = 1) {
  await liveShop(sql, leads)
  await ownUsage(sql)
  return (state: `OPEN` | `CLOSED`, ...issues: ReturnType<typeof issue>[]) => {
    const fake = github(...issues)
    fake.views.set(BLOCKER, { ...fake.view(issue(9), SHOP), state })
    return fake
  }
}

/** Adds `ref`'s new queue row, waiting on `waitsOn`. */
const ownWaiting = (sql: postgres.Sql, ref: string, waitsOn: string[]) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'p1', 1,
      ${QueueStatus.Waiting}, ${waitsOn}::text[], ${NOW}, ${NOW})`

Deno.test(`a live project's old waiting item waits in the new queue and starts when its blocker closes`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [BLOCKER] })
    const first = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(first?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([BLOCKER])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting, [BLOCKER]],
    ])
    const second = await tick(deps(sql, gh(`CLOSED`, P1(1))))
    expect(rowsOf(second?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's old blocked, done and waiting items are carried once, never skipped as old holds`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql, 2)
    await oldItem(sql, `${SHOP}#1`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting`, waitsOn: [BLOCKER] })
    const open = () => gh(`OPEN`, P1(1), P1(2), P1(3), P1(4))
    const result = await tick(deps(sql, open()))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#3`, waitsInQueue([BLOCKER])],
      [DecisionKind.Start, `${SHOP}#4`, `next in the queue: p1`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Blocked, `carried from the old queue, blocked`],
      [`${SHOP}#2`, QueueStatus.Done, `carried from the old queue, done`],
      [`${SHOP}#3`, QueueStatus.Waiting, `carried from the old queue, waiting`],
      [`${SHOP}#4`, QueueStatus.Queued, null],
    ])
    // An answer queues 1 again: its old row still says blocked, and no later pass carries it.
    await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}, reason = NULL
      WHERE issue = ${`${SHOP}#1`}`
    const again = await tick(deps(sql, open()))
    expect(rowsOf(again?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#3`, waitsInQueue([BLOCKER])],
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Start, `${SHOP}#4`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's item waiting on a JSR version in the new queue only is woken when it is published`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1)), signals(), published))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `woken: ${JSR} is published`],
    ])
  })
})

Deno.test(`a live project's JSR wake bumps its pins before the requeue, and its reason says so`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR])
    const asked: [string, readonly string[]][] = []
    const pins = (issue: string, refs: readonly string[]) => {
      asked.push([issue, refs])
      return Promise.resolve(`The tick bumped it.`)
    }
    const result = await tick({ ...deps(sql, gh(`OPEN`, P1(1)), signals(), published), pins })
    expect(asked).toEqual([[`${SHOP}#1`, [JSR]]])
    expect(result?.lines).toContain(`pin bump of ${SHOP}#1: The tick bumped it.`)
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `woken: ${JSR} is published`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, `${JSR} is published. The tick bumped it.`],
    ])
  })
})

Deno.test(`a live project's frozen old wait no longer wakes its item`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    // Carried already; since then the new queue put 1 waiting on an open issue of its own.
    await sql`UPDATE queue_projects SET holds_carried_at = ${NOW}`
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`not before 2026-11-01`] })
    await ownWaiting(sql, `${SHOP}#1`, [BLOCKER])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([BLOCKER])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a waiting item that names nothing it waits on is skipped until its issue changes or for 24 hours`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [
        DecisionKind.Skipped,
        `${SHOP}#1`,
        `it waits in the new queue until its issue changes or for 24 hours: ` +
        `it names nothing it waits on`,
      ],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`waiting items on a wait cycle are skipped with the cycle in their reason`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [`${SHOP}#2`])
    await ownWaiting(sql, `${SHOP}#2`, [`${SHOP}#1`])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1), P1(2))))
    const cycle = (a: number, b: number) =>
      `; a wait cycle holds it: ${SHOP}#${a} → ${SHOP}#${b} → ${SHOP}#${a}`
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `${waitsInQueue([`${SHOP}#2`])}${cycle(1, 2)}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `${waitsInQueue([`${SHOP}#1`])}${cycle(2, 1)}`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a waiting item's skip names every wait in stored order, a JSR version included`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR, BLOCKER])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `it waits in the new queue on ${JSR}, ${BLOCKER}`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a live project's item whose old row still merges a PR is started, not skipped as merging`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's old pipeline watch neither wakes nor holds its item`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    // An empty list counts as passed: a shadow project's item wakes on it (see below).
    await oldItem(sql, `${SHOP}#1`, { watches: [] })
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
    expect(result?.lines.filter((line) => line.startsWith(`pipeline watch`))).toEqual([])
  })
})

Deno.test(`the inputs name only queued old items with a PR to merge`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 1 } })
    await oldItem(sql, `${SHOP}#2`, { status: `waiting`, merges: { pr: 2 } })
    await oldItem(sql, `${SHOP}#3`)
    await oldItem(sql, `${SHOP}#4`, { merges: { pr: 4 } })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.merging).toEqual([`${SHOP}#1`, `${SHOP}#4`])
  })
})

Deno.test(`old items blocked, done or claimed settle their milestone, so the plan reaches the backlog`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting` })
    await oldItem(sql, `${SHOP}#5`, { status: `claimed` })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.blockedOrDone).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    expect(inputs.taken).toEqual([`${SHOP}#5`])
    const fake = github(issue(1, [], `Now`), issue(2, [], `Now`), issue(5, [], `Now`), issue(4))
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    const result = await tick(deps(sql, fake))
    expect(result?.lines[0]).toBe(`planned 1 item(s): no queued item`)
    expect((await items(sql)).map((row) => [row.issue, row.source])).toEqual([
      [`${SHOP}#4`, `backlog`],
    ])
  })
})

Deno.test(`in a full project, a blocked item waits from its plan on and its blocker elsewhere would start first`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, SEED, 1, 1)
    await planned(sql)
    await planned(sql, SEED)
    await run(sql)
    const fake = github(issue(1, [`p1-critical`]), issue(2))
    fake.issues.set(SEED, [])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`p4-low`]), `acme/seed`))
    const first = await tick(deps(sql, fake))
    expect(first?.lines).toEqual([
      `planned 2 item(s): no queued item`,
      `${SHOP}#1 waits: blocked by acme/seed#4`,
      `queued acme/seed#4 first: acme/shop#1 waits on it`,
    ])
    expect(first?.decisions.map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [
        DecisionKind.WouldStart,
        `acme/seed#4`,
        `acme/shop#1 waits on it; it runs outside its project's lead limit`,
      ],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    expect((await items(sql)).find((row) => row.issue === `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`acme/seed#4`],
    })
  })
})

Deno.test(`the tick never runs anything but gh, in shadow mode or off it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await project(sql, `acme/seed`, 2, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    const runs = await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Start, `acme/seed#2`, `next in the queue: p1`],
    ])
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`).toEqual(runs)
  })
})

const SEED = `acme/seed`

/**
 * One tick under a ceiling of 1, with shop registered, its #1 blocked by seed#4 (queued first as
 * its blocker) and its #2 next; `arrange` registers seed or not. Answers each item's decision.
 */
async function seedBlocks(sql: postgres.Sql, arrange: (fake: FakeGh) => Promise<unknown>) {
  await project(sql, SHOP, 5)
  await planned(sql)
  await meta(sql, `max_leads`, `1`)
  const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/${SEED}` },
  ])
  fake.views.set(`${SEED}#4`, fake.view(issue(4, [`p4-low`]), SEED))
  await arrange(fake)
  await tick(deps(sql, fake))
  return (await decisions(sql)).filter((d) => d.issue !== null).map((d) => [
    d.kind,
    d.issue,
    ...d.kind === DecisionKind.Skipped && d.issue !== `${SHOP}#1` ? [d.reason] : [],
  ])
}

Deno.test(`an item of a project live in queue_projects starts`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async (fake) => {
        await project(sql, SEED, 2, 1)
        await sql`INSERT INTO queue_projects (project, shadow, updated_at)
          VALUES ('seed', FALSE, ${NOW})`
        await ownUsage(sql)
        fake.issues.set(SEED, [])
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Start, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of a project only queue_projects holds, in shadow mode, would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, () =>
        sql`INSERT INTO queue_projects (project, shadow, updated_at)
          VALUES ('seed', TRUE, ${NOW})`),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of a project only engine_projects holds would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async (fake) => {
        await project(sql, SEED, 2, 1)
        fake.issues.set(SEED, [])
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of a project only projects_added holds would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async () => {
        await sql`INSERT INTO projects_added (name, repo) VALUES ('seed', ${SEED})`
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of an unregistered project is skipped and takes no slot under the ceiling`, async () => {
  await withSchema(async (sql) => {
    expect(await seedBlocks(sql, () => Promise.resolve())).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`an item of an unregistered project is skipped even when it finishes a merge`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, () => oldItem(sql, `${SEED}#4`, { merges: { pr: 12 } })),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`an item of an unregistered project is skipped even when it holds a handoff`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, () => oldItem(sql, `${SEED}#4`, { handoff: `Next: open the PR.` })),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a start takes its project's lead slot, so the next item waits for one`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const result = await tick(
      deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))),
    )
    const rows = (result?.decisions ?? []).filter((d) => d.issue !== null)
    expect(rows.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a gh list that fails or answers bad JSON fails the tick and writes nothing`, async () => {
  for (const raw of [null, `<html>rate limited</html>`]) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      const fake = github(issue(1, [`p1-critical`]))
      if (raw === null) fake.failing.add(SHOP)
      else fake.raw.set(`issue list -R ${SHOP}`, raw)
      const outcome = await main([], deps(sql, fake))
      expect(outcome.code).toBe(1)
      expect(outcome.body.success).toBe(false)
      expect(await decisions(sql)).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`a planner order that is no list of refs fails the tick and writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `planner_order:${SHOP}`, `{"not": "a list"}`)
    const outcome = await main([], deps(sql, github(issue(1, [`p1-critical`]))))
    expect(outcome).toEqual({
      code: 1,
      body: {
        success: false,
        error: `engine_meta planner_order:acme/shop is no list of owner/repo#n`,
      },
    })
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`a tick another tick holds back writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('engine-queue-tick:' || current_schema()))`
      expect(await main([], deps(sql, fake))).toEqual({
        code: 0,
        body: { success: true, output: { skipped: `another tick runs` } },
      })
    })
    expect(fake.calls).toEqual([])
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`the dry run prints the tick's decisions and keeps nothing, in the database or on GitHub`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const dry = await main([`--dry-run`], deps(sql, fake))
    expect(dry.code).toBe(0)
    expect(fake.calls.filter((argv) => !isRead(argv))).toEqual([])
    expect(await decisions(sql)).toEqual([])
    expect(await items(sql)).toEqual([])
    const real = await main([], deps(sql, fake))
    const printed = (outcome: typeof real) =>
      outcome.body.success ? (outcome.body.output as { decisions: unknown[] }).decisions : null
    expect(dry.body).toMatchObject({ success: true, output: { dryRun: true } })
    expect(printed(dry)).toEqual(printed(real))
    expect(printed(real)).toMatchObject([{ kind: `would_start`, issue: `${SHOP}#1` }])
    expect((await decisions(sql)).length).toBeGreaterThan(0)
  })
})

Deno.test(`the command refuses any argument but --dry-run and prints its decisions by name`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    expect((await main([`--dry`], deps(sql, fake))).code).toBe(2)
    expect(fake.calls).toEqual([])
    const outcome = await main([], deps(sql, fake))
    expect(outcome.code).toBe(0)
    expect(outcome.body).toMatchObject({
      success: true,
      output: { decisions: [{ kind: `would_start`, issue: `${SHOP}#1` }] },
    })
  })
})

/**
 * A {@link GitHub} port over `fake` that fails the test on a call to any method but the reads the
 * tick makes, and checks every `gh` command it runs is a read: `issue list` or `view`, `pr list`
 * or `view`, `search prs`, or `api` without a method or a field.
 */
function readsOnly(fake: FakeGh): GitHub {
  const github = ghCli(fake.exec)
  const reads = new Set([
    `listIssues`,
    `listMilestones`,
    `viewIssue`,
    `openBlockedBy`,
    `parent`,
    `isOpenIssue`,
    `isOpen`,
    `openPullRequests`,
    `inProgressSince`,
    `claimActivity`,
    `ownOpenPulls`,
    `gateView`,
    `closes`,
    `repoIdentity`,
  ])
  return new Proxy(github, {
    get(target, name) {
      if (!reads.has(String(name))) throw new Error(`the tick called GitHub.${String(name)}`)
      return target[name as keyof GitHub]
    },
  })
}

/** Whether `argv` is a `gh` command that only reads. */
const isRead = (argv: string[]) =>
  argv[0] === `gh` &&
  ([`issue list`, `issue view`, `pr list`, `pr view`, `search prs`].includes(
    argv.slice(1, 3).join(` `),
  ) ||
    argv[1] === `api` &&
      !argv.some((arg) => [`-X`, `--method`, `-f`, `-F`, `--field`, `--raw-field`].includes(arg)))

Deno.test(`a parked run and a repository worth planning are decisions, and nothing starts`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    // A last planning input with an unreadable time counts as none, though it holds every candidate.
    await meta(
      sql,
      `planner_input:${SHOP}`,
      JSON.stringify({ at: `soon`, refs: [`${SHOP}#1`, `${SHOP}#2`] }),
    )
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const fake = github(issue(1), issue(2))
    fake.views.set(`${SHOP}#7`, fake.view(issue(7), SHOP))
    const before = await sql`SELECT
      (SELECT COUNT(*)::INT FROM engine_runs) AS runs,
      (SELECT COUNT(*)::INT FROM engine_events) AS events,
      (SELECT COUNT(*)::INT FROM engine_queue) AS queue,
      (SELECT value FROM engine_meta WHERE key = ${`planner_input:${SHOP}`}) AS input`
    const result = await tick({ ...deps(sql, fake), github: readsOnly(fake) })
    expect((await decisions(sql)).map((d) => [d.kind, d.project, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `shop`, `${SHOP}#7`, `continue parked run ${id}`],
      [DecisionKind.WouldPlan, `shop`, null, `plan ${SHOP}: 2 candidates`],
      [DecisionKind.Skipped, `shop`, `${SHOP}#1`, `shop has 2 of 2 lead runs`],
      [DecisionKind.Skipped, `shop`, `${SHOP}#2`, `shop has 2 of 2 lead runs`],
      [DecisionKind.Stopped, null, null, `2 queued item(s) skipped, none started`],
    ])
    expect(result?.decisions.length).toBe(5)
    expect(fake.calls.filter((argv) => !isRead(argv))).toEqual([])
    expect(
      await sql`SELECT
      (SELECT COUNT(*)::INT FROM engine_runs) AS runs,
      (SELECT COUNT(*)::INT FROM engine_events) AS events,
      (SELECT COUNT(*)::INT FROM engine_queue) AS queue,
      (SELECT value FROM engine_meta WHERE key = ${`planner_input:${SHOP}`}) AS input`,
    )
      .toEqual(before)
    const outcome = await main([], { ...deps(sql, fake), github: readsOnly(fake) })
    const body = outcome.body as { output: { decisions: { kind: string }[] } }
    expect(body.output.decisions.map((d) => d.kind).slice(0, 2)).toEqual([
      `would_continue`,
      `would_plan`,
    ])
  })
})

Deno.test(`only top-level parked lead runs with a handoff, unclaimed, not continued, refused under twice`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
    const later = await parked(sql, { at: at(1) })
    const older = await parked(sql, { at: at(5) })
    const once = await parked(sql, { at: at(3) })
    await event(sql, once, `refused`)
    const twice = await parked(sql)
    await event(sql, twice, `refused`)
    await event(sql, twice, `refused`)
    await event(sql, await parked(sql), `continued`)
    const claimed = await parked(sql)
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
        updated_at) VALUES ('acme/shop#99', 't', 'backlog', 1, 'claimed', ${claimed}, ${NOW},
        ${NOW})`
    await parked(sql, { status: `done` })
    await parked(sql, { mode: 2 })
    await parked(sql, { parent: uuidV7() })
    await parked(sql, { name: `tick` })
    await parked(sql, { result: { handoff: `` } })
    await parked(sql, { result: { summary: `no handoff` } })
    await parked(sql, { result: null })
    const fake = github()
    await tick(deps(sql, fake))
    expect(
      (await decisions(sql)).filter((d) => d.kind === DecisionKind.WouldContinue).map((d) =>
        d.reason
      ),
    ).toEqual([older, once, later].map((id) => `continue parked run ${id}`))
  })
})

Deno.test(`a refused continuation is a skipped row, written nowhere else, and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#7`, { ...fake.view(issue(7), SHOP), author: { login: `x` } })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Skipped, `continue ${id}: acme/shop#7 is not by acme`],
      [DecisionKind.WouldStart, `next in the queue: p1`],
    ])
    expect(await sql`SELECT COUNT(*)::INT AS n FROM engine_events`).toEqual([{ n: 0 }])
  })
})

Deno.test(`a planning run refused for the same reason on two ticks is one skipped row`, async () => {
  await withSchema(async (sql) => {
    // A focus repository the starter refuses as no owner/name: its live plan is refused each tick.
    const repo = `acme/..`
    await project(sql, repo, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('..', FALSE, ${NOW})`
    await ownUsage(sql)
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${repo}, ${NOW})`
    const fake = github()
    fake.issues.set(repo, [issue(1), issue(2)])
    const reason = `planning ${repo}: its repository ${repo} is no owner/name`
    const refusals = async () =>
      (await sql`SELECT project, reason FROM tick_decisions
        WHERE kind = ${DecisionKind.Skipped} AND issue IS NULL AND reason LIKE 'planning %'`)
        .map((row) => [row.project, row.reason])
    await tick(deps(sql, fake))
    expect(await refusals()).toEqual([[`..`, reason]])
    await tick(deps(sql, fake))
    expect(await sql`SELECT COUNT(DISTINCT tick_id)::INT AS n FROM tick_decisions`)
      .toEqual([{ n: 2 }])
    expect(await refusals()).toEqual([[`..`, reason]])
  })
})

Deno.test(`continuations that fill the ceiling end the pass before GitHub is read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await meta(sql, `max_leads`, `1`)
    const id = await parked(sql)
    const fake = github(issue(1, [`p1-critical`]))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${id}`],
      [DecisionKind.Stopped, `1 of 1 lead runs are active overall`],
    ])
    expect(fake.calls).toEqual([])
    expect(await items(sql)).toEqual([])
  })
})

Deno.test(`a parked run continues before the stop for no project with a lead limit`, async () => {
  await withSchema(async (sql) => {
    // oko has a lead limit but is not registered, so it is no focus repository.
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES ('oko', 1, ${NOW})`
    const id = await parked(sql, { cwd: `/home/u/sync/code/oko` })
    const fake = github()
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.project, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `oko`, `continue parked run ${id}`],
      [DecisionKind.Stopped, null, NO_FOCUS],
    ])
    expect(fake.calls).toEqual([])
  })
})

/** A fake `gh` that shows shop's issue 7 by `author` and in `state`. */
function parkedOn(author: string, state = `open`): FakeGh {
  const fake = github()
  fake.views.set(`${SHOP}#7`, { ...fake.view(issue(7), SHOP), author: { login: author } })
  fake.restIssues.set(`${SHOP}#7`, { number: 7, state, repository_url: `x` })
  return fake
}

/** The reasons of the tick's rows about the parked run `id`. */
async function aboutRun(sql: postgres.Sql, id: string) {
  return [...await decisions(sql)].filter((d) => d.reason.includes(id)).map((
    d,
  ) => [d.kind, d.reason])
}

/**
 * The decisions the passes returned about the parked run `id`, for a live project, whose `skipped`
 * ones are no row.
 */
const returnedAbout = (passes: (TickResult | null)[], id: string) =>
  passes.flatMap((pass) => pass?.decisions ?? []).filter((d) => d.reason.includes(id))
    .map((d) => [d.kind, d.reason])

const parkedEvents = (sql: postgres.Sql) =>
  sql`SELECT parked_id, kind, detail FROM tick_parked_events ORDER BY id`

Deno.test(`a live parked run is decided as a continue, and a shadow one only would continue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, id)).toEqual([[DecisionKind.Continue, `continue parked run ${id}`]])
    expect(result?.decisions.find((d) => d.kind === DecisionKind.Continue)?.parked).toBe(id)
    await sql`UPDATE queue_projects SET shadow = TRUE`
    await tick(deps(sql, parkedOn(`acme`)))
    expect((await aboutRun(sql, id)).at(-1)).toEqual([
      DecisionKind.WouldContinue,
      `continue parked run ${id}`,
    ])
  })
})

Deno.test(`a queued item on the issue of a continuation in the same pass is skipped, in any letter case`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await ownUsage(sql)
    // Another case in the owner only: the repository part names the project, shop.
    const ref = `ACME/shop#1`
    const id = await parked(sql, { issue: ref })
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(ref, fake.view(issue(1), SHOP))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toContainEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `another run works on ${ref}`],
    )
    expect(await aboutRun(sql, id)).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${id}`],
    ])
  })
})

Deno.test(`a live project's own planning input holds its next plan until it is 12 hours old`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await ownUsage(sql)
    // The mirrored input is a week old; the starter's own, newer one is the last input.
    await meta(
      sql,
      `planner_input:${SHOP}`,
      JSON.stringify({ at: new Date(NOW.getTime() - PLAN_MAX_AGE_MS).toISOString(), refs: [] }),
    )
    await claimPlan(sql, SHOP, [`${SHOP}#1`], new Date(NOW.getTime() - PLAN_MIN_GAP_MS + 1))
    const plans = async () =>
      (await tick(deps(sql, github(issue(1), issue(2)))))?.decisions
        .filter((d) => d.kind === DecisionKind.Plan).map((d) => d.plan)
    expect(await plans()).toEqual([])
    await sql`UPDATE tick_plan_inputs SET at = ${new Date(NOW.getTime() - PLAN_MIN_GAP_MS)}`
    expect(await plans()).toEqual([{
      repo: SHOP,
      candidates: [
        { issue: `${SHOP}#1`, title: `Issue 1`, source: expect.any(String) },
        { issue: `${SHOP}#2`, title: `Issue 2`, source: expect.any(String) },
      ],
    }])
  })
})

Deno.test(`a live project's next plan follows the order its last planning run gave`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await ownUsage(sql)
    await claimPlan(sql, SHOP, [`${SHOP}#1`, `${SHOP}#2`], NOW)
    await sql`UPDATE tick_plan_inputs SET order_refs = ${[`${SHOP}#2`, `${SHOP}#1`]}::text[]`
    await tick(deps(sql, github(issue(1), issue(2))))
    const rows = await sql`SELECT issue FROM queue_items ORDER BY rank, issue`
    expect(rows.map((row) => row.issue)).toEqual([`${SHOP}#2`, `${SHOP}#1`])
  })
})

Deno.test(`two lasting refusals give a live parked run up; an unreadable author never counts`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const stranger = await parked(sql, { issue: `${SHOP}#7` })
    // Issue 8 is open, but `gh issue view` cannot read its author.
    const unread = await parked(sql, { issue: `${SHOP}#8` })
    const fake = parkedOn(`stranger`)
    fake.restIssues.set(`${SHOP}#8`, { number: 8, state: `open`, repository_url: `x` })
    const passes = []
    for (let i = 0; i < 3; i++) passes.push(await tick(deps(sql, fake)))
    const refused = [DecisionKind.Skipped, `continue ${stranger}: ${SHOP}#7 is not by acme`]
    expect(returnedAbout(passes, stranger)).toEqual([refused, refused])
    const waits = [
      DecisionKind.Skipped,
      `continue ${unread}: could not read the author of ${SHOP}#8`,
    ]
    expect(returnedAbout(passes, unread)).toEqual([waits, waits, waits])
    const why = `${SHOP}#7 is not by acme`
    expect(await parkedEvents(sql)).toEqual([
      { parked_id: stranger, kind: 2, detail: why },
      { parked_id: stranger, kind: 2, detail: why },
    ])
  })
})

Deno.test(`a closed issue ends a live parked run, and reopening it does not bring the run back`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const passes = [
      await tick(deps(sql, parkedOn(`acme`, `closed`))),
      await tick(deps(sql, parkedOn(`acme`))),
    ]
    expect(returnedAbout(passes, id)).toEqual([
      [DecisionKind.Skipped, `continue ${id}: ${SHOP}#7 is closed, so the run ends`],
    ])
    expect(await parkedEvents(sql)).toEqual([{ parked_id: id, kind: 3, detail: `${SHOP}#7` }])
  })
})

/** Records that the new engine's run `child` continues the parked run `parent`. */
const continued = (sql: postgres.Sql, parent: string, child: string) =>
  sql`INSERT INTO tick_parked_events (id, parked_id, kind, detail, at)
    VALUES (${uuidV7()}, ${parent}, 1, ${child}, ${NOW})`

/** Adds the new engine's lead run on shop's issue 7 that ended parked with a handoff. */
async function ownParked(sql: postgres.Sql, id = uuidV7()): Promise<string> {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result, issue)
    VALUES (${id}, ${`lead ${SHOP}#7`}, 3, 'opus', 'medium',
      '/home/u/sync/code/worktrees/shop/feat/x', 10800, 100000000, 99999, ${NOW}, ${NOW}, 3,
      ${sql.json({ status: `parked`, handoff: `Next: wait for CI.` })}, ${`${SHOP}#7`})`
  return id
}

Deno.test(`an already-continued parked run is never decided again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    await continued(sql, id, uuidV7())
    await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, id)).toEqual([])
  })
})

Deno.test(`a continuation that parks again is continued once more, and the next park stays parked`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const first = await parked(sql, { issue: `${SHOP}#7` })
    const second = await ownParked(sql)
    await continued(sql, first, second)
    // A parked run of the new engine that continues nothing has its handoff on its queue item.
    const own = await ownParked(sql)
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, second)).toEqual([
      [DecisionKind.Continue, `continue parked run ${second}`],
    ])
    expect(result?.decisions.find((d) => d.kind === DecisionKind.Continue)?.parked).toBe(second)
    expect(await aboutRun(sql, own)).toEqual([])
    // The starter reads the settings from the `runs` row.
    expect(await readParked(sql, second)).toEqual({
      id: second,
      issue: `${SHOP}#7`,
      cwd: `/home/u/sync/code/worktrees/shop/feat/x`,
      model: `opus`,
      handoff: `Next: wait for CI.`,
    })
    expect(await readParked(sql, own)).toBe(null)
    const third = await ownParked(sql)
    expect(await claimParked(sql, second, third, NOW)).toBe(true)
    const passes = [
      await tick(deps(sql, parkedOn(`acme`))),
      await tick(deps(sql, parkedOn(`acme`))),
    ]
    const why = `its chain holds 2 continuations, the limit, so it stays parked`
    expect(returnedAbout(passes, third)).toEqual([[
      DecisionKind.Skipped,
      `continue ${third}: ${why}`,
    ]])
    expect((await parkedEvents(sql)).at(-1)).toEqual({ parked_id: third, kind: 4, detail: why })
  })
})

Deno.test(`a continuation that parks again on a shadow project only would continue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await sql`UPDATE queue_projects SET shadow = TRUE`
    const first = await parked(sql, { issue: `${SHOP}#7` })
    const second = await ownParked(sql)
    await continued(sql, first, second)
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, second)).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${second}`],
    ])
    expect(result?.decisions.some((d) => d.kind === DecisionKind.Continue)).toBe(false)
    expect((await parkedEvents(sql)).length).toBe(1)
  })
})

Deno.test(`an old-engine chain counts toward the limit: its second continuation stays parked`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const [first, second, third] = [uuidV7(), uuidV7(), uuidV7()]
    for (const id of [first, second]) await parked(sql, { id })
    await event(sql, first, `continued`, second)
    await event(sql, second, `continued`, third)
    const deep = await parked(sql, { id: third })
    await tick(deps(sql, github()))
    expect(await aboutRun(sql, deep)).toEqual([
      [
        DecisionKind.Skipped,
        `continue ${deep}: its chain holds 2 continuations, the limit, so it stays parked`,
      ],
    ])
  })
})

Deno.test(`a stale claim and the old engine's own claim are planned and would start; a live one is not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const claim = (n: number) => issue(n, [`p1-critical`, `in-progress`])
    const fake = github(claim(3), claim(4), claim(5), claim(6))
    const old = new Date(NOW.getTime() - 30 * 3600_000).toISOString()
    const fresh = new Date(NOW.getTime() - 3600_000).toISOString()
    fake.labeled.set(`${SHOP}#3`, [[old]])
    fake.labeled.set(`${SHOP}#4`, [[fresh]])
    fake.labeled.set(`${SHOP}#5`, [[fresh]])
    fake.labeled.set(`${SHOP}#6`, [[old]])
    // 5 is the old engine's own claim; a run of the old engine works on the stale 6.
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
        updated_at) VALUES (${`${SHOP}#5`}, 't', 'p1', 1, 'claimed', ${uuidV7()}, ${NOW},
        ${NOW})`
    await run(sql, { mode: 1, issue: `${SHOP}#6` })
    const result = await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`, `next in the queue: p1; ${STALE_NOTE}`],
      [DecisionKind.WouldStart, `${SHOP}#5`, `next in the queue: p1`],
    ])
    // The starter's brief reads the flag, not the reason's text.
    const starts = result?.decisions.filter((d) => d.kind === DecisionKind.WouldStart)
    expect(starts?.map((d) => [d.issue, d.stale])).toEqual([
      [`${SHOP}#3`, true],
      [`${SHOP}#5`, undefined],
    ])
  })
})

Deno.test(`an unblock item outside the focus checks its own stale claim`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, SEED, 1, 1)
    await planned(sql)
    await planned(sql, SEED)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(SEED, [])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`in-progress`]), `acme/seed`))
    fake.labeled.set(`acme/seed#4`, [[`2026-11-10T00:00:00Z`]])
    await tick(deps(sql, fake))
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [
        DecisionKind.WouldStart,
        `acme/seed#4`,
        `acme/shop#1 waits on it; it runs outside its project's lead limit; ${STALE_NOTE}`,
      ],
    ])
  })
})

Deno.test(`a waiting item whose own issue closed is dropped, so it holds no tooling work`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const tooling = issue(2, [`p1-tooling`])
    const fake = github(issue(1, [], `Now`), tooling)
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, fake))
    const perIssue = async () =>
      (await decisions(sql)).filter((d) => d.issue).map((d) => [d.kind, d.issue, d.reason])
    expect(await perIssue()).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `it waits in the new queue on acme/seed#4`],
      [DecisionKind.Skipped, `${SHOP}#2`, `tooling waits while acme/shop#1 is open`],
    ])
    // The milestone issue closes while what it waited on stays open.
    fake.issues.set(SHOP, [tooling])
    fake.views.set(`${SHOP}#1`, { ...fake.view(issue(1, [], `Now`), SHOP), state: `CLOSED` })
    await sql`DELETE FROM tick_decisions`
    const closed = await tick(deps(sql, fake))
    expect(closed?.lines).toContain(`dropped ${SHOP}#1: its issue is closed`)
    expect((await items(sql))[0]).toMatchObject({
      issue: `${SHOP}#1`,
      status: QueueStatus.Dropped,
      reason: `closed`,
      waits_on: [],
    })
    expect((await perIssue()).map(([kind, ref]) => [kind, ref])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a waiting item is queued again when what it waits on closes or its issue changes, and the blocker state is recorded`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const seed4 = {
      number: 4,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/seed`,
    }
    fake.blockedBy.set(`${SHOP}#1`, [seed4])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    expect((await items(sql))[0]).toMatchObject({ status: QueueStatus.Waiting })
    // Nothing changed: it keeps waiting.
    const same = await tick(deps(sql, fake))
    expect(same?.lines.filter((line) => line.includes(`again`))).toEqual([])
    expect((await items(sql))[0]).toMatchObject({ status: QueueStatus.Waiting })
    const links = () => sql`SELECT from_issue, to_issue, open, title FROM issue_links`
    expect(await links()).toEqual([
      { from_issue: `${SHOP}#1`, to_issue: `acme/seed#4`, open: true, title: `Issue 4` },
    ])
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    fake.blockedBy.set(`${SHOP}#1`, [])
    const closed = await tick(deps(sql, fake))
    expect(closed?.lines[0]).toBe(`queued ${SHOP}#1 again: every issue it waits on is closed`)
    expect(closed?.decisions.map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
    // The closed state is recorded, so the report reads it with no GitHub call of its own.
    expect((await links()).map((link) => link.open)).toEqual([false])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    const edited = { ...issue(1, [`p1-critical`]), updatedAt: `2026-11-12T05:01:00Z` }
    fake.issues.set(SHOP, [edited])
    const later = { ...deps(sql, fake), now: () => new Date(`2026-11-12T05:02:00Z`) }
    const changed = await tick(later)
    expect(changed?.lines[0]).toBe(`queued ${SHOP}#1 again: its issue changed`)
    // Still blocked: the pass finds it waiting again.
    expect(changed?.decisions.map((d) => d.kind)).toEqual([
      DecisionKind.Waiting,
      DecisionKind.Stopped,
    ])
  })
})

Deno.test(`a recorded related link takes the other issue's closed state on the next tick`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`acme/seed#5`, { ...fake.view(issue(5), `acme/seed`), state: `CLOSED` })
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
      VALUES (${`${SHOP}#1`}, ${`acme/seed#5`}, 'related', true, 'Issue 5', ${NOW})`
    await tick(deps(sql, fake))
    expect(await sql`SELECT kind, open FROM issue_links`).toEqual([
      { kind: `related`, open: false },
    ])
  })
})

const HEAD = `c`.repeat(40)
const GATE_PR = `acme/rostok#5`

/** `fake` with the owner's open PR acme/rostok#5, closing #3, whose gate passed on `head`. */
function gatePassed(fake: FakeGh, head = HEAD): FakeGh {
  fake.search = [{ number: 5, repository: { nameWithOwner: `acme/rostok` }, url: `x` }]
  fake.gateViews.set(GATE_PR, {
    title: `feat: thing`,
    url: `https://github.com/acme/rostok/pull/5`,
    author: { login: `acme` },
    headRefOid: head,
    comments: [{
      author: { login: `acme` },
      body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
    }],
    closingIssuesReferences: [{
      number: 3,
      repository: { name: `rostok`, owner: { login: `acme` } },
    }],
  })
  return fake
}

/** The row of acme/rostok#5 adopted on `head`: kind, issue, project, rank and reason. */
const adopted = (head = HEAD) => [
  DecisionKind.WouldStart,
  `acme/rostok#3`,
  `rostok`,
  0,
  `gate-sweep: ${GATE_PR} passed its gate on ${head.slice(0, 7)}, so merge on green takes ` +
  `acme/rostok#3`,
]
const rowsOf = (decisions: { kind: number; issue: string | null; reason: string }[] = []) =>
  decisions.map((d) => [d.kind, d.issue, d.reason])
const gateRows = async (sql: postgres.Sql) =>
  (await sql`SELECT kind, issue, project, rank, reason FROM tick_decisions
    WHERE reason LIKE 'gate-sweep%' ORDER BY id`).map((d) => [
    d.kind,
    d.issue,
    d.project,
    d.rank,
    d.reason,
  ])
const adoptions = (sql: postgres.Sql) =>
  sql`SELECT pr, head, adopted_at FROM gate_adoptions ORDER BY adopted_at`
/** Forgets the sweep {@link withSchema} records, so the next tick sweeps. */
const sweepDue = (sql: postgres.Sql) => sql`DELETE FROM gate_sweep`
const minutesLater = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
/** How many `gh` calls of the gate sweep `fake` answered. */
const sweepCalls = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[1] === `search` || argv[1] === `pr` && argv[2] === `view`)
    .length

Deno.test(`a gate-passed PR is a would-start row and an adoption, and takes no lead slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, `acme/rostok`, 1, 1)
    await meta(sql, `max_leads`, `1`)
    await planned(sql)
    await planned(sql, `acme/rostok`)
    await sweepDue(sql)
    const fake = gatePassed(github(issue(1, [`p1-critical`])))
    fake.issues.set(`acme/rostok`, [])
    const result = await tick(deps(sql, fake))
    expect(await gateRows(sql)).toEqual([adopted()])
    // The one lead slot under the ceiling still goes to the queued item.
    expect(rowsOf(result?.decisions).slice(1)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
    expect((await items(sql)).map((item) => item.issue)).toEqual([`${SHOP}#1`])
    expect(await adoptions(sql)).toEqual([{ pr: GATE_PR, head: HEAD, adopted_at: NOW }])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
  })
})

Deno.test(`the gate sweep reads GitHub at most every 10 minutes`, async () => {
  await withSchema(async (sql) => {
    await sweepDue(sql)
    const fake = gatePassed(github())
    const at = (minutes: number) => tick({ ...deps(sql, fake), now: () => minutesLater(minutes) })
    await at(0)
    expect(sweepCalls(fake)).toBe(2)
    await at(9)
    expect(sweepCalls(fake)).toBe(2)
    await at(10)
    expect(sweepCalls(fake)).toBe(4)
  })
})

Deno.test(`the gate sweep adopts a PR head once, and a new head of the PR again`, async () => {
  await withSchema(async (sql) => {
    await sweepDue(sql)
    const fake = gatePassed(github())
    const at = (minutes: number) => tick({ ...deps(sql, fake), now: () => minutesLater(minutes) })
    await at(0)
    await at(10)
    expect(await gateRows(sql)).toEqual([adopted()])
    const next = `d`.repeat(40)
    gatePassed(fake, next)
    await at(20)
    expect(await gateRows(sql)).toEqual([adopted(), adopted(next)])
    expect((await adoptions(sql)).map((row) => row.head)).toEqual([HEAD, next])
  })
})

Deno.test(`a running run on the item makes the PR a skipped row`, async () => {
  await withSchema(async (sql) => {
    await sweepDue(sql)
    await run(sql, { issue: `acme/rostok#3` })
    const held = await tick(deps(sql, gatePassed(github())))
    expect(rowsOf(held?.decisions)).toEqual([
      [
        DecisionKind.Skipped,
        `acme/rostok#3`,
        `gate-sweep left ${GATE_PR}: a run holds acme/rostok#3`,
      ],
      [DecisionKind.Stopped, null, NO_FOCUS],
    ])
  })
})

Deno.test(`a PR left for a running run is not recorded, so the next sweep adopts it`, async () => {
  await withSchema(async (sql) => {
    await sweepDue(sql)
    await run(sql, { issue: `acme/rostok#3` })
    const fake = gatePassed(github())
    await tick(deps(sql, fake))
    expect(await adoptions(sql)).toEqual([])
    await sql`UPDATE engine_runs SET status = 'done'`
    await tick({ ...deps(sql, fake), now: () => minutesLater(10) })
    expect((await gateRows(sql)).at(-1)).toEqual(adopted())
    expect((await adoptions(sql)).length).toBe(1)
  })
})

Deno.test(`paused, the gate sweep reads nothing and writes no row`, async () => {
  await withSchema(async (sql) => {
    await meta(sql, `paused`, `owner away`)
    await sweepDue(sql)
    const fake = gatePassed(github())
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions)).toEqual([[DecisionKind.Stopped, null, `paused: owner away`]])
    expect(fake.calls).toEqual([])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([])
  })
})

Deno.test(`the gate sweep records a renamed repository's PR under the project the engine registers`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('tally', TRUE, ${NOW})`
    await sweepDue(sql)
    const fake = gatePassed(github())
    fake.search = [{ number: 485, repository: { nameWithOwner: `acme/abacus` }, url: `x` }]
    fake.gateViews.set(`acme/abacus#485`, {
      ...fake.gateViews.get(GATE_PR) as object,
      closingIssuesReferences: [{
        number: 481,
        repository: { name: `abacus`, owner: { login: `acme` } },
      }],
    })
    fake.renames.set(`acme/tally`, `acme/abacus`)
    await tick(deps(sql, fake))
    expect(await gateRows(sql)).toEqual([[
      DecisionKind.WouldStart,
      `acme/tally#481`,
      `tally`,
      0,
      `gate-sweep: acme/tally#485 passed its gate on ${HEAD.slice(0, 7)}, so merge on green ` +
      `takes acme/tally#481`,
    ]])
  })
})

Deno.test(`the gate sweep records a PR of a repository two projects were renamed to under the live one`, async () => {
  await withSchema(async (sql) => {
    // The shadow project is stored first and sorts first by name: only its mode puts it last.
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('abacus-old', TRUE, ${NOW})`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('tally', FALSE, ${NOW})`
    await sweepDue(sql)
    const fake = gatePassed(github())
    fake.search = [{ number: 485, repository: { nameWithOwner: `acme/abacus` }, url: `x` }]
    fake.gateViews.set(`acme/abacus#485`, fake.gateViews.get(GATE_PR) as object)
    fake.renames.set(`acme/tally`, `acme/abacus`)
    fake.renames.set(`acme/abacus-old`, `acme/abacus`)
    await tick(deps(sql, fake))
    expect((await gateRows(sql)).map(([, issue, project]) => [issue, project])).toEqual([
      [`acme/tally#485`, `tally`],
    ])
  })
})

/** Sets shop off shadow mode with a lead limit of `leads`, already planned. */
async function liveShop(sql: postgres.Sql, leads = 1) {
  await project(sql, SHOP, leads)
  await planned(sql)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW})`
}

/** The own pause, as the command of spy4x/ringmaster-next#216 will write it. */
const ownPause = (sql: postgres.Sql) => sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`

/** A finished run of the old engine that spent `micros` today. */
const spent = (sql: postgres.Sql, micros: number) =>
  run(sql, { mode: 1, status: `done`, cost: micros })

/** One tick with shop's issue 1 open; answers its decisions as `rowsOf` shows them. */
async function tickRows(sql: postgres.Sql) {
  return rowsOf((await tick(deps(sql, github(issue(1, [`p1-critical`])))))?.decisions)
}

const STARTS = [[DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`]]

/** Stops shop for `broken CI`, as `engine.project.stop` writes it. */
const stopShop = (sql: postgres.Sql) =>
  sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('shop', 'broken CI', 1)`

Deno.test(`a stopped project starts nothing while another live project starts in the same pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/seed`, 1, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    await stopShop(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, projectStopped(`broken CI`)],
      [DecisionKind.Start, `acme/seed#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project whose stop is cleared starts again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await stopShop(sql)
    expect(await tickRows(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, projectStopped(`broken CI`)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
    await sql`DELETE FROM project_stops`
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

const SKIPPED = DecisionKind.Skipped
const passes = (sql: postgres.Sql) =>
  sql`SELECT tick_id, started_at, duration_ms, counts, stop FROM tick_passes ORDER BY started_at`
/** The tick's clock: `NOW` at the pass's start, `ms` later at every read after it. */
function clock(ms: number): () => Date {
  let reads = 0
  return () => new Date(NOW.getTime() + (reads++ === 0 ? 0 : ms))
}

Deno.test(`a live project's skipped items are no rows, though the pass returns them`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2))))
    const returned = rowsOf(result?.decisions)
    expect(returned.filter(([kind]) => kind === SKIPPED).map(([, issue]) => issue))
      .toEqual([`${SHOP}#2`])
    expect(rowsOf((await decisions(sql)) as never))
      .toEqual(returned.filter(([kind]) => kind !== SKIPPED))
  })
})

Deno.test(`a shadow project's skipped items stay rows for the parity and shadow reports`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2))))
    const returned = rowsOf(result?.decisions)
    expect(returned.filter(([kind]) => kind === SKIPPED).map(([, issue]) => issue))
      .toEqual([`${SHOP}#2`])
    expect(rowsOf((await decisions(sql)) as never)).toEqual(returned)
  })
})

Deno.test(`a pass writes one summary row: its start, duration and every kind it decided`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const fake = github(issue(1, [`p1-critical`]), issue(2))
    const result = await tick({ ...deps(sql, fake), now: clock(1_500) })
    const counts: Record<string, number> = {}
    for (const { kind } of result!.decisions) counts[kind] = (counts[kind] ?? 0) + 1
    expect(counts[SKIPPED]).toBe(1)
    expect(await passes(sql)).toEqual([
      { tick_id: result?.tickId, started_at: NOW, duration_ms: 1_500, counts, stop: null },
    ])
  })
})

Deno.test(`a stopped pass and a held pass keep their reason in their summary row`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `paused`, `owner away`)
    await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect(await passes(sql)).toMatchObject([
      { duration_ms: 0, counts: { [DecisionKind.Stopped]: 1 }, stop: `paused: owner away` },
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(40, 9)))
    expect(await passes(sql)).toMatchObject([{
      counts: { [SKIPPED]: 1, [DecisionKind.Stopped]: 1 },
      stop: `CI backlog 9 pending over 4`,
    }])
  })
})

Deno.test(`a pass deletes decisions and summary rows older than 30 days and keeps a 29-day-old one`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `paused`, `owner away`)
    const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000)
    for (const days of [31, 29]) {
      await sql`INSERT INTO tick_decisions (id, tick_id, at, project, issue, kind, reason, waits_on)
        VALUES (${uuidV7()}, ${uuidV7()}, ${ago(days)}, 'shop', ${`${SHOP}#${days}`},
          ${DecisionKind.WouldStart}, 'old', '{}')`
      await sql`INSERT INTO tick_passes (tick_id, started_at, duration_ms, counts)
        VALUES (${uuidV7()}, ${ago(days)}, 0, '{}')`
    }
    await tick(deps(sql, github()))
    expect((await sql`SELECT at FROM tick_decisions WHERE reason = 'old'`).map((r) => r.at))
      .toEqual([ago(29)])
    expect((await passes(sql)).map((row) => row.started_at)).toEqual([ago(29), NOW])
  })
})

Deno.test(`with no live project, a stop is ignored and the mirror decides`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await stopShop(sql)
    expect(await tickRows(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`with no live project, the tick ignores the own settings and obeys the mirror`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await ownPause(sql)
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('shop', 0, 1)`
    expect(await tickRows(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `paused`, `old engine paused`)
    expect(await tickRows(sql)).toEqual([
      [DecisionKind.Stopped, null, `paused: old engine paused`],
    ])
  })
})

Deno.test(`with a live project, the own pause stops the pass with its reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await ownPause(sql)
    expect(await tickRows(sql)).toEqual([[DecisionKind.Stopped, null, `paused: owner away`]])
  })
})

/** The own pause until `until`, set by a call before the pass. */
const ownPauseUntil = (sql: postgres.Sql, until: Date) =>
  sql`INSERT INTO engine_pause (reason, until) VALUES ('owner away', ${until})`

Deno.test(`with a live project, an own pause whose end the pass's clock has passed lets the issue start with no resume`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await ownPauseUntil(sql, new Date(NOW.getTime() - 60_000))
    expect(await tickRows(sql)).toEqual(STARTS)
    expect(await sql`SELECT reason FROM engine_pause`).toEqual([{ reason: `owner away` }])
  })
})

// The end lies before the wall clock of any run today, so only the pass's own clock keeps it ahead.
Deno.test(`with a live project, an own pause ending after the pass's clock stops the pass with its reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await ownPauseUntil(sql, new Date(NOW.getTime() + 60_000))
    expect(await tickRows(sql)).toEqual([[DecisionKind.Stopped, null, `paused: owner away`]])
  })
})

Deno.test(`with a live project, a group under its daily limit starts while today's spend across all groups is above $300`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sql`INSERT INTO daily_budget (usd, updated_by) VALUES (5, 1)`
    await meta(sql, `daily_budget_usd`, `5`)
    // Shop's group: $150 of its $300 limit, plus at most $100 of the old engine's run.
    await sql`UPDATE group_daily_limits SET usd = 300 WHERE group_id = ${await engineGroup(sql)}`
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, issue, estimate_micros)
      VALUES (${uuidV7()}, 'lead acme/shop#9', 3, 'opus', 'medium', '/home/u/sync/code',
        10800, 100000000, 99999, ${NOW}, ${NOW}, ${RunStatus.Done}, 'acme/shop#9', 150000000)`
    // $320 in the client's group too: $570 today across the groups, over any old budget.
    const client = await otherGroup(sql)
    await accountInGroup(sql, `neatsoft`, client)
    await onAccount(sql, `seed`, `neatsoft`)
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, issue, estimate_micros)
      VALUES (${uuidV7()}, 'lead acme/seed#9', 3, 'opus', 'medium', '/home/u/sync/code', 10800,
        100000000, 99999, ${NOW}, ${NOW}, ${RunStatus.Done}, 'acme/seed#9', 320000000)`
    await spent(sql, 100_000_000)
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

/** One tick with shop's issues 1 and 2 open, as `rowsOf` shows its decisions. */
async function tickTwo(sql: postgres.Sql) {
  const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
  return rowsOf((await tick(deps(sql, fake)))?.decisions)
}

/** The own lead ceiling, as `engine.ceiling.set` writes it. */
const ownCeiling = (sql: postgres.Sql, leads: number) =>
  sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (${leads}, 1)`

Deno.test(`with a live project, the own ceiling of 1 stops the pass after one start under a mirrored 5`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `max_leads`, `5`)
    await ownCeiling(sql, 1)
    expect(await tickTwo(sql)).toEqual([
      ...STARTS,
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`with a live project, an own ceiling of 0 is no ceiling, so a mirrored 1 holds nothing back`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `max_leads`, `1`)
    await ownCeiling(sql, 0)
    expect(await tickTwo(sql)).toEqual([
      ...STARTS,
      [DecisionKind.Start, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`with a live project and no own ceiling, the mirrored ceiling of 1 stops the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `max_leads`, `1`)
    expect(await tickTwo(sql)).toEqual([
      ...STARTS,
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

/** The own load limits, as `engine.load_limits.set` writes them, with CPU pressure at `pressure`. */
const ownLoadLimits = (sql: postgres.Sql, pressure: number) =>
  sql`INSERT INTO engine_load_limits (pressure, ci, pressure_other, ci_other, finish_cap, updated_by)
    VALUES (${pressure}, 4, ${pressure}, 2, 2, 1)`

/** The load holds one pass records with CPU pressure at 50%. */
async function busyHolds(sql: postgres.Sql) {
  await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(50, 0)))
  return (await loadHolds(sql)).map((row) => [row.signal, row.lim])
}

Deno.test(`with a live project, the own load limits hold a pass at 50% that the mirrored 90% lets through`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `90`)
    await meta(sql, `cpu_pressure_other_percent`, `90`)
    await ownLoadLimits(sql, 30)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 30]])
  })
})

Deno.test(`with a live project, the own load limits let a pass at 50% through that the mirrored 10% holds`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    await ownLoadLimits(sql, 90)
    expect(await busyHolds(sql)).toEqual([])
  })
})

Deno.test(`with a live project and no own load limits, the mirrored 10% holds a pass at 50%`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 10]])
  })
})

Deno.test(`with no live project, the own load limits are ignored and the mirrored 10% holds a pass at 50%`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    await ownLoadLimits(sql, 90)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 10]])
  })
})

/** Puts shop on the `neatsoft` account, as `engine.project.account` writes it. */
const onNeatsoft = (sql: postgres.Sql) => onAccount(sql, `shop`, `neatsoft`)

/** What a live pass whose only project is held on its account answers: the issue skipped. */
const heldOn = (reason: string) => [
  [DecisionKind.Skipped, `${SHOP}#1`, accountHeld(reason)],
  [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
]

Deno.test(`with a live project on personal, a missing, 15-minute-old or future reading holds nothing`, async () => {
  const readings = [null, NOW.getTime() - USAGE_MAX_AGE_MS, NOW.getTime() + 1]
  for (const readAt of readings) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      if (readAt === null) await signedIn(sql, `personal`)
      else await ownUsage(sql, { readAt: new Date(readAt) })
      expect(await tickRows(sql), String(readAt)).toEqual(STARTS)
    })
  }
})

Deno.test(`a live project on another account starts with no usage reading of its account`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await signedIn(sql, `neatsoft`)
    await onNeatsoft(sql)
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

Deno.test(`a live project whose account reports 99% session and 99% weekly usage starts`, async () => {
  for (const account of [`personal`, `neatsoft`]) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await ownUsage(sql, { session: 99, weekly: 99, account })
      if (account !== `personal`) await onNeatsoft(sql)
      expect(await tickRows(sql), account).toEqual(STARTS)
    })
  }
})

Deno.test(`a refusal's hold still ahead holds its account, whatever its usage`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const until = new Date(NOW.getTime() + 3_600_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${until}, ${uuidV7()})`
    expect(await tickRows(sql)).toEqual(heldOn(limitHold(`personal`, until.toISOString())))
  })
})

Deno.test(`a live project whose account has no sign-in on the host starts nothing, with no fallback`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await onNeatsoft(sql)
    expect(await tickRows(sql)).toEqual(heldOn(`No sign-in for account neatsoft`))
  })
})

Deno.test(`personal refused at its usage limit holds only its own projects`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/seed`, 1, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    const until = new Date(NOW.getTime() + 3_600_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${until}, ${uuidV7()})`
    await signedIn(sql, `neatsoft`)
    await onNeatsoft(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      [
        DecisionKind.Skipped,
        `acme/seed#2`,
        accountHeld(limitHold(`personal`, until.toISOString())),
      ],
    ])
  })
})

// spy4x/issuemill#937: failed leads on one account paused every account.
Deno.test(`personal held after two failed lead runs holds only its own projects, and says so`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/seed`, 1, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    const until = new Date(NOW.getTime() + 15 * 60_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
      VALUES ('personal', ${until}, ${uuidV7()}, ${15 * 60_000})`
    await signedIn(sql, `neatsoft`)
    await onNeatsoft(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      [
        DecisionKind.Skipped,
        `acme/seed#2`,
        accountHeld(failureHold(`personal`, until.toISOString())),
      ],
    ])
  })
})

Deno.test(`a group whose projects spent its daily limit today holds only its own projects`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, `acme/seed`, 1, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    await signedIn(sql, `neatsoft`)
    const client = await otherGroup(sql)
    await accountInGroup(sql, `neatsoft`, client)
    await onAccount(sql, `seed`, `neatsoft`)
    await sql`UPDATE group_daily_limits SET usd = 5 WHERE group_id = ${client}`
    // A run of seed that ended today at its $5 estimate fills the limit.
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, issue, estimate_micros)
      VALUES (${uuidV7()}, 'lead acme/seed#9', 3, 'opus', 'medium', '/home/u/sync/code', 10800,
        100000000, 99999, ${NOW}, ${NOW}, ${RunStatus.Done}, 'acme/seed#9', 5000000)`
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      [
        DecisionKind.Skipped,
        `acme/seed#2`,
        groupHeld(`group ${OTHER_GROUP} spent $5.00 today, its $5 daily limit`),
      ],
    ])
  })
})

Deno.test(`with a live project and every own setting clear, the project's issue starts`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

Deno.test(`with a live project, a frozen mirrored pause, budget and usage stop nothing`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `paused`, `old engine stopped`)
    await meta(sql, `daily_budget_usd`, `0`)
    await meta(
      sql,
      `usage_cache`,
      JSON.stringify({ at: NOW.getTime() - 60_000, usage: { session: 99, weekly: 99 } }),
    )
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

Deno.test(`with a live project, an own lead limit of 0 over a mirrored 3 starts nothing there`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 3)
    await ownUsage(sql)
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('shop', 0, 1)`
    expect(await tickRows(sql)).toEqual([[DecisionKind.Stopped, null, NO_FOCUS]])
    const own = await sql.begin(async (tx) =>
      ownInputs(
        tx as unknown as postgres.Sql,
        await readInputs(tx, NOW),
        NOW,
        new Set([`shop`]),
      )
    )
    expect(own.limits.get(`shop`)).toBe(0)
  })
})

Deno.test(`a live project added here is in the focus and keeps its planning input`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', ${SHOP})`
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('shop', 1, 1)`
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await planned(sql)
    await ownUsage(sql)
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

Deno.test(`the own focus lists mirrored projects by position, then added ones, each once`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/seed`, 1, 1)
    await project(sql, SHOP, 1, 0)
    await project(sql, `acme/rostok`, 0, 2)
    await sql`INSERT INTO projects_added (name, repo)
      VALUES ('oko', 'acme/oko'), ('shop', ${SHOP})`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES ('oko', 1, 1)`
    const inputs = await sql.begin(async (tx) =>
      await ownInputs(tx as unknown as postgres.Sql, await readInputs(tx, NOW), NOW, new Set())
    )
    expect(inputs.focus).toEqual([SHOP, `acme/seed`, `acme/oko`])
  })
})

/** The own priority row of project `name`, as `engine.priorities.set` writes it. */
const ownPriority = (sql: postgres.Sql, name: string, position: number, until: Date | null) =>
  sql`INSERT INTO project_priorities (project, position, weight, focus_until, updated_by)
    VALUES (${name}, ${position}, 1, ${until}, 1)`

/** The own priority policy row: the priorities are set here from then on. */
const ownPolicy = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_priority_policy (mode, wait_hours, updated_by) VALUES ('share', 6, 1)`

/** The inputs of a pass where shop is live, as the tick reads them. */
const livePassInputs = (sql: postgres.Sql) =>
  sql.begin(async (tx) =>
    await ownInputs(
      tx as unknown as postgres.Sql,
      await readInputs(tx, NOW),
      NOW,
      new Set([`shop`]),
    )
  )

const LATER = new Date(`2026-11-12T17:00:00.000Z`)

Deno.test(`with no live project, own priorities are ignored and the mirrored focus today holds`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    await focusUntil(sql, `seed`, `2026-11-12T05:00:00.001Z`)
    // Set here: oko focused and seed not, the other way round from the mirror.
    await ownPolicy(sql)
    await ownPriority(sql, `oko`, 0, LATER)
    await ownPriority(sql, `seed`, 1, null)
    await tick(deps(sql, open(open(github(), SEED, P1(2)), OKO, P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${OKO}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`with a live project and no priorities set here, the mirrored focus today holds`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 0, 1)
    await focusUntil(sql, `seed`, `2026-11-20`)
    expect((await livePassInputs(sql)).focusToday).toEqual([SEED])
  })
})

Deno.test(`with a live project and priorities set here, engine_project_priorities is not read: an own focus off wins over the mirrored one`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 0, 1)
    await focusUntil(sql, `seed`, `2026-11-20`)
    await ownPolicy(sql)
    await ownPriority(sql, `shop`, 0, null)
    await ownPriority(sql, `seed`, 1, null)
    expect((await livePassInputs(sql)).focusToday).toEqual([])
  })
})

Deno.test(`with a live project, an own priorities focus whose end has passed is off`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 0, 1)
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0, new Date(NOW.getTime() - 1))
    expect((await livePassInputs(sql)).focusToday).toEqual([])
    await sql`UPDATE project_priorities SET focus_until = ${LATER}`
    expect((await livePassInputs(sql)).focusToday).toEqual([SEED])
  })
})

Deno.test(`with a live project, the own priorities order puts seed first in the focus, over the mirrored order`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0, null)
    await ownPriority(sql, `shop`, 1, null)
    expect((await livePassInputs(sql)).focus).toEqual([SEED, SHOP])
  })
})

/** A lead limit set here for `name`, which registers nothing. */
const leadLimitOnly = (sql: postgres.Sql, name: string) =>
  sql`INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES (${name}, 1, 1)`

Deno.test(`with no priorities set anywhere, the registered projects are in registration order, weight 1`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SEED, 1, 1)
    await project(sql, SHOP, 1, 0)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('oko', ${OKO})`
    expect(await readPriorities(sql, NOW)).toEqual({
      order: [`shop`, `seed`, `oko`],
      weights: { shop: 1, seed: 1, oko: 1 },
      focus: [],
      mode: `share`,
      waitHours: 6,
    })
  })
})

Deno.test(`with no priorities set, a project known only from a lead limit comes after the registered ones, weight 1`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SEED, 1, 1)
    await project(sql, SHOP, 1, 0)
    await leadLimitOnly(sql, `servers`)
    expect(await readPriorities(sql, NOW)).toEqual({
      order: [`shop`, `seed`, `servers`],
      weights: { shop: 1, seed: 1, servers: 1 },
      focus: [],
      mode: `share`,
      waitHours: 6,
    })
  })
})

Deno.test(`with priorities set, a project known only from a run comes after the own order and the registered ones, weight 1, no focus`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SEED, 1, 1)
    await project(sql, SHOP, 1, 0)
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, result)
      VALUES (${uuidV7()}, 'old lead', 3, 'opus', 'medium', '/home/u/sync/code/zond', NULL,
        10800, 100000000, 99999, '[]', ${NOW}, ${NOW}, 'done', 7000000, ${sql.json({})})`
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0, LATER)
    expect(await readPriorities(sql, NOW)).toEqual({
      order: [`seed`, `shop`, `zond`],
      weights: { seed: 1, shop: 1, zond: 1 },
      focus: [`seed`],
      mode: `share`,
      waitHours: 6,
    })
  })
})

Deno.test(`a focused own priority of a project with only a lead limit, no registration, is left out of the pass's focus`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await leadLimitOnly(sql, `servers`)
    await ownPolicy(sql)
    await ownPriority(sql, `servers`, 0, LATER)
    await ownPriority(sql, `seed`, 1, null)
    await ownPriority(sql, `shop`, 2, null)
    expect((await readPriorities(sql, NOW)).focus).toEqual([`servers`])
    const inputs = await livePassInputs(sql)
    expect(inputs.focus).toEqual([SEED, SHOP])
    expect(inputs.focusToday).toEqual([])
  })
})

Deno.test(`a project registered after the priorities were set comes after the own order, weight 1, no focus`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0, LATER)
    await ownPriority(sql, `shop`, 1, null)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('oko', ${OKO})`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES ('oko', 1, 1)`
    expect(await readPriorities(sql, NOW)).toEqual({
      order: [`seed`, `shop`, `oko`],
      weights: { seed: 1, shop: 1, oko: 1 },
      focus: [`seed`],
      mode: `share`,
      waitHours: 6,
    })
    const inputs = await livePassInputs(sql)
    expect(inputs.focus).toEqual([SEED, SHOP, OKO])
    expect(inputs.focusToday).toEqual([SEED])
  })
})

Deno.test(`with a live project, an own table that cannot be read fails the tick and writes nothing`, async () => {
  for (const table of [`engine_pause`, `engine_account_holds`]) {
    await withSchema(async (sql) => {
      await liveShop(sql)
      await sql`DROP TABLE ${sql(table)}`
      const outcome = await main([], deps(sql, github(issue(1, [`p1-critical`]))))
      expect(outcome.code).toBe(1)
      expect(outcome.body).toMatchObject({ success: false })
      expect(JSON.stringify(outcome.body)).toContain(table)
      expect(await decisions(sql)).toEqual([])
    })
  }
})

Deno.test(`with a live project, the own pause stops the gate sweep`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await ownPause(sql)
    await sweepDue(sql)
    const fake = gatePassed(github())
    await tick(deps(sql, fake))
    expect(fake.calls).toEqual([])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([])
  })
})

Deno.test(`with a live project, a frozen mirrored pause does not stop the gate sweep`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `paused`, `old engine stopped`)
    await sweepDue(sql)
    await tick(deps(sql, gatePassed(github())))
    expect((await sql`SELECT swept_at FROM gate_sweep`).length).toBe(1)
  })
})

Deno.test(`a failed gate search is a line of the tick's output`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await sweepDue(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.search = null
    const result = await tick(deps(sql, fake))
    expect(result?.lines[0]).toBe(
      `gate-sweep could not list the open PRs: gh search prs failed: HTTP 502`,
    )
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
    // Stored before the read: a failed search waits 10 minutes too.
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
  })
})

/** CPU pressure above the default limit of 40. */
const BUSY = signals(50, 0)
const WHY = `user CPU pressure 50% over 40%`
const capped = (active: number, cap: number) =>
  `held: ${WHY}; ${active} finishing run(s) active, the cap while held is ${cap}`
const P1 = (n: number) => issue(n, [`p1-critical`])
const held = async (sql: postgres.Sql) =>
  (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])
const loadHolds = (sql: postgres.Sql) =>
  sql`SELECT tick_id, at, signal, value, lim, let_through FROM tick_load_holds ORDER BY at`

/** Adds a running run the old engine marked as finishing, in a folder of its own. */
async function finishingRun(sql: postgres.Sql, cwd: string): Promise<string> {
  const id = await parked(sql, { status: `running`, cwd })
  await event(sql, id, `finishing`)
  return id
}

/** Adds a queued row of the new queue on `ref`, as a run's end leaves it. */
const settledRow = (
  sql: postgres.Sql,
  ref: string,
  over: { handoff?: string; merges?: unknown; watches?: unknown },
) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff, merges,
      watches, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, 'shop', 't', 'p1', 0, ${QueueStatus.Queued},
      ${over.handoff ?? null}, ${over.merges ? sql.json(over.merges as never) : null},
      ${over.watches ? sql.json(over.watches as never) : null}, ${NOW}, ${NOW})`

Deno.test(`a held pass lets an item with a stored handoff through as a finishing handoff run`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await settledRow(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(result?.decisions[0].cause).toBe(`handoff`)
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`an item with stored merges is skipped as merging and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const merges = [{ pr: `${SHOP}#9`, head: `a`.repeat(40) }]
    await settledRow(sql, `${SHOP}#1`, { merges })
    await tick(deps(sql, github(P1(1), P1(2))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live item whose PRs merged leaves merging in one pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    // A running lead fills shop's limit of 1: only a run after a merge passes it.
    await run(sql, { issue: `${SHOP}#5` })
    const head = `a`.repeat(40)
    await settledRow(sql, `${SHOP}#1`, { merges: [{ pr: `${SHOP}#11`, head }] })
    await settledRow(sql, `${SHOP}#2`, {
      handoff: `Next: wait for the merge.`,
      merges: [{ pr: `${SHOP}#12`, head, after: `check the deploy` }],
    })
    const fake = github(P1(3), P1(5))
    fake.prStates.set(`${SHOP}#11`, { state: `MERGED` })
    fake.prStates.set(`${SHOP}#12`, { state: `MERGED` })
    // Both PRs closed their issues.
    for (const n of [1, 2]) {
      fake.restIssues.set(`${SHOP}#${n}`, { number: n, state: `closed`, repository_url: `x` })
      fake.views.set(`${SHOP}#${n}`, { ...fake.view(P1(n), SHOP), state: `CLOSED` })
    }
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#1: its PRs merged: ${SHOP}#11`)
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#2`, AFTER_MERGE],
      [DecisionKind.Skipped, `${SHOP}#3`, `shop has 2 of 1 lead runs`],
      [DecisionKind.Skipped, `${SHOP}#5`, `shop has 2 of 1 lead runs`],
    ])
    const rows = await sql`SELECT issue, status, reason, rank, merges, handoff FROM queue_items
      WHERE issue IN (${SHOP + `#1`}, ${SHOP + `#2`}) ORDER BY issue`
    expect(rows.map((row) => [row.issue, row.status, row.reason, row.merges])).toEqual([
      [`${SHOP}#1`, QueueStatus.Done, `its PRs merged: ${SHOP}#11`, null],
      [`${SHOP}#2`, QueueStatus.Queued, AFTER_MERGE, null],
    ])
    expect(rows[1].handoff).toContain(`## After the merge`)
    expect(rows[1].handoff).toContain(`- ${SHOP}#12: check the deploy`)
    // The next pass neither drops the closed issue's item nor brings the done one back.
    await tick(deps(sql, fake))
    expect(
      (await items(sql)).filter((row) => Number(row.issue.split(`#`)[1]) < 3).map((row) => [
        row.issue,
        row.status,
      ]),
    ).toEqual([[`${SHOP}#1`, QueueStatus.Done], [`${SHOP}#2`, QueueStatus.Queued]])
  })
})

Deno.test(`a live item whose PR closed unmerged is started with that reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {
      merges: [{ pr: `${SHOP}#11`, head: `a`.repeat(40) }],
    })
    const fake = github(P1(1))
    fake.prStates.set(`${SHOP}#11`, { state: `CLOSED` })
    await tick(deps(sql, fake))
    const reason = `its PR ${SHOP}#11 was closed unmerged`
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, reason],
    ])
    const [row] = await sql`SELECT status, reason, merges, handoff FROM queue_items`
    expect([row.status, row.reason, row.merges]).toEqual([QueueStatus.Queued, reason, null])
    expect(row.handoff).toContain(`- Closed unmerged: ${SHOP}#11`)
  })
})

const RELEASE_REPO = `spy4x/ts-libs`
const RELEASE_ENTRY = { pr: `${RELEASE_REPO}#7`, head: `a`.repeat(40), release: `minor` }
const VALID_RECIPE = JSON.stringify({
  bump: [`deno`, `task`, `bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/platform`],
})

/** Shop live with one lead, item 1 storing a minor release of ts-libs, merged; issue 2 open. */
async function mergedRelease(sql: postgres.Sql, recipe?: string) {
  await liveShop(sql, 1)
  await ownUsage(sql)
  await settledRow(sql, `${SHOP}#1`, { merges: [RELEASE_ENTRY] })
  const fake = github(P1(2))
  fake.prStates.set(RELEASE_ENTRY.pr, { state: `MERGED` })
  fake.restIssues.set(`${SHOP}#1`, { number: 1, state: `closed`, repository_url: `x` })
  fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
  if (recipe !== undefined) fake.mainFiles.set(`${RELEASE_REPO}:.ringmaster/release.json`, recipe)
  return fake
}

const releaseRows = (sql: postgres.Sql) =>
  sql`SELECT source, repo, issue, level, recipe, stage, after FROM queue_releases ORDER BY source`

Deno.test(`a live merged release with a valid recipe is recorded once and takes no lead slot`, async () => {
  await withSchema(async (sql) => {
    const fake = await mergedRelease(sql, VALID_RECIPE)
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(
      `landed: queued a minor release of ${RELEASE_REPO} for ${SHOP}#1`,
    )
    const expected = [{
      source: RELEASE_ENTRY.pr,
      repo: RELEASE_REPO,
      issue: `${SHOP}#1`,
      level: `minor`,
      recipe: JSON.parse(VALID_RECIPE),
      stage: `queued`,
      after: null,
    }]
    expect([...await releaseRows(sql)]).toEqual(expected)
    // Item 1 takes no slot: issue 2 starts in shop's one, on both passes (no run starts here).
    const pass = [
      [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
      [DecisionKind.Start, `${SHOP}#2`, `next in the queue: p1`],
    ]
    expect(rowsOf(result?.decisions)).toEqual(pass)
    const [row] = await sql`SELECT status, reason, merges FROM queue_items
      WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason, row.merges]).toEqual([
      QueueStatus.Queued,
      RELEASE_RECORDED,
      null,
    ])
    // The next pass records nothing new and still holds the item, its issue closed.
    const next = await tick(deps(sql, fake))
    expect([...await releaseRows(sql)]).toEqual(expected)
    expect(rowsOf(next?.decisions)).toEqual(pass)
  })
})

Deno.test(`a release stored again for a recorded PR keeps one row`, async () => {
  await withSchema(async (sql) => {
    const fake = await mergedRelease(sql, VALID_RECIPE)
    await tick(deps(sql, fake))
    // A later run stores the same merged PR again: its release is recorded already.
    await sql`UPDATE queue_items SET merges = ${sql.json([RELEASE_ENTRY] as never)}
      WHERE issue = ${SHOP + `#1`}`
    await tick(deps(sql, fake))
    expect((await releaseRows(sql)).map((row) => row.source)).toEqual([RELEASE_ENTRY.pr])
    const [row] = await sql`SELECT reason, merges FROM queue_items WHERE issue = ${SHOP + `#1`}`
    expect([row.reason, row.merges]).toEqual([RELEASE_RECORDED, null])
  })
})

Deno.test(`a live merged release with no recipe goes to a lead with the reason`, async () => {
  await withSchema(async (sql) => {
    const fake = await mergedRelease(sql)
    const result = await tick(deps(sql, fake))
    expect([...await releaseRows(sql)]).toEqual([])
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, AFTER_MERGE],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    const [row] = await sql`SELECT handoff FROM queue_items WHERE issue = ${SHOP + `#1`}`
    expect(row.handoff).toContain(
      `- ${RELEASE_ENTRY.pr}: cut a minor release of ${RELEASE_REPO} by hand (the tick cannot: ` +
        `no release recipe in ${RELEASE_REPO})`,
    )
  })
})

/** A `queue_releases` row of shop's issue 1 at `stage`. */
const ownRelease = (sql: postgres.Sql, stage: string) =>
  sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, stage, created_at,
      updated_at)
    VALUES (${uuidV7()}, ${RELEASE_ENTRY.pr}, ${RELEASE_REPO}, ${SHOP + `#1`}, 'minor',
      ${sql.json(JSON.parse(VALID_RECIPE))}, ${stage}, ${NOW}, ${NOW})`

Deno.test(`a live item with an unfinished own release and a closed issue stays queued and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    // A running lead fills shop's limit of 1.
    await run(sql, { issue: `${SHOP}#5` })
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}`
    await ownRelease(sql, `bump-pr`)
    // Issue 1 closed with its merge, so no plan holds it.
    const fake = github(P1(2), P1(5))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions)[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
    )
    const [row] = await sql`SELECT status FROM queue_items WHERE issue = ${SHOP + `#1`}`
    expect(row.status).toBe(QueueStatus.Queued)
  })
})

for (const stage of [`done`, `failed`, `resolved`]) {
  Deno.test(`a live item whose own release is ${stage} is not held as releasing`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      await ownUsage(sql)
      await settledRow(sql, `${SHOP}#1`, {})
      await ownRelease(sql, stage)
      await tick(deps(sql, github(P1(1))))
      expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
        [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      ])
    })
  })
}

/** A `done` release of shop's issue 1, cut by the tick, with `after` as the step after it. */
const doneRelease = (sql: postgres.Sql, after: string | null) =>
  sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, version, stage, pr, tag,
      after, created_at, updated_at)
    VALUES (${uuidV7()}, ${RELEASE_ENTRY.pr}, ${RELEASE_REPO}, ${SHOP + `#1`}, 'minor',
      ${sql.json(JSON.parse(VALID_RECIPE))}, '1.5.0', 'done', ${`${RELEASE_REPO}#40`}, 'v1.5.0',
      ${after}, ${NOW}, ${NOW})`

Deno.test(`a live item whose release is done with an after step starts a lead with it`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}, rank = 5`
    await doneRelease(sql, `bump the pins of shop`)
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#1: ${AFTER_MERGE}`)
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, AFTER_MERGE],
    ])
    const [row] = await sql`SELECT status, reason, rank, handoff FROM queue_items
      WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason, row.rank]).toEqual([QueueStatus.Queued, AFTER_MERGE, 0])
    expect(row.handoff).toContain(
      `## Release done\n\n- The tick released ${RELEASE_REPO} 1.5.0 in code ` +
        `(https://github.com/${RELEASE_REPO}/pull/40, tag v1.5.0); now: bump the pins of shop`,
    )
  })
})

Deno.test(`a live item whose release failed and whose issue closed starts a lead with the release's state`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}, rank = 5`
    await doneRelease(sql, null)
    const error = `the tag-build step stopped: the tag build ended failure`
    await sql`UPDATE queue_releases SET stage = 'failed', error = ${error}`
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#1: ${RELEASE_STOPPED}`)
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, RELEASE_STOPPED],
    ])
    const [row] = await sql`SELECT status, reason, rank, handoff FROM queue_items
      WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason, row.rank]).toEqual([QueueStatus.Queued, RELEASE_STOPPED, 0])
    expect(row.handoff).toContain(`## Release in code stopped`)
    expect(row.handoff).toContain(
      `- ${RELEASE_REPO} (failed): ${error}. State: version 1.5.0, branch release/v1.5.0, ` +
        `bump PR https://github.com/${RELEASE_REPO}/pull/40, tag v1.5.0, after it: nothing.`,
    )
  })
})

Deno.test(`a live item whose release is done with nothing after it and a closed issue ends done`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}`
    await doneRelease(sql, null)
    const fake = github(P1(2))
    fake.restIssues.set(`${SHOP}#1`, { number: 1, state: `closed`, repository_url: `x` })
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake))
    const [row] = await sql`SELECT status, reason FROM queue_items WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason]).toEqual([
      QueueStatus.Done,
      `its release ${RELEASE_REPO} 1.5.0 is out`,
    ])
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a shadow project's merged release reads no recipe and records nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await settledRow(sql, `${SHOP}#1`, { merges: [RELEASE_ENTRY] })
    const fake = github(P1(1))
    fake.prStates.set(RELEASE_ENTRY.pr, { state: `MERGED` })
    fake.mainFiles.set(`${RELEASE_REPO}:.ringmaster/release.json`, VALID_RECIPE)
    await tick(deps(sql, fake))
    expect([...await releaseRows(sql)]).toEqual([])
    expect(fake.calls.some((argv) => argv[2]?.includes(`/contents/`))).toBe(false)
    const [row] = await sql`SELECT merges FROM queue_items WHERE issue = ${SHOP + `#1`}`
    expect(row.merges).toEqual([RELEASE_ENTRY])
  })
})

Deno.test(`a held pass lets a handoff item through, holds a plain one and plans nothing`, async () => {
  await withSchema(async (sql) => {
    // No planning input: this pass would plan if it were not held.
    await project(sql, SHOP, 5)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
    // The queue is still built while held.
    expect((await items(sql)).map((row) => row.issue)).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    expect(await loadHolds(sql)).toEqual([{
      tick_id: result?.tickId,
      at: NOW,
      signal: `cpu-pressure`,
      value: 50,
      lim: 40,
      let_through: [`${SHOP}#1`],
    }])
  })
})

Deno.test(`a pass held by the CI backlog ends on its reason and lets nothing through`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const why = `CI backlog 9 pending over 4`
    await tick(deps(sql, github(P1(1)), signals(40, 9)))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${why}`],
      [DecisionKind.Stopped, null, why],
    ])
    expect(await loadHolds(sql)).toMatchObject([
      { signal: `ci-pending`, value: 9, lim: 4, let_through: null },
    ])
  })
})

Deno.test(`the cap counts running finishing runs once each, and never an ended one`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const running = await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/y`)
    await event(sql, running, `finishing`)
    await event(sql, await parked(sql, { status: `done` }), `finishing`)
    const id = await parked(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${id}`],
      [DecisionKind.Skipped, `${SHOP}#1`, capped(2, 2)],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`continue ${id}`])
    expect(result?.decisions.length).toBe(3)
  })
})

Deno.test(`a parked run at the cap is skipped and starts nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/y`)
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/z`)
    const id = await parked(sql)
    await tick(deps(sql, github(), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, null, `continue ${id}: ${capped(2, 2)}`],
      [DecisionKind.Stopped, null, WHY],
    ])
  })
})

Deno.test(`a cap of 0 lets no finishing run through`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await meta(sql, `load_finish_cap`, `0`)
    const id = await parked(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, null, `continue ${id}: ${capped(0, 0)}`],
      [DecisionKind.Skipped, `${SHOP}#1`, capped(0, 0)],
      [DecisionKind.Stopped, null, WHY],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`each item a held pass lets through counts against the cap for the next`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, capped(1, 1)],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`an empty handoff is no finishing run, and a finished queue row's handoff is ignored`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.`, status: `claimed` })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, WHY],
    ])
  })
})

/**
 * One held tick with shop at five leads, issue 1 planned and the old queue holding it `waiting`
 * with a handoff on `acme/seed#4`, whose state is `seed4`.
 */
async function heldWaiting(sql: postgres.Sql, seed4: `OPEN` | `CLOSED`) {
  await project(sql, SHOP, 5)
  await planned(sql)
  await oldItem(sql, `${SHOP}#1`, {
    status: `waiting`,
    waitsOn: [`acme/seed#4`],
    handoff: `Next: open the PR.`,
  })
  const fake = github(P1(1))
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: seed4 })
  await tick(deps(sql, fake, BUSY))
}

Deno.test(`a held pass lets through a waiting handoff item whose blocker closed`, async () => {
  await withSchema(async (sql) => {
    await heldWaiting(sql, `CLOSED`)
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`${SHOP}#1`])
  })
})

Deno.test(`a held pass holds a waiting handoff item whose blocker is open`, async () => {
  await withSchema(async (sql) => {
    await heldWaiting(sql, `OPEN`)
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, WHY],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`a waiting handoff item whose blocker closed is skipped at a full cap`, async () => {
  await withSchema(async (sql) => {
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/y`)
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/z`)
    await heldWaiting(sql, `CLOSED`)
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, capped(2, 2)],
      [DecisionKind.Stopped, null, WHY],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`a done or blocked item's handoff is no finishing run`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.`, status: `done` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.`, status: `blocked` })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, WHY],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`a finishing item still goes through the other checks and then counts as nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await run(sql, { issue: `${SHOP}#1` })
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `another run works on ${SHOP}#1`],
      [DecisionKind.Stopped, null, WHY],
    ])
    expect((await loadHolds(sql))[0].let_through).toBe(null)
  })
})

Deno.test(`an item the old tick merges in code keeps its reason in a held pass`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.Stopped, null, WHY],
    ])
  })
})

Deno.test(`a full ceiling ends a held pass on its own row, and the hold is still recorded`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await meta(sql, `max_leads`, `1`)
    const first = await parked(sql, { at: new Date(NOW.getTime() - 1000) })
    await parked(sql)
    await tick(deps(sql, github(), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${first}`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`continue ${first}`])
  })
})

Deno.test(`no focus ends a held pass on its own row, and the hold is still recorded`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 0)
    await tick(deps(sql, github(), BUSY))
    expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, NO_FOCUS]])
    expect((await loadHolds(sql)).length).toBe(1)
  })
})

Deno.test(`the limits come from the old engine's settings, invalid ones reading as the default`, async () => {
  const cases: [string, string, LoadSignals, number][] = [
    [`cpu_pressure_percent`, `60`, BUSY, 0],
    [`cpu_pressure_percent`, `0`, signals(100, 0), 0],
    [`cpu_pressure_percent`, `101`, BUSY, 1],
    [`ci_pending_limit`, `20`, signals(0, 9), 0],
    [`ci_pending_limit`, `0`, signals(0, 99), 0],
    [`ci_pending_limit`, `many`, signals(0, 9), 1],
  ]
  for (const [key, value, load, rows] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 5)
      await planned(sql)
      await meta(sql, key, value)
      await tick(deps(sql, github(), load))
      expect((await loadHolds(sql)).length).toBe(rows)
    })
  }
})

Deno.test(`a stop before the hold reads no signal, records no hold and answers it unread`, async () => {
  const cases: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
    [`paused: owner away`, (sql) => meta(sql, `paused`, `owner away`)],
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
  ]
  for (const [why, arrange] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 5)
      await arrange(sql)
      const unread = () => Promise.reject(new Error(`a stopped pass reads no signal`))
      const result = await tick(deps(sql, github(), { pressure: unread, ciPending: unread }))
      expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, why]])
      expect(await loadHolds(sql)).toEqual([])
      expect(result?.hold).toBeUndefined()
    })
  }
})

Deno.test(`a pass that is not held writes no row, deletes none and answers the hold null`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const old = new Date(NOW.getTime() - 31 * 86_400_000)
    await sql`INSERT INTO tick_load_holds (tick_id, at, signal, value, lim)
      VALUES (${uuidV7()}, ${old}, 'ci-pending', 5, 4)`
    const result = await tick(deps(sql, github(P1(1)), signals(40, 4)))
    expect((await loadHolds(sql)).map((row) => row.at)).toEqual([old])
    expect(result?.hold).toBeNull()
  })
})

Deno.test(`a held pass deletes the rows older than 30 days and keeps the rest`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const edge = new Date(NOW.getTime() - 30 * 86_400_000)
    for (const at of [new Date(edge.getTime() - 1), edge]) {
      await sql`INSERT INTO tick_load_holds (tick_id, at, signal, value, lim)
        VALUES (${uuidV7()}, ${at}, 'ci-pending', 5, 4)`
    }
    await tick(deps(sql, github(), BUSY))
    expect((await loadHolds(sql)).map((row) => row.at)).toEqual([edge, NOW])
  })
})

Deno.test(`a hold that cannot be recorded leaves none of the pass's rows`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await sql`DROP TABLE tick_load_holds`
    await expect(tick(deps(sql, github(P1(1)), BUSY))).rejects.toThrow(`tick_load_holds`)
    expect(await decisions(sql)).toEqual([])
    expect(await items(sql)).toEqual([])
  })
})

const JSR = `jsr:@spy4x/platform@1.2.3`
const WATCHED = `https://ci.example.com/repos/7/pipeline/41`
const OWNER_STOP = `is blocked in Woodpecker, which only the owner can move on`
const watch = (over: { pendingSince?: string } = {}) => [
  { pipeline: WATCHED, after: `publish`, ...over },
]
const pipeline = (status: string | null) =>
  conditions({ pipelineStatus: () => Promise.resolve(status) })
const published = conditions({ jsrPublished: () => Promise.resolve(true) })

/** Condition reads that count their calls, answering as `reads` does. */
function counting(reads: ConditionReads = conditions()) {
  const calls: string[] = []
  const counted: ConditionReads = {
    jsrPublished: (ref) => {
      calls.push(ref)
      return reads.jsrPublished(ref)
    },
    pipelineStatus: (url) => {
      calls.push(url)
      return reads.pipelineStatus(url)
    },
    pipelinesMet: (entry) => {
      calls.push(entry)
      return reads.pipelinesMet(entry)
    },
  }
  return { calls, counted }
}

/** Adds a release of the old engine, unfinished and of {@link JSR}'s package and version. */
const release = (
  sql: postgres.Sql,
  over: {
    id?: number
    version?: string | null
    stage?: string
    recipe?: unknown
    joinedTo?: number
    issue?: string
    createdAt?: Date
  } = {},
) =>
  sql`INSERT INTO engine_releases (id, source, repo, issue, level, recipe, version, stage,
      joined_to, created_at, updated_at)
    VALUES (${over.id ?? 1}, ${`source-${over.id ?? 1}`},
      ${(over.issue ?? `spy4x/ts-libs#1`).split(`#`)[0]}, ${
    over.issue ?? `spy4x/ts-libs#1`
  }, 'patch',
      ${sql.json((over.recipe ?? { jsr: [`@spy4x/platform`] }) as never)},
      ${over.version === undefined ? `1.2.3` : over.version}, ${over.stage ?? `pipeline`},
      ${over.joinedTo ?? null}, ${over.createdAt ?? NOW}, ${NOW})`

/** One tick over issue 1, queued in the old engine with `over`, and issue 2, a plain item. */
async function wakeTick(
  sql: postgres.Sql,
  over: Parameters<typeof oldItem>[2],
  reads: ConditionReads,
  load: LoadSignals = signals(),
) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await oldItem(sql, `${SHOP}#1`, over)
  const result = await tick(deps(sql, github(P1(1), P1(2)), load, reads))
  return { result, rows: await queueRows(sql) }
}

const waitingOnJsr = { status: `waiting`, waitsOn: [JSR] }
const stillWaiting = [
  [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
  [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
]

Deno.test(`a waiting item whose JSR version is published would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

Deno.test(`a waiting item whose JSR version is yanked or unpublished keeps waiting`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, conditions())
    expect(rows).toEqual(stillWaiting)
  })
})

/** An old row waiting only for the start date `date`; {@link NOW} is 2026-11-12 in UTC. */
const waitingUntil = (date: string) => ({ status: `waiting`, waitsOn: [`not before ${date}`] })

Deno.test(`a waiting item whose start date is today would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-12`), conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-12 arrived`,
    ])
  })
})

Deno.test(`a waiting item whose start date passed would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-11`), conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-11 arrived`,
    ])
  })
})

Deno.test(`a waiting item whose start date is tomorrow keeps waiting`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingUntil(`2026-11-13`), conditions())
    expect(rows).toEqual(stillWaiting)
  })
})

const PIPELINES_HOLD = `pipelines spy4x/seed pull_request_metadata 20 after 2231`
const PIPELINES_LINE = `Needs pipelines: 20 green pull_request_metadata in spy4x/seed after 2231`
const greens = (met: boolean | null) => conditions({ pipelinesMet: () => Promise.resolve(met) })

/**
 * One tick over issue 1, whose body is `body`, and issue 2, a plain item, both queued in the new
 * queue; `old` adds issue 1 to the old engine's queue too.
 */
async function pipelinesTick(
  sql: postgres.Sql,
  body: string,
  reads: ConditionReads,
  old?: Parameters<typeof oldItem>[2],
) {
  await project(sql, SHOP, 1)
  await planned(sql)
  if (old) await oldItem(sql, `${SHOP}#1`, old)
  const fake = github(P1(1), P1(2))
  fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body })
  await tick(deps(sql, fake, signals(), reads))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])
}

Deno.test(`a queued item with an unmet "Needs pipelines" line waits on it, named in the reason`, async () => {
  await withSchema(async (sql) => {
    expect(await pipelinesTick(sql, `Plan.\n\n${PIPELINES_LINE}\n`, greens(false))).toEqual([
      [DecisionKind.Waiting, `${SHOP}#1`, PIPELINES_HOLD, [PIPELINES_HOLD]],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`, []],
    ])
    const [row] =
      await sql`SELECT status, reason, waits_on FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({
      status: QueueStatus.Waiting,
      reason: PIPELINES_HOLD,
      waits_on: [PIPELINES_HOLD],
    })
  })
})

Deno.test(`a queued item with a future "Not before" line waits on its date, named in the reason`, async () => {
  await withSchema(async (sql) => {
    const hold = `not before 2026-11-13`
    const body = `Plan.\n\nNot before: 2026-11-13\n\n${PIPELINES_LINE}`
    expect(await pipelinesTick(sql, body, greens(false))).toEqual([
      [DecisionKind.Waiting, `${SHOP}#1`, hold, [hold]],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`, []],
    ])
    const [row] =
      await sql`SELECT status, reason, waits_on FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ status: QueueStatus.Waiting, reason: hold, waits_on: [hold] })
  })
})

Deno.test(`an item held by its "Not before" line is queued on that date in UTC`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, `Not before: 2026-11-13`, conditions()))[0][0])
      .toBe(DecisionKind.Waiting)
    const fake = github(P1(1), P1(2))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(P1(1), SHOP),
      body: `Not before: 2026-11-13`,
    })
    await tick({ ...deps(sql, fake), now: () => new Date(`2026-11-13T00:00:00.000Z`) })
    const [row] = await sql`SELECT status FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row.status).not.toBe(QueueStatus.Waiting)
    const last = (await decisions(sql)).filter((d) => d.issue === `${SHOP}#1`).at(-1)
    expect([last?.kind, last?.waits_on]).toEqual([DecisionKind.WouldStart, []])
  })
})

Deno.test(`a queued item whose "Not before" date is today is not held by it`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, `Not before: 2026-11-12`, conditions()))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
  })
})

Deno.test(`a queued item names every unmet "Needs pipelines" line, and not the met one`, async () => {
  await withSchema(async (sql) => {
    const other = `pipelines spy4x/seed push 1 after 9`
    const met = `pipelines spy4x/seed cron 2 after 9`
    const body = `${PIPELINES_LINE}\nNeeds pipelines: 2 green cron in spy4x/seed after 9\n` +
      `Needs pipelines: 1 green push in spy4x/seed after 9`
    const reads = conditions({ pipelinesMet: (entry) => Promise.resolve(entry === met) })
    expect((await pipelinesTick(sql, body, reads))[0]).toEqual([
      DecisionKind.Waiting,
      `${SHOP}#1`,
      `${PIPELINES_HOLD}, ${other}`,
      [PIPELINES_HOLD, other],
    ])
  })
})

Deno.test(`a queued item whose "Needs pipelines" line is met would start`, async () => {
  await withSchema(async (sql) => {
    expect((await pipelinesTick(sql, PIPELINES_LINE, greens(true)))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
  })
})

Deno.test(`a queued item whose "Needs pipelines" line Woodpecker cannot read is skipped`, async () => {
  const down = conditions({ pipelinesMet: () => Promise.reject(new Error(`down`)) })
  for (const reads of [greens(null), down]) {
    await withSchema(async (sql) => {
      expect((await pipelinesTick(sql, PIPELINES_LINE, reads))[0]).toEqual([
        DecisionKind.Skipped,
        `${SHOP}#1`,
        `Woodpecker could not read ${PIPELINES_HOLD}`,
        [],
      ])
    })
  }
})

Deno.test(`a queued item over 5 "Needs pipelines" lines is skipped without asking Woodpecker`, async () => {
  await withSchema(async (sql) => {
    const body = Array.from(
      { length: 6 },
      (_, i) => `Needs pipelines: ${i + 1} green push in spy4x/seed after 9`,
    ).join(`\n`)
    const { calls, counted } = counting(greens(false))
    expect((await pipelinesTick(sql, body, counted))[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `it names 6 pipelines holds, over 5`,
      [],
    ])
    expect(calls).toEqual([])
  })
})

Deno.test(`an item that finishes a merge is not held by an unmet "Needs pipelines" line`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting(greens(false))
    expect((await pipelinesTick(sql, PIPELINES_LINE, counted, { mergeAfter: true }))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `next in the queue: p1`,
      [],
    ])
    expect(calls).toEqual([])
  })
})

const waitingOnHold = { status: `waiting`, waitsOn: [PIPELINES_HOLD] }

Deno.test(`a waiting item whose pipelines hold is met would start, named as woken`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnHold, greens(true))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its pipelines hold is met: ${PIPELINES_HOLD}`,
    ])
  })
})

Deno.test(`a waiting item whose pipelines hold is unmet or unreadable keeps waiting`, async () => {
  for (const reads of [greens(false), greens(null)]) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(sql, waitingOnHold, reads)
      expect(rows).toEqual(stillWaiting)
    })
  }
})

Deno.test(`each distinct pipelines hold is read once per pass`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#3`, waitingOnHold)
    const { calls, counted } = counting(greens(false))
    await wakeTick(sql, waitingOnHold, counted)
    expect(calls).toEqual([PIPELINES_HOLD])
  })
})

Deno.test(`the first met entry of waits_on names the wake, a pipelines hold or a start date`, async () => {
  const date = `not before 2026-11-12`
  for (
    const [waitsOn, why] of [
      [[PIPELINES_HOLD, date], `its pipelines hold is met: ${PIPELINES_HOLD}`],
      [[date, PIPELINES_HOLD], `its start date 2026-11-12 arrived`],
    ] as const
  ) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(
        sql,
        { status: `waiting`, waitsOn: [...waitsOn] },
        greens(true),
      )
      expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${why}`])
    })
  }
})

/** An old row whose start date arrived at {@link NOW} and that also waits on {@link JSR}. */
const dateAndJsr = { status: `waiting`, waitsOn: [`not before 2026-11-12`, JSR] }

Deno.test(`an arrived start date wakes an item whose JSR version is published`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, dateAndJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: its start date 2026-11-12 arrived`,
    ])
  })
})

Deno.test(`an arrived start date keeps waiting on an unpublished or unread JSR version`, async () => {
  const unread = conditions({ jsrPublished: () => Promise.reject(new Error(`down`)) })
  for (const reads of [conditions(), unread]) {
    await withSchema(async (sql) => {
      const { rows } = await wakeTick(sql, dateAndJsr, reads)
      expect(rows).toEqual(stillWaiting)
    })
  }
})

Deno.test(`an arrived start date keeps waiting on a JSR version whose release is unfinished`, async () => {
  await withSchema(async (sql) => {
    await release(sql)
    const { rows } = await wakeTick(sql, dateAndJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a published version whose release is unfinished wakes nothing and says so`, async () => {
  await withSchema(async (sql) => {
    await release(sql)
    const { result, rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
    expect(result?.lines).toContain(
      `${SHOP}#1 keeps waiting: the release of ${JSR} is unfinished`,
    )
  })
})

Deno.test(`a release that joined an unfinished one of the version holds the package back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { id: 1, stage: `done`, recipe: { jsr: [`@spy4x/other`] } })
    await release(sql, { id: 2, version: null, joinedTo: 1 })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a release whose recipe cannot be read holds the package back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { recipe: { jsr: `@spy4x/platform` } })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a finished release, another version's or another package's holds nothing back`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { id: 1, stage: `done` })
    await release(sql, { id: 2, stage: `failed` })
    await release(sql, { id: 3, stage: `resolved` })
    await release(sql, { id: 4, version: `9.9.9` })
    await release(sql, { id: 5, recipe: { jsr: [`@spy4x/other`] } })
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

/**
 * Adds a release the tick cuts itself (`queue_releases`) at `stage`, of {@link JSR}'s package and
 * version unless `version` is `null`, joined to `joinedTo`; answers its id.
 */
async function cutRelease(
  sql: postgres.Sql,
  stage: string,
  version: string | null = `1.2.3`,
  joinedTo: string | null = null,
): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, version, stage,
      joined_to, created_at, updated_at)
    VALUES (${id}, ${`spy4x/ts-libs#${id}`}, 'spy4x/ts-libs', 'acme/ringmaster-next#9', 'patch',
      ${sql.json({ jsr: [`@spy4x/platform`] })}, ${version}, ${stage}, ${joinedTo}, ${NOW},
      ${NOW})`
  return id
}

Deno.test(`a waiting item on a version the tick's own release still publishes keeps waiting, and wakes once it is done`, async () => {
  await withSchema(async (sql) => {
    await cutRelease(sql, `publish`)
    const { result, rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
    expect(result?.lines).toContain(
      `${SHOP}#1 keeps waiting: the release of ${JSR} is unfinished`,
    )
    await sql`UPDATE queue_releases SET stage = 'done'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, github(P1(1), P1(2)), signals(), published))
    expect((await queueRows(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${JSR} is published`,
    ])
  })
})

Deno.test(`a release the tick cuts that joined an unfinished one of the version holds the package back`, async () => {
  await withSchema(async (sql) => {
    const leader = await cutRelease(sql, `done`)
    await sql`UPDATE queue_releases SET recipe = ${sql.json({ jsr: [`@spy4x/other`] })}`
    await cutRelease(sql, `queued`, null, leader)
    const { rows } = await wakeTick(sql, waitingOnJsr, published)
    expect(rows).toEqual(stillWaiting)
  })
})

Deno.test(`a JSR wake missing from the shadow queue is made with the old row's rank`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { ...waitingOnJsr, rank: 7 })
    const fake = github()
    fake.views.set(`${SHOP}#1`, fake.view(P1(1), SHOP))
    const result = await tick(deps(sql, fake, signals(), published))
    expect(await items(sql)).toMatchObject([{ issue: `${SHOP}#1`, rank: 7, source: `p1` }])
    expect(result?.lines).toContain(`queued ${SHOP}#1 again: ${JSR} is published`)
  })
})

Deno.test(`a watch that passed goes first and outside its project's limit, as a merge follow-up`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows, result } = await wakeTick(sql, { watches: watch(), rank: 5 }, pipeline(`success`))
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 2 of 1 lead runs`],
    ])
    expect((await decisions(sql))[0].rank).toBe(0)
    expect(result?.decisions.map((d) => d.cause)).toEqual([`merge`, undefined])
  })
})

Deno.test(`a watch that passed still waits under a full ceiling`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    await meta(sql, `max_leads`, `2`)
    await oldItem(sql, `${SHOP}#2`, { watches: watch() })
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`))
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Stopped, null, `2 of 2 lead runs are active overall`],
    ])
  })
})

Deno.test(`a watch that failed would start, under its project's limit, as a stopped-merge follow-up`, async () => {
  await withSchema(async (sql) => {
    const { rows, result } = await wakeTick(sql, { watches: watch() }, pipeline(`failure`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ended failure`,
    ])
    expect(result?.decisions.map((d) => [d.issue, d.cause])).toEqual([
      [`${SHOP}#1`, `merge-stopped`],
      [`${SHOP}#2`, undefined],
    ])
  })
})

Deno.test(`a watch that failed takes no slot past its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`failure`))
    expect(rows[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `shop has 1 of 1 lead runs`,
    ])
  })
})

Deno.test(`a blocked pipeline wakes the item for the owner's action`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`blocked`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ${OWNER_STOP}`,
    ])
  })
})

Deno.test(`a watch still running is skipped before the lead slot is asked for`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`running`))
    expect(rows).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, WATCHING],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
      [DecisionKind.Stopped, null, `2 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`a watch running past 3 hours stops and wakes the item`, async () => {
  await withSchema(async (sql) => {
    const pendingSince = new Date(NOW.getTime() - MAX_WATCH_MS - 1).toISOString()
    const { rows } = await wakeTick(sql, { watches: watch({ pendingSince }) }, pipeline(`running`))
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} is still running or unreadable after 3 hours`,
    ])
  })
})

Deno.test(`a watch running for exactly 3 hours is still watched`, async () => {
  await withSchema(async (sql) => {
    const pendingSince = new Date(NOW.getTime() - MAX_WATCH_MS).toISOString()
    const { rows } = await wakeTick(sql, { watches: watch({ pendingSince }) }, pipeline(`running`))
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a done row with watches left is read by nobody and stays held`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting(pipeline(`success`))
    const { rows } = await wakeTick(sql, { status: `done`, watches: watch() }, counted)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`done`)])
    expect(calls).toEqual([])
  })
})

Deno.test(`a stopped pass makes no condition read`, async () => {
  await withSchema(async (sql) => {
    await meta(sql, `paused`, `owner away`)
    const { calls, counted } = counting(published)
    await oldItem(sql, `${SHOP}#3`, waitingOnJsr)
    const { rows } = await wakeTick(sql, { watches: watch() }, counted)
    expect(rows.map((row) => row[0])).toEqual([DecisionKind.Stopped])
    expect(calls).toEqual([])
  })
})

Deno.test(`each distinct version and pipeline is read once`, async () => {
  await withSchema(async (sql) => {
    const { calls, counted } = counting()
    await oldItem(sql, `${SHOP}#3`, waitingOnJsr)
    await oldItem(sql, `${SHOP}#4`, { watches: watch() })
    await oldItem(sql, `${SHOP}#5`, { ...waitingOnJsr, watches: watch() })
    await wakeTick(sql, waitingOnJsr, counted)
    expect(calls.sort()).toEqual([WATCHED, JSR].sort())
  })
})

Deno.test(`a condition read that throws counts as not met and fails nothing`, async () => {
  await withSchema(async (sql) => {
    const over = { status: `waiting`, waitsOn: [JSR, PIPELINES_HOLD], watches: watch() }
    const { rows } = await wakeTick(sql, over, {
      jsrPublished: () => Promise.reject(new Error(`down`)),
      pipelineStatus: () => Promise.reject(new Error(`down`)),
      pipelinesMet: () => Promise.reject(new Error(`down`)),
    })
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a watch value that is no list wakes nothing and adds a line`, async () => {
  await withSchema(async (sql) => {
    const { result, rows } = await wakeTick(sql, { watches: { pipeline: WATCHED } }, published)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
    expect(
      result?.lines.some((line) => line.startsWith(`pipeline watch of ${SHOP}#1 failed: `)),
    )
      .toBe(true)
  })
})

Deno.test(`an empty watch list counts as passed`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: [] }, conditions())
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: it watches no pipeline any more`,
    ])
  })
})

/** Ticks once with a run's stored watch on issue 1 of the new queue, its pipeline at `status`. */
async function ownWatchTick(sql: postgres.Sql, status: string) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await settledRow(sql, `${SHOP}#1`, {
    handoff: `H`,
    watches: watch({ pendingSince: NOW_ISO }),
  })
  await tick(deps(sql, github(P1(1), P1(2)), signals(), pipeline(status)))
  const [row] = await sql`SELECT watches FROM queue_items WHERE issue = ${`${SHOP}#1`}`
  const brief = leadBriefText(`B`, (await readBriefItem(sql, `${SHOP}#1`))!, NO_WHY, NO_FACTS)
  return { rows: await queueRows(sql), watches: row.watches, brief }
}

const NOW_ISO = NOW.toISOString()

Deno.test(`a run's watch that passed wakes its item and the next brief carries its after steps`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `success`)
    expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`])
    expect(watches).toBeNull()
    expect(brief).toContain(`- Where an earlier run left it: ${WATCHED} passed; now: publish`)
    expect(brief).toContain(
      `H\n\n## Pipeline passed\n\nThe tick saw ${WATCHED} passed; now: publish`,
    )
  })
})

Deno.test(`a run's watch that failed wakes its item with the failure as the reason`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `failure`)
    expect(rows[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} ended failure`,
    ])
    expect(watches).toBeNull()
    expect(brief).toContain(`- Where an earlier run left it: ${WATCHED} ended failure`)
    expect(brief).toContain(`## Pipeline watch stopped\n\n${WATCHED} ended failure.`)
    expect(brief).not.toContain(`publish`)
  })
})

Deno.test(`a run's watch still running keeps its item skipped as watching`, async () => {
  await withSchema(async (sql) => {
    const { rows, watches, brief } = await ownWatchTick(sql, `running`)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
    expect(watches).toEqual(watch({ pendingSince: NOW_ISO }))
    expect(brief).not.toContain(`## Pipeline`)
  })
})

Deno.test(`an item the old tick merges in code stays skipped and its watch is not read`, async () => {
  await withSchema(async (sql) => {
    const over = { merges: { pr: 12 }, watches: watch() }
    const { calls, counted } = counting(pipeline(`success`))
    const { rows } = await wakeTick(sql, over, counted)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
    expect(calls).toEqual([])
  })
})

Deno.test(`a run's watch waits while its row still holds merges: the merge goes first`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const merges = [{ pr: `${SHOP}#8`, head: `a`.repeat(40) }]
    await settledRow(sql, `${SHOP}#1`, { merges, watches: watch({ pendingSince: NOW_ISO }) })
    const { calls, counted } = counting(pipeline(`success`))
    const result = await tick(deps(sql, github(P1(1), P1(2)), signals(), counted))
    const [row] = await sql`SELECT watches, reason FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ watches: watch({ pendingSince: NOW_ISO }), reason: null })
    expect(calls).toEqual([])
    expect(result?.lines.some((line) => line.startsWith(`pipeline watch of ${SHOP}#1`)))
      .toBe(false)
  })
})

Deno.test(`a new plan keeps a queued item whose run's watch has not settled`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await settledRow(sql, `${SHOP}#1`, { watches: watch({ pendingSince: NOW_ISO }) })
    const fake = github(P1(1), P1(2), P1(3))
    fake.issues.set(SHOP, [P1(1), P1(2)])
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    fake.issues.set(SHOP, [P1(3)])
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    const [row] = await sql`SELECT status, watches FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row).toEqual({ status: QueueStatus.Queued, watches: watch({ pendingSince: NOW_ISO }) })
    expect((await items(sql)).find((each) => each.issue === `${SHOP}#2`)?.status)
      .toBe(QueueStatus.Dropped)
  })
})

Deno.test(`a waiting item with an unsettled watch stays skipped when its blocker closed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

Deno.test(`a waiting item whose watch settled would start while its blocker is open`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, fake.view(issue(4), `acme/seed`))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

/**
 * The fake `gh` with issue 1 blocked through a blocked-by link by the open acme/seed#4, which
 * someone else wrote, so the tick does not queue it first.
 */
function blockedByLink(...others: ReturnType<typeof issue>[]): FakeGh {
  const fake = github(P1(1), ...others)
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
  ])
  const outside = { ...issue(4), author: { login: `someone-else` } }
  fake.views.set(`acme/seed#4`, fake.view(outside, `acme/seed`))
  return fake
}

Deno.test(`a pass writes one row for each item already waiting, and none for one it parks itself`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    const fake = blockedByLink(P1(2), P1(3))
    fake.blockedBy.set(`${SHOP}#2`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    // 3 is parked by the walk itself: its "Needs first" is not a blocked-by link the plan reads.
    fake.views.set(`${SHOP}#3`, { ...fake.view(P1(3), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Skipped, `${SHOP}#2`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Waiting, `${SHOP}#3`, `blocked by ${SHOP}#11`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a pass with only waiting items still ends as a pass with no queued item`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await tick(deps(sql, blockedByLink()))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a merge run reads no blockers and no "Needs first"`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body: `Needs first: #9` })
    fake.views.set(`${SHOP}#9`, fake.view(issue(9), SHOP))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

Deno.test(`a merge run on a closed issue is dropped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Dropped, `${SHOP}#1`, `closed`])
  })
})

Deno.test(`a merge run on an issue that is no candidate any more is dropped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    const fake = github(P1(1))
    const taken = issue(1, [`p1-critical`, `in-progress`])
    fake.views.set(`${SHOP}#1`, fake.view(taken, SHOP))
    await tick(deps(sql, fake, signals(), pipeline(`success`)))
    expect((await held(sql))[0]).toEqual([
      DecisionKind.Dropped,
      `${SHOP}#1`,
      `no longer a candidate`,
    ])
  })
})

Deno.test(`a merge run the old engine queued after a pass goes outside its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { mergeAfter: true }, conditions())
    expect(rows[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, START])
  })
})

Deno.test(`a merge run the old engine queued after a stop stays under its project's limit`, async () => {
  await withSchema(async (sql) => {
    await run(sql)
    const { rows } = await wakeTick(sql, { mergeStopped: true }, conditions())
    expect(rows[0]).toEqual([
      DecisionKind.Skipped,
      `${SHOP}#1`,
      `shop has 1 of 1 lead runs`,
    ])
  })
})

/** The decision on tooling issue 2 of {@link withMilestone}, with the old queue holding it as `over`. */
async function toolingMergeRun(
  sql: postgres.Sql,
  over: Parameters<typeof oldItem>[2],
  reads: ConditionReads,
) {
  await project(sql, SHOP, 5)
  await planned(sql)
  await oldItem(sql, `${SHOP}#2`, over)
  await tick(deps(sql, withMilestone(), signals(), reads))
  return (await held(sql)).find((row) => row[1] === `${SHOP}#2`)
}

Deno.test(`a tooling item whose watch passed is not held behind its milestone`, async () => {
  await withSchema(async (sql) => {
    expect(await toolingMergeRun(sql, { watches: watch() }, pipeline(`success`))).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#2`,
      `woken: ${WATCHED} passed`,
    ])
  })
})

Deno.test(`a tooling item the old engine queued after a stop is not held behind its milestone`, async () => {
  await withSchema(async (sql) => {
    expect(await toolingMergeRun(sql, { mergeStopped: true }, conditions())).toEqual([
      DecisionKind.WouldStart,
      `${SHOP}#2`,
      `next in the queue: p1-tooling`,
    ])
  })
})

Deno.test(`a held pass lets a settled watch through as finishing and holds new work`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`), BUSY)
    expect(rows).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`a held pass at its finishing cap skips a settled watch`, async () => {
  await withSchema(async (sql) => {
    await meta(sql, `load_finish_cap`, `0`)
    const { rows } = await wakeTick(sql, { watches: watch() }, pipeline(`success`), BUSY)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, capped(0, 0)])
  })
})

Deno.test(`a held pass holds an item woken by a JSR version, which finishes nothing`, async () => {
  await withSchema(async (sql) => {
    const { rows } = await wakeTick(sql, waitingOnJsr, published, BUSY)
    expect(rows[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`])
  })
})

Deno.test(`the inputs name queued watches without merges`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    await oldItem(sql, `${SHOP}#2`, { watches: watch(), merges: { pr: 1 } })
    await oldItem(sql, `${SHOP}#3`, { status: `done`, watches: watch() })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.watching).toEqual([`${SHOP}#1`])
  })
})

const OKO = `acme/oko`
/** CPU pressure between the default lower limit of 20 and the upper limit of 40. */
const BETWEEN = signals(30, 0)
const LOWER = `user CPU pressure 30% over 20%`
const FOR_FOCUS = `held for the focus: ${LOWER}`
const SEED_CWD = `/home/u/sync/code/worktrees/seed/feat/x`
const START = `next in the queue: p1`

/** Opens `issues` in `repo` on the fake `gh`. */
function open(fake: FakeGh, repo: string, ...issues: ReturnType<typeof issue>[]): FakeGh {
  fake.issues.set(repo, issues)
  for (const each of issues) fake.views.set(`${repo}#${each.number}`, fake.view(each, repo))
  return fake
}

/** An open issue of `repo` as GitHub lists it under "blocked by". */
const blocker = (repo: string, number: number) => ({
  number,
  state: `open`,
  repository_url: `https://api.github.com/repos/${repo}`,
})

/** Registers acme/shop, the focus, and acme/seed behind it, each with room and planned. */
async function focusAndSeed(sql: postgres.Sql) {
  await project(sql, SHOP, 5, 0)
  await project(sql, SEED, 5, 1)
  await planned(sql)
  await planned(sql, SEED)
}

/** Sets the old engine's "Focus today" date of the project `name`. */
const focusUntil = (sql: postgres.Sql, name: string, until: string | null) =>
  sql`INSERT INTO engine_project_priorities (project, weight, focus_until, updated_at)
    VALUES (${name}, 5, ${until}, ${NOW})`

/** Load signals with these readings that count how often each is read. */
function counted(pressure: number, ciPending: number) {
  const reads = { pressure: 0, ci: 0 }
  const load: LoadSignals = {
    pressure: () => {
      reads.pressure++
      return Promise.resolve(pressure)
    },
    ciPending: () => {
      reads.ci++
      return Promise.resolve(ciPending)
    },
  }
  return { reads, load }
}

Deno.test(`between the limits a focus item starts and another waits, with no load hold row`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(P1(1)), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
    ])
    expect(await loadHolds(sql)).toEqual([])
  })
})

Deno.test(`a pass that only held items for the focus ends by counting them`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
      [DecisionKind.Stopped, null, `2 queued item(s) held for the focus: ${LOWER}`],
    ])
  })
})

Deno.test(`an item the old queue holds done keeps that reason between the limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { status: `done` })
    await tick(deps(sql, open(github(), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, oldQueueHolds(`done`)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`between the limits a blocker the focus reaches through a chain starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const fake = open(github(P1(1)), SEED, P1(5), P1(6), P1(7))
    fake.blockedBy.set(`${SHOP}#1`, [blocker(SEED, 5)])
    fake.blockedBy.set(`${SEED}#5`, [blocker(SEED, 6)])
    await tick(deps(sql, fake, BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`${SEED}#5`])],
      [DecisionKind.Skipped, `${SEED}#5`, waitsInQueue([`${SEED}#6`])],
      [DecisionKind.WouldStart, `${SEED}#6`, START],
      [DecisionKind.Skipped, `${SEED}#7`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits an unblock item whose root is in the focus starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    const fake = open(open(github(P1(1)), OKO, issue(3)), SEED, P1(2))
    fake.blockedBy.set(`${SHOP}#1`, [blocker(OKO, 3)])
    await tick(deps(sql, fake, BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`${OKO}#3`])],
      [
        DecisionKind.WouldStart,
        `${OKO}#3`,
        `${SHOP}#1 waits on it; it runs outside its project's lead limit`,
      ],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits a handoff item outside the focus starts, with no finishing cap`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `load_finish_cap`, `0`)
    await oldItem(sql, `${SEED}#2`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits an item outside the focus that finishes a merge starts`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { mergeAfter: true })
    await oldItem(sql, `${SEED}#3`, { mergeStopped: true })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3), P1(4)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.WouldStart, `${SEED}#3`, START],
      [DecisionKind.Skipped, `${SEED}#4`, FOR_FOCUS],
    ])
  })
})

Deno.test(`between the limits only focus repositories get a planning run`, async () => {
  const cases: [LoadSignals, string[]][] = [
    [BETWEEN, [`shop`]],
    [signals(0, 0), [`shop`, `seed`]],
  ]
  for (const [load, expected] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 5, 0)
      await project(sql, SEED, 5, 1)
      await tick(deps(sql, open(github(P1(1), P1(2)), SEED, P1(3), P1(4)), load))
      const plans = (await decisions(sql)).filter((d) => d.kind === DecisionKind.WouldPlan)
      expect(plans.map((d) => d.project)).toEqual(expected)
    })
  }
})

Deno.test(`the lower limits read as stored, off at 0, and as half the upper when invalid`, async () => {
  const cases: [Record<string, string>, LoadSignals, string | null][] = [
    [{ cpu_pressure_other_percent: `0` }, signals(30, 0), null],
    [{ cpu_pressure_other_percent: `35` }, signals(30, 0), null],
    [{ cpu_pressure_other_percent: `25` }, signals(30, 0), `user CPU pressure 30% over 25%`],
    [{ cpu_pressure_other_percent: `abc` }, signals(30, 0), LOWER],
    [{ cpu_pressure_percent: `36` }, signals(30, 0), `user CPU pressure 30% over 18%`],
    [{ ci_pending_other_limit: `0` }, signals(0, 3), null],
    [{ ci_pending_other_limit: `3` }, signals(0, 3), null],
    [{ ci_pending_other_limit: `1` }, signals(0, 3), `CI backlog 3 pending over 1`],
    [{ ci_pending_other_limit: `abc` }, signals(0, 3), `CI backlog 3 pending over 2`],
    [{ ci_pending_limit: `5` }, signals(0, 4), `CI backlog 4 pending over 3`],
  ]
  for (const [settings, load, why] of cases) {
    await withSchema(async (sql) => {
      await focusAndSeed(sql)
      for (const [key, value] of Object.entries(settings)) await meta(sql, key, value)
      await tick(deps(sql, open(github(), SEED, P1(2)), load))
      expect((await held(sql))[0]).toEqual(
        why
          ? [DecisionKind.Skipped, `${SEED}#2`, `held for the focus: ${why}`]
          : [DecisionKind.WouldStart, `${SEED}#2`, START],
      )
    })
  }
})

Deno.test(`focus today counts a registered project until its date, lead limit or not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1, 0)
    await project(sql, SEED, 0, 1)
    await project(sql, OKO, 1, 2)
    await project(sql, `acme/zond`, 1, 3)
    await project(sql, `acme/mig`, 1, 4)
    await focusUntil(sql, `seed`, `2026-11-20`)
    await focusUntil(sql, `oko`, NOW.toISOString())
    await focusUntil(sql, `zond`, `2026-11-12T04:59:59.999Z`)
    await focusUntil(sql, `mig`, null)
    await focusUntil(sql, `unregistered`, `2026-11-20`)
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.focusToday).toEqual([SEED])
  })
})

Deno.test(`between the limits a project focused today starts and an expired one waits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    await focusUntil(sql, `seed`, `2026-11-12T05:00:00.001Z`)
    await focusUntil(sql, `oko`, `2026-11-12T04:59:59.999Z`)
    await tick(deps(sql, open(open(github(), SEED, P1(2)), OKO, P1(3)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, `${OKO}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`the focus's items go first on a pass with no load`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await project(sql, OKO, 5, 2)
    await planned(sql, OKO)
    await focusUntil(sql, `oko`, `2026-11-20`)
    await tick(deps(sql, open(open(github(P1(1)), SEED, P1(2)), OKO, P1(3))))
    expect((await held(sql)).map((row) => row[1])).toEqual([
      `${SHOP}#1`,
      `${OKO}#3`,
      `${SEED}#2`,
    ])
  })
})

Deno.test(`pressure over its lower limit asks Woodpecker nothing`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `ci_pending_limit`, `0`)
    await meta(sql, `ci_pending_other_limit`, `2`)
    const { reads, load } = counted(30, 9)
    await tick(deps(sql, open(github(), SEED, P1(2)), load))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS])
    expect(reads).toEqual({ pressure: 1, ci: 0 })
  })
})

Deno.test(`a pass reads each signal once for both pairs of limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const { reads, load } = counted(10, 1)
    await tick(deps(sql, open(github(), SEED), load))
    expect(reads).toEqual({ pressure: 1, ci: 1 })
  })
})

Deno.test(`a held pass does not read the lower limits`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    // Were the lower limits read, this pressure would pass them and Woodpecker would be asked.
    await meta(sql, `cpu_pressure_other_percent`, `60`)
    const { reads, load } = counted(50, 0)
    await tick(deps(sql, open(github(), SEED), load))
    expect(reads).toEqual({ pressure: 1, ci: 0 })
  })
})

Deno.test(`at a cap of 1 the focus's handoff item wins over a parked run outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `load_finish_cap`, `1`)
    const id = await parked(sql, { cwd: SEED_CWD })
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await tick(deps(sql, open(github(P1(1)), SEED), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, null, `continue ${id}: ${capped(1, 1)}`],
      [DecisionKind.Stopped, null, `${WHY}; new work held, 1 finishing run(s) let through`],
    ])
  })
})

Deno.test(`a focus parked run goes before the queue and one outside the focus after it`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const outside = await parked(sql, {
      cwd: SEED_CWD,
      at: new Date(NOW.getTime() - 60_000),
    })
    const inside = await parked(sql)
    await tick(deps(sql, open(github(P1(1)), SEED)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${inside}`],
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldContinue, null, `continue parked run ${outside}`],
    ])
  })
})

Deno.test(`a ceiling the queue fills ends the pass before the parked runs outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `max_leads`, `1`)
    await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(P1(1), P1(2)), SEED)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`a ceiling a parked run outside the focus meets adds no other ending row`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await meta(sql, `max_leads`, `1`)
    await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(P1(1)), SEED, P1(2)), BETWEEN))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SEED}#2`, FOR_FOCUS],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`with no focus repository a full ceiling ends the parked runs without the no-focus row`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES ('oko', 5, ${NOW})`
    await meta(sql, `max_leads`, `1`)
    const cwd = `/home/u/sync/code/oko`
    const first = await parked(sql, { cwd, at: new Date(NOW.getTime() - 60_000) })
    await parked(sql, { cwd })
    await tick(deps(sql, github()))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${first}`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an exclusive item holds every parked run of its project outside the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    const first = await parked(sql, { cwd: SEED_CWD, at: new Date(NOW.getTime() - 60_000) })
    const second = await parked(sql, { cwd: SEED_CWD })
    await tick(deps(sql, open(github(), SEED, issue(2, [`p1-critical`, `exclusive`]))))
    const alone = `seed runs alone: ${SEED}#2`
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, START],
      [DecisionKind.Skipped, null, `continue ${first}: ${alone}`],
      [DecisionKind.Skipped, null, `continue ${second}: ${alone}`],
    ])
  })
})

const SEED_4 = {
  number: 4,
  state: `open`,
  repository_url: `https://api.github.com/repos/acme/seed`,
}
const through = (n: number) => `${WHY}; new work held, ${n} finishing run(s) let through`

/** Registers shop with `leads` leads and nothing left to plan. */
async function ready(sql: postgres.Sql, leads = 5) {
  await project(sql, SHOP, leads)
  await planned(sql)
}

/** Mirrors a red main of `repo`, as the old engine's `red_mains` row reads now. */
const redMain = (sql: postgres.Sql, repo: string, pipeline: number, fix: string | null = null) =>
  sql`INSERT INTO engine_red_mains (repo, pipeline, issue) VALUES (${repo}, ${pipeline}, ${fix})
    ON CONFLICT (repo) DO UPDATE SET pipeline = excluded.pipeline, issue = excluded.issue`

/** Adds an old queue item with one pending merge of `pr`. */
const pendingMerge = (sql: postgres.Sql, ref: string, pr: string, status = `queued`) =>
  oldItem(sql, ref, { status, merges: [{ pr }] })

/** The pass's red-main rows, in order. */
const redRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => RED_MAIN_KINDS.includes(kind as DecisionKind))

const redKinds = async (sql: postgres.Sql) => (await redRows(sql)).map(([kind]) => kind)
const heldItems = async (sql: postgres.Sql) =>
  (await redRows(sql)).filter(([kind]) => kind === HOLD).map(([, ref]) => ref)
const streaks = (sql: postgres.Sql) =>
  sql`SELECT repo, pipeline, issue FROM tick_red_mains ORDER BY repo`
const RED = `main of ${SHOP} is red (pipeline 7)`
const HOLD = DecisionKind.WouldHoldMerge
const FILE = DecisionKind.WouldFileFix
const ALERT = DecisionKind.WouldAlert
const RELEASE = DecisionKind.WouldRelease

Deno.test(`a red main holds an item with a pending merge there, not one in a green repository`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await pendingMerge(sql, `${SHOP}#2`, `acme/seed#12`)
    await tick(deps(sql, github(P1(1), P1(2))))
    expect(await redRows(sql)).toEqual([
      [FILE, null, `would file a fix issue: ${RED}`],
      [ALERT, null, `would alert: ${RED}`],
      [HOLD, `${SHOP}#1`, `held merge of ${SHOP}#11: ${RED}`],
    ])
    // The hold is an extra row: the item keeps the skip the old tick's merge gives it.
    expect(await held(sql)).toContainEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
  })
})

Deno.test(`only queued and waiting items with readable merges are held`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`, `waiting`)
    await pendingMerge(sql, `${SHOP}#2`, `${SHOP}#12`, `done`)
    await oldItem(sql, `${SHOP}#3`, { merges: { pr: `${SHOP}#13` } })
    await tick(deps(sql, github()))
    expect(await heldItems(sql)).toEqual([`${SHOP}#1`])
  })
})

Deno.test(`the item whose issue is the streak's fix issue is not held`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#1`)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await pendingMerge(sql, `${SHOP}#2`, `${SHOP}#12`)
    await tick(deps(sql, github(P1(1), P1(2))))
    expect(await heldItems(sql)).toEqual([`${SHOP}#2`])
  })
})

Deno.test(`two passes on one streak record one fix and one alert decision and two holds`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await tick(deps(sql, github(P1(1))))
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, HOLD, HOLD])
  })
})

Deno.test(`main going green and red again on a new pipeline records a second streak`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await tick(deps(sql, github(P1(1))))
    await sql`DELETE FROM engine_red_mains`
    await tick(deps(sql, github(P1(1))))
    expect(await streaks(sql)).toEqual([])
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE])
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE])
    await redMain(sql, SHOP, 8)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, RELEASE, FILE, ALERT])
  })
})

Deno.test(`a fix issue the mirror shows later joins the streak with no new decision`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    await tick(deps(sql, github(P1(1))))
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT])
    expect(await streaks(sql)).toEqual([{ repo: SHOP, pipeline: 7, issue: `${SHOP}#90` }])
  })
})

Deno.test(`a fix issue replaced on the same pipeline records a second streak`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await tick(deps(sql, github(P1(1))))
    await redMain(sql, SHOP, 7, `${SHOP}#91`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT, FILE, ALERT])
  })
})

Deno.test(`a streak's start moves with a new pipeline and stays with a new fix issue`, async () => {
  await withSchema(async (sql) => {
    const old = new Date(`2026-11-01T00:00:00.000Z`)
    await sql`INSERT INTO tick_red_mains (repo, pipeline, issue, since)
      VALUES (${SHOP}, 7, ${`${SHOP}#90`}, ${old})`
    const save = (pipeline: number, issue: string) =>
      sql.begin((tx) =>
        saveRedStreaks(tx, { write: [{ repo: SHOP, pipeline, issue }], remove: [] })
      )
    const since = async () => (await sql`SELECT since FROM tick_red_mains`)[0].since as Date
    await save(7, `${SHOP}#91`)
    expect(await since()).toEqual(old)
    await save(8, `${SHOP}#91`)
    expect((await since()).getTime()).toBeGreaterThan(old.getTime())
  })
})

Deno.test(`a paused pass records no red-main row and leaves tick_red_mains untouched`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `paused`, `owner away`)
    await redMain(sql, SHOP, 7)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    // A recorded streak the mirror no longer shows would be deleted by a pass that is not paused.
    await sql`INSERT INTO tick_red_mains (repo, pipeline) VALUES ('acme/seed', 3)`
    await tick(deps(sql, github(P1(1))))
    expect(await redRows(sql)).toEqual([])
    expect(await streaks(sql)).toEqual([{ repo: `acme/seed`, pipeline: 3, issue: null }])
  })
})

Deno.test(`a pass stopped by the ceiling still records the hold`, async () => {
  const stops: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
  ]
  for (const [reason, arrange] of stops) {
    await withSchema(async (sql) => {
      await ready(sql)
      await arrange(sql)
      await redMain(sql, SHOP, 7)
      await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
      await tick(deps(sql, github(P1(1))))
      expect(await held(sql)).toEqual([
        [FILE, null, `would file a fix issue: ${RED}`],
        [ALERT, null, `would alert: ${RED}`],
        [HOLD, `${SHOP}#1`, `held merge of ${SHOP}#11: ${RED}`],
        [DecisionKind.Stopped, null, reason],
      ])
    })
  }
})

Deno.test(`a streak seeded by the migration records no fix or alert decision`, async () => {
  await withSchema(async (sql) => {
    await redMain(sql, SHOP, 7, `${SHOP}#90`)
    await applyMigrations(sql, migrationNames().filter((name) => name >= RED_MAINS_MIGRATION))
    await ready(sql)
    await pendingMerge(sql, `${SHOP}#1`, `${SHOP}#11`)
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([HOLD])
  }, migrationNames().filter((name) => name < RED_MAINS_MIGRATION))
})

Deno.test(`a pass that fails records no streak, so the next pass still decides it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await redMain(sql, SHOP, 7)
    const failing = github(P1(1))
    failing.failing.add(SHOP)
    expect((await main([], deps(sql, failing))).code).toBe(1)
    expect(await streaks(sql)).toEqual([])
    expect(await redRows(sql)).toEqual([])
    await tick(deps(sql, github(P1(1))))
    expect(await redKinds(sql)).toEqual([FILE, ALERT])
  })
})

Deno.test(`a live project's red main is recorded from GitHub and the shadow tick leaves its row alone`, async () => {
  await withSchema(async (sql) => {
    const SEED = `acme/seed`
    await ready(sql)
    await project(sql, SEED, 2, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    // The mirror shows shop red and nothing for seed, which a shadow step would take for green.
    await redMain(sql, SHOP, 7)
    const fake = github(P1(1))
    fake.issues.set(SEED, [])
    const url = `https://ci.example.com/repos/19/pipeline/12/1`
    const red = {
      oid: `a`.repeat(40),
      state: `FAILURE`,
      contexts: [{ context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: url }],
    }
    fake.mainCommits.set(SEED, [red])
    fake.mainCommits.set(SHOP, [red])
    const step = () => liveRedMains(hostLiveRedDeps(sql, ghCli(fake.exec), () => {}))
    await step()
    const rows = () => sql`SELECT repo, pipeline, issue FROM tick_red_mains ORDER BY repo`
    expect(await rows()).toEqual([{ repo: SEED, pipeline: 12, issue: `${SEED}#1` }])
    await tick(deps(sql, fake))
    await step()
    expect(await rows()).toEqual([
      { repo: SEED, pipeline: 12, issue: `${SEED}#1` },
      { repo: SHOP, pipeline: 7, issue: null },
    ])
    expect(fake.calls.filter((call) => call[2] === `create`).map((call) => call[4])).toEqual([SEED])
  })
})

Deno.test(`a held pass lets a merge_after or merge_stopped item through and holds a plain one`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await oldItem(sql, `${SHOP}#3`)
    await tick(deps(sql, github(P1(1), P1(2), P1(3)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Skipped, `${SHOP}#3`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, through(2)],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`${SHOP}#1`, `${SHOP}#2`])
  })
})

Deno.test(`a full project starts a merge_after item, in a held pass too, but not merge_stopped alone`, async () => {
  for (const load of [signals(0, 0), BUSY]) {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await run(sql)
      await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
      await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
      const result = await tick(deps(sql, github(P1(1), P1(2)), load))
      expect((await held(sql)).slice(0, 2)).toEqual([
        [DecisionKind.WouldStart, `${SHOP}#1`, START],
        [DecisionKind.Skipped, `${SHOP}#2`, `shop has 2 of 1 lead runs`],
      ])
      // The starter's brief names it a merge run from this flag.
      expect(result?.decisions.find((d) => d.issue === `${SHOP}#1`)?.mergeRun).toBe(true)
    })
  }
})

Deno.test(`an item that finishes a merge counts against the cap of a held pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SHOP}#2`, capped(1, 1)],
      [DecisionKind.Stopped, null, through(1)],
    ])
  })
})

Deno.test(`a held pass lets a waiting merge item through only when it would be queued again`, async () => {
  for (
    const [state, expected] of [
      [`CLOSED`, [DecisionKind.WouldStart, `${SHOP}#1`, START]],
      [`OPEN`, [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`]],
    ] as const
  ) {
    await withSchema(async (sql) => {
      await ready(sql)
      await oldItem(sql, `${SHOP}#1`, {
        status: `waiting`,
        waitsOn: [`acme/seed#4`],
        mergeStopped: true,
      })
      const fake = github(P1(1))
      fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state })
      await tick(deps(sql, fake, BUSY))
      expect((await held(sql))[0]).toEqual(expected)
    })
  }
})

Deno.test(`an item that finishes a merge starts past open blockers and "Needs first"`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    await oldItem(sql, `${SHOP}#3`)
    const fake = github(P1(1), P1(2), P1(3), issue(11))
    for (const n of [1, 2, 3]) {
      fake.blockedBy.set(`${SHOP}#${n}`, [SEED_4])
      fake.views.set(`${SHOP}#${n}`, {
        ...fake.view(P1(n), SHOP),
        body: `Needs first: #11`,
      })
    }
    const result = await tick(deps(sql, fake))
    const rows = result!.decisions.filter((d) => d.issue !== `${SHOP}#11`)
      .map((d) => [d.kind, d.issue])
    expect(rows).toContainEqual([DecisionKind.WouldStart, `${SHOP}#1`])
    expect(rows).toContainEqual([DecisionKind.WouldStart, `${SHOP}#2`])
    const asked = fake.calls.filter((argv) => argv.some((arg) => arg.includes(`blocked_by`)))
      .map((argv) => argv[2])
    expect(asked.filter((path) => /issues\/[12]\//.test(path))).toEqual([])
    const row = (await items(sql)).find((item) => item.issue === `${SHOP}#3`)
    expect(row?.status).toBe(QueueStatus.Waiting)
  })
})

Deno.test(`an item that finishes a merge starts past an open pull request it names`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body: `Base PR: #20` })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    const result = await tick(deps(sql, fake))
    expect(result!.decisions.map((d) => [d.kind, d.issue])).toContainEqual([
      DecisionKind.WouldStart,
      `${SHOP}#1`,
    ])
    expect(fake.calls.filter(readsNamedPulls)).toEqual([])
  })
})

Deno.test(`an item that finishes a merge is still dropped when closed or no longer a candidate`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    const fake = github(P1(1), P1(2))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    const claimed = issue(2, [`p1-critical`, `in-progress`])
    fake.views.set(`${SHOP}#2`, fake.view(claimed, SHOP))
    await tick(deps(sql, fake))
    expect((await held(sql)).slice(0, 2)).toEqual([
      [DecisionKind.Dropped, `${SHOP}#1`, `closed`],
      [DecisionKind.Dropped, `${SHOP}#2`, `no longer a candidate`],
    ])
  })
})

Deno.test(`a new plan keeps an unlisted merge_after item queued and drops a merge_stopped one`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, { mergeStopped: true })
    const fake = github(P1(1), P1(2), P1(3))
    fake.issues.set(SHOP, [P1(1), P1(2)])
    await tick(deps(sql, fake))
    fake.issues.set(SHOP, [P1(3)])
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.filter((d) => d.issue === `${SHOP}#1`).map((d) => d.kind))
      .toEqual([DecisionKind.WouldStart])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
      [`${SHOP}#2`, QueueStatus.Dropped, `no longer a candidate`],
      [`${SHOP}#3`, QueueStatus.Queued, null],
    ])
  })
})

/** Adds a queue row for `ref` that a run left, queued unless `over` says otherwise. */
const leftRow = (
  sql: postgres.Sql,
  ref: string,
  over: { status?: QueueStatus; handoff?: string; merges?: unknown[] } = {},
) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff, merges,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'backlog', 0,
      ${over.status ?? QueueStatus.Queued}, ${over.handoff ?? null},
      ${over.merges ? sql.json(over.merges as never) : null}, ${NOW}, ${NOW})`

/** What a run left on `ref`'s row. */
async function leftOf(sql: postgres.Sql, ref: string) {
  const [row] = await sql`SELECT status, reason, handoff, merges FROM queue_items
    WHERE issue = ${ref}`
  return row
}

Deno.test(`a new plan keeps a parked item with stored merges queued, with its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    const merges = [{ pr: `${SHOP}#8`, head: `a`.repeat(40) }]
    await leftRow(sql, `${SHOP}#9`, { handoff: `H`, merges })
    await tick(deps(sql, github(P1(1))))
    expect((await leftOf(sql, `${SHOP}#1`)).status).toBe(QueueStatus.Queued)
    expect(await leftOf(sql, `${SHOP}#9`)).toEqual({
      status: QueueStatus.Queued,
      reason: null,
      handoff: `H`,
      merges,
    })
  })
})

/** Asserts `ref`'s row holds no handoff and its next brief has no handoff section. */
async function handoffIsGone(sql: postgres.Sql, ref: string) {
  expect((await leftOf(sql, ref)).handoff).toBe(null)
  expect(leadBriefText(`B`, (await readBriefItem(sql, ref))!, NO_WHY, NO_FACTS)).not.toContain(
    `handoff`,
  )
}

Deno.test(`an item a new plan no longer lists loses its handoff, a listed one keeps it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `${SHOP}#1`, { handoff: `H` })
    await leftRow(sql, `${SHOP}#9`, { handoff: `H` })
    await tick(deps(sql, github(P1(1))))
    expect(await leftOf(sql, `${SHOP}#9`)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
    })
    await handoffIsGone(sql, `${SHOP}#9`)
    expect(await leftOf(sql, `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Queued,
      handoff: `H`,
    })
  })
})

Deno.test(`an item the pass finds closed loses its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `${SHOP}#1`, { handoff: `H` })
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake))
    expect(await leftOf(sql, `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `closed`,
    })
    await handoffIsGone(sql, `${SHOP}#1`)
  })
})

/** A tick where open `acme/shop#1` is blocked by `acme/seed#4`, which may be queued. */
async function tickBlockedBySeed(sql: postgres.Sql) {
  const fake = github(P1(1))
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
  ])
  fake.views.set(`acme/seed#4`, fake.view(issue(4, [`p4-low`]), `acme/seed`))
  return await tick(deps(sql, fake))
}

Deno.test(`a dropped blocker queued again starts without its old handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `acme/seed#4`, { status: QueueStatus.Dropped, handoff: `H` })
    await tickBlockedBySeed(sql)
    expect((await leftOf(sql, `acme/seed#4`)).status).toBe(QueueStatus.Queued)
    await handoffIsGone(sql, `acme/seed#4`)
  })
})

Deno.test(`a blocker the plan drops and the same pass queues again loses its handoff`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await leftRow(sql, `acme/seed#4`, { handoff: `H` })
    const result = await tickBlockedBySeed(sql)
    expect(result?.lines).toContain(`queued acme/seed#4 first: acme/shop#1 waits on it`)
    expect((await leftOf(sql, `acme/seed#4`)).status).toBe(QueueStatus.Queued)
    await handoffIsGone(sql, `acme/seed#4`)
  })
})

/** One tick with old item 1 `waiting` with merges on `acme/seed#4`, whose state is `seed4`. */
async function waitingMerge(sql: postgres.Sql, seed4: `OPEN` | `CLOSED`, load?: LoadSignals) {
  await ready(sql)
  await oldItem(sql, `${SHOP}#1`, {
    status: `waiting`,
    waitsOn: [`acme/seed#4`],
    merges: { pr: 12 },
  })
  const fake = github(P1(1), P1(2))
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: seed4 })
  await tick(deps(sql, fake, load))
  return await held(sql)
}

Deno.test(`a waiting item with merges that would be queued again is skipped as merging`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingMerge(sql, `CLOSED`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
  })
})

Deno.test(`a waiting item with merges that would be queued again is merging in a held pass too`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingMerge(sql, `CLOSED`, BUSY)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [DecisionKind.Stopped, null, WHY],
    ])
  })
})

Deno.test(`a waiting item with merges that would not be queued again is not merging`, async () => {
  await withSchema(async (sql) => {
    expect((await waitingMerge(sql, `OPEN`))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
    )
  })
  await withSchema(async (sql) => {
    expect((await waitingMerge(sql, `OPEN`, BUSY))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `held: ${WHY}`],
    )
  })
})

Deno.test(`the inputs carry handoff texts, merge flags and waiting merges of queued and waiting rows`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: acme/seed#7`, mergeAfter: true })
    await oldItem(sql, `${SHOP}#2`, {
      status: `waiting`,
      merges: { pr: 2 },
      mergeStopped: true,
    })
    await oldItem(sql, `${SHOP}#3`, { mergeAfter: true, mergeStopped: true })
    await oldItem(sql, `${SHOP}#4`, {
      status: `claimed`,
      handoff: `Next: stale`,
      merges: { pr: 4 },
      mergeAfter: true,
      mergeStopped: true,
    })
    await oldItem(sql, `${SHOP}#5`, { merges: { pr: 5 } })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.handoffs).toEqual(new Map([[`${SHOP}#1`, `Next: acme/seed#7`]]))
    expect(inputs.mergeAfter).toEqual([`${SHOP}#1`, `${SHOP}#3`])
    expect(inputs.mergeStopped).toEqual([`${SHOP}#2`, `${SHOP}#3`])
    expect(inputs.waitingMerges).toEqual([`${SHOP}#2`])
  })
})

const PR_7 = `https://github.com/acme/shop/pull/7`
const PR_8 = `https://github.com/acme/seed/pull/8`
const prChecks = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[1] === `pr` && argv[2] === `checks`)

Deno.test(`a handoff item whose pull requests still run checks is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await ready(sql, 1)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7, then ${PR_8}.` })
    const fake = github(P1(1), P1(2))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    fake.checks.set(`acme/seed#8`, [`pass`, `pending`])
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}, ${PR_8}`],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
    expect(prChecks(fake).length).toBe(2)
  })
})

Deno.test(`in a held pass an item whose checks still run takes no place under the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.` })
    const fake = github(P1(1), P1(2))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake, BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}`],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
      [DecisionKind.Stopped, null, through(1)],
    ])
    expect((await loadHolds(sql))[0].let_through).toEqual([`${SHOP}#2`])
  })
})

Deno.test(`a handoff item starts when gh cannot read its pull request's checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.failing.add(`${SHOP}#7`)
    await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([[DecisionKind.WouldStart, `${SHOP}#1`, START]])
    expect(prChecks(fake).length).toBe(1)
  })
})

Deno.test(`a blocked handoff item waits without asking about its checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.blockedBy.set(`${SHOP}#1`, [SEED_4])
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake))
    expect(prChecks(fake)).toEqual([])
    expect((await items(sql))[0].status).toBe(QueueStatus.Waiting)
  })
})

Deno.test(`running checks are named before another run on the same item`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await run(sql, { issue: `${SHOP}#1` })
    await oldItem(sql, `${SHOP}#1`, { handoff: `PR ${SHOP}#7` })
    const fake = github(P1(1))
    fake.checks.set(`${SHOP}#7`, [`pending`])
    await tick(deps(sql, fake))
    expect((await held(sql))[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `checks still running on ${PR_7}`],
    )
  })
})

Deno.test(`an item without a handoff never asks about checks`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, { mergeAfter: true })
    const fake = github(P1(1))
    await tick(deps(sql, fake))
    expect(prChecks(fake)).toEqual([])
  })
})

Deno.test(`between the limits a watch that passed outside the focus is not held for the focus`, async () => {
  await withSchema(async (sql) => {
    await focusAndSeed(sql)
    await oldItem(sql, `${SEED}#2`, { watches: watch() })
    await tick(deps(sql, open(github(), SEED, P1(2), P1(3)), BETWEEN, pipeline(`success`)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SEED}#2`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SEED}#3`, FOR_FOCUS],
    ])
  })
})

Deno.test(`under the load hold watches that passed count as finishing, up to the cap`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `load_finish_cap`, `1`)
    await oldItem(sql, `${SHOP}#1`, { watches: watch() })
    await oldItem(sql, `${SHOP}#2`, { watches: watch() })
    await tick(deps(sql, github(P1(1), P1(2)), BUSY, pipeline(`success`)))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `woken: ${WATCHED} passed`],
      [DecisionKind.Skipped, `${SHOP}#2`, capped(1, 1)],
      [DecisionKind.Stopped, null, through(1)],
    ])
  })
})

Deno.test(`a waiting merge_after row whose watch has not settled is skipped as watching`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await oldItem(sql, `${SHOP}#1`, {
      status: `waiting`,
      waitsOn: [`acme/seed#4`],
      watches: watch(),
      mergeAfter: true,
    })
    const fake = github(P1(1))
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    await tick(deps(sql, fake, signals(), pipeline(`running`)))
    expect((await held(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, WATCHING])
  })
})

const TS_LIBS = `spy4x/ts-libs`
const ROOT = `acme/shop#9`
const CHAIN = `unblock:${ROOT}`
const HOLD_RELEASE = DecisionKind.WouldHoldRelease
const CHAIN_HOLD = `held release of ${TS_LIBS}: the other blockers of ${ROOT} are unmerged`
const HALF_HOUR_MS = 30 * 60_000

/** Adds a queued release of ts-libs with no version, on the issue numbered like its id. */
const queuedRelease = (
  sql: postgres.Sql,
  id: number,
  over: Parameters<typeof release>[1] = {},
) => release(sql, { id, issue: `${TS_LIBS}#${id}`, stage: `queued`, version: null, ...over })

const setStage = (sql: postgres.Sql, id: number, stage: string) =>
  sql`UPDATE engine_releases SET stage = ${stage} WHERE id = ${id}`

/** One pass with nothing queued in the focus. */
const releasePass = async (sql: postgres.Sql) => {
  await tick(deps(sql, github()))
}

/** The hold rows of every pass so far, as issue and reason. */
const releaseHolds = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => kind === HOLD_RELEASE).map(([, ref, why]) => [ref, why])

/** The step rows of every pass so far, as issue and reason. */
const releaseStepRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => kind === DecisionKind.WouldReleaseStep)
    .map(([, ref, why]) => [ref, why])

const reached = (id: number, ...stages: string[]) =>
  stages.map((stage) => [`${TS_LIBS}#${id}`, `release of ${TS_LIBS} reached ${stage}`])

/** Every decision of the pass but the release rows. */
const queueRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => !RELEASE_KINDS.includes(kind as DecisionKind))

const recordedSteps = (sql: postgres.Sql) =>
  sql`SELECT release_id, stage FROM tick_release_steps ORDER BY release_id, stage`

/** Queues issue 1 of the release chain and an unmerged sibling, issue 2, in the old queue. */
async function chainOfTwo(sql: postgres.Sql, sibling = `${TS_LIBS}#2`, status = `queued`) {
  await oldItem(sql, `${TS_LIBS}#1`, { source: CHAIN })
  await oldItem(sql, sibling, { source: CHAIN, status })
}

Deno.test(`a failed unresolved release holds its repository's queued release`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `failed`, version: `1.2.3` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([
      [`${TS_LIBS}#2`, `held release of ${TS_LIBS}: release 1.2.3 failed and is not resolved`],
    ])
  })
})

Deno.test(`a resolved release frees the repository's queued release`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `failed` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    await setStage(sql, 1, `resolved`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toHaveLength(1)
  })
})

Deno.test(`a release in flight holds its repository's queued release on every pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `tag-build`, version: `1.2.3` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    await releasePass(sql)
    const hold = [
      `${TS_LIBS}#2`,
      `held release of ${TS_LIBS}: release 1.2.3 is in flight (tag-build)`,
    ]
    expect(await releaseHolds(sql)).toEqual([hold, hold])
  })
})

Deno.test(`a younger queued release waits behind the oldest of its repository`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([
      [
        `${TS_LIBS}#2`,
        `held release of ${TS_LIBS}: the older queued release for ${TS_LIBS}#1 goes first`,
      ],
    ])
  })
})

Deno.test(`the chain holds the oldest release while a sibling of its repository is unmerged`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`a claimed sibling holds the chain too`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql, `${TS_LIBS}#2`, `claimed`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`the chain hold ends 30 minutes after the release was recorded`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1, { createdAt: new Date(NOW.getTime() - HALF_HOUR_MS) })
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`the chain still holds a release recorded just under 30 minutes ago`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1, { createdAt: new Date(NOW.getTime() - HALF_HOUR_MS + 1) })
    await chainOfTwo(sql)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([[`${TS_LIBS}#1`, CHAIN_HOLD]])
  })
})

Deno.test(`an unmerged sibling in another repository does not hold the chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql, `acme/seed#2`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`a sibling that has a release, or is done, does not hold the chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await chainOfTwo(sql)
    await oldItem(sql, `${TS_LIBS}#3`, { source: CHAIN, status: `done` })
    await release(sql, { id: 2, issue: `${TS_LIBS}#2`, stage: `done` })
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`a release whose queue row has no unblock source has no chain`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await oldItem(sql, `${TS_LIBS}#1`)
    await oldItem(sql, `${TS_LIBS}#2`)
    await releasePass(sql)
    expect(await releaseHolds(sql)).toEqual([])
  })
})

Deno.test(`each stage of a release is recorded once across two passes`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`))
    expect(await recordedSteps(sql)).toEqual([{ release_id: 1, stage: `queued` }])
  })
})

Deno.test(`a stage the mirror skipped is filled in, in order`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await setStage(sql, 1, `tag-build`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(
      reached(1, `queued`, `bump-pr`, `checks`, `tag-build`),
    )
  })
})

Deno.test(`a joined release that ends done records no stage it never walked`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    await releasePass(sql)
    await sql`UPDATE engine_releases SET stage = 'joined', joined_to = 9 WHERE id = 1`
    await releasePass(sql)
    await setStage(sql, 1, `done`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`, `joined`, `done`))
  })
})

Deno.test(`a paused pass records no release row and leaves the steps untouched`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await meta(sql, `paused`, `maintenance`)
    await release(sql, { id: 1, stage: `failed` })
    await queuedRelease(sql, 2)
    await releasePass(sql)
    expect((await held(sql)).filter(([kind]) => RELEASE_KINDS.includes(kind as DecisionKind)))
      .toEqual([])
    expect(await recordedSteps(sql)).toEqual([])
  })
})

Deno.test(`a pass that fails records no step, so the next pass still records it`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await queuedRelease(sql, 1)
    const failing = github(P1(1))
    failing.failing.add(SHOP)
    expect((await main([], deps(sql, failing))).code).toBe(1)
    expect(await recordedSteps(sql)).toEqual([])
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `queued`))
  })
})

Deno.test(`a release seeded by the migration records no step for its current stage`, async () => {
  await withSchema(async (sql) => {
    await release(sql, { id: 1, stage: `checks`, version: `1.2.3` })
    await applyMigrations(sql, migrationNames().filter((name) => name >= RELEASES_MIGRATION))
    await ready(sql)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual([])
    await setStage(sql, 1, `publish`)
    await releasePass(sql)
    expect(await releaseStepRows(sql)).toEqual(reached(1, `tag-build`, `publish`))
  }, migrationNames().filter((name) => name < RELEASES_MIGRATION))
})

Deno.test(`a release with an unexpected stage or an unreadable recipe fails no pass`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await release(sql, { id: 1, stage: `pipeline`, recipe: `not a recipe` })
    expect((await main([], deps(sql, github()))).code).toBe(0)
    expect(await releaseStepRows(sql)).toEqual([])
    expect(await releaseHolds(sql)).toEqual([])
  })
})

for (const stage of [`queued`, `joined`, `checks`]) {
  Deno.test(`an issue whose release is ${stage} is skipped and takes no slot`, async () => {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await oldItem(sql, `${SHOP}#1`)
      await release(sql, { issue: `${SHOP}#1`, stage })
      await tick(deps(sql, github(P1(1), P1(2))))
      expect(await queueRows(sql)).toEqual([
        [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
        [DecisionKind.WouldStart, `${SHOP}#2`, START],
      ])
    })
  })
}

Deno.test(`an issue with a release and a merge left is skipped as merging`, async () => {
  await withSchema(async (sql) => {
    await ready(sql, 1)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 11 } })
    await release(sql, { issue: `${SHOP}#1`, stage: `checks` })
    await tick(deps(sql, github(P1(1))))
    expect((await queueRows(sql))[0]).toEqual([DecisionKind.Skipped, `${SHOP}#1`, MERGING])
  })
})

/** One tick with old item 1 `waiting` on `acme/seed#4`, closed, and a release at `stage`. */
async function waitingRelease(sql: postgres.Sql, stage: string) {
  await ready(sql, 1)
  await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
  await release(sql, { issue: `${SHOP}#1`, stage })
  const fake = github(P1(1), P1(2))
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
  await tick(deps(sql, fake))
  return await queueRows(sql)
}

Deno.test(`a waiting issue queued again with an unfinished release takes no slot`, async () => {
  await withSchema(async (sql) => {
    expect(await waitingRelease(sql, `joined`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
      [DecisionKind.WouldStart, `${SHOP}#2`, START],
    ])
  })
})

for (const stage of [`done`, `failed`, `resolved`]) {
  Deno.test(`a ${stage} release no longer makes its queued issue merging`, async () => {
    await withSchema(async (sql) => {
      await ready(sql, 1)
      await oldItem(sql, `${SHOP}#1`)
      await release(sql, { issue: `${SHOP}#1`, stage })
      await tick(deps(sql, github(P1(1))))
      expect((await queueRows(sql))[0]).toEqual([DecisionKind.WouldStart, `${SHOP}#1`, START])
    })
  })

  Deno.test(`a ${stage} release no longer makes its waiting issue merging`, async () => {
    await withSchema(async (sql) => {
      expect((await waitingRelease(sql, stage))[0]).toEqual(
        [DecisionKind.WouldStart, `${SHOP}#1`, START],
      )
    })
  })
}

const HOURS = (n: number) => new Date(NOW.getTime() - n * 3600_000)

/** Adds a run of the old engine on shop from `start` to `end` (`null`: running). */
const oldRun = (
  sql: postgres.Sql,
  start: Date,
  end: Date | null,
  over: { id?: string; mode?: number; project?: string | null; cwd?: string } = {},
) =>
  sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, project)
    VALUES (${over.id ?? uuidV7()}, 'lead', ${over.mode ?? 3}, 'opus', 'medium',
      ${over.cwd ?? `/home/u/sync/code`}, NULL, 600, 1000000, 10, '[]', ${start}, ${end},
      ${end === null ? `running` : `done`},
      ${over.project === undefined ? `shop` : over.project})`

/** Adds a run of the new engine from `start` to `end` (`null`: running). */
const ownRun = (
  sql: postgres.Sql,
  start: Date,
  end: Date | null,
  over: { id?: string; mode?: number; issue?: string | null; cwd?: string } = {},
) =>
  sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, issue)
    VALUES (${over.id ?? uuidV7()}, 'lead', ${over.mode ?? 3}, 'opus', 'medium',
      ${over.cwd ?? `/home/u/sync/code`}, 10800, 100000000, 99999, ${start}, ${end},
      ${end === null ? 1 : 2}, ${over.issue === undefined ? `${SHOP}#1` : over.issue})`

/** The standing of `name` in a live pass's ranking, without its name, position and weight. */
async function usageOf(sql: postgres.Sql, name: string) {
  const ranking = (await livePassInputs(sql)).ranking!
  const { runHours, lastStart, running } = ranking.standings.find((s) => s.name === name)!
  return { runHours, lastStart: lastStart === null ? null : new Date(lastStart), running }
}

Deno.test(`the ranking counts both engines' lead and planning hours in the last 24 hours, a running run up to now`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    // 4 of its 10 hours fall in the window.
    await oldRun(sql, HOURS(30), HOURS(20))
    // A planning run of the new engine in shop's folder, running for 2 hours.
    await ownRun(sql, HOURS(2), null, { mode: 4, issue: null, cwd: `/home/u/sync/code/shop` })
    // Neither a read nor a write run takes a lead slot.
    await ownRun(sql, HOURS(5), HOURS(1), { mode: 1 })
    await oldRun(sql, HOURS(5), HOURS(1), { mode: 2 })
    expect(await usageOf(sql, `shop`)).toEqual({
      runHours: 6,
      lastStart: HOURS(2),
      running: 1,
    })
  })
})

Deno.test(`the ranking's last start is the newest of both engines, and a run in both counts once`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    const id = uuidV7()
    await oldRun(sql, HOURS(3), HOURS(2), { id })
    await ownRun(sql, HOURS(3), HOURS(2), { id })
    await ownRun(sql, HOURS(10), HOURS(9))
    // An old run with no project column counts for its working folder's project.
    await oldRun(sql, HOURS(8), HOURS(7), {
      project: null,
      cwd: `/home/u/sync/code/worktrees/shop/feat/x`,
    })
    expect(await usageOf(sql, `shop`)).toEqual({
      runHours: 3,
      lastStart: HOURS(3),
      running: 0,
    })
  })
})

Deno.test(`the ranking's pace is its account's weekly pace, and 0 after the account's weekly reset`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await onAccount(sql, `seed`, `neatsoft`)
    // personal: 36% used 36 hours before its reset, so 64% is left for those hours.
    await saveUsage(sql, `personal`, {
      session: null,
      weekly: { percent: 36, resetsAt: HOURS(-36) },
    }, NOW)
    // neatsoft: its weekly window reset an hour ago, so its reading is stale.
    await saveUsage(sql, `neatsoft`, {
      session: null,
      weekly: { percent: 10, resetsAt: HOURS(1) },
    }, HOURS(30))
    const { standings } = (await livePassInputs(sql)).ranking!
    const paceOf = (name: string) => standings.find((s) => s.name === name)!.pace
    expect(paceOf(`shop`)).toBeCloseTo(64 / 36)
    expect(paceOf(`seed`)).toBe(0)
  })
})

/** The own priority row of `name` with `weight`, focus off. */
const weighted = (sql: postgres.Sql, name: string, position: number, weight: number) =>
  sql`INSERT INTO project_priorities (project, position, weight, focus_until, updated_by)
    VALUES (${name}, ${position}, ${weight}, NULL, 1)`

/**
 * oko first in the order, so the focus has no queued item, then shop and seed, both live with
 * one lead each and planned, under an own ceiling of 1, share mode and no longest wait; shop's
 * issue 1 is first by rank, seed's issue 2 second.
 */
async function rankedPass(sql: postgres.Sql, shopWeight: number, seedWeight: number) {
  await project(sql, OKO, 1, 0)
  await project(sql, SHOP, 1, 1)
  await project(sql, SEED, 1, 2)
  for (const repo of [OKO, SHOP, SEED]) await planned(sql, repo)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW}), ('seed', FALSE, ${NOW})`
  await ownUsage(sql)
  await ownCeiling(sql, 1)
  await sql`INSERT INTO engine_priority_policy (mode, wait_hours, updated_by)
    VALUES ('share', 0, 1)`
  await weighted(sql, `oko`, 0, 1)
  await weighted(sql, `shop`, 1, shopWeight)
  await weighted(sql, `seed`, 2, seedWeight)
  return open(open(github(P1(1)), SEED, P1(2)), OKO)
}

Deno.test(`a live pass with one free slot starts the project with fewer run hours per weight over the rank-first one`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 1, 1)
    await oldRun(sql, HOURS(4), HOURS(1))
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SEED}#2`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`a weight-0 project's item starts only when no other project's queued item can`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SEED}#2`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('seed', 'broken CI', 1)`
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SEED}#2`, projectStopped(`broken CI`)],
      [DecisionKind.Start, `${SHOP}#1`, START],
    ])
  })
})

Deno.test(`a weight-0 project with Focus today on still starts first, as in the old engine`, async () => {
  await withSchema(async (sql) => {
    const fake = await rankedPass(sql, 0, 1)
    await sql`UPDATE project_priorities SET focus_until = ${new Date(NOW.getTime() + 3600_000)}
      WHERE project = 'shop'`
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`with no live project, a pass keeps the rank order whatever the run hours`, async () => {
  await withSchema(async (sql) => {
    await project(sql, OKO, 1, 0)
    await project(sql, SHOP, 1, 1)
    await project(sql, SEED, 1, 2)
    for (const repo of [OKO, SHOP, SEED]) await planned(sql, repo)
    await meta(sql, `max_leads`, `1`)
    await oldRun(sql, HOURS(4), HOURS(1))
    const fake = open(open(github(P1(1)), SEED, P1(2)), OKO)
    expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

/** The `stopped` row of a pass the mirrored ceiling of 1 ends after one start. */
const CEILING_STOP = [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`]

/** Shop live under a mirrored ceiling of 1 with lead limit `leads`, signed in. */
async function liveUnderCeiling(sql: postgres.Sql, leads = 5) {
  await liveShop(sql, leads)
  await ownUsage(sql)
  await meta(sql, `max_leads`, `1`)
}

/** Adds shop's issue `n` to the new queue as `queued` at rank `n`, `exclusive` or not. */
const ownQueued = (sql: postgres.Sql, n: number, exclusive = false) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, exclusive,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${`${SHOP}#${n}`}, 'shop', 't', 'p1', ${n}, ${QueueStatus.Queued},
      ${exclusive}, ${NOW}, ${NOW})`

/** A lead run of the old engine running in `project`, which counts under the ceiling. */
const leadIn = (sql: postgres.Sql, project: string) =>
  sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    VALUES (${uuidV7()}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', NULL, 600, 1000000,
      10, '[]', ${NOW}, 'running', ${project})`

Deno.test(`standby: the item a full ceiling stops at is kept as the start it would be, rows unchanged`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(rowsOf(result?.decisions)).toEqual([...STARTS, CEILING_STOP])
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([{
      kind: DecisionKind.Start,
      reason: START,
      project: `shop`,
      issue: `${SHOP}#2`,
      rank: 2,
      waitsOn: [],
    }])
    expect((await items(sql)).map((row) => [row.issue, row.status])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued],
      [`${SHOP}#2`, QueueStatus.Queued],
    ])
  })
})

Deno.test(`standby: a pass the ceiling stops before the walk keeps a queued item and writes only its stop`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(rowsOf(result?.standby)).toEqual(STARTS)
    expect(result?.hold).toBeUndefined()
    expect(await loadHolds(sql)).toEqual([])
    // No queue build: GitHub lists no repository.
    expect(fake.calls.some((call) => call.includes(`list`))).toBe(false)
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
    ])
  })
})

Deno.test(`standby: an item its project's lead limit skips is kept, with the same skipped row`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(rowsOf(result?.decisions)).toEqual([
      ...STARTS,
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    // A live project's skipped row is not stored (`insertDecisions`).
    expect(await held(sql)).toEqual(STARTS)
    expect(rowsOf(result?.standby)).toEqual([[DecisionKind.Start, `${SHOP}#2`, START]])
  })
})

Deno.test(`standby: a shadow project's item at its lead limit is neither read nor kept`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const fake = github(P1(1), P1(2))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, START],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    expect(result?.standby).toEqual([])
    expect(fake.calls.filter((argv) => argv.includes(`view`) && argv.includes(`2`))).toEqual([])
  })
})

Deno.test(`standby: an exclusive item is not kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1, true)
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`, `exclusive`]))))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: a paused engine keeps nothing, even at a full ceiling`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownPause(sql)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `paused: owner away`],
    ])
    expect(result?.standby).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`standby: a closed or blocked item after the ceiling is not kept and its queue row stays`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const fake = github(P1(1), P1(2), P1(3))
    fake.views.set(`${SHOP}#2`, { ...fake.view(P1(2), SHOP), state: `CLOSED` })
    fake.views.set(`${SHOP}#3`, { ...fake.view(P1(3), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, null],
      [`${SHOP}#2`, QueueStatus.Queued, null],
      [`${SHOP}#3`, QueueStatus.Queued, null],
    ])
  })
})

Deno.test(`standby: an item another running run works on is not kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#2` })
    const result = await tick(deps(sql, github(P1(1), P1(2))))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: of three items that would start after the ceiling only the first two are kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const result = await tick(deps(sql, github(P1(1), P1(2), P1(3), P1(4))))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(rowsOf(result?.standby)).toEqual([
      [DecisionKind.Start, `${SHOP}#2`, START],
      [DecisionKind.Start, `${SHOP}#3`, START],
    ])
  })
})

Deno.test(`standby: the walk tries four items at most, so a fifth that would start is not kept`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    const fake = github(P1(1), P1(2), P1(3), P1(4), P1(5), P1(6))
    for (const n of [2, 3, 4, 5]) {
      fake.views.set(`${SHOP}#${n}`, { ...fake.view(P1(n), SHOP), state: `CLOSED` })
    }
    const result = await tick(deps(sql, fake))
    expect(await held(sql)).toEqual([...STARTS, CEILING_STOP])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: a live project whose lead limit is 0 has no item kept, even with a focus`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql, 0)
    // Seed is the focus, so the walk after the ceiling stop runs.
    await project(sql, SEED, 1)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const result = await tick(deps(sql, github(P1(1))))
    expect(await held(sql)).toEqual([[DecisionKind.Stopped, null, `a lead run is active`]])
    expect(result?.standby).toEqual([])
  })
})

Deno.test(`standby: a pass the ceiling stops with no focus keeps none and reads nothing`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql, 0)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(result?.room.stop).toBe(`a lead run is active`)
    expect(result?.standby).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

Deno.test(`standby: a stopped pass reads nothing for a shadow project's waiting old queue row`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await project(sql, SEED, 1)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${`${SEED}#2`}, 'seed', 't', 'p1', 2, ${QueueStatus.Queued}, ${NOW},
        ${NOW})`
    await oldItem(sql, `${SEED}#2`, { status: `waiting`, waitsOn: [`${SEED}#4`], rank: 2 })
    const fake = github(P1(1))
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.standby)).toEqual(STARTS)
    expect(fake.calls.filter((argv) => argv.join(` `).includes(`seed`))).toEqual([])
  })
})

Deno.test(`standby: under a load hold a pass the ceiling stops keeps no new work and records no hold`, async () => {
  await withSchema(async (sql) => {
    await liveUnderCeiling(sql)
    await leadIn(sql, `seed`)
    await ownQueued(sql, 1)
    const result = await tick(deps(sql, github(P1(1)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.Stopped, null, `a lead run is active`],
    ])
    expect(result?.standby).toEqual([])
    expect(result?.hold).toBeUndefined()
    expect(await loadHolds(sql)).toEqual([])
  })
})
