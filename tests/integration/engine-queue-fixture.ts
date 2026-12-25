import "@server/engine-settings/testing.ts"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { ghCli } from "@server/engine-queue/github.ts"
import { readInputs } from "@server/engine-queue/mirror.ts"
import { DecisionKind, QueueStatus, RELEASE_KINDS } from "@server/engine-queue/queue.ts"
import type { LoadSignals } from "@server/engine-queue/load-hold.ts"
import { ownInputs } from "@server/engine-queue/own-settings.ts"
import { type ConditionReads } from "@server/engine-queue/wakes.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { onAccount } from "./engine-groups.ts"

/**
 * The shadow tick (docs/engine-queue.md) on a real Postgres with the mirror's tables and its own,
 * with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in
 * docs/handoff.md); it fails when they are missing rather than skipping.
 */

export const NOW = new Date(`2026-11-12T05:00:00.000Z`)
export const SHOP = `acme/shop`

const schemas = migratedSchema({
  max: 4,
  seed: async (sql) => {
    // A gate sweep that just ran, so a test not about the sweep sees no `gh search prs`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    // A waiting read that just ran, so a test not about it sees no `gh` call from `checkWaiting`.
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
  },
})

/** The outside reads this test made inside a transaction ({@link deps}). */
const insideTransaction: string[] = []

/** `run` with a check that no tick of the test read GitHub, CI or the load inside a transaction. */
const guarded = <A extends unknown[]>(run: (...args: A) => Promise<void>) => async (...args: A) => {
  insideTransaction.length = 0
  await run(...args)
  // Checked here too, as the tick catches a failed read and goes on.
  if (insideTransaction.length > 0) {
    throw new Error(`read inside a transaction: ${[...new Set(insideTransaction)].join(`, `)}`)
  }
}

export const withSchema = guarded(schemas.withSchema)
export const withFreshSchema = guarded(schemas.withFreshSchema)

/** Registers `repo` on `personal` with a lead limit of `leads`, as the mirror copies it. */
export async function project(sql: postgres.Sql, repo: string, leads: number, position = 0) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, ${position})`
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, ${position})`
  await onAccount(sql, name, `personal`)
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES (${name}, ${leads}, ${NOW})`
  await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
    VALUES (${name}, ${leads}, ${NOW})`
}

export const meta = (sql: postgres.Sql, key: string, value: string) =>
  sql`INSERT INTO engine_meta (key, value) VALUES (${key}, ${value})`

/**
 * The new engine's own usage reading of `account` (`personal` by default), which the host also
 * has a sign-in for: by default low, and taken a minute before {@link NOW}.
 */
export async function ownUsage(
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
export const signedIn = (sql: postgres.Sql, account: string) =>
  sql`INSERT INTO engine_accounts (account) VALUES (${account}) ON CONFLICT DO NOTHING`

/**
 * Records that the old engine just gave `repo`'s planning run its issues 1 to 100, so no test that
 * is not about planning decides a planning run.
 */
export async function planned(sql: postgres.Sql, repo = SHOP) {
  const key = `planner_input:${repo}`
  const value = JSON.stringify({
    at: NOW.toISOString(),
    refs: Array.from({ length: 100 }, (_, i) => `${repo}#${i + 1}`),
  })
  await meta(sql, key, value)
  await sql`INSERT INTO initial_planning (key, value) VALUES (${key}, ${value})`
}

/** Adds a run of the old engine, running unless `status` says otherwise. */
export async function run(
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
export async function parked(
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
export const event = (sql: postgres.Sql, id: string, kind: string, detail = `x`) =>
  sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
    VALUES (${++rowid}, ${id}, ${NOW}, ${kind}, ${detail})`

/** The fake `gh` with `issues` open in acme/shop, viewable, and empty tooling repositories. */
export function github(...issues: ReturnType<typeof issue>[]): FakeGh {
  const fake = fakeGh()
  fake.issues.set(SHOP, issues)
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  for (const each of issues) fake.views.set(`${SHOP}#${each.number}`, fake.view(each, SHOP))
  return fake
}

/** `port` with `check` called with each method's name before the method runs. */
const checked = <T extends object>(port: T, check: (read: string) => void): T =>
  new Proxy(port, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (typeof value !== `function`) return value
      return (...args: unknown[]) => {
        check(String(key))
        return value.apply(target, args)
      }
    },
  })

/**
 * The tick's ports on `sql` and `fake`. A `gh` call, a load read or a condition read made while a
 * transaction of `sql` is open throws, and fails the test at its end even when the tick caught it.
 * `fake.exec` itself is guarded, so a test's own `github` built on `fake` is too.
 */
export const deps = (
  sql: postgres.Sql,
  fake: FakeGh,
  load: LoadSignals = signals(),
  reads: ConditionReads = conditions(),
) => {
  let open = 0
  const check = (read: string) => {
    if (open === 0) return
    insideTransaction.push(read)
    throw new Error(`${read} ran inside a transaction`)
  }
  const begin = async (...args: Parameters<typeof sql.begin>) => {
    open++
    try {
      return await sql.begin(...args)
    } finally {
      open--
    }
  }
  const exec = fake.exec
  fake.exec = (argv, options) => {
    check(`gh ${argv.slice(0, 2).join(` `)}`)
    return exec(argv, options)
  }
  return {
    sql: new Proxy(sql, {
      get: (target, key) => key === `begin` ? begin : Reflect.get(target, key),
    }),
    github: ghCli(fake.exec),
    now: () => NOW,
    signals: checked(load, check),
    conditions: checked(reads, check),
    scan: () => Promise.resolve(true),
  }
}

export async function decisions(sql: postgres.Sql) {
  return await sql`SELECT kind, issue, project, reason, rank, waits_on FROM tick_decisions
    ORDER BY id`
}

export async function items(sql: postgres.Sql) {
  return await sql`SELECT issue, status, reason, rank, source, waits_on FROM queue_items
    ORDER BY issue`
}

/** The owner's open pull request `acme/shop#20`, updated a day before `NOW`, closing `#99`. */
export const OPEN_PULL = {
  state: `OPEN`,
  author: { login: `acme` },
  updatedAt: `2026-11-11T05:00:00Z`,
  closingIssuesReferences: { nodes: [{ number: 99, repository: { nameWithOwner: SHOP } }] },
}

/** Whether `argv` is the start check's read of the pull requests an item names. */
export const readsNamedPulls = (argv: string[]) =>
  argv.some((arg) => arg.includes(`p0: repository(`))

/** acme/shop with milestone `Now` (#1, and #3 at `p1-tooling`) and #2 at `p1-tooling`. */
export function withMilestone(): FakeGh {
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

/** Adds an item of the old engine's queue on `ref`, `queued` unless `status` says otherwise. */
export const oldItem = (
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

export const SEED = `acme/seed`

export const rowsOf = (decisions: { kind: number; issue: string | null; reason: string }[] = []) =>
  decisions.map((d) => [d.kind, d.issue, d.reason])
/** Sets shop off shadow mode with a lead limit of `leads`, already planned. */
export async function liveShop(sql: postgres.Sql, leads = 1) {
  await project(sql, SHOP, leads)
  await planned(sql)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW})`
}

/** The own pause, as the command of spy4x/ringmaster-next#216 will write it. */
export const ownPause = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`

export const STARTS = [[DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`]]

/** The own lead ceiling, as `engine.ceiling.set` writes it. */
export const ownCeiling = (sql: postgres.Sql, leads: number) =>
  sql`INSERT INTO engine_ceiling (max_leads, updated_by) VALUES (${leads}, 1)`

/** The inputs of a pass where shop is live, as the tick reads them. */
export const livePassInputs = (sql: postgres.Sql) =>
  sql.begin(async (tx) =>
    await ownInputs(
      tx as unknown as postgres.Sql,
      await readInputs(tx, NOW),
      NOW,
      new Set([`shop`]),
    )
  )

/** CPU pressure above the default limit of 40. */
export const BUSY = signals(50, 0)
export const WHY = `host CPU pressure 50% over 40%`
export const capped = (active: number, cap: number) =>
  `held: ${WHY}; ${active} finishing run(s) active, the cap while held is ${cap}`
export const P1 = (n: number) => issue(n, [`p1-critical`])
export const held = async (sql: postgres.Sql) =>
  (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])
export const loadHolds = (sql: postgres.Sql) =>
  sql`SELECT tick_id, at, signal, value, lim, let_through FROM tick_load_holds ORDER BY at`

/** Adds a queue row for `ref` that a run left, queued unless `over` says otherwise. */
export const leftRow = (
  sql: postgres.Sql,
  ref: string,
  over: { status?: QueueStatus; handoff?: string; merges?: unknown[] } = {},
) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff, merges,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'backlog', 0,
      ${over.status ?? QueueStatus.Queued}, ${over.handoff ?? null},
      ${over.merges ? sql.json(over.merges as never) : null}, ${NOW}, ${NOW})`

/** Adds a queued row of the new queue on `ref`, as a run's end leaves it. */
export const settledRow = (
  sql: postgres.Sql,
  ref: string,
  over: { handoff?: string; merges?: unknown; watches?: unknown },
) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff, merges,
      watches, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, 'shop', 't', 'p1', 0, ${QueueStatus.Queued},
      ${over.handoff ?? null}, ${over.merges ? sql.json(over.merges as never) : null},
      ${over.watches ? sql.json(over.watches as never) : null}, ${NOW}, ${NOW})`

export const JSR = `jsr:@spy4x/platform@1.2.3`
export const WATCHED = `https://ci.example.com/repos/7/pipeline/41`
export const watch = (over: { pendingSince?: string } = {}) => [
  { pipeline: WATCHED, after: `publish`, ...over },
]
export const pipeline = (status: string | null) =>
  conditions({ pipelineStatus: () => Promise.resolve(status) })
export const published = conditions({ jsrPublished: () => Promise.resolve(true) })

/** Adds a release of the old engine, unfinished and of {@link JSR}'s package and version. */
export const release = (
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

export const OKO = `acme/oko`
/** CPU pressure between the default lower limit of 20 and the upper limit of 40. */
export const BETWEEN = signals(30, 0)
export const LOWER = `host CPU pressure 30% over 20%`
export const FOR_FOCUS = `held for the focus: ${LOWER}`
export const START = `next in the queue: p1`

/** Opens `issues` in `repo` on the fake `gh`. */
export function open(fake: FakeGh, repo: string, ...issues: ReturnType<typeof issue>[]): FakeGh {
  fake.issues.set(repo, issues)
  for (const each of issues) fake.views.set(`${repo}#${each.number}`, fake.view(each, repo))
  return fake
}

/** Registers acme/shop, the focus, and acme/seed behind it, each with room and planned. */
export async function focusAndSeed(sql: postgres.Sql) {
  await project(sql, SHOP, 5, 0)
  await project(sql, SEED, 5, 1)
  await planned(sql)
  await planned(sql, SEED)
}

/** Sets the old engine's "Focus today" date of the project `name`. */
export const focusUntil = (sql: postgres.Sql, name: string, until: string | null) =>
  sql`INSERT INTO engine_project_priorities (project, weight, focus_until, updated_at)
    VALUES (${name}, 5, ${until}, ${NOW})`

/** Registers shop with `leads` leads and nothing left to plan. */
export async function ready(sql: postgres.Sql, leads = 5) {
  await project(sql, SHOP, leads)
  await planned(sql)
}

/** Every decision of the pass but the release rows. */
export const queueRows = async (sql: postgres.Sql) =>
  (await held(sql)).filter(([kind]) => !RELEASE_KINDS.includes(kind as DecisionKind))
