import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { Push } from "@server/engine-pushes/+lib.ts"
import {
  claimItem,
  type Decision,
  DecisionKind,
  emptyParkHeld,
  emptyParkHold,
  ghCli,
  giveBackItem,
  holdOnIdleStreak,
  IDLE_HOLD_MS,
  ownInputs,
  projectHeld,
  QueueStatus,
  readBriefItem,
  readInputs,
  settleRun,
  startDecided,
  type StarterDeps,
  tick,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { readNewRun } from "@server/engine-run/read-run.ts"
import { start } from "@server/engine-runs/lifecycle.ts"
import { RunStatus } from "@server/engine-runs/run.ts"
import { getRun } from "@server/engine-runs/store.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { accountInGroup, engineGroup, onAccount } from "./engine-groups.ts"

/**
 * The holds and counts a pass with a live project reads from the new engine's own runs, never from
 * the mirrored `engine_runs` and `engine_events`: the rest after an empty park, the idle hold with
 * its one push, and the load hold's finishing count, and the earlier lead run a done run's settle
 * reads to count a second done on an open issue. On a real Postgres with every migration
 * applied. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails
 * when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const SHOP = `acme/shop`
const REF = `${SHOP}#1`
const LIVE = new Set([`shop`])
const HEAD = `a`.repeat(40)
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
    await ownInputs(tx as unknown as postgres.Sql, await readInputs(tx, NOW), NOW, LIVE)
  )

/** When the rest on `REF` ends after the own runs `runs`, newest first, or `null`. */
async function restAfter(sql: postgres.Sql, runs: Own[]): Promise<Date | null> {
  await live(sql)
  for (const run of runs) await own(sql, REF, run)
  return emptyParkHold((await liveInputs(sql)).endedRuns.get(REF) ?? [], NOW)
}

Deno.test(`a live issue whose own run parked with nothing done rests an hour, named in its decision`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await own(sql, REF)
    // The mirror's empty park on issue 2 holds nothing on a live project.
    await oldPark(sql, `${SHOP}#2`)
    expect(rows(await pass(sql, 1, 2))).toEqual([
      [DecisionKind.Skipped, REF, emptyParkHeld(new Date(minutesAgo(10).getTime() + 3600_000))],
      [DecisionKind.Start, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`two own empty parks in a row rest the issue two hours`, async () => {
  await withSchema(async (sql) => {
    const runs = [{ startedAt: minutesAgo(30) }, {
      startedAt: minutesAgo(90),
      endedAt: minutesAgo(60),
    }]
    expect(await restAfter(sql, runs)).toEqual(new Date(minutesAgo(10).getTime() + 2 * 3600_000))
  })
})

Deno.test(`an own park with a PR rests nothing`, async () => {
  await withSchema(async (sql) => {
    expect(await restAfter(sql, [{ result: { prs: [`${SHOP}#9`] } }])).toBe(null)
  })
})

Deno.test(`an own park with a valid merge rests nothing`, async () => {
  await withSchema(async (sql) => {
    const result = { merge: [{ pr: `${SHOP}#9`, head: HEAD }] }
    expect(await restAfter(sql, [{ result }])).toBe(null)
  })
})

Deno.test(`an own done run after earlier empty parks rests nothing`, async () => {
  await withSchema(async (sql) => {
    const runs = [
      { status: RunStatus.Done, result: { summary: `Done.` } },
      { startedAt: minutesAgo(90), endedAt: minutesAgo(60) },
      { startedAt: minutesAgo(150), endedAt: minutesAgo(120) },
    ]
    expect(await restAfter(sql, runs)).toBe(null)
  })
})

Deno.test(`an own empty park whose rest has passed rests nothing`, async () => {
  await withSchema(async (sql) => {
    expect(await restAfter(sql, [{ startedAt: minutesAgo(120), endedAt: minutesAgo(61) }]))
      .toBe(null)
  })
})

Deno.test(`a project that is not live still rests on the mirror's ended runs`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await oldPark(sql, `spy4x/seed#1`)
    await own(sql, `spy4x/seed#1`, { status: RunStatus.Done, startedAt: NOW, endedAt: NOW })
    const runs = (await liveInputs(sql)).endedRuns.get(`spy4x/seed#1`) ?? []
    expect(runs.map((run) => run.status)).toEqual([`parked`])
  })
})

/** The pushes sent so far, and a pusher that records them. */
function pushes() {
  const sent: Push[] = []
  const push = (each: Push) => {
    sent.push(each)
    return Promise.resolve({ sent: true, detail: `sent` })
  }
  return { sent, push }
}

/**
 * Ends the new engine's lead run on shop's issue `n`, started `startedAt`, as `status` with
 * `result`, on its claimed queue item, and settles it with `push`. Answers the run's id.
 */
async function idleEnd(
  sql: postgres.Sql,
  push: ReturnType<typeof pushes>[`push`],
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
  await settle(sql, push, id)
  return id
}

const settle = async (sql: postgres.Sql, push: ReturnType<typeof pushes>[`push`], id: string) =>
  await settleRun({
    sql,
    github: {
      isOpen: () => Promise.resolve(true),
      linkBlockedBy: () => Promise.reject(new Error(`no links in these tests`)),
      blockerStates: () => Promise.reject(new Error(`no links in these tests`)),
      viewIssue: () => Promise.reject(new Error(`no issue reads in these tests`)),
    },
    now: () => NOW,
    push,
  }, (await getRun(sql, id))!)

const holds = (sql: postgres.Sql) => sql`SELECT project, until FROM project_idle_holds`
const TITLE = `shop: nothing the lead can start`

Deno.test(`three idle ends in a row hold the project six hours and push once`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1)
    await idleEnd(sql, push, 2, { status: RunStatus.Blocked })
    await idleEnd(sql, push, 3)
    expect(await holds(sql)).toEqual([{
      project: `shop`,
      until: new Date(NOW.getTime() + IDLE_HOLD_MS),
    }])
    expect(sent.map((each) => each.title)).toEqual([TITLE])
  })
})

Deno.test(`two idle ends hold nothing`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1)
    await idleEnd(sql, push, 2)
    expect(await holds(sql)).toEqual([])
    expect(sent).toEqual([])
  })
})

/** The details of the events the page of run `id` shows. */
const shownEvents = async (sql: postgres.Sql, id: string) =>
  (await readNewRun(sql, id, NOW, null))!.events.map((event) => event.detail).sort()

Deno.test(`a park's watch without steps shows one error on the run's page, once`, async () => {
  await withSchema(async (sql) => {
    const { push } = pushes()
    const pipeline = `https://ci.example.com/repos/7/pipeline/4`
    const id = await idleEnd(sql, push, 1, {
      status: RunStatus.Parked,
      result: {
        summary: `Parked.`,
        watch: [{ pipeline: `${pipeline}1` }, { pipeline: `${pipeline}2`, after: ` ` }, {
          pipeline: `${pipeline}3`,
          after: `deploy`,
        }],
      },
    })
    await settle(sql, push, id)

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
    const { push } = pushes()
    const watch = [{ pipeline: `x` }, { pipeline: `y` }]
    const id = await idleEnd(sql, push, 1, { result: { summary: `Waits.` } })
    await sql`UPDATE runs SET status = ${RunStatus.Parked},
      result = ${sql.json({ summary: `Parked.`, watch })} WHERE id = ${id}`
    await sql`UPDATE queue_items SET status = 4, run_id = ${id}, lease_until = ${NOW}
      WHERE issue = ${REF}`
    await sql`ALTER TABLE run_events ADD CONSTRAINT no_y CHECK (detail NOT LIKE '%watch on y%')`
    await expect(settle(sql, push, id)).rejects.toThrow(`no_y`)
    expect(await shownEvents(sql, id)).toEqual([])
    const [item] = await sql`SELECT status FROM queue_items WHERE issue = ${REF}`
    expect(item.status).toBe(4)

    await sql`ALTER TABLE run_events DROP CONSTRAINT no_y`
    await settle(sql, push, id)
    await settle(sql, push, id)
    expect(await shownEvents(sql, id)).toEqual([
      `error: watch on x has no \`after\`, so it is not watched`,
      `error: watch on y has no \`after\`, so it is not watched`,
    ])
  })
})

Deno.test(`a run that did not park leaves no error for a watch without steps`, async () => {
  await withSchema(async (sql) => {
    const { push } = pushes()
    const id = await idleEnd(sql, push, 1, {
      result: { summary: `Waits.`, watch: [{ pipeline: `x` }] },
    })
    expect(await shownEvents(sql, id)).toEqual([])
  })
})

Deno.test(`three idle ends, one with a PR, hold nothing`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1)
    await idleEnd(sql, push, 2, { result: { prs: [`${SHOP}#9`] } })
    await idleEnd(sql, push, 3)
    expect(await holds(sql)).toEqual([])
    expect(sent).toEqual([])
  })
})

Deno.test(`three idle ends while a hold lasts send no second push`, async () => {
  await withSchema(async (sql) => {
    const until = new Date(NOW.getTime() + 3600_000)
    await sql`INSERT INTO project_idle_holds (project, until) VALUES ('shop', ${until})`
    const { sent, push } = pushes()
    for (const n of [1, 2, 3]) await idleEnd(sql, push, n)
    expect(await holds(sql)).toEqual([{ project: `shop`, until }])
    expect(sent).toEqual([])
  })
})

Deno.test(`a settle or a hold check replayed for the same run sends no second push`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1)
    await idleEnd(sql, push, 2)
    const last = await idleEnd(sql, push, 3)
    await settle(sql, push, last)
    expect(await holdOnIdleStreak(sql, push, (await getRun(sql, last))!, `shop`, NOW))
      .toBe(false)
    expect(sent.map((each) => each.title)).toEqual([TITLE])
  })
})

Deno.test(`a third idle end whose item another path settled first holds nothing and sends no push`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1)
    await idleEnd(sql, push, 2)
    const ref = `${SHOP}#3`
    const id = await own(sql, ref, {
      status: RunStatus.Waiting,
      result: { summary: `Waits on the owner.`, waits_on: [`${SHOP}#9`] },
      startedAt: minutesAgo(57),
      endedAt: minutesAgo(27),
    })
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        lease_until, planned_at, updated_at)
      VALUES (${uuidV7()}, ${ref}, 'shop', 'Fix it', 'p1', 3, 4, ${id}, ${NOW}, ${NOW}, ${NOW})`
    // Between the settle's read of its claimed item and its write, another path settles the item,
    // so the settle's write touches no row.
    const linkBlockedBy = async () => {
      await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}, run_id = NULL,
          lease_until = NULL WHERE run_id = ${id}`
      throw new Error(`no links in these tests`)
    }
    await settleRun({
      sql,
      github: {
        isOpen: () => Promise.resolve(true),
        linkBlockedBy,
        blockerStates: () => Promise.reject(new Error(`no links in these tests`)),
        viewIssue: () => Promise.reject(new Error(`no issue reads in these tests`)),
      },
      now: () => NOW,
      push,
    }, (await getRun(sql, id))!)
    expect(await holds(sql)).toEqual([])
    expect(sent).toEqual([])
  })
})

Deno.test(`idle ends that started before the last hold's end do not count`, async () => {
  await withSchema(async (sql) => {
    const until = minutesAgo(1)
    await sql`INSERT INTO project_idle_holds (project, until) VALUES ('shop', ${until})`
    const { sent, push } = pushes()
    for (const n of [1, 2, 3]) await idleEnd(sql, push, n)
    expect(await holds(sql)).toEqual([{ project: `shop`, until }])
    expect(sent).toEqual([])
  })
})

Deno.test(`three idle ends beside an older running lead run hold nothing`, async () => {
  await withSchema(async (sql) => {
    const until = minutesAgo(120)
    await sql`INSERT INTO project_idle_holds (project, until) VALUES ('shop', ${until})`
    await own(sql, `${SHOP}#7`, { status: RunStatus.Running, startedAt: minutesAgo(600) })
    const { sent, push } = pushes()
    for (const n of [1, 2, 3]) await idleEnd(sql, push, n)
    expect(await holds(sql)).toEqual([{ project: `shop`, until }])
    expect(sent).toEqual([])
  })
})

Deno.test(`three idle ends, the oldest started over six hours ago, hold nothing`, async () => {
  await withSchema(async (sql) => {
    const { sent, push } = pushes()
    await idleEnd(sql, push, 1, { startedAt: minutesAgo(7 * 60), endedAt: minutesAgo(6 * 60) })
    await idleEnd(sql, push, 2)
    await idleEnd(sql, push, 3)
    expect(await holds(sql)).toEqual([])
    expect(sent).toEqual([])
  })
})

Deno.test(`a held live project's item is skipped with the hold's end`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    const until = new Date(NOW.getTime() + IDLE_HOLD_MS)
    await sql`INSERT INTO project_idle_holds (project, until) VALUES ('shop', ${until})`
    // The mirror's ended hold copy holds nothing on a live project, and its live one is ignored.
    await sql`INSERT INTO engine_meta (key, value) VALUES ('idle_hold:shop', '2000-01-01T00:00:00Z')`
    expect(rows(await pass(sql, 1))).toEqual([
      [DecisionKind.Skipped, REF, projectHeld(until.toISOString())],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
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

/** Adds a running run of the old engine marked finishing. */
async function oldFinishing(sql: postgres.Sql) {
  const id = await oldPark(sql, `spy4x/seed#4`, `running`)
  await sql`INSERT INTO engine_events (source_rowid, run_id, at, kind, detail)
    VALUES (1, ${id}, ${NOW}, 'finishing', 'x')`
}

Deno.test(`a running own run marked finishing counts beside the old engine's`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await oldFinishing(sql)
    await own(sql, `${SHOP}#7`, { status: RunStatus.Running, finishing: true })
    expect((await liveInputs(sql)).finishing).toBe(2)
  })
})

Deno.test(`an own run marked finishing that ended does not count`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await own(sql, `${SHOP}#7`, { status: RunStatus.Parked, finishing: true })
    expect((await liveInputs(sql)).finishing).toBe(0)
  })
})

Deno.test(`a running own run not marked finishing does not count`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await own(sql, `${SHOP}#7`, { status: RunStatus.Running })
    expect((await liveInputs(sql)).finishing).toBe(0)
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
      giveBackParked: () => Promise.resolve(),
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

Deno.test(`each registered repository carries its project's account, personal when none is set`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    await sql`INSERT INTO projects_added (name, repo, added_at, position)
      VALUES ('ringmaster', 'acme/ringmaster', ${NOW}, 1)`
    await onAccount(sql, `ringmaster`, `neatsoft`)
    expect([...(await liveInputs(sql)).repoAccounts]).toEqual([
      [SHOP, `personal`],
      [`acme/ringmaster`, `neatsoft`],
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
      push: pushes().push,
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

Deno.test(`group pool releases a quota hold only while an eligible alternative exists`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    const group = await engineGroup(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${new Date(NOW.getTime() + 60000)}, ${uuidV7()})`
    const config = JSON.stringify([{ group, accounts: [`personal`, `reserve`], claude: `reserve` }])
    const vars = new Map([[`ENGINE_OWNER`, TEST_INSTALL.owner], [
      `ENGINE_CODE_ROOT`,
      TEST_INSTALL.codeRoot,
    ], [`ENGINE_GROUP_POOLS`, config]])
    setInstall(readInstall(vars))
    try {
      expect((await pass(sql, 1))[0].kind).toBe(DecisionKind.Start)
      await sql`UPDATE engine_account_holds SET failures_wait_ms = 60000`
      expect((await pass(sql, 2))[0].kind).toBe(DecisionKind.Skipped)
      await sql`UPDATE engine_account_holds SET failures_wait_ms = NULL`
      await sql`DELETE FROM engine_accounts WHERE account = 'reserve'`
      expect((await pass(sql, 3))[0].kind).toBe(DecisionKind.Skipped)
    } finally {
      setInstall(TEST_INSTALL)
    }
  })
})

// spy4x/issuemill#2125: a pause of the primary permits the fallback exactly as a quota hold does.
Deno.test(`group pool runs a paused primary's project on another account, unless all are paused`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    const group = await engineGroup(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    const paused = (account: string) =>
      sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
        VALUES (${account}, 'saving quota', 1)`
    setInstall({
      ...TEST_INSTALL,
      groupPools: [{ group, accounts: [`personal`, `reserve`], claude: `reserve` }],
    })
    try {
      await paused(`personal`)
      expect((await pass(sql, 1))[0].kind).toBe(DecisionKind.Start)
      await paused(`reserve`)
      expect((await pass(sql, 2))[0]).toMatchObject({
        kind: DecisionKind.Skipped,
        reason:
          `its account is held: personal is paused: saving quota; it waits until it is resumed`,
      })
      await sql`DELETE FROM engine_account_pauses WHERE account = 'reserve'`
      await sql`INSERT INTO engine_account_holds (account, until, run_id, failures_wait_ms)
        VALUES ('personal', ${new Date(NOW.getTime() + 60000)}, ${uuidV7()}, 60000)`
      expect((await pass(sql, 3))[0].kind).toBe(DecisionKind.Skipped)
    } finally {
      setInstall(TEST_INSTALL)
    }
  })
})

// spy4x/issuemill#2242: a refused sign-in waits for the owner; the pool does not spend another login.
Deno.test(`group pool starts nothing while its primary needs a sign-in, paused or not`, async () => {
  await withSchema(async (sql) => {
    await live(sql)
    const group = await engineGroup(sql)
    await accountInGroup(sql, `reserve`)
    await sql`INSERT INTO engine_accounts (account) VALUES ('reserve')`
    const until = new Date(NOW.getTime() + 60000)
    const reason =
      `its account is held: personal needs a sign-in: its provider refused access; it waits until ${until.toISOString()}`
    setInstall({
      ...TEST_INSTALL,
      groupPools: [{ group, accounts: [`personal`, `reserve`], claude: `reserve` }],
    })
    try {
      expect((await pass(sql, 1))[0].kind).toBe(DecisionKind.Start)
      await sql`INSERT INTO engine_account_holds (account, until, run_id, sign_in)
        VALUES ('personal', ${until}, ${uuidV7()}, TRUE)`
      expect((await pass(sql, 2))[0]).toMatchObject({ kind: DecisionKind.Skipped, reason })
      await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
        VALUES ('personal', 'saving quota', 1)`
      expect((await pass(sql, 3))[0].kind).toBe(DecisionKind.Skipped)
      await sql`DELETE FROM engine_account_pauses`
      await sql`UPDATE engine_account_holds SET until = ${NOW}`
      expect((await pass(sql, 4))[0].kind).toBe(DecisionKind.Start)
    } finally {
      setInstall(TEST_INSTALL)
    }
  })
})
