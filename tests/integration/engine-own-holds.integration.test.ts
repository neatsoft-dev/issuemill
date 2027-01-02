import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  claimItem,
  type Decision,
  DecisionKind,
  ghCli,
  giveBackItem,
  ownInputs,
  QueueStatus,
  readBriefItem,
  readInputs,
  settleRun,
  startDecided,
  type StarterDeps,
  tick,
} from "@server/engine-queue/+lib.ts"
import { rankProjects } from "@server/engine-queue/rank.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { readNewRun } from "@server/engine-run/+lib.ts"
import { getRun, RunStatus, start } from "@server/engine-runs/+lib.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { failureHold, limitHold, RunMode, signInHold } from "@domain/engine"
import { STANDSTILL_PUSH_MS } from "@server/engine-queue/standstill.ts"
import { accountInGroup, engineGroup, inGroup, onAccount, otherGroup } from "./engine-groups.ts"

/**
 * The holds and counts a pass with a live project reads from the new engine's own runs, never from
 * the mirrored `engine_runs` and `engine_events`: the earlier runs of an issue, and the earlier lead
 * run a done run's settle reads to count a second done on an open issue. On a real Postgres with every migration
 * applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails
 * when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const SHOP = `acme/shop`
const REF = `${SHOP}#1`
const LIVE = new Set([`shop`])
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const P1 = (n: number) => issue(n, [`p1-critical`])

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    // A gate sweep and a waiting read that just ran, so a pass asks `gh` neither.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${SHOP}, ${NOW})`
  },
})

/**
 * Sets shop off shadow mode on `personal` with a lead limit of `leads`, planned, with a fresh
 * usage reading.
 */
async function live(sql: postgres.Sql, leads = 1) {
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES ('shop', ${SHOP}, ${NOW}, 0)`
  await onAccount(sql, `shop`, `personal`)
  await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
    VALUES ('shop', ${leads}, ${NOW})`
  const refs = Array.from({ length: 100 }, (_, i) => `${SHOP}#${i + 1}`)
  await sql`INSERT INTO initial_planning (key, value)
    VALUES (${`planner_input:${SHOP}`}, ${JSON.stringify({ at: NOW.toISOString(), refs })})`
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW})`
  await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES ('personal', 10, 10, ${minutesAgo(1)})`
}

/** A run of the new engine on `ref`: by default a lead run that parked with nothing done. */
interface Own {
  status?: RunStatus
  result?: unknown
  startedAt?: Date
  /** When it ended; 10 minutes ago by default, and never for a running run. */
  endedAt?: Date
  finishing?: boolean
  /** 1 read, 2 write, 3 lead (the default). */
  mode?: number
}

/** Adds a run of the new engine on `ref` (`Own`); answers its id. */
async function own(sql: postgres.Sql, ref: string, over: Own = {}): Promise<string> {
  const id = uuidV7()
  const status = over.status ?? RunStatus.Parked
  const ended = status === RunStatus.Running ? null : over.endedAt ?? minutesAgo(10)
  const result = over.result === undefined
    ? { summary: `Waiting for the owner.`, handoff: `Next: ask again tomorrow.` }
    : over.result
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result, issue, finishing)
    VALUES (${id}, ${`lead ${ref}`}, ${over.mode ?? 3}, 'opus', 'medium', '/home/u/sync/code',
      10800, 100000000, 99999, ${over.startedAt ?? minutesAgo(30)}, ${ended}, ${status},
      ${result === null ? null : sql.json(result as never)}, ${ref}, ${over.finishing ?? false})`
  return id
}

/** Adds a run of the old engine on `ref`, as the mirror copies it, that parked with nothing done. */
async function oldPark(sql: postgres.Sql, ref: string, status = `parked`): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, ended_at, status, result, project)
    VALUES (${id}, 'tick', 3, 'opus', 'medium', '/home/u/sync/code', ${ref}, 600, 1000000, 10,
      '[]', ${minutesAgo(30)}, ${status === `running` ? null : minutesAgo(10)}, ${status},
      ${sql.json({ summary: `Nothing.` })}, ${ref.slice(ref.indexOf(`/`) + 1, ref.indexOf(`#`))})`
  return id
}

/** One pass with shop's issues `numbers` open; answers its decisions. */
function pass(sql: postgres.Sql, ...numbers: number[]): Promise<readonly Decision[]> {
  return passWith(sql, NOW, () => {}, ...numbers)
}

/** One pass at `now` on a `gh` that `arrange` set up, with shop's issues `numbers` open. */
async function passWith(
  sql: postgres.Sql,
  now: Date,
  arrange: (fake: FakeGh) => void,
  ...numbers: number[]
): Promise<readonly Decision[]> {
  const fake = fakeGh()
  arrange(fake)
  const open = numbers.map(P1)
  fake.issues.set(SHOP, open)
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  for (const each of open) fake.views.set(`${SHOP}#${each.number}`, fake.view(each, SHOP))
  const result = await tick({
    sql,
    github: ghCli(fake.exec),
    now: () => now,
    signals: signals(),
    conditions: conditions(),
    scan: () => Promise.resolve(true),
  })
  return result?.decisions ?? []
}

const rows = (decisions: readonly Decision[]) => decisions.map((d) => [d.kind, d.issue, d.reason])

/** The inputs a pass with shop live decides on. */
const liveInputs = (sql: postgres.Sql) =>
  sql.begin(async (tx) =>
    await ownInputs(tx as unknown as postgres.Sql, await readInputs(tx), NOW, LIVE)
  )

Deno.test(`a project that is not live reads the mirror's ended runs`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await oldPark(sql, `spy4x/seed#1`)
    await own(sql, `spy4x/seed#1`, { status: RunStatus.Done, startedAt: NOW, endedAt: NOW })
    const runs = (await liveInputs(sql)).endedRuns.get(`spy4x/seed#1`) ?? []
    expect(runs.map((run) => run.status)).toEqual([`parked`])
  })
})

/**
 * Ends the new engine's lead run on shop's issue `n`, started `startedAt`, as `status` with
 * `result`, on its claimed queue item, and settles it. Answers the run's id.
 */
async function settledEnd(
  sql: postgres.Sql,
  n: number,
  over: Own = {},
): Promise<string> {
  const ref = `${SHOP}#${n}`
  const id = await own(sql, ref, {
    status: RunStatus.Waiting,
    result: { summary: `Waits on the owner.` },
    startedAt: minutesAgo(60 - n),
    endedAt: minutesAgo(30 - n),
    ...over,
  })
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
      lease_until, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, 'shop', 'Fix it', 'p1', ${n}, 4, ${id}, ${NOW}, ${NOW}, ${NOW})`
  await settle(sql, id)
  return id
}

const settle = async (sql: postgres.Sql, id: string) =>
  await settleRun({
    sql,
    github: {
      isOpen: () => Promise.resolve(true),
      linkBlockedBy: () => Promise.reject(new Error(`no links in these tests`)),
      blockerStates: () => Promise.reject(new Error(`no links in these tests`)),
      viewIssue: () => Promise.reject(new Error(`no issue reads in these tests`)),
    },
    now: () => NOW,
  }, (await getRun(sql, id))!)

/** The details of the events the page of run `id` shows. */
const shownEvents = async (sql: postgres.Sql, id: string) =>
  (await readNewRun(sql, id, NOW, null))!.events.map((event) => event.detail).sort()

Deno.test(`a park's watch without steps shows one error on the run's page, once`, async () => {
  await withSchema(async (sql) => {
    const pipeline = `https://ci.example.com/repos/7/pipeline/4`
    const id = await settledEnd(sql, 1, {
      status: RunStatus.Parked,
      result: {
        summary: `Parked.`,
        watch: [{ pipeline: `${pipeline}1` }, { pipeline: `${pipeline}2`, after: ` ` }, {
          pipeline: `${pipeline}3`,
          after: `deploy`,
        }],
      },
    })
    await settle(sql, id)

    expect(await shownEvents(sql, id)).toEqual([
      `error: watch on ${pipeline}1 has no \`after\`, so it is not watched`,
      `error: watch on ${pipeline}2 has no \`after\`, so it is not watched`,
    ])
    const [item] = await sql`SELECT watches FROM queue_items WHERE issue = ${REF}`
    expect(item.watches.map((watch: { pipeline: string }) => watch.pipeline)).toEqual([
      `${pipeline}3`,
    ])
  })
})

Deno.test(`a watch error that is not saved leaves the item claimed, and a retry saves it once`, async () => {
  await withSchema(async (sql) => {
    const watch = [{ pipeline: `x` }, { pipeline: `y` }]
    const id = await settledEnd(sql, 1, { result: { summary: `Waits.` } })
    await sql`UPDATE runs SET status = ${RunStatus.Parked},
      result = ${sql.json({ summary: `Parked.`, watch })} WHERE id = ${id}`
    await sql`UPDATE queue_items SET status = 4, run_id = ${id}, lease_until = ${NOW}
      WHERE issue = ${REF}`
    await sql`ALTER TABLE run_events ADD CONSTRAINT no_y CHECK (detail NOT LIKE '%watch on y%')`
    await expect(settle(sql, id)).rejects.toThrow(`no_y`)
    expect(await shownEvents(sql, id)).toEqual([])
    const [item] = await sql`SELECT status FROM queue_items WHERE issue = ${REF}`
    expect(item.status).toBe(4)

    await sql`ALTER TABLE run_events DROP CONSTRAINT no_y`
    await settle(sql, id)
    await settle(sql, id)
    expect(await shownEvents(sql, id)).toEqual([
      `error: watch on x has no \`after\`, so it is not watched`,
      `error: watch on y has no \`after\`, so it is not watched`,
    ])
  })
})

Deno.test(`a run that did not park leaves no error for a watch without steps`, async () => {
  await withSchema(async (sql) => {
    const id = await settledEnd(sql, 1, {
      result: { summary: `Waits.`, watch: [{ pipeline: `x` }] },
    })
    expect(await shownEvents(sql, id)).toEqual([])
  })
})

/**
 * `gh` answers that the owner's open pull request shop#9, created at `createdAt` (two days ago by
 * default) and updated a day ago, closes `REF`.
 */
const closedByOwnerPr = (createdAt = minutesAgo(2 * 24 * 60)) => (fake: FakeGh) =>
  fake.closedBy.set(REF, [{
    number: 9,
    state: `OPEN`,
    createdAt: createdAt.toISOString(),
    updatedAt: minutesAgo(24 * 60).toISOString(),
    author: { login: `acme` },
    repository: { nameWithOwner: SHOP },
  }])

/** `gh` answers a claim comment of the owner's on `REF` written at `at`. */
const claimedAt = (at: Date) => (fake: FakeGh) =>
  fake.activity.set(REF, [{
    __typename: `IssueComment`,
    createdAt: at.toISOString(),
    body: `Working on it. My session id is 0193.`,
    author: { login: `acme` },
  }])

Deno.test(`a live issue an open owner PR closes is skipped with the PR, not started`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    expect(rows(await passWith(sql, NOW, closedByOwnerPr(), 1))).toEqual([
      [DecisionKind.Skipped, REF, `an open PR closes it: ${SHOP}#9`],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`a live issue whose own failed run left its claim and open PR starts again`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    // The run failed with no handoff after it claimed the issue and opened shop#9.
    await own(sql, REF, {
      status: RunStatus.Failed,
      result: null,
      startedAt: minutesAgo(60),
      endedAt: minutesAgo(20),
    })
    const decisions = await passWith(sql, NOW, (fake) => {
      closedByOwnerPr(minutesAgo(30))(fake)
      claimedAt(minutesAgo(50))(fake)
    }, 1)
    expect(decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue))
      .toEqual([REF])
  })
})

Deno.test(`a live issue with an hour-old owner claim is skipped, and starts once the claim is two hours old`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    const at = minutesAgo(60)
    const until = new Date(at.getTime() + 2 * 3600_000).toISOString()
    expect(rows(await passWith(sql, NOW, claimedAt(at), 1))).toEqual([
      [
        DecisionKind.Skipped,
        REF,
        `another session claimed it at ${at.toISOString()}; held until ${until}`,
      ],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
    const later = new Date(NOW.getTime() + 2 * 3600_000)
    // A usage reading as fresh at the later pass as at the first.
    await sql`UPDATE engine_usage SET read_at = ${later} WHERE account = 'personal'`
    const starts = (await passWith(sql, later, claimedAt(at), 1))
      .filter((d) => d.kind === DecisionKind.Start)
    expect(starts.map((d) => d.issue)).toEqual([REF])
  })
})

Deno.test(`a live item that continues a handoff starts despite a fresh owner claim`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${REF}, 'shop', 'Fix it', 'p1', 1, 1, 'Next: open the PR.', ${NOW},
        ${NOW})`
    const decisions = await passWith(sql, NOW, claimedAt(minutesAgo(10)), 1)
    expect(decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue))
      .toEqual([REF])
  })
})

Deno.test(`a live item that continues a handoff is a finishing start; a first run is not`, async () => {
  await withSchema(async (sql) => {
    await live(sql, 2)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${REF}, 'shop', 'Fix it', 'p1', 1, 1, 'Next: open the PR.', ${NOW},
        ${NOW})`
    const starts = (await pass(sql, 1, 2)).filter((d) => d.kind === DecisionKind.Start)
    expect(starts.map((d) => [d.issue, d.finishing])).toEqual([
      [REF, true],
      [`${SHOP}#2`, undefined],
    ])
  })
})

Deno.test(`the starter marks a finishing start's run, and leaves a first run unmarked`, async () => {
  await withSchema(async (sql) => {
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('personal')`
    for (const n of [1, 2]) {
      await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status,
          planned_at, updated_at)
        VALUES (${uuidV7()}, ${`${SHOP}#${n}`}, 'shop', 'Fix it', 'p1', ${n}, 1, ${NOW},
          ${NOW})`
    }
    const engine = fakeEngineDeps(sql, {
      now: () => NOW,
      self: [`/usr/bin/deno`],
      push: () => Promise.resolve({ sent: false, detail: `no pushes in these tests` }),
    })
    const deps: StarterDeps = {
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      leadBrief: () => Promise.resolve(`The brief.`),
      readItem: (ref) => readBriefItem(sql, ref),
      claim: (ref, runId, leaseUntil, now) => claimItem(sql, ref, runId, leaseUntil, now),
      giveBack: (runId) => giveBackItem(sql, runId, NOW),
      readParked: () => Promise.resolve(null),
      claimParked: () => Promise.resolve(false),
      reconcileLaunches: () => Promise.resolve(),
      launchClaim: () => Promise.resolve(null),
      planBrief: () => Promise.reject(new Error(`no planning run here`)),
      claimPlan: () => Promise.resolve(false),
      readRelations: () => Promise.resolve([]),
      readThreads: () => Promise.resolve([]),
      closeDeadRuns: () => Promise.resolve(),
      signals: { pressure: () => Promise.resolve(null), ciPending: () => Promise.resolve(null) },
      openLessons: () => Promise.resolve([]),
      start: (input) => start(engine, input),
      now: () => NOW,
      home: `/home/me`,
      log: () => {},
    }
    const decision = (ref: string): Decision => ({
      kind: DecisionKind.Start,
      reason: `p1`,
      project: `shop`,
      issue: ref,
      rank: 1,
      waitsOn: [],
    })
    await startDecided([{ ...decision(REF), finishing: true }, decision(`${SHOP}#2`)], deps)
    expect(await sql`SELECT issue, finishing FROM runs ORDER BY issue`).toEqual([
      { issue: REF, finishing: true },
      { issue: `${SHOP}#2`, finishing: false },
    ])
  })
})

Deno.test(`each registered repository carries its project's group`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await sql`INSERT INTO projects_added (name, repo, added_at, position)
      VALUES ('ringmaster', 'acme/ringmaster', ${NOW}, 1)`
    const other = await otherGroup(sql)
    await inGroup(sql, `ringmaster`, other)
    expect([...(await liveInputs(sql)).repoGroups]).toEqual([
      [SHOP, await engineGroup(sql)],
      [`acme/ringmaster`, other],
    ])
  })
})

/** A run on the issue before the done run of {@link doneAfter}: a lead run on `REF` by default. */
interface Earlier {
  status: RunStatus
  mode?: number
  ref?: string
  /** Its start; by default {@link doneAfter} spaces the runs an hour apart, all before the done run. */
  startedAt?: Date
}

/**
 * Adds the runs `earlier`, oldest first and an hour apart, then ends a lead run `done` on `REF`'s
 * claimed item and settles it, GitHub answering whether the issue is `open`. Answers the item's
 * status, reason and attempts.
 */
async function doneAfter(earlier: Earlier[], open = true) {
  let item: Record<string, unknown> = {}
  await withSchema(async (sql) => {
    for (const [i, run] of earlier.entries()) {
      const startedAt = run.startedAt ?? minutesAgo(600 - i * 60)
      const endedAt = new Date(startedAt.getTime() + 30 * 60_000)
      await own(sql, run.ref ?? REF, { status: run.status, mode: run.mode, startedAt, endedAt })
    }
    const id = await own(sql, REF, { status: RunStatus.Done, result: { summary: `Done.` } })
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        lease_until, planned_at, updated_at)
      VALUES (${uuidV7()}, ${REF}, 'shop', 'Fix it', 'p1', 1, 4, ${id}, ${NOW}, ${NOW}, ${NOW})`
    await settleRun({
      sql,
      github: {
        isOpen: () => Promise.resolve(open),
        linkBlockedBy: () => Promise.reject(new Error(`no links in these tests`)),
        blockerStates: () => Promise.reject(new Error(`no links in these tests`)),
        viewIssue: () => Promise.reject(new Error(`no issue reads in these tests`)),
      },
      now: () => NOW,
    }, (await getRun(sql, id))!)
    ;[item] = await sql`SELECT status, reason, attempts FROM queue_items`
  })
  return { ...item }
}

const QUEUED = { status: QueueStatus.Queued, reason: `Done.`, attempts: 0 }
const DONE_TWICE = {
  status: QueueStatus.Queued,
  reason: `done twice, issue still open: Done.`,
  attempts: 1,
}
const { Done, Parked, Failed, Limited, Stopped } = RunStatus

Deno.test(`a done run on an open issue with no earlier lead run queues it with no attempt`, async () => {
  expect(await doneAfter([])).toEqual(QUEUED)
})

Deno.test(`a done run on an open issue after a done lead run counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after done then parked counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Parked }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after done then two parks counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Parked }, { status: Parked }]))
    .toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after only a park queues it with no attempt`, async () => {
  expect(await doneAfter([{ status: Parked }])).toEqual(QUEUED)
})

Deno.test(`a done run on an open issue after done then failed reads the newest and counts no attempt`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Failed }])).toEqual(QUEUED)
})

Deno.test(`a done run on an open issue after failed then done counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Failed }, { status: Done }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on a closed issue after a done lead run makes the item done`, async () => {
  expect(await doneAfter([{ status: Done }], false))
    .toEqual({ status: QueueStatus.Done, reason: `Done.`, attempts: 0 })
})

Deno.test(`a done lead run on another issue counts no attempt`, async () => {
  expect(await doneAfter([{ status: Done, ref: `${SHOP}#2` }])).toEqual(QUEUED)
})

Deno.test(`a done read or write run on the issue counts no attempt`, async () => {
  expect(await doneAfter([{ status: Done, mode: 1 }, { status: Done, mode: 2 }])).toEqual(QUEUED)
})

Deno.test(`a done lead run on the issue in other letter case counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done, ref: `ACME/Shop#1` }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after done then limited counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Limited }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after done then stopped counts a failed attempt`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Stopped }])).toEqual(DONE_TWICE)
})

Deno.test(`a done run on an open issue after only limited and stopped runs queues it with no attempt`, async () => {
  expect(await doneAfter([{ status: Limited }, { status: Stopped }])).toEqual(QUEUED)
})

Deno.test(`a done run settled late ignores a done lead run that started after it`, async () => {
  expect(await doneAfter([{ status: Done, startedAt: minutesAgo(5) }])).toEqual(QUEUED)
})

Deno.test(`a done run settled late reads the end before it, not a failed run that started after it`, async () => {
  expect(await doneAfter([{ status: Done }, { status: Failed, startedAt: minutesAgo(5) }]))
    .toEqual(DONE_TWICE)
})

// spy4x/issuemill#2493
Deno.test(`a group ranks equal shares by the account its next write starts on`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await accountInGroup(sql, `reserve`)
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await sql`INSERT INTO projects_added (name, repo, added_at, position)
      VALUES ('peer', 'acme/peer', ${NOW}, 1)`
    await onAccount(sql, `peer`, `client`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve'), ('client')`
    const reset = minutesAgo(-600)
    await sql`UPDATE engine_usage SET weekly_resets_at = ${reset}`
    await sql`INSERT INTO engine_usage (account, session, weekly, read_at, weekly_resets_at)
      VALUES ('reserve', 10, 70, ${NOW}, ${reset}), ('client', 10, 40, ${NOW}, ${reset})`
    const order = async () => {
      const inputs = await liveInputs(sql)
      return rankProjects(inputs.ranking!.standings, { waitHours: 0 }, NOW.getTime())
        .map(({ standing }) => [standing.name, standing.pace])
    }
    const primary = [[`shop`, 9], [`peer`, 6]]
    const fallback = [[`peer`, 6], [`shop`, 3]]
    expect(await order()).toEqual(primary)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${minutesAgo(-1)}, ${uuidV7()})`
    expect(await order()).toEqual(fallback)
    await sql`UPDATE engine_account_holds SET until = ${NOW}`
    expect(await order()).toEqual(primary)
    await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
      VALUES ('personal', 'saving quota', 1)`
    expect(await order()).toEqual(fallback)
    await sql`DELETE FROM engine_account_pauses`
    await sql`UPDATE account_groups SET weight = 2 WHERE account = 'reserve'`
    expect(await order()).toEqual(fallback)
    // The project's own account is not signed in on the host: its pace is still the peer's.
    await sql`DELETE FROM engine_accounts WHERE account = 'personal'`
    expect(await order()).toEqual(fallback)
    await sql`DELETE FROM engine_usage WHERE account = 'reserve'`
    expect(await order()).toEqual([[`peer`, 6], [`shop`, 0]])
    await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
      VALUES ('reserve', 'saving quota', 1)`
    expect(await order()).toEqual([[`peer`, 6], [`shop`, 0]])
  })
})

for (
  const [hold, reason] of [
    [`usage-limit`, limitHold],
    [`failure`, failureHold],
    [`sign-in`, signInHold],
  ] as const
) {
  Deno.test(`a ${hold} hold on a project's account stops its new work only while no peer is eligible`, async () => {
    await withSchema(async (sql) => {
      await live(sql)
      await accountInGroup(sql, `reserve`)
      await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
      const until = new Date(NOW.getTime() + 60_000)
      const wait = hold === `failure` ? 60_000 : null
      await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms, sign_in)
        VALUES ('personal', ${until}, ${uuidV7()}, ${wait}, ${hold === `sign-in`})`
      expect((await pass(sql, 1))[0].kind).toBe(DecisionKind.Start)
      await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
        VALUES ('reserve', 'saving quota', 1)`
      expect((await pass(sql, 2))[0]).toMatchObject({
        kind: DecisionKind.Skipped,
        reason: `its account is held: ${
          reason(`personal`, until.toISOString())
        }; reserve is paused: saving quota; it waits until it is resumed`,
      })
      await sql`UPDATE engine_account_holds SET until = ${NOW}`
      expect((await pass(sql, 3))[0].kind).toBe(DecisionKind.Start)
    })
  })
}

// spy4x/issuemill#2125
Deno.test(`a paused account's project runs on a peer of its group, unless all are paused`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    const paused = (account: string) =>
      sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
        VALUES (${account}, 'saving quota', 1)`
    await paused(`personal`)
    expect((await pass(sql, 1))[0].kind).toBe(DecisionKind.Start)
    await paused(`reserve`)
    expect((await pass(sql, 2))[0]).toMatchObject({
      kind: DecisionKind.Skipped,
      reason:
        `its account is held: personal is paused: saving quota; it waits until it is resumed; reserve is paused: saving quota; it waits until it is resumed`,
    })
  })
})

const ISSUEMILL = `spy4x/issuemill`
const RINGMASTER = `spy4x/ringmaster`
const SEED = `spy4x/seed`

async function seedLiveProject(
  sql: postgres.Sql,
  name: string,
  repo: string,
  opts: { position: number; weight: number; leads?: number; planned?: boolean },
) {
  await sql`INSERT INTO projects_added (name, repo, added_at, position)
    VALUES (${name}, ${repo}, ${NOW}, ${opts.position})`
  await onAccount(sql, name, `personal`)
  await sql`INSERT INTO project_lead_limits (project, max_leads, updated_at)
    VALUES (${name}, ${opts.leads ?? 2}, ${NOW})`
  await sql`INSERT INTO project_priorities (project, position, weight, updated_by, updated_at)
    VALUES (${name}, ${opts.position}, ${opts.weight}, 1, ${NOW})`
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES (${name}, FALSE, ${NOW})`
  await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${repo}, ${NOW})
    ON CONFLICT (repo) DO NOTHING`
  if (opts.planned !== false) {
    const refs = Array.from({ length: 50 }, (_, i) => `${repo}#${i + 1}`)
    await sql`INSERT INTO initial_planning (key, value)
      VALUES (${`planner_input:${repo}`}, ${JSON.stringify({ at: NOW.toISOString(), refs })})`
  }
}

async function seedAccount(sql: postgres.Sql) {
  await sql`INSERT INTO engine_accounts (account) VALUES ('personal')
    ON CONFLICT (account) DO NOTHING`
  await sql`INSERT INTO engine_usage (account, session, weekly, read_at)
    VALUES ('personal', 10, 10, ${minutesAgo(1)})
    ON CONFLICT (account) DO NOTHING`
  await sql`INSERT INTO engine_priority_policy (id, wait_hours, updated_by, updated_at)
    VALUES (TRUE, 0, 1, ${NOW})
    ON CONFLICT (id) DO NOTHING`
}

async function seedStartedRun(
  sql: postgres.Sql,
  opts: {
    id?: string
    table?: `engine_runs` | `runs`
    issue: string | null
    project?: string
    mode?: number
    startedAt?: Date
    cwd?: string
  },
) {
  const id = opts.id ?? uuidV7()
  const mode = opts.mode ?? RunMode.Lead
  const startedAt = opts.startedAt ?? minutesAgo(60)
  const endedAt = new Date(startedAt.getTime() + 60_000)
  const cwd = opts.cwd ?? `/home/u/sync/code/${opts.project ?? `other`}`
  if ((opts.table ?? `runs`) === `engine_runs`) {
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, result, project)
      VALUES (${id}, 'lead', ${mode}, 'opus', 'medium', ${cwd}, ${opts.issue}, 600, 1000000, 10,
        '[]', ${startedAt}, ${endedAt}, 'done', ${sql.json({ summary: `ok` })},
        ${opts.project ?? null})`
  } else {
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, result, issue)
      VALUES (${id}, 'lead', ${mode}, 'opus', 'medium', ${cwd}, 10800, 100000000, 99999,
        ${startedAt}, ${endedAt}, ${RunStatus.Done}, ${sql.json({ summary: `ok` })}, ${opts.issue})`
  }
}

async function seedStarts(sql: postgres.Sql, ownCount: number, totalCount: number) {
  for (let i = 0; i < ownCount; i++) {
    await seedStartedRun(sql, { issue: `${ISSUEMILL}#${100 + i}`, project: `issuemill` })
  }
  for (let i = ownCount; i < totalCount; i++) {
    await seedStartedRun(sql, { issue: `${SHOP}#${100 + i}`, project: `shop` })
  }
}

async function runQuarterPass(
  sql: postgres.Sql,
  repos: Record<string, ReturnType<typeof issue>[]>,
  ceiling: number | null = null,
  milestones: Record<string, string> = {},
) {
  if (ceiling !== null) {
    await sql`INSERT INTO engine_ceiling (id, max_leads, updated_by, updated_at)
      VALUES (TRUE, ${ceiling}, 1, ${NOW})
      ON CONFLICT (id) DO UPDATE SET max_leads = EXCLUDED.max_leads`
  }
  const fake = fakeGh()
  for (const r of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(r, [])
  for (const [repo, title] of Object.entries(milestones)) {
    fake.milestones.set(repo, [{
      number: 1,
      title,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
  }
  for (const [repo, issues] of Object.entries(repos)) {
    fake.issues.set(repo, issues)
    for (const each of issues) fake.views.set(`${repo}#${each.number}`, fake.view(each, repo))
  }
  const result = await tick({
    sql,
    github: ghCli(fake.exec),
    now: () => NOW,
    signals: signals(),
    conditions: conditions(),
    scan: () => Promise.resolve(true),
  })
  return result?.decisions ?? []
}

async function seedStandstill(sql: postgres.Sql, ageMs: number, endedAt: Date | null = null) {
  const groupId = await engineGroup(sql)
  await sql`INSERT INTO engine_standstills (id, group_id, started_at, ended_at)
    VALUES (${uuidV7()}, ${groupId}, ${new Date(NOW.getTime() - ageMs)}, ${endedAt})`
}

Deno.test(`quarter cap: readRanking counts 24h lead and plan starts, dedupes by id, ignores >24h and non-slot`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1 })
    const dupId = uuidV7()
    // Counted once (same id in both tables) -> own +1, total +1
    await seedStartedRun(sql, {
      id: dupId,
      table: `engine_runs`,
      issue: `${ISSUEMILL}#1`,
      project: `issuemill`,
    })
    await seedStartedRun(sql, {
      id: dupId,
      table: `runs`,
      issue: `${ISSUEMILL}#1`,
      project: `issuemill`,
    })
    // Old repo name in another project's plan -> own +1, total +1
    await seedStartedRun(sql, {
      table: `engine_runs`,
      issue: `${RINGMASTER}#2`,
      project: `seed`,
    })
    // Planning run (issue = null) on issuemill -> own +1, total +1
    await seedStartedRun(sql, {
      table: `runs`,
      issue: null,
      mode: RunMode.Plan,
      cwd: `/home/u/sync/code/issuemill`,
    })
    // Non-own issue with project = 'issuemill' -> total +1 only
    await seedStartedRun(sql, {
      table: `engine_runs`,
      issue: `${SEED}#3`,
      project: `issuemill`,
    })
    // Ignored: older than 24h
    await seedStartedRun(sql, {
      table: `runs`,
      issue: `${ISSUEMILL}#4`,
      startedAt: new Date(NOW.getTime() - 25 * 3600_000),
    })
    // Ignored: non-slot mode (Write)
    await seedStartedRun(sql, {
      table: `runs`,
      issue: `${ISSUEMILL}#5`,
      mode: RunMode.Write,
    })
    const inputs = await sql.begin(async (tx) =>
      await ownInputs(
        tx as unknown as postgres.Sql,
        await readInputs(tx, true),
        NOW,
        new Set([`issuemill`, `shop`]),
      )
    )
    expect(inputs.ranking?.starts).toEqual({ own: 3, total: 4 })
  })
})

Deno.test(`quarter cap: at quarter (8/32) defers Issuemill behind weighted project and records skip reason`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 2 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 2 })
    await seedStarts(sql, 8, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1), issue(2)],
      [SHOP]: [issue(1), issue(2)],
    })
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    const skipped = decisions.find((d) =>
      d.issue === `${ISSUEMILL}#1` && d.kind === DecisionKind.Skipped
    )
    expect(skipped?.reason).toBe(
      `Issuemill has had 8 of the last 34 starts, at the quarter cap; other projects go first`,
    )
    const [row] = await sql<{ skip_reason: string | null }[]>`
      SELECT skip_reason FROM queue_items WHERE issue = ${`${ISSUEMILL}#1`}`
    expect(row.skip_reason).toBe(skipped?.reason)
  })
})

Deno.test(`quarter cap: over quarter (9/32) runs weight-0 project before Issuemill`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 2 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 0, leads: 2 })
    await seedStarts(sql, 9, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1)],
      [SHOP]: [issue(1), issue(2)],
    })
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    const skipped = decisions.find((d) =>
      d.issue === `${ISSUEMILL}#1` && d.kind === DecisionKind.Skipped
    )
    expect(skipped?.reason).toBe(
      `Issuemill has had 9 of the last 34 starts, over a quarter; other projects go first`,
    )
  })
})

Deno.test(`quarter cap: over quarter (9/32) starts Issuemill when no other project can start`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 2 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 2 })
    await seedStarts(sql, 9, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1)],
      [SHOP]: [],
    })
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toEqual([`${ISSUEMILL}#1`])
  })
})

Deno.test(`quarter cap: below quarter (7/32) transitions intra-pass and defers 2nd Issuemill item behind weight-0`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 2 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 0, leads: 2 })
    await seedStarts(sql, 7, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1), issue(2)],
      [SHOP]: [issue(1)],
    })
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toEqual([`${ISSUEMILL}#1`, `${SHOP}#1`])
    const skipped = decisions.find((d) =>
      d.issue === `${ISSUEMILL}#2` && d.kind === DecisionKind.Skipped
    )
    expect(skipped?.reason).toContain(`8 of the last 34 starts`)
  })
})

Deno.test(`quarter cap: planning run is deferred behind other projects when capped`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, {
      position: 0,
      weight: 1,
      leads: 2,
      planned: false,
    })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 2 })
    await seedStarts(sql, 9, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1), issue(2)],
      [SHOP]: [issue(1), issue(2)],
    }, 2)
    const started = decisions.filter((d) =>
      d.kind === DecisionKind.Start || d.kind === DecisionKind.Plan
    )
    expect(started.map((d) => d.issue)).toEqual([`${SHOP}#1`, `${SHOP}#2`])
  })
})

Deno.test(`quarter cap: deferred planning run does not start when weightedCapped holds back weight-0`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, {
      position: 0,
      weight: 1,
      leads: 2,
      planned: false,
    })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 3 })
    await seedLiveProject(sql, `seed`, `spy4x/seed`, {
      position: 2,
      weight: 0,
      leads: 2,
      planned: false,
    })
    await seedStarts(sql, 9, 32)
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1), issue(2)],
      [SHOP]: [issue(1), issue(2), issue(3)],
      [`spy4x/seed`]: [issue(1), issue(2)],
    }, 3)
    const plans = decisions.filter((d) => d.kind === DecisionKind.Plan).map((d) => d.project)
    const starts = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(starts).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    expect(plans).toEqual([])
  })
})

Deno.test(`quarter cap: p1-critical and finishing work bypass the cap and still count`, async () => {
  await withSchema(async (sql) => {
    await seedAccount(sql)
    await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 3 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 2 })
    await seedStarts(sql, 8, 32)
    // Pre-insert finishing handoff row for issuemill#2
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${`${ISSUEMILL}#2`}, 'issuemill', 'Finish', 'backlog', 2,
        ${QueueStatus.Queued}, 'Finish the PR.', ${NOW}, ${NOW})`
    const decisions = await runQuarterPass(sql, {
      [ISSUEMILL]: [issue(1, [`p1-critical`]), issue(2), issue(3)],
      [SHOP]: [issue(1)],
    })
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toContain(`${ISSUEMILL}#1`)
    expect(started).toContain(`${ISSUEMILL}#2`)
    expect(started).toContain(`${SHOP}#1`)
    expect(started).not.toContain(`${ISSUEMILL}#3`)
    const skipped = decisions.find((d) =>
      d.issue === `${ISSUEMILL}#3` && d.kind === DecisionKind.Skipped
    )
    expect(skipped?.reason).toContain(`10 of the last 35 starts`)
  })
})

Deno.test(`quarter cap: p1-tooling is held without 3h open standstill and bypasses with one`, async () => {
  for (
    const scenario of [
      { name: `no standstill`, ageMs: null, ended: false, startsFirst: false },
      {
        name: `short standstill`,
        ageMs: STANDSTILL_PUSH_MS - 60_000,
        ended: false,
        startsFirst: false,
      },
      {
        name: `ended standstill`,
        ageMs: STANDSTILL_PUSH_MS + 60_000,
        ended: true,
        startsFirst: false,
      },
      { name: `open 3h standstill`, ageMs: STANDSTILL_PUSH_MS, ended: false, startsFirst: true },
    ]
  ) {
    await withSchema(async (sql) => {
      await seedAccount(sql)
      await seedLiveProject(sql, `issuemill`, ISSUEMILL, { position: 0, weight: 1, leads: 2 })
      await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1, leads: 2 })
      await seedStarts(sql, 9, 32)
      if (scenario.ageMs !== null) {
        await seedStandstill(sql, scenario.ageMs, scenario.ended ? minutesAgo(5) : null)
      }
      const decisions = await runQuarterPass(sql, {
        [ISSUEMILL]: [issue(1, [`p1-tooling`])],
        [SHOP]: [issue(1), issue(2)],
      })
      const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
      if (scenario.startsFirst) {
        expect(started[0]).toBe(`${ISSUEMILL}#1`)
      } else {
        expect(started).toEqual([`${SHOP}#1`, `${SHOP}#2`])
      }
    })
  }
})

const MOVED = `neatsoft-dev/issuemill`

/** Runs `fn` on a migrated schema of an installation whose Issuemill repository is {@link MOVED}. */
async function withMovedRepo(fn: (sql: postgres.Sql) => Promise<void>) {
  setInstall({ ...TEST_INSTALL, issuemillRepo: MOVED, issuemillRepoSet: true })
  try {
    await withSchema(async (sql) => {
      await seedAccount(sql)
      await fn(sql)
    })
  } finally {
    setInstall(TEST_INSTALL)
  }
}

Deno.test(`quarter cap: readRanking counts the active repository's starts as own`, async () => {
  await withMovedRepo(async (sql) => {
    await seedLiveProject(sql, `seed`, SEED, { position: 0, weight: 1 })
    await seedStartedRun(sql, { issue: `${MOVED}#1`, project: `seed` })
    await seedStartedRun(sql, { issue: `${SEED}#2`, project: `seed` })
    const inputs = await sql.begin(async (tx) =>
      await ownInputs(
        tx as unknown as postgres.Sql,
        await readInputs(tx, true),
        NOW,
        new Set([`seed`]),
      )
    )
    expect(inputs.ranking?.starts).toEqual({ own: 1, total: 2 })
  })
})

Deno.test(`quarter cap: an active repository's planning run counts within the pass`, async () => {
  await withMovedRepo(async (sql) => {
    await seedLiveProject(sql, `issuemill`, MOVED, { position: 0, weight: 1, planned: false })
    await seedLiveProject(sql, `ringmaster`, RINGMASTER, { position: 1, weight: 1 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 2, weight: 0 })
    await seedStarts(sql, 7, 32)
    const decisions = await runQuarterPass(sql, {
      [MOVED]: [issue(1), issue(2)],
      [RINGMASTER]: [issue(1)],
      [SHOP]: [issue(1)],
    })
    expect(decisions.filter((d) => d.kind === DecisionKind.Plan).map((d) => d.project))
      .toEqual([`issuemill`])
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started).toEqual([`${SHOP}#1`, `${RINGMASTER}#1`])
  })
})

Deno.test(`quarter cap: the active repository's planning run waits behind other projects`, async () => {
  await withMovedRepo(async (sql) => {
    await seedLiveProject(sql, `issuemill`, MOVED, { position: 0, weight: 1, planned: false })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1 })
    await seedStarts(sql, 9, 32)
    const decisions = await runQuarterPass(sql, {
      [MOVED]: [issue(1), issue(2)],
      [SHOP]: [issue(1), issue(2)],
    }, 3)
    const started = decisions.filter((d) =>
      d.kind === DecisionKind.Start || d.kind === DecisionKind.Plan
    )
    expect(started.map((d) => d.issue ?? d.project))
      .toEqual([`${SHOP}#1`, `${SHOP}#2`, `issuemill`])
  })
})

Deno.test(`quarter cap: a standstill frees the active repository's p1-tooling milestone work`, async () => {
  await withMovedRepo(async (sql) => {
    await seedLiveProject(sql, `issuemill`, MOVED, { position: 0, weight: 1 })
    await seedLiveProject(sql, `shop`, SHOP, { position: 1, weight: 1 })
    await seedStarts(sql, 9, 32)
    await seedStandstill(sql, STANDSTILL_PUSH_MS)
    const decisions = await runQuarterPass(
      sql,
      { [MOVED]: [issue(1, [`p1-tooling`], `M1`)], [SHOP]: [issue(1), issue(2)] },
      null,
      { [MOVED]: `M1` },
    )
    const started = decisions.filter((d) => d.kind === DecisionKind.Start).map((d) => d.issue)
    expect(started[0]).toBe(`${MOVED}#1`)
  })
})
