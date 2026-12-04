/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { limitHold, RunMode } from "@domain/engine"
import { PLAN_RELATIONS_MAX } from "@server/engine-queue/apply-plan.ts"
import { main as tickCli } from "@server/engine-queue/cli.ts"
import { readSignals, startingPass } from "@server/engine-queue/dispatcher.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { accountHeld } from "@server/engine-queue/holds.ts"
import { RedAct } from "@server/engine-queue/merge-green.ts"
import { readParked, readRelations } from "@server/engine-queue/mirror.ts"
import { DecisionKind, type QueueItem, QueueStatus } from "@server/engine-queue/queue.ts"
import { PLAN_MIN_GAP_MS } from "@server/engine-queue/plan.ts"
import { noLeadRoom } from "@server/engine-queue/room.ts"
import { type SettleDeps, settleRun } from "@server/engine-queue/settle.ts"
import {
  LEAD_LEASE_MS,
  leadBriefText,
  NO_WHY,
  planBriefText,
  startDecided,
  type StarterDeps,
} from "@server/engine-queue/starter.ts"
import {
  claimItem,
  claimParked,
  claimPlan,
  expireClaims,
  giveBackItem,
  giveBackParked,
  insertDecisions,
  readBriefItem,
  readItems,
  redHeads,
  saveItem,
  unrecordedRefusals,
} from "@server/engine-queue/store.ts"
import {
  USAGE_READ_EVERY_MS,
  usageRefresher,
  usageStore,
} from "@server/engine-queue/usage-reader.ts"
import { addLesson, BRIEF_LESSON_KINDS, lessonKinds } from "@server/engine-lessons/lessons.ts"
import type { StartInput } from "@server/engine-runs/lifecycle.ts"
import { RunEventKind, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { STOP_TIMEOUT_SEC } from "@server/engine-runs/systemd-runner.ts"
import { readEvents } from "@server/engine-runs/stream.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"
import {
  rateLimitLine,
  SESSION_RESETS_AT,
  WEEKLY_RESETS_AT,
} from "@server/engine-runs/testing/sample.ts"
import { hostTroubleDeps, sqlMarks } from "@server/engine-queue/trouble-pushes.ts"
import {
  doneKey,
  hostMilestoneDeps,
  milestonePushes,
  stuckKey,
} from "@server/engine-queue/milestone-pushes.ts"
import { type Push, PushKind } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"
import { onAccount } from "./engine-groups.ts"

/**
 * The dispatcher (docs/engine-queue.md, "When a pass runs") on a real Postgres with the mirror's
 * tables and the queue's, with a fake `gh`. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`
 * (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const AFTER_LEASE = new Date(NOW.getTime() + LEAD_LEASE_MS)
const ISSUE = `spy4x/pursekin#1`

async function withSchema(body: (sql: postgres.Sql) => Promise<void>): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_dispatcher_test_${uuidV7().replaceAll(`-`, ``)}`
  const sql = postgres({
    ...settings,
    max: 4,
    connection: { options: `-c search_path=${schema}` },
    onnotice: () => {},
  })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    await body(sql)
  } finally {
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** Registers `repo` on `personal`, with a lead limit row of `leads` unless it is `null`. */
async function project(sql: postgres.Sql, repo: string, leads: number | null) {
  const name = repo.split(`/`)[1]
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, 0)`
  await onAccount(sql, name, `personal`)
  if (leads !== null) {
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES (${name}, ${leads}, ${NOW})`
  }
}

/** Records that the host has a token file for `personal`, as the dispatcher does. */
const signedIn = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_accounts (account) VALUES ('personal') ON CONFLICT DO NOTHING`

/**
 * A low usage reading of `personal` taken at `at`, with its sign-in, which a live project's pass
 * needs to start anything on that account.
 */
async function freshUsage(sql: postgres.Sql, at: Date) {
  await signedIn(sql)
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES ('personal', 10, 10, ${at})
    ON CONFLICT (account) DO UPDATE
      SET session = excluded.session, weekly = excluded.weekly, read_at = excluded.read_at`
}

/** Adds a run of the old engine on pursekin. */
async function run(sql: postgres.Sql, id: string, mode: number, status = `running`) {
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, project)
    VALUES (${id}, 'lead', ${mode}, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10,
      '[]', ${NOW}, ${status}, 'pursekin')`
}

Deno.test(`the signals count running lead and planning runs against the mirror's limits`, async () => {
  await withSchema(async (sql) => {
    expect(await readSignals(sql)).toEqual({ leads: [], settings: `[[],[],[]]`, free: false })
    // A registered project with no limit row has 0 leads, as the tick reads it.
    await project(sql, `spy4x/oko`, null)
    expect((await readSignals(sql)).free).toBe(false)
    await project(sql, `spy4x/pursekin`, 2)
    expect((await readSignals(sql)).free).toBe(true)
    const [lead, plan] = [uuidV7(), uuidV7()]
    await run(sql, lead, 3)
    await run(sql, uuidV7(), 1)
    await run(sql, uuidV7(), 3, `done`)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead], free: true })
    await run(sql, plan, 4)
    expect(await readSignals(sql)).toMatchObject({ leads: [lead, plan], free: false })
    const before = (await readSignals(sql)).settings
    await sql`INSERT INTO engine_meta (key, value) VALUES ('usage_cache', '{}')`
    expect((await readSignals(sql)).settings).toBe(before)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    expect((await readSignals(sql)).settings).not.toBe(before)
  })
})

Deno.test(`with a live project, the signals read the own pause and lead limits`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('pursekin', FALSE, ${NOW})`
    expect((await readSignals(sql)).free).toBe(true)
    // The mirror's copy freezes when the old engine stops, so it must not slow the passes.
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'old engine stopped')`
    expect((await readSignals(sql)).free).toBe(true)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    expect((await readSignals(sql)).free).toBe(false)
    await sql`DELETE FROM engine_pause`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('pursekin', 0, 1)`
    expect((await readSignals(sql)).free).toBe(false)
    // A project added here has a slot through the limit set here.
    await sql`INSERT INTO projects_added (name, repo) VALUES ('oko', 'spy4x/oko')`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('oko', 1, 1)`
    expect((await readSignals(sql)).free).toBe(true)
  })
})

Deno.test(`with no live project, the signals ignore the own pause and lead limits`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by)
      VALUES ('pursekin', 0, 1)`
    expect((await readSignals(sql)).free).toBe(true)
  })
})

Deno.test(`with a live project, a read without the own pause table throws`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('pursekin', FALSE, ${NOW})`
    await sql`DROP TABLE engine_pause`
    await expect(readSignals(sql)).rejects.toThrow(`engine_pause`)
  })
})

Deno.test(`a read of a mirror without its tables throws`, async () => {
  await withSchema(async (sql) => {
    await sql`DROP TABLE engine_project_limits CASCADE`
    await expect(readSignals(sql)).rejects.toThrow(`engine_project_limits`)
  })
})

/** A fake `gh` with one open p1 issue on pursekin. */
function pursekinGh() {
  const fake = fakeGh()
  fake.issues.set(`spy4x/pursekin`, [issue(1, [`p1-critical`])])
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(`spy4x/pursekin#1`, fake.view(issue(1, [`p1-critical`]), `spy4x/pursekin`))
  // A green main, so a live pass's red-main step (`live-red-main.ts`) logs nothing.
  fake.mainCommits.set(`spy4x/pursekin`, [{ oid: `c`.repeat(40), state: `SUCCESS`, contexts: [] }])
  return fake
}

/** A starter on `sql` whose old engine is stopped; `onStart` runs in place of the lifecycle. */
function starter(sql: postgres.Sql, onStart: (input: StartInput) => Promise<void>) {
  const calls = { state: 0 }
  const deps: StarterDeps = {
    oldEngineState: () => {
      calls.state++
      return Promise.resolve(`inactive\n`)
    },
    deployRefusal: () => Promise.resolve(null),
    leadBrief: () => Promise.resolve(`The brief.`),
    readItem: (ref) => readBriefItem(sql, ref),
    claim: (ref, runId, leaseUntil, now) => claimItem(sql, ref, runId, leaseUntil, now),
    giveBack: (runId) => giveBackItem(sql, runId, NOW),
    readParked: (id) => readParked(sql, id),
    claimParked: (parkedId, runId, now) => claimParked(sql, parkedId, runId, now),
    giveBackParked: (runId) => giveBackParked(sql, runId),
    planBrief: () => Promise.resolve(`The plan brief.`),
    claimPlan: (repo, refs, now) => claimPlan(sql, repo, refs, now),
    readRelations: (refs) => readRelations(sql, refs),
    closeDeadRuns: () => Promise.resolve(),
    signals: { pressure: () => Promise.resolve(null), ciPending: () => Promise.resolve(null) },
    openLessons: () => lessonKinds(sql, BRIEF_LESSON_KINDS),
    start: async (input) => {
      await onStart(input)
      return { code: 0, body: { success: true, output: { id: `run-1` } } }
    },
    now: () => NOW,
    home: `/home/me`,
    log: () => {},
  }
  return { deps, calls }
}

Deno.test(`a pass in shadow mode records would_start, runs only gh and starts nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    const fake = pursekinGh()
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    const rows = await sql<{ kind: number }[]>`SELECT kind FROM tick_decisions`
    expect(rows.some((row) => row.kind === DecisionKind.WouldStart)).toBe(true)
    expect(rows.some((row) => row.kind === DecisionKind.Start)).toBe(false)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: \{"success":true,/)
  })
})

Deno.test(`a live project's run starts only after the tick's transaction has committed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('pursekin', FALSE, ${NOW})`
    await freshUsage(sql, NOW)
    const seen: { kinds: number[]; brief: string }[] = []
    const { deps } = starter(sql, async (input) => {
      // Another connection of the pool sees only what the tick has committed.
      const rows = await sql<{ kind: number }[]>`
        SELECT kind FROM tick_decisions WHERE issue = 'spy4x/pursekin#1'`
      seen.push({ kinds: rows.map((row) => row.kind), brief: input.brief })
    })
    const log: string[] = []
    await startingPass(
      {
        sql,
        github: ghCli(pursekinGh().exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(seen.length).toBe(1)
    expect(seen[0].kinds).toEqual([DecisionKind.Start])
    expect(seen[0].brief).toContain(`## Your issue\n\n- Issue: spy4x/pursekin#1\n- Title: `)
    expect(log.length).toBe(1)
    expect(log[0]).toContain(`"kind":"start"`)
  })
})

Deno.test(`a started lead run's brief says why now and carries the open lessons from Postgres`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('pursekin', FALSE, ${NOW})`
    await freshUsage(sql, NOW)
    await addLesson(sql, NOW, {
      kind: `slow-ci`,
      minutes: 13,
      tokens: null,
      detail: `CI took 13 minutes`,
      runId: null,
    })
    const briefs: string[] = []
    const { deps } = starter(sql, (input) => {
      briefs.push(input.brief)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(pursekinGh().exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(briefs.length).toBe(1)
    expect(briefs[0]).toMatch(/\n- Why now: next in the queue: [^\n]+\n/)
    expect(briefs[0].split(`\n\n## Open lessons\n\n`)[1]).toBe(
      `- slow-ci: 1 open, 13 min, newest ${
        NOW.toISOString().slice(0, 10)
      }. Newest: "CI took 13 minutes"`,
    )
  })
})

Deno.test(`a failed pass logs the tick's error, starts nothing and throws nothing`, async () => {
  await withSchema(async (sql) => {
    await sql`DROP TABLE tick_decisions`
    const log: string[] = []
    const started: StartInput[] = []
    const { deps, calls } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await startingPass(
      {
        sql,
        github: ghCli(fakeGh().exec),
        now: () => NOW,
        signals: signals(null, null),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(log.length).toBe(1)
    expect(log[0]).toMatch(/^dispatcher: \{"success":false,"error":/)
    expect(started).toEqual([])
    expect(calls.state).toBe(0)
  })
})

/** Sets pursekin off shadow mode, with room for one lead. */
async function livePursekin(sql: postgres.Sql) {
  await project(sql, `spy4x/pursekin`, 1)
  await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
    VALUES ('pursekin', FALSE, TRUE, ${NOW})`
}

/** A tick on `sql` at `at`, reading the one open issue of {@link pursekinGh}. */
const tickDeps = (sql: postgres.Sql, at: Date) => ({
  sql,
  github: ghCli(pursekinGh().exec),
  now: () => at,
  signals: signals(),
  conditions: conditions(),
  scan: () => Promise.resolve(true),
})

/** One pass at `at`, whose tick must succeed; answers the lines it logged. */
async function passAt(sql: postgres.Sql, at: Date, deps: StarterDeps): Promise<string[]> {
  const log: string[] = []
  await freshUsage(sql, at)
  await startingPass(tickDeps(sql, at), { ...deps, now: () => at }, (text) => log.push(text))
  expect(log.at(-1)).toMatch(/^dispatcher: \{"success":true,/)
  return log
}

/**
 * A refresher on `sql` at `now` whose read prints 50% of the session, which it must not take, and
 * `weekly`% of the week.
 */
const refresherAt = (sql: postgres.Sql, weekly: number, now = NOW) =>
  usageRefresher({
    run: () =>
      Promise.resolve({
        success: true,
        code: 0,
        stderr: ``,
        stdout: `Current session: 50% used\nCurrent week (all models): ${weekly}% used\n`,
      }),
    store: usageStore(sql),
    now: () => now,
  })

/** Saves the usage a run of `account` reported in a real event line at `session` (a fraction). */
const runReported = (sql: postgres.Sql, account: string, session: number, at = NOW) =>
  saveUsage(sql, account, readEvents([rateLimitLine(session)]).limits!, at)

Deno.test(`a run's reading is stored, and a live tick starts at 99% of the session`, async () => {
  const start = [[DecisionKind.Start, `next in the queue: p1`]]
  const cases = [
    [`personal`, 0.2, start],
    [`personal`, 0.99, start],
    [`neatsoft`, 0.99, start],
  ] as const
  for (const [account, session, expected] of cases) {
    await withSchema(async (sql) => {
      await livePursekin(sql)
      await sql`INSERT INTO engine_accounts (account) VALUES (${account})`
      if (account !== `personal`) {
        await onAccount(sql, `pursekin`, account)
      }
      await runReported(sql, account, session)
      // A reading younger than 6 minutes: the fallback makes no call and writes nothing.
      await refresherAt(sql, 80)()
      const { deps } = starter(sql, () => Promise.resolve())
      await startingPass(tickDeps(sql, NOW), { ...deps, now: () => NOW }, () => {})
      expect(
        await sql`SELECT account, session, weekly, session_resets_at, weekly_resets_at,
        read_at FROM engine_usage`,
      ).toEqual([{
        account,
        session: Math.round(session * 100),
        weekly: 27,
        session_resets_at: SESSION_RESETS_AT,
        weekly_resets_at: WEEKLY_RESETS_AT,
        read_at: NOW,
      }])
      const rows = await sql<{ kind: number; reason: string }[]>`
        SELECT kind, reason FROM tick_decisions ORDER BY kind`
      expect(rows.map((row) => [row.kind, row.reason])).toEqual(expected)
    })
  }
})

Deno.test(`the weekly fallback keeps a run's session until its window resets`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await runReported(sql, `personal`, 0.92, new Date(NOW.getTime() - USAGE_READ_EVERY_MS))
    await refresherAt(sql, 40)()
    const usage = () =>
      sql`SELECT session, weekly, session_resets_at, weekly_resets_at, read_at FROM engine_usage`
    expect(await usage()).toEqual([{
      session: 92,
      weekly: 40,
      session_resets_at: SESSION_RESETS_AT,
      weekly_resets_at: WEEKLY_RESETS_AT,
      read_at: NOW,
    }])
    // After both windows reset, the fallback knows no session and no reset time.
    const after = new Date(WEEKLY_RESETS_AT.getTime() + 1)
    await refresherAt(sql, 3, after)()
    expect(await usage()).toEqual([{
      session: 0,
      weekly: 3,
      session_resets_at: null,
      weekly_resets_at: null,
      read_at: after,
    }])
  })
})

Deno.test(`a later reading replaces the one row, also one dated in the future`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
      VALUES ('personal', 1, 2, ${new Date(NOW.getTime() + 60_000)})`
    await refresherAt(sql, 30)()
    const later = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
    await refresherAt(sql, 40, later)()
    expect(await sql`SELECT account, session, weekly, read_at FROM engine_usage`).toEqual([
      { account: `personal`, session: 0, weekly: 40, read_at: later },
    ])
  })
})

Deno.test(`with no live project the refresher writes no reading`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    await refresherAt(sql, 30)()
    expect(await sql`SELECT session FROM engine_usage`).toEqual([])
  })
})

/** The claim columns of `ref`'s queue row. */
async function claimOf(sql: postgres.Sql, ref = ISSUE) {
  const [row] = await sql<
    { status: number; reason: string | null; run_id: string | null; lease_until: Date | null }[]
  >`SELECT status, reason, run_id, lease_until FROM queue_items WHERE issue = ${ref}`
  return row
}

/** Adds a queue row for `ISSUE` in `status`, with a claim's columns when `runId` is given. */
async function queueRow(
  sql: postgres.Sql,
  status: QueueStatus,
  runId: string | null = null,
  leaseUntil: Date | null = null,
) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
      lease_until, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ISSUE}, 'pursekin', 'Fix it', 'p1', 1, ${status}, ${runId}, ${leaseUntil},
      ${NOW}, ${NOW})`
}

/** Adds a row to the new engine's `runs` in `status`. */
async function runRow(sql: postgres.Sql, id: string, status: RunStatus) {
  const ended = status === RunStatus.Running ? null : NOW
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/me/sync/code', 600, 1000000, 10, ${NOW},
      ${ended}, ${status})`
}

const expire = (sql: postgres.Sql, at = NOW) => sql.begin((tx) => expireClaims(tx, at))

const PAST = new Date(NOW.getTime() - 1)
const FUTURE = new Date(NOW.getTime() + 1)

/** Every column a run's end writes on `ISSUE`'s row. */
async function settledOf(sql: postgres.Sql) {
  const [row] = await sql`SELECT status, reason, handoff, attempts, rank, waits_on, merges,
      last_run_status, run_id, lease_until FROM queue_items WHERE issue = ${ISSUE}`
  return row
}

/** The working folder of every settled run. */
const CWD = `/w/fix/rescue`

/** A pusher that sends nothing: no settle in these tests holds a project idle. */
const noPush: SettleDeps[`push`] = () =>
  Promise.resolve({ sent: false, detail: `no pushes in these tests` })

/**
 * Settles a run with this id, status and answer; GitHub says the issue is `open`, `rescue`, when
 * given, stands in for the push of a run with no answer, and `gh` answers the links.
 */
const settleOf = (
  sql: postgres.Sql,
  id: string,
  status: RunStatus,
  result: Record<string, unknown> | null,
  isOpen: () => Promise<boolean> = () => Promise.resolve(true),
  rescue?: SettleDeps[`rescue`],
  gh: FakeGh = fakeGh(),
) =>
  settleRun({
    sql,
    github: { ...ghCli(gh.exec), isOpen },
    now: () => NOW,
    push: noPush,
    ...(rescue ? { rescue } : {}),
  }, {
    id,
    name: `lead`,
    mode: RunMode.Lead,
    status,
    result,
    cwd: CWD,
    startedAt: NOW,
    costMicros: null,
  })

/** Settles a waiting run that waits on `waitsOn`, with `gh` answering the links. */
const settleWaiting = (sql: postgres.Sql, id: string, waitsOn: string[], gh: FakeGh) =>
  settleOf(
    sql,
    id,
    RunStatus.Waiting,
    { summary: `W`, waits_on: waitsOn },
    undefined,
    undefined,
    gh,
  )

/** The `spy4x/seed#4` GitHub knows, which a waiting run on `ISSUE` may wait on. */
const SEED_4 = {
  id: 44,
  number: 4,
  state: `open`,
  repository_url: `https://api.github.com/repos/spy4x/seed`,
  title: `Seed it`,
}

/** The `gh` calls that link a blocker to `ISSUE`. */
const linkPosts = (gh: FakeGh) =>
  gh.calls.filter((call) => call.includes(`POST`) && call.join(` `).includes(`blocked_by`))

const issueLinks = (sql: postgres.Sql) =>
  sql`SELECT from_issue, to_issue, kind, open, title FROM issue_links ORDER BY to_issue`

/** The note details of run `id`, oldest first. */
const notesOf = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT detail FROM run_events WHERE run_id = ${id} AND kind = ${RunEventKind.Note}
    ORDER BY at, id`).map((row) => row.detail as string)

Deno.test(`a parked run's handoff reaches the next run's brief from the queue`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const handoff = `Next: open the PR.\n\n- then wait for CI`
    await settleOf(sql, id, RunStatus.Parked, { summary: `Parked`, handoff })
    const item = (await readBriefItem(sql, ISSUE))!
    expect(leadBriefText(`B`, item, NO_WHY, NO_FACTS)).toContain(
      `## The last run's handoff\n\n${handoff}`,
    )
  })
})

Deno.test(`a parked run's end is stored on its item and the claim is gone`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const merge = [{ pr: `spy4x/pursekin#9`, head: `a`.repeat(40), release: `patch` }]
    await settleOf(sql, id, RunStatus.Parked, {
      summary: `Parked`,
      handoff: `H`,
      waits_on: [`#2`],
      merge,
    })
    expect(await settledOf(sql)).toEqual({
      status: QueueStatus.Queued,
      reason: `Parked`,
      handoff: `H`,
      attempts: 0,
      rank: 0,
      waits_on: [`spy4x/pursekin#2`],
      merges: merge,
      last_run_status: RunStatus.Parked,
      run_id: null,
      lease_until: null,
    })
  })
})

Deno.test(`a parked run's watches on the engine's Woodpecker are stored with their clock`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const pipeline = `https://ci.antonshubin.com/repos/7/pipeline/41`
    await settleOf(sql, id, RunStatus.Parked, {
      summary: `Parked`,
      watch: [
        { pipeline, after: `deploy` },
        { pipeline: `https://evil.example/repos/7/pipeline/41`, after: `deploy` },
      ],
    })
    const [row] = await sql`SELECT watches FROM queue_items WHERE issue = ${ISSUE}`
    expect(row.watches).toEqual([{ pipeline, after: `deploy`, pendingSince: NOW.toISOString() }])
  })
})

Deno.test(`a waiting run's waits are stored and the item keeps the run`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Waiting, { summary: `W`, waits_on: [`jsr:@spy4x/ui@1.2.3`] })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`jsr:@spy4x/ui@1.2.3`],
      merges: null,
      run_id: id,
      lease_until: null,
    })
  })
})

Deno.test(`a waiting run links a blocker in the owner's repositories and records it`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`spy4x/seed#4`], gh)
    expect(gh.blockedBy.get(ISSUE)).toEqual([SEED_4])
    expect(linkPosts(gh)).toHaveLength(1)
    expect(await issueLinks(sql)).toEqual([
      {
        from_issue: ISSUE,
        to_issue: `spy4x/seed#4`,
        kind: `blocked_by`,
        open: true,
        title: `Seed it`,
      },
    ])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`spy4x/seed#4`],
      run_id: id,
    })
  })
})

Deno.test(`a waiting run links a bare #n as an issue of its own repository`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    const two = {
      ...SEED_4,
      id: 2,
      number: 2,
      repository_url: `https://api.github.com/repos/spy4x/pursekin`,
    }
    gh.restIssues.set(`spy4x/pursekin#2`, two)
    await settleWaiting(sql, id, [`#2`], gh)
    expect(gh.blockedBy.get(ISSUE)).toEqual([two])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`spy4x/pursekin#2`])
  })
})

for (
  const [what, ref, stored] of [
    [`a JSR version`, `jsr:@spy4x/ui@1.2.3`, `jsr:@spy4x/ui@1.2.3`],
    [`another owner's issue`, `denoland/deno#1`, `denoland/deno#1`],
    [`its own issue as #1`, `#1`, ISSUE],
    [`its own issue in another letter case`, `spy4x/PURSEKIN#1`, `spy4x/PURSEKIN#1`],
  ]
) {
  Deno.test(`a waiting run stores ${what} but never links it`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Waiting)
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      const gh = fakeGh()
      await settleWaiting(sql, id, [ref], gh)
      expect(gh.calls).toEqual([])
      expect(await issueLinks(sql)).toEqual([])
      expect(await notesOf(sql, id)).toEqual([])
      expect(await settledOf(sql)).toMatchObject({
        status: QueueStatus.Waiting,
        waits_on: [stored],
      })
    })
  })
}

Deno.test(`a waiting run posts no link GitHub already lists but still records it`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    gh.blockedBy.set(ISSUE, [SEED_4])
    await settleWaiting(sql, id, [`spy4x/seed#4`], gh)
    expect(linkPosts(gh)).toEqual([])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`spy4x/seed#4`])
  })
})

Deno.test(`a failed link is a note on the run and the other blockers are still linked`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Waiting)
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`spy4x/seed#9`, `spy4x/seed#4`], gh)
    const notes = await notesOf(sql, id)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^could not link spy4x\/seed#9 as blocking: .*404/)
    expect(gh.blockedBy.get(ISSUE)).toEqual([SEED_4])
    expect((await issueLinks(sql)).map((link) => link.to_issue)).toEqual([`spy4x/seed#4`])
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`spy4x/seed#9`, `spy4x/seed#4`],
    })
  })
})

Deno.test(`a parked run links nothing it waits on`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    const answer = { summary: `P`, waits_on: [`spy4x/seed#4`] }
    await settleOf(sql, id, RunStatus.Parked, answer, undefined, undefined, gh)
    expect(gh.calls).toEqual([])
    expect(await issueLinks(sql)).toEqual([])
  })
})

Deno.test(`a waiting run settled twice asks GitHub nothing the second time`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    await settleWaiting(sql, id, [`spy4x/seed#4`], gh)
    const calls = gh.calls.length
    await settleWaiting(sql, id, [`spy4x/seed#4`], gh)
    expect(gh.calls).toHaveLength(calls)
  })
})

Deno.test(`an exclusive blocked item keeps its run after a settle and holds its project`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await sql`UPDATE queue_items SET exclusive = TRUE`
    await settleOf(sql, id, RunStatus.Blocked, { summary: `Which one?` })
    expect(await settledOf(sql)).toMatchObject({ status: QueueStatus.Blocked, run_id: id })
    const items = await sql.begin((tx) => readItems(tx))
    const other = { project: `pursekin`, issue: `spy4x/pursekin#2`, exclusive: false, source: `p1` }
    const inputs = { ceiling: null, limits: new Map([[`pursekin`, 2]]), running: [] }
    expect(noLeadRoom(other, items, inputs, [])).toEqual({
      why: `pursekin runs alone: ${ISSUE}`,
      total: false,
    })
  })
})

Deno.test(`a run that holds no claimed item changes no row and asks GitHub nothing`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Claimed, uuidV7(), FUTURE)
    const before = await settledOf(sql)
    let asked = 0
    await settleOf(sql, uuidV7(), RunStatus.Done, { summary: `S` }, () => {
      asked++
      return Promise.resolve(false)
    })
    expect(await settledOf(sql)).toEqual(before)
    expect(asked).toBe(0)
  })
})

const RESCUED = [
  `## Unpushed work`,
  `- \`${CWD}\` on branch \`fix/rescue\`: 2 commits pushed to origin.`,
]

Deno.test(`a run with no answer extends its lease, is rescued and its brief names the branch`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET handoff = 'Older handoff'`
    const asked: unknown[] = []
    let lease: Date | null = null
    await settleOf(sql, id, RunStatus.Failed, null, undefined, async (run, issue) => {
      asked.push(run.id, run.cwd, run.startedAt, issue)
      lease = (await claimOf(sql)).lease_until
      return RESCUED
    })
    expect(asked).toEqual([id, CWD, NOW, ISSUE])
    expect(lease).toEqual(new Date(NOW.getTime() + STOP_TIMEOUT_SEC * 1000))
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `failed: no answer`,
      handoff: `Older handoff\n\n${RESCUED.join(`\n`)}`,
      attempts: 1,
      run_id: null,
      lease_until: null,
    })
    const brief = leadBriefText(`B`, (await readBriefItem(sql, ISSUE))!, NO_WHY, NO_FACTS)
    expect(brief).toContain(`## The last run's handoff`)
    expect(brief).toContain(`on branch \`fix/rescue\`: 2 commits pushed to origin.`)
  })
})

Deno.test(`the rescue never shortens a lease that already runs longer`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    const later = new Date(NOW.getTime() + 24 * 3600_000)
    await queueRow(sql, QueueStatus.Claimed, id, later)
    let lease: Date | null = null
    await settleOf(sql, id, RunStatus.Timeout, null, undefined, async () => {
      lease = (await claimOf(sql)).lease_until
      return []
    })
    expect(lease).toEqual(later)
    expect((await settledOf(sql)).handoff).toBeNull()
  })
})

for (
  const [status, result] of [
    [RunStatus.Failed, { summary: `gave up` }],
    [RunStatus.Turns, { handoff: `Next: push fix/rescue` }],
    [RunStatus.Done, null],
    [RunStatus.Parked, null],
    [RunStatus.Blocked, null],
    [RunStatus.Waiting, null],
    [RunStatus.Stopped, null],
  ] as const
) {
  Deno.test(`a ${STATUS_NAMES[status]} run answering ${JSON.stringify(result)} is not rescued`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
      let called = 0
      await settleOf(sql, id, status, result, undefined, () => {
        called++
        return Promise.resolve(RESCUED)
      })
      expect(called).toBe(0)
      expect((await settledOf(sql)).handoff ?? ``).not.toContain(`Unpushed work`)
    })
  })
}

Deno.test(`a rescue that throws still settles the item as a failed attempt`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Budget, null, undefined, () => {
      throw new Error(`no git`)
    })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `budget: no answer`,
      handoff: null,
      attempts: 1,
      run_id: null,
    })
  })
})

Deno.test(`a second settle of the same run changes nothing`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, FUTURE)
    await settleOf(sql, id, RunStatus.Blocked, { summary: `First` })
    const before = await settledOf(sql)
    await settleOf(sql, id, RunStatus.Failed, { summary: `Second` })
    expect(await settledOf(sql)).toEqual(before)
  })
})

Deno.test(`a claim that ends while GitHub answers is not settled over`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET attempts = 1`
    await settleOf(sql, id, RunStatus.Done, { summary: `Late` }, async () => {
      // The lease ends here: at the limit the row is blocked and keeps its run id.
      await expire(sql)
      return true
    })
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `lease expired`,
      attempts: 2,
      last_run_status: null,
      run_id: id,
    })
  })
})

Deno.test(`an expired lease counts one failed attempt and keeps the handoff`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET handoff = 'H'`
    await expire(sql)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      reason: `lease expired`,
      handoff: `H`,
      attempts: 1,
      run_id: id,
      lease_until: null,
    })
  })
})

Deno.test(`a second expired lease blocks the item and clears the lease`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    await sql`UPDATE queue_items SET attempts = 1, handoff = 'H'`
    await expire(sql)
    expect(await settledOf(sql)).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `lease expired`,
      handoff: `H`,
      attempts: 2,
      run_id: id,
      lease_until: null,
    })
  })
})

for (const status of [QueueStatus.Queued, QueueStatus.Claimed]) {
  Deno.test(`saving a ${QueueStatus[status].toLowerCase()} item never writes what a run's end owns`, async () => {
    await withSchema(async (sql) => {
      const claim = status === QueueStatus.Claimed
      await queueRow(sql, status, claim ? uuidV7() : null, claim ? FUTURE : null)
      const merges = [{ pr: `spy4x/pursekin#9`, head: `a`.repeat(40) }]
      await sql`UPDATE queue_items SET handoff = 'H', attempts = 1, merges = ${sql.json(merges)},
        last_run_status = ${RunStatus.Parked}`
      const before = await settledOf(sql)
      await sql.begin(async (tx) => {
        const [item] = await readItems(tx)
        expect(item).toMatchObject({ handoff: `H`, attempts: 1, merges, runId: before.run_id })
        await saveItem(tx, { ...item, handoff: `x`, attempts: 9, merges: null, runId: null }, NOW)
      })
      expect(await settledOf(sql)).toEqual(before)
    })
  })
}

Deno.test(`a claim whose lease is in the future stays claimed`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Claimed, uuidV7(), FUTURE)
    expect(await expire(sql)).toEqual([])
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a claim past its lease stays claimed while its run is running`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([])
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Claimed, run_id: id })
  })
})

/** The claim of the run `runId` after its lease expired: queued, still naming that run. */
const expired = (runId: string) => ({
  status: QueueStatus.Queued,
  reason: `lease expired`,
  run_id: runId,
  lease_until: null,
})

Deno.test(`a claim past its lease whose run ended is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Failed)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

Deno.test(`a claim past its lease with no run row is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

Deno.test(`a claim whose lease ends exactly now is queued again`, async () => {
  await withSchema(async (sql) => {
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, NOW)
    expect(await expire(sql)).toEqual([ISSUE])
    expect(await claimOf(sql)).toEqual(expired(id))
  })
})

for (const status of [QueueStatus.Queued, QueueStatus.Waiting, QueueStatus.Dropped]) {
  Deno.test(`expiry leaves a ${QueueStatus[status]} row untouched`, async () => {
    await withSchema(async (sql) => {
      const id = uuidV7()
      await queueRow(sql, status, id, PAST)
      expect(await expire(sql)).toEqual([])
      expect(await claimOf(sql)).toMatchObject({ status, reason: null, run_id: id })
    })
  })
}

Deno.test(`the database refuses a claimed row without its run or its lease`, async () => {
  await withSchema(async (sql) => {
    await expect(queueRow(sql, QueueStatus.Claimed, null, NOW)).rejects.toThrow(
      `queue_items_claim_check`,
    )
    await expect(queueRow(sql, QueueStatus.Claimed, uuidV7(), null)).rejects.toThrow(
      `queue_items_claim_check`,
    )
  })
})

Deno.test(`a hostile issue reference claims nothing and changes no row`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    for (const ref of [`x' OR '1'='1`, `'; DROP TABLE queue_items; --`, `x`.repeat(1_000_000)]) {
      expect(await claimItem(sql, ref, uuidV7(), AFTER_LEASE, NOW)).toBe(false)
    }
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Queued, run_id: null })
  })
})

Deno.test(`two passes in a row start a live project's item once`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, NOW, deps)
    await passAt(sql, NOW, deps)
    expect(started.length).toBe(1)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: started[0].id,
      lease_until: AFTER_LEASE,
    })
    const starts = await sql`SELECT 1 FROM tick_decisions WHERE kind = ${DecisionKind.Start}`
    expect(starts.length).toBe(1)
  })
})

/** A pass at `at` on pursekin's open issues 1 and 2, two candidates for a planning run. */
async function planPass(sql: postgres.Sql, at: Date, deps: StarterDeps): Promise<void> {
  const fake = fakeGh()
  const issues = [issue(1, [`p1-critical`]), issue(2, [`p1-critical`])]
  fake.issues.set(`spy4x/pursekin`, issues)
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  for (const each of issues) {
    fake.views.set(`spy4x/pursekin#${each.number}`, fake.view(each, `spy4x/pursekin`))
  }
  const log: string[] = []
  await freshUsage(sql, at)
  const tick = { ...tickDeps(sql, at), github: ghCli(fake.exec) }
  await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text))
  expect(log.at(-1)).toMatch(/^dispatcher: \{"success":true,/)
}

const planRows = (sql: postgres.Sql) =>
  sql`SELECT project, issue, reason FROM tick_decisions WHERE kind = ${DecisionKind.Plan}`

Deno.test(`a live project with new candidates starts one planning run over two passes`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await planPass(sql, NOW, deps)
    // The fake start leaves no running row, so only the claimed input keeps the second pass from
    // planning again; its free slot starts a lead run.
    await planPass(sql, NOW, deps)
    const plans = started.filter((input) => input.mode === RunMode.Plan)
    expect(plans.map(({ name, mode, cwd }) => ({ name, mode, cwd }))).toEqual([
      { name: `plan spy4x/pursekin`, mode: RunMode.Plan, cwd: `/home/me/sync/code/pursekin` },
    ])
    expect(plans[0].brief).toContain(
      `## Candidates, in the queue's order now\n\n- spy4x/pursekin#`,
    )
    expect(await planRows(sql)).toEqual([
      { project: `pursekin`, issue: null, reason: `plan spy4x/pursekin: 2 candidates` },
    ])
    expect(await sql`SELECT repo, refs, at FROM tick_plan_inputs`).toEqual([
      { repo: `spy4x/pursekin`, refs: [`spy4x/pursekin#1`, `spy4x/pursekin#2`], at: NOW },
    ])
  })
})

Deno.test(`a running planning run of a live project keeps a second one from starting`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, status)
      VALUES (${uuidV7()}, 'plan', ${RunMode.Plan}, 'opus', 'medium', '/home/me/sync/code/pursekin',
        1200, 5000000, 40, ${NOW}, ${RunStatus.Running})`
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await planPass(sql, NOW, deps)
    expect(started).toEqual([])
    expect(await planRows(sql)).toEqual([])
  })
})

Deno.test(`a planning start is claimed once per gap: a second claim fails until 12 hours pass`, async () => {
  await withSchema(async (sql) => {
    const refs = [`spy4x/pursekin#1`]
    const later = (ms: number) => new Date(NOW.getTime() + ms)
    expect(await claimPlan(sql, `spy4x/pursekin`, refs, NOW)).toBe(true)
    expect(await claimPlan(sql, `spy4x/pursekin`, refs, later(PLAN_MIN_GAP_MS - 1))).toBe(false)
    expect(await claimPlan(sql, `spy4x/seed`, refs, NOW)).toBe(true)
    expect(await claimPlan(sql, `spy4x/pursekin`, [], later(PLAN_MIN_GAP_MS))).toBe(true)
    expect(await sql`SELECT refs, at FROM tick_plan_inputs WHERE repo = 'spy4x/pursekin'`)
      .toEqual([{ refs: [], at: later(PLAN_MIN_GAP_MS) }])
  })
})

const PURSEKIN_REFS = [1, 2, 3].map((n) => `spy4x/pursekin#${n}`)

/**
 * A planning run on pursekin whose input named issues 1 to 3, queued at ranks 1, 3 and 4 around a
 * seed item at rank 2, plus the `tooling` candidates queued from rank 5 on, settled with `status`
 * and `result`; GitHub answers the links. Answers its id.
 */
async function settlePlan(
  sql: postgres.Sql,
  result: Record<string, unknown> | null,
  status = RunStatus.Done,
  gh: FakeGh = fakeGh(),
  tooling: readonly string[] = [],
) {
  await claimPlan(sql, `spy4x/pursekin`, [...PURSEKIN_REFS, ...tooling], NOW)
  const ranks = [1, 3, 4, 2, ...tooling.map((_, index) => 5 + index)]
  for (const [index, ref] of [...PURSEKIN_REFS, `spy4x/seed#9`, ...tooling].entries()) {
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'backlog',
        ${ranks[index]}, ${QueueStatus.Queued}, ${NOW}, ${NOW})`
  }
  const id = uuidV7()
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'plan spy4x/pursekin', ${RunMode.Plan}, 'opus', 'medium',
      '/home/me/sync/code/pursekin', 1200, 5000000, 40, ${NOW}, ${NOW}, ${status})`
  await settleRun({
    sql,
    github: { ...ghCli(gh.exec), isOpen: () => Promise.reject(new Error(`asked GitHub`)) },
    now: () => NOW,
    push: noPush,
  }, {
    id,
    name: `plan spy4x/pursekin`,
    mode: RunMode.Plan,
    status,
    result,
    cwd: `/home/me/sync/code/pursekin`,
    startedAt: NOW,
    costMicros: null,
  })
  return id
}

/** Every queue item by rank, and the order stored for pursekin's next plan. */
const planOutcome = async (sql: postgres.Sql) => ({
  ranks: (await sql`SELECT issue, rank FROM queue_items ORDER BY rank, issue`)
    .map((row) => `${row.issue}@${row.rank}`),
  order: (await sql`SELECT order_refs FROM tick_plan_inputs WHERE repo = 'spy4x/pursekin'`)[0]
    ?.order_refs,
})

const UNTOUCHED = {
  ranks: [`spy4x/pursekin#1@1`, `spy4x/seed#9@2`, `spy4x/pursekin#2@3`, `spy4x/pursekin#3@4`],
  order: null,
}

Deno.test(`a done planning run's order ranks its candidates now and is kept for the next plan`, async () => {
  await withSchema(async (sql) => {
    const order = [`spy4x/pursekin#3`, `spy4x/seed#9`, `spy4x/pursekin#1`, `spy4x/pursekin#3`, 42]
    const id = await settlePlan(sql, { status: `done`, order })
    expect(await planOutcome(sql)).toEqual({
      // The seed item keeps its place: only pursekin's own ranks are handed out again.
      ranks: [`spy4x/pursekin#3@1`, `spy4x/seed#9@2`, `spy4x/pursekin#1@3`, `spy4x/pursekin#2@4`],
      order: [`spy4x/pursekin#3`, `spy4x/pursekin#1`],
    })
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 2 applied to spy4x/pursekin, 3 entries left out; ` +
      `0 of 0 relations written, 0 left out`,
    ])
  })
})

Deno.test(`a planning run links only a candidate's blocked_by relation to the owner's issue`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    const relations = [
      { from: `spy4x/pursekin#1`, to: `spy4x/seed#4`, kind: `blocked_by`, reason: `r` },
      { from: `spy4x/seed#9`, to: `spy4x/seed#4`, kind: `blocked_by` },
      { from: `spy4x/pursekin#2`, to: `denoland/deno#1`, kind: `blocked_by` },
      { from: `spy4x/pursekin#2`, to: `spy4x/seed#4`, kind: `related` },
      { from: `spy4x/pursekin#2`, to: `spy4x/PURSEKIN#2`, kind: `blocked_by` },
      { from: `spy4x/pursekin#2`, to: `spy4x/seed#4`, kind: `duplicate` },
      `spy4x/pursekin#3 blocked_by spy4x/seed#4`,
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(gh.blockedBy.get(`spy4x/pursekin#1`)).toEqual([SEED_4])
    expect(linkPosts(gh)).toHaveLength(1)
    expect((await issueLinks(sql)).map((link) => `${link.from_issue} ${link.to_issue}`))
      .toEqual([`spy4x/pursekin#1 spy4x/seed#4`])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to spy4x/pursekin, 0 entries left out; ` +
      `1 of 7 relations written, 6 left out`,
    ])
  })
})

Deno.test(`a planning run orders and links its tooling candidates as its own`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    const order = [`spy4x/dotfiles#7`, `spy4x/pursekin#2`]
    const relations = [{ from: `spy4x/dotfiles#7`, to: `spy4x/seed#4`, kind: `blocked_by` }]
    const id = await settlePlan(sql, { order, relations }, RunStatus.Done, gh, [`spy4x/dotfiles#7`])
    expect(await planOutcome(sql)).toEqual({
      ranks: [
        `spy4x/dotfiles#7@1`,
        `spy4x/seed#9@2`,
        `spy4x/pursekin#2@3`,
        `spy4x/pursekin#1@4`,
        `spy4x/pursekin#3@5`,
      ],
      order,
    })
    expect(gh.blockedBy.get(`spy4x/dotfiles#7`)).toEqual([SEED_4])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 2 applied to spy4x/pursekin, 0 entries left out; ` +
      `1 of 1 relations written, 0 left out`,
    ])
  })
})

Deno.test(`a relation an earlier planning run recorded is listed in the next plan brief, its own row winning`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    gh.views.set(`spy4x/seed#5`, { ...gh.view(issue(5), `spy4x/seed`), state: `CLOSED` })
    const relations = [
      { from: `spy4x/pursekin#1`, to: `spy4x/seed#4`, kind: `blocked_by` },
      { from: `spy4x/pursekin#2`, to: `spy4x/seed#5`, kind: `related` },
      { from: `spy4x/pursekin#3`, to: `spy4x/seed#6`, kind: `related` },
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to spy4x/pursekin, 0 entries left out; ` +
      `2 of 3 relations written, 1 left out`,
    ])
    // The mirror holds the same related pair in other letter case and state, and one of its own.
    for (
      const [from, to, kind, open] of [
        [`spy4x/PURSEKIN#2`, `spy4x/seed#5`, `related`, true],
        [`spy4x/pursekin#3`, `spy4x/seed#7`, `blocked_by`, null],
      ] as const
    ) {
      await sql`INSERT INTO engine_issue_links (from_issue, to_issue, kind, open, seen_at)
        VALUES (${from}, ${to}, ${kind}, ${open}, ${NOW})`
    }
    const plan = { repo: `spy4x/pursekin`, candidates: [] }
    const brief = planBriefText(`Plan.`, plan, await readRelations(sql, PURSEKIN_REFS))
    expect(brief.slice(brief.indexOf(`## Relations already recorded`)).split(`\n`)).toEqual([
      `## Relations already recorded`,
      ``,
      `- spy4x/pursekin#1 blocked_by spy4x/seed#4 (open)`,
      `- spy4x/pursekin#2 related spy4x/seed#5 (closed)`,
      `- spy4x/pursekin#3 blocked_by spy4x/seed#7`,
    ])
  })
})

Deno.test(`a plan refused twice for the same reason writes one skipped row, a new reason one more`, async () => {
  await withSchema(async (sql) => {
    const refusal = (reason: string) => ({
      kind: DecisionKind.Skipped,
      reason: `planning spy4x/pursekin: ${reason}`,
      project: `pursekin`,
      issue: null,
      rank: null,
      waitsOn: [],
      refusal: true as const,
    })
    const room = { ...refusal(`no room`), refusal: undefined }
    for (const reason of [`its repository is odd`, `its repository is odd`, `a new reason`]) {
      await sql.begin(async (tx) => {
        const kept = await unrecordedRefusals(tx, [refusal(reason), room])
        await insertDecisions(tx, uuidV7(), kept, NOW)
      })
    }
    const rows = await sql`SELECT reason FROM tick_decisions ORDER BY id`
    expect(rows.map((row) => row.reason)).toEqual([
      `planning spy4x/pursekin: its repository is odd`,
      `planning spy4x/pursekin: no room`,
      `planning spy4x/pursekin: no room`,
      `planning spy4x/pursekin: a new reason`,
      `planning spy4x/pursekin: no room`,
    ])
  })
})

Deno.test(`a planning run's relations past the 50th are left out unread`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(`spy4x/seed#4`, SEED_4)
    const related = { from: `spy4x/pursekin#1`, to: `spy4x/seed#4`, kind: `related` }
    const relations = [
      ...Array(PLAN_RELATIONS_MAX).fill(related),
      { ...related, kind: `blocked_by` },
    ]
    const id = await settlePlan(sql, { order: [], relations }, RunStatus.Done, gh)
    expect(linkPosts(gh)).toEqual([])
    expect(await notesOf(sql, id)).toEqual([
      `plan: order of 0 applied to spy4x/pursekin, 0 entries left out; ` +
      `0 of 51 relations written, 51 left out`,
    ])
  })
})

for (
  const [what, result, status, note] of [
    [`a failed planning run`, { order: [`spy4x/pursekin#3`] }, RunStatus.Failed, `ended failed`],
    [
      `an answer whose order is no list`,
      { order: `spy4x/pursekin#3` },
      RunStatus.Done,
      `the answer has no order`,
    ],
    [`a run with no answer`, null, RunStatus.Done, `the answer has no order`],
  ] as const
) {
  Deno.test(`${what} leaves the queue and the stored order as they are, and says why`, async () => {
    await withSchema(async (sql) => {
      const id = await settlePlan(sql, result, status)
      expect(await planOutcome(sql)).toEqual(UNTOUCHED)
      expect(await notesOf(sql, id)).toEqual([`plan: ${note}; the queue keeps its order`])
    })
  })
}

Deno.test(`settling a planning run twice leaves the same queue`, async () => {
  await withSchema(async (sql) => {
    const result = { order: [`spy4x/pursekin#2`] }
    await settlePlan(sql, result)
    const once = await planOutcome(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Done)
    await settleRun({ sql, github: ghCli(fakeGh().exec), now: () => NOW, push: noPush }, {
      id,
      name: `plan spy4x/pursekin`,
      mode: RunMode.Plan,
      status: RunStatus.Done,
      result,
      cwd: `/w`,
      startedAt: NOW,
      costMicros: null,
    })
    expect(await planOutcome(sql)).toEqual(once)
    expect(once.ranks[0]).toBe(`spy4x/pursekin#2@1`)
  })
})

Deno.test(`of two starters racing for one decision, exactly one claims and starts`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const decision = {
      kind: DecisionKind.Start,
      reason: `next`,
      project: `pursekin`,
      issue: ISSUE,
      rank: 1,
      waitsOn: [],
    }
    await Promise.all([startDecided([decision], deps), startDecided([decision], deps)])
    expect(started.length).toBe(1)
    expect((await claimOf(sql)).run_id).toBe(started[0].id)
  })
})

Deno.test(`a dispatcher killed before the unit holds the item until the lease passes, then it starts once`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const killed = starter(sql, () => Promise.reject(new Error(`killed`)))
    await passAt(sql, NOW, killed.deps)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
    expect(await sql`SELECT 1 FROM runs`).toEqual([])

    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, new Date(AFTER_LEASE.getTime() - 1), deps)
    expect(started).toEqual([])

    const log = await passAt(sql, AFTER_LEASE, deps)
    await passAt(sql, AFTER_LEASE, deps)
    expect(started.length).toBe(1)
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
    expect((await claimOf(sql)).run_id).toBe(started[0].id)
  })
})

Deno.test(`a run still running past the lease keeps its item claimed and nothing starts`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const killed = starter(sql, async (input) => {
      await runRow(sql, input.id!, RunStatus.Running)
      throw new Error(`killed`)
    })
    await passAt(sql, NOW, killed.deps)
    const held = await claimOf(sql)

    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, AFTER_LEASE, deps)
    expect(started).toEqual([])
    expect(await claimOf(sql)).toEqual(held)
  })
})

Deno.test(`a failed start gives the item back and the next pass starts it again`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const { deps } = starter(sql, () => Promise.resolve())
    const failing: StarterDeps = {
      ...deps,
      start: () => Promise.resolve({ code: 1, body: { success: false, error: `no unit` } }),
    }
    await passAt(sql, NOW, failing)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: expect.any(String),
      lease_until: null,
    })

    const started: StartInput[] = []
    const again = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    await passAt(sql, NOW, again.deps)
    expect(started.length).toBe(1)
    expect((await claimOf(sql)).status).toBe(QueueStatus.Claimed)
  })
})

Deno.test(`a tick that read a row before it was claimed cannot overwrite the claim`, async () => {
  await withSchema(async (sql) => {
    await queueRow(sql, QueueStatus.Queued)
    const runId = uuidV7()
    const write = sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx) => {
      const [item] = await readItems(tx) as QueueItem[]
      expect(await claimItem(sql, ISSUE, runId, AFTER_LEASE, NOW)).toBe(true)
      await saveItem(tx, { ...item, title: `Stale` }, NOW)
    })
    await expect(write).rejects.toThrow(`could not serialize access`)
    expect(await claimOf(sql)).toMatchObject({ status: QueueStatus.Claimed, run_id: runId })
  })
})

Deno.test(`saving a claimed row keeps its claim and writes its other fields`, async () => {
  await withSchema(async (sql) => {
    const runId = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, runId, AFTER_LEASE)
    await sql.begin(async (tx) => {
      const [item] = await readItems(tx)
      await saveItem(tx, { ...item, title: `New title` }, NOW)
    })
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: runId,
      lease_until: AFTER_LEASE,
    })
    const [{ title }] = await sql`SELECT title FROM queue_items WHERE issue = ${ISSUE}`
    expect(title).toBe(`New title`)
  })
})

Deno.test(`a shadow-mode pass claims nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    const { deps } = starter(sql, () => Promise.resolve())
    await passAt(sql, NOW, deps)
    expect(await claimOf(sql)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: null,
      lease_until: null,
    })
  })
})

Deno.test(`a paused pass still expires a claim`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await sql`INSERT INTO engine_pause (reason) VALUES ('owner away')`
    const id = uuidV7()
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    const { deps } = starter(sql, () => Promise.resolve())
    const log = await passAt(sql, NOW, deps)
    expect(await claimOf(sql)).toEqual(expired(id))
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
  })
})

Deno.test(`a pass closes dead runs before its tick, so their claims expire in that pass`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Running)
    await queueRow(sql, QueueStatus.Claimed, id, PAST)
    const { deps } = starter(sql, () => Promise.resolve())
    const closing: StarterDeps = {
      ...deps,
      closeDeadRuns: async () => {
        await sql`UPDATE runs SET status = ${RunStatus.Failed}, ended_at = ${NOW} WHERE id = ${id}`
      },
    }
    const log = await passAt(sql, NOW, closing)
    expect(log.join(`\n`)).toContain(`lease expired: ${ISSUE}`)
  })
})

const GATE_PR = `spy4x/pursekin#9`
const GATE_HEAD = `a`.repeat(40)

/** A fake `gh` on which {@link GATE_PR} passed its gate, its checks and main green. */
function gatePassedGh() {
  const fake = pursekinGh()
  const comments = [{
    author: { login: `spy4x` },
    body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${GATE_HEAD} -->`,
  }]
  const pull = { title: `feat: thing`, author: { login: `spy4x` }, headRefOid: GATE_HEAD, comments }
  fake.search = [{ number: 9, repository: { nameWithOwner: `spy4x/pursekin` }, url: `x` }]
  fake.gateViews.set(GATE_PR, { ...pull, url: `x`, closingIssuesReferences: [] })
  fake.mergeViews.set(GATE_PR, {
    ...pull,
    state: `OPEN`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    baseRefName: `main`,
    headRefName: `feat/thing`,
    isCrossRepository: false,
    closingIssuesReferences: [],
    statusCheckRollup: [{ context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }],
  })
  fake.mainCommits.set(`spy4x/pursekin`, [{ oid: `c`.repeat(40), state: `SUCCESS`, contexts: [] }])
  return fake
}

const isMerge = (argv: string[]) => argv[1] === `pr` && argv[2] === `merge`

Deno.test(`a gate-passed PR of a live project merges after the tick commits, with no lead run`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const fake = gatePassedGh()
    const seen: number[] = []
    const exec: typeof fake.exec = async (argv, options) => {
      if (isMerge(argv)) {
        // Another connection of the pool sees only what the tick has committed.
        const rows = await sql`SELECT 1 FROM tick_decisions WHERE issue = ${GATE_PR}`
        seen.push(rows.length)
      }
      return await fake.exec(argv, options)
    }
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    await startingPass(
      {
        sql,
        github: ghCli(exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      (text) => log.push(text),
    )
    expect(fake.calls.filter(isMerge).map((argv) => argv.slice(3))).toEqual([
      [
        `9`,
        `--repo`,
        `spy4x/pursekin`,
        `--squash`,
        `--delete-branch`,
        `--match-head-commit`,
        GATE_HEAD,
      ],
    ])
    expect(seen).toEqual([1])
    expect(started.some((input) => input.issue === GATE_PR)).toBe(false)
    expect(log.at(-1)).toBe(`merge-green: ${GATE_PR} merged at aaaaaaa`)
  })
})

Deno.test(`a gate-passed PR of a project in shadow mode does not merge`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `spy4x/pursekin`, 1)
    const fake = gatePassedGh()
    const { deps, calls } = starter(sql, () => Promise.resolve())
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(fake.calls.filter(isMerge)).toEqual([])
    expect(calls.state).toBe(0)
  })
})

Deno.test(`a red gate-passed PR of a live project gets one lead run per head, when a start may go`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const fake = gatePassedGh()
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    await signedIn(sql)
    // The first pass finds personal held after a refusal at its limit, so nothing may start, and the
    // second starts pursekin's queued issue, which takes its one lead slot: neither records the head.
    // Each later pass sweeps again, 11 minutes on, and finds the same red head.
    const refusedUntil = new Date(NOW.getTime() + 5 * 60_000)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${refusedUntil}, ${uuidV7()})`
    for (const at of [0, 11, 22, 33].map((m) => new Date(NOW.getTime() + m * 60_000))) {
      await freshUsage(sql, at)
      const tick = {
        sql,
        github: ghCli(fake.exec),
        now: () => at,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      }
      await startingPass(tick, { ...deps, now: () => at }, (text) => log.push(text))
    }
    expect(started.filter((input) => input.issue === GATE_PR).length).toBe(1)
    expect(started.find((input) => input.issue === GATE_PR)?.brief).toContain(
      `- Where an earlier run left it: ${GATE_PR} is red: a red check runs on a CI the engine cannot restart`,
    )
    expect(log.filter((line) => line.startsWith(`merge-green:`))).toEqual([
      `merge-green: ${GATE_PR} held: no room for a lead run: ${
        accountHeld(limitHold(`personal`, refusedUntil.toISOString()))
      }`,
      `merge-green: ${GATE_PR} held: no room for a lead run: pursekin has 1 of 1 lead runs`,
      `merge-green: ${GATE_PR} started a lead run: {"id":"run-1"}`,
      `merge-green: ${GATE_PR} held: a lead run already took its red head aaaaaaa`,
    ])
    expect(await sql`SELECT pr, head, act FROM ci_red_heads`).toEqual([
      { pr: GATE_PR, head: GATE_HEAD, act: 2 },
    ])
    expect(fake.calls.filter(isMerge)).toEqual([])
  })
})

Deno.test(`a red gate-passed PR starts no lead run while the owner holds its project`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    // What `engine.project.stop` writes. A live project never reads the old engine's
    // `idle_hold:pursekin` (docs/engine-queue.md, "What it reads").
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('pursekin', 'broken CI', 1)`
    const fake = gatePassedGh()
    const red = { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: `x` }
    fake.mergeViews.set(GATE_PR, {
      ...fake.mergeViews.get(GATE_PR) as object,
      statusCheckRollup: [red],
    })
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const log: string[] = []
    await freshUsage(sql, NOW)
    const tick = {
      sql,
      github: ghCli(fake.exec),
      now: () => NOW,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    }
    await startingPass(tick, deps, (text) => log.push(text))
    expect(started).toEqual([])
    expect(log.filter((line) => line.startsWith(`merge-green:`))).toEqual([
      `merge-green: ${GATE_PR} held: no room for a lead run: its project is stopped: broken CI`,
    ])
    expect(await sql`SELECT pr FROM ci_red_heads`).toEqual([])
  })
})

Deno.test(`a red head's act is claimed once and can be released`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = (act: RedAct) => heads.claim(GATE_PR, GATE_HEAD, act, GATE_PR)
    expect(await claim(RedAct.Restarted)).toBe(true)
    expect(await claim(RedAct.Restarted)).toBe(false)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Refused)).toBe(false)
    expect(await claim(RedAct.Lead)).toBe(true)
    await heads.release(GATE_PR, GATE_HEAD, RedAct.Lead)
    expect(await claim(RedAct.Lead)).toBe(true)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Lead)).toBe(true)
  })
})

Deno.test(`a conflicting head's lead run is claimed once and can be released`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Conflict, GATE_PR)
    expect(await claim()).toBe(true)
    expect(await claim()).toBe(false)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Conflict)).toBe(true)
    await heads.release(GATE_PR, GATE_HEAD, RedAct.Conflict)
    expect(await heads.has(GATE_PR, GATE_HEAD, RedAct.Conflict)).toBe(false)
  })
})

Deno.test(`a tallied act counts each record and keeps the time of the first`, async () => {
  await withSchema(async (sql) => {
    let at = NOW
    const heads = redHeads(sql, () => at)
    const tally = () => heads.tally(GATE_PR, GATE_HEAD, RedAct.MergeFailed)
    expect(await tally()).toEqual({ count: 1, since: NOW })
    at = new Date(NOW.getTime() + 60_000)
    expect(await tally()).toEqual({ count: 2, since: NOW })
    await heads.release(GATE_PR, GATE_HEAD, RedAct.MergeFailed)
    expect(await tally()).toEqual({ count: 1, since: at })
  })
})

Deno.test(`a red head's lead run that failed gives the head back, and one that ended keeps it`, async () => {
  await withSchema(async (sql) => {
    const heads = redHeads(sql, () => NOW)
    const claim = () => heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR)
    expect(await claim()).toBe(true)
    const id = uuidV7()
    await runRow(sql, id, RunStatus.Done)
    await sql`UPDATE runs SET issue = ${GATE_PR} WHERE id = ${id}`
    expect(await claim()).toBe(false)
    // A lead run that died at once at the usage limit ends failed.
    await sql`UPDATE runs SET status = ${RunStatus.Failed} WHERE id = ${id}`
    expect(await claim()).toBe(true)
    expect(await sql`SELECT act FROM ci_red_heads ORDER BY act`).toEqual([
      { act: RedAct.Lead },
      { act: RedAct.Retaken },
    ])
  })
})

Deno.test(`a red head whose lead runs all fail gets two lead runs, never more`, async () => {
  await withSchema(async (sql) => {
    let at = NOW
    const heads = redHeads(sql, () => at)
    const won: boolean[] = []
    // Five rounds: each claims the head, then the lead run it would start ends failed.
    for (let round = 0; round < 5; round++) {
      won.push(await heads.claim(GATE_PR, GATE_HEAD, RedAct.Lead, GATE_PR))
      at = new Date(at.getTime() + 60_000)
      const id = uuidV7()
      await runRow(sql, id, RunStatus.Failed)
      await sql`UPDATE runs SET issue = ${GATE_PR}, started_at = ${at} WHERE id = ${id}`
    }
    expect(won).toEqual([true, true, false, false, false])
  })
})

Deno.test(`a gate-passed PR whose item a running run holds does not merge`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await run(sql, uuidV7(), 3)
    await sql`UPDATE engine_runs SET issue = ${GATE_PR}`
    const fake = gatePassedGh()
    const { deps } = starter(sql, () => Promise.resolve())
    await startingPass(
      {
        sql,
        github: ghCli(fake.exec),
        now: () => NOW,
        signals: signals(),
        conditions: conditions(),
        scan: () => Promise.resolve(true),
      },
      deps,
      () => {},
    )
    expect(fake.calls.filter(isMerge)).toEqual([])
  })
})

Deno.test(`engine:tick merges nothing, even for a live project`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const fake = gatePassedGh()
    const { code } = await tickCli([], {
      sql,
      github: ghCli(fake.exec),
      now: () => NOW,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    })
    expect(code).toBe(0)
    expect(fake.calls.some((argv) => argv[3] === `9` && argv[2] === `view`)).toBe(true)
    expect(fake.calls.filter((argv) => [`merge`, `edit`].includes(argv[2]))).toEqual([])
  })
})

Deno.test(`a failure to close dead runs is logged and the pass goes on`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const started: StartInput[] = []
    const { deps } = starter(sql, (input) => {
      started.push(input)
      return Promise.resolve()
    })
    const failing: StarterDeps = {
      ...deps,
      closeDeadRuns: () => Promise.reject(new Error(`no bus`)),
    }
    const log = await passAt(sql, NOW, failing)
    expect(log[0]).toBe(`dispatcher: dead runs not closed: no bus`)
    expect(started.length).toBe(1)
  })
})

Deno.test(`the trouble pushes keep their marks in tick_push_marks`, async () => {
  await withSchema(async (sql) => {
    const marks = sqlMarks(sql)
    expect(await marks.get(`dry_pushed`)).toBe(null)
    await marks.set(`dry_pushed`, `a`)
    await marks.set(`dry_pushed`, `b`)
    expect(await marks.get(`dry_pushed`)).toBe(`b`)
    await marks.clear(`dry_pushed`)
    expect(await marks.get(`dry_pushed`)).toBe(null)
  })
})

Deno.test(`the milestone pushes keep their marks in tick_push_marks`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const pushes: Push[] = []
    const push: Pusher = (sent) => {
      pushes.push(sent)
      return Promise.resolve({ sent: true, detail: `sent` })
    }
    const deps = hostMilestoneDeps(sql, push, () => NOW, () => {})
    const blocker = `spy4x/seed#9`
    const waits = { status: QueueStatus.Waiting, waitsOn: [blocker] }
    const items = [{ issue: `spy4x/pursekin#1`, ...waits }] as QueueItem[]
    const milestone = (open: number) => ({
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: open,
      closed_issues: 2,
    })
    const focus = (open: number) => [{
      repo: `spy4x/pursekin`,
      issues: open > 0 ? [issue(1, [], `Now`)] : [],
      milestones: [milestone(open)],
    }]
    await milestonePushes(focus(1), items, deps)
    await milestonePushes(focus(1), items, deps)
    const stuck = stuckKey(`spy4x/pursekin`, `Now`, blocker)
    expect(await sqlMarks(sql).get(stuck)).toBe(NOW.toISOString())
    await milestonePushes(focus(0), [], deps)
    await milestonePushes(focus(0), [], deps)
    expect(await sqlMarks(sql).get(doneKey(`spy4x/pursekin`, `Now`))).toBe(NOW.toISOString())
    expect(pushes.map((sent) => sent.kind)).toEqual([PushKind.Urgent, PushKind.Good])
    await milestonePushes(focus(1), [], deps)
    expect(await sqlMarks(sql).get(doneKey(`spy4x/pursekin`, `Now`))).toBe(null)
  })
})

Deno.test(`the trouble pushes see a lead run of a live project only`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    const deps = hostTroubleDeps(sql, () => Promise.reject(), () => NOW, () => {})
    const live = await deps.live()
    expect([...live]).toEqual([`pursekin`])
    await run(sql, uuidV7(), 1)
    expect(await deps.leadActive(live)).toBe(false)
    expect(await deps.leadActive(new Set([`oko`]))).toBe(false)
    await run(sql, uuidV7(), 3)
    expect(await deps.leadActive(live)).toBe(true)
    expect(await deps.leadActive(new Set([`oko`]))).toBe(false)
  })
})

Deno.test(`a pass opens the release bumps after the tick commits and logs their lines`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await freshUsage(sql, NOW)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    const bumps = async () => {
      // The tick's transaction is over: its decisions are visible outside it.
      const rows = await sql`SELECT count(*)::int AS n FROM tick_decisions`
      return [`release of spy4x/ts-libs 1.0.1: opened spy4x/ts-libs#5 after ${rows[0].n} rows`]
    }
    await startingPass(
      tickDeps(sql, NOW),
      { ...deps, now: () => NOW },
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      bumps,
    )
    const tick = log.findIndex((line) => line.startsWith(`dispatcher: {"success":true,`))
    const bumped = log.findIndex((line) => line.includes(`release of spy4x/ts-libs`))
    expect(tick).toBeGreaterThanOrEqual(0)
    expect(bumped).toBeGreaterThan(tick)
    expect(log[bumped]).toMatch(
      /^dispatcher: release of spy4x\/ts-libs 1\.0\.1: opened .* [1-9]\d* rows$/,
    )
    expect(log.some((line) => line.includes(`release steps wait`))).toBe(false)
  })
})

Deno.test(`a pass runs no release step while a deploy runs and logs why`, async () => {
  await withSchema(async (sql) => {
    await livePursekin(sql)
    await freshUsage(sql, NOW)
    const { deps } = starter(sql, () => Promise.resolve())
    const log: string[] = []
    let calls = 0
    const bumps = () => {
      calls++
      return Promise.resolve([])
    }
    await startingPass(
      tickDeps(sql, NOW),
      { ...deps, deployRefusal: () => Promise.resolve(`a deploy is running`), now: () => NOW },
      (text) => log.push(text),
      undefined,
      undefined,
      undefined,
      null,
      bumps,
    )
    expect(calls).toBe(0)
    expect(log).toContain(`dispatcher: release steps wait: a deploy is running`)
  })
})
