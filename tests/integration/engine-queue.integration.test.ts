import { applyMigrations } from "./migrations.ts"
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  accountHeld,
  AFTER_MERGE,
  DecisionKind,
  dryTick,
  groupHeld,
  type LoadSignals,
  MERGING,
  NO_FOCUS,
  ownInputs,
  projectStopped,
  QueueStatus,
  readBriefItem,
  readInputs,
  readItems,
  RELEASE_RECORDED,
  RELEASE_STOPPED,
  RELEASING,
  settleRun,
  tick,
  tickCli as main,
  USAGE_MAX_AGE_MS,
} from "@server/engine-queue/+lib.ts"
import { failureHold, limitHold, RunMode } from "@domain/engine"
import { RUN } from "@server/engine-runs/testing/sample.ts"
import { recordPass } from "@server/engine-queue/store.ts"
import { readPriorities } from "@server/engine-settings/+lib.ts"
import { type FakeGh, issueListRepo } from "@server/engine-queue/testing/fake-gh.ts"
import { signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { getRun, RunStatus } from "@server/engine-runs/+lib.ts"
import { accountInGroup, engineGroup, onAccount, OTHER_GROUP, otherGroup } from "./engine-groups.ts"
import { hintsDuring } from "./engine-hints.ts"
import {
  BUSY,
  decisions,
  deps,
  event,
  github,
  held,
  items,
  JSR,
  livePassInputs,
  liveShop,
  loadHolds,
  meta,
  NOW,
  OKO,
  oldItem,
  open,
  ownCeiling,
  ownPause,
  ownUsage,
  P1,
  parked,
  planned,
  project,
  ready,
  rowsOf,
  run,
  SEED,
  settledRow,
  SHOP,
  signedIn,
  START,
  STARTS,
  WHY,
  withFreshSchema,
  withSchema,
} from "./engine-queue-fixture.ts"

const HEAD = `c`.repeat(40)

/** A commit of main, named `letter`, whose push pipeline is in `state`. */
const mainAt = (letter: string, state: string) => ({
  oid: letter.repeat(40),
  state,
  contexts: [{ context: `ci/woodpecker/push/ci`, state, targetUrl: null }],
})

/** A main a close-out may deploy: its newest push pipeline is green. */
const GREEN_MAIN = [mainAt(`d`, `SUCCESS`)]

/** How often `fake` was asked for a main's history. */
const mainReads = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv.some((arg) => arg.includes(`history(first:`))).length

/** What starts the reason of a close-out its main holds. */
const MAIN_WAIT = `its steps after the merge wait: `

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
      createdAt: `2026-12-01T00:00:00Z`,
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
    const lists = fake.calls.filter((args) =>
      issueListRepo(args) !== undefined ||
      args[2]?.includes(`/milestones?`)
    )
    // Both focus issue reads start before either repository's milestones are read.
    expect(lists.slice(0, 2).map(issueListRepo)).toEqual([SHOP, `acme/rostok`])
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

Deno.test(`a tick stopped listing issues leaves its gate sweep due on restart`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const fake = gatePassed(github())
    const pass = deps(sql, fake)
    const stop = new AbortController()
    pass.github.listIssues = () => {
      stop.abort()
      return Promise.resolve([])
    }
    await expect(tick({ ...pass, signal: stop.signal })).rejects.toThrow(`dispatcher is stopping`)
    expect(sweepCalls(fake)).toBe(2)
    expect(await decisions(sql)).toEqual([])
    expect(await adoptions(sql)).toEqual([])
    await tick({ ...deps(sql, fake), now: () => minutesLater(1) })
    expect(await gateRows(sql)).toEqual([adopted()])
  })
})

/** The first tick on `sql` fails with `error` once `before` ran, while listing issues. */
function failingList(
  sql: postgres.Sql,
  fake: FakeGh,
  error: Error,
  before: () => Promise<unknown> = () => Promise.resolve(),
) {
  const pass = deps(sql, fake)
  pass.github.listIssues = async () => {
    await before()
    throw error
  }
  return tick(pass)
}

Deno.test(`a tick that fails after its gate sweep leaves the sweep due`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const fake = gatePassed(github())
    const error = new Error(`the list broke`)
    await expect(failingList(sql, fake, error)).rejects.toBe(error)
    expect(sweepCalls(fake)).toBe(2)
    expect(await gateRows(sql)).toEqual([])
    await tick({ ...deps(sql, fake), now: () => minutesLater(1) })
    expect(await gateRows(sql)).toEqual([adopted()])
  })
})

Deno.test(`a tick that fails after a failed gate search keeps the sweep's 10 minute wait`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const fake = gatePassed(github())
    const listed = fake.search
    fake.search = null
    const error = new Error(`the list broke`)
    await expect(failingList(sql, fake, error)).rejects.toBe(error)
    fake.search = listed
    const at = (minutes: number) => tick({ ...deps(sql, fake), now: () => minutesLater(minutes) })
    await at(1)
    expect(await gateRows(sql)).toEqual([])
    await at(10)
    expect(await gateRows(sql)).toEqual([adopted()])
  })
})

Deno.test(`a tick that cannot give its gate sweep back still fails with the pass's own error`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const error = new Error(`the list broke`)
    const broken = () => sql`ALTER TABLE gate_sweep RENAME TO gate_sweep_gone`
    try {
      await expect(failingList(sql, gatePassed(github()), error, broken)).rejects.toBe(error)
    } finally {
      // The next test reuses this schema.
      await sql`ALTER TABLE gate_sweep_gone RENAME TO gate_sweep`
    }
  })
})

Deno.test(`a tick that fails leaves a newer gate sweep alone`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const error = new Error(`the list broke`)
    const newer = () => sql`UPDATE gate_sweep SET swept_at = ${minutesLater(10)}`
    await expect(failingList(sql, gatePassed(github()), error, newer)).rejects.toBe(error)
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: minutesLater(10) }])
  })
})

Deno.test(`a deploy cancels handoff checks and the next tick adopts the missed gate`, async () => {
  await withSchema(async (sql) => {
    await ready(sql)
    await sweepDue(sql)
    const handoff = Array.from({ length: 20 }, (_, i) => `${SHOP}#${i + 7}`).join(` `)
    await oldItem(sql, `${SHOP}#1`, { handoff })
    const fake = gatePassed(github(P1(1)))
    const stop = new AbortController()
    const exec = fake.exec
    const reads: AbortSignal[] = []
    fake.exec = (argv, options) => {
      if (argv[2] === `checks`) {
        reads.push(options.signal)
        stop.abort()
      }
      return exec(argv, options)
    }
    await expect(tick({ ...deps(sql, fake), signal: stop.signal })).rejects.toThrow(
      `dispatcher is stopping`,
    )
    expect(reads.map((signal) => signal.aborted)).toEqual([true])
    expect(await decisions(sql)).toEqual([])
    expect(await adoptions(sql)).toEqual([])
    await tick({ ...deps(sql, gatePassed(github(P1(1)))), now: () => minutesLater(1) })
    expect(await gateRows(sql)).toEqual([adopted()])
  })
})

/** Takes the lock a tick holds during its pass, until `holder` ends. */
const holdTickLock = (holder: postgres.TransactionSql) =>
  holder`SELECT pg_advisory_xact_lock(hashtext('engine-queue-tick:' || current_schema()))`

Deno.test(`a tick that loses the lock leaves the gate sweep due on restart`, async () => {
  await withSchema(async (sql) => {
    await sweepDue(sql)
    const fake = gatePassed(github())
    await sql.begin(async (holder) => {
      await holdTickLock(holder)
      expect(await tick(deps(sql, fake))).toBeNull()
    })
    expect(sweepCalls(fake)).toBe(2)
    await tick({ ...deps(sql, fake), now: () => minutesLater(1) })
    expect(await gateRows(sql)).toEqual([adopted()])
  })
})

Deno.test(`a stopped tick leaves another tick's gate sweep at the same time alone`, async () => {
  await withSchema(async (sql) => {
    const fake = gatePassed(github())
    await expect(tick({ ...deps(sql, fake), signal: AbortSignal.abort() })).rejects.toThrow(
      `dispatcher is stopping`,
    )
    expect(sweepCalls(fake)).toBe(0)
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
  })
})

Deno.test(`a stopped tick leaves a newer gate sweep alone`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await sweepDue(sql)
    const fake = gatePassed(github())
    const pass = deps(sql, fake)
    const stop = new AbortController()
    pass.github.listIssues = async () => {
      await sql`UPDATE gate_sweep SET swept_at = ${minutesLater(10)}`
      stop.abort()
      return []
    }
    await expect(tick({ ...pass, signal: stop.signal })).rejects.toThrow(`dispatcher is stopping`)
    expect(sweepCalls(fake)).toBe(2)
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: minutesLater(10) }])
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

for (
  const source of [`session`, `child session`, `prs`, `merge`, `queue`, `Refs`, `closes`, `PR`]
) {
  Deno.test(`#2292 a running run holds adoption through ${source} until it ends`, async () => {
    await withSchema(async (sql) => {
      await sweepDue(sql)
      const id = uuidV7()
      const url = `https://github.com/acme/rostok/pull/5`
      const issue = source === `PR` ? GATE_PR : source === `queue` ? `${SHOP}#7` : `acme/rostok#7`
      const result = source === `prs`
        ? { prs: [url] }
        : source === `merge`
        ? { merge: [{ pr: GATE_PR }] }
        : {}
      await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, issue, result)
        VALUES (${id}, 'lead', 3, 'opus', 'medium', '/', 600, 1, 1, ${NOW}, ${issue}, ${
        sql.json(result)
      })`
      if (source === `session` || source === `child session`) {
        const session = source === `session` ? id : `${id}:worker`
        await sql`INSERT INTO engine_session_prs (session_id, url, at)
          VALUES (${session}, ${url}, ${NOW})`
      }
      if (source === `queue`) {
        await settledRow(sql, issue, { merges: [{ pr: GATE_PR, head: HEAD }] })
      }
      const fake = gatePassed(github())
      if (source === `Refs` || source === `closes`) {
        const view = fake.gateViews.get(GATE_PR) as object
        fake.gateViews.set(GATE_PR, {
          ...view,
          body: source === `Refs` ? `Refs #7` : ``,
          closingIssuesReferences: source === `Refs` ? [] : [3, 7].map((number) => ({
            number,
            repository: { name: `rostok`, owner: { login: `acme` } },
          })),
        })
      }
      await tick(deps(sql, fake))
      expect((await gateRows(sql))[0][0]).toBe(DecisionKind.Skipped)
      expect(await adoptions(sql)).toEqual([])
      await sql`UPDATE runs SET status = ${RunStatus.Done}, ended_at = ${NOW} WHERE id = ${id}`
      await tick({ ...deps(sql, fake), now: () => minutesLater(10) })
      expect(await adoptions(sql)).toHaveLength(1)
    })
  })
}

for (const source of [`an unrelated child session`, `no session link`]) {
  Deno.test(`#2955 adoption proceeds with ${source}`, async () => {
    await withSchema(async (sql) => {
      await sweepDue(sql)
      await run(sql, { issue: `acme/rostok#7` })
      if (source === `an unrelated child session`) {
        await sql`INSERT INTO engine_session_prs (session_id, url, at)
          SELECT id || 'x:worker', 'https://github.com/acme/rostok/pull/5', ${NOW} FROM engine_runs`
      }
      await tick(deps(sql, gatePassed(github())))
      expect(await adoptions(sql)).toHaveLength(1)
    })
  })
}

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

/** A finished run of the old engine that spent `micros` today. */
const spent = (sql: postgres.Sql, micros: number) =>
  run(sql, { mode: 1, status: `done`, cost: micros })

/** One tick with shop's issue 1 open; answers its decisions as `rowsOf` shows them. */
async function tickRows(sql: postgres.Sql) {
  return rowsOf((await tick(deps(sql, github(issue(1, [`p1-critical`])))))?.decisions)
}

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
const SPLIT = { "acme/seed": 2, "acme/shop": 1 }
const passes = (sql: postgres.Sql) =>
  sql`SELECT tick_id, started_at, duration_ms, counts, stop, skip_counts, idle_reason
    FROM tick_passes ORDER BY started_at`
/** The tick's clock: `NOW` at the pass's start, `ms` later at every read after it. */
function clock(ms: number): () => Date {
  let reads = 0
  return () => new Date(NOW.getTime() + (reads++ === 0 ? 0 : ms))
}

Deno.test(`an idle pass keeps the pause without any skips only when live work waits`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownPause(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    const cases = [
      [QueueStatus.Dropped, null],
      [QueueStatus.Claimed, null],
      [QueueStatus.Waiting, `paused: owner away`],
      [QueueStatus.Queued, `paused: owner away`],
    ] as const
    for (const [status, expected] of cases) {
      await sql`UPDATE queue_items SET status = ${status}, run_id = ${uuidV7()},
        lease_until = ${new Date(NOW.getTime() + 60_000)}`
      const pass = await tick(deps(sql, github()))
      expect((await passes(sql)).find((row) => row.tick_id === pass!.tickId)).toMatchObject({
        skip_counts: {},
        idle_reason: expected,
      })
    }
  })
})

Deno.test(`an idle pass uses the first live skip instead of the generic stop`, async () => {
  await withSchema(async (sql) => {
    await liveShopAndSeed(sql)
    await stopShop(sql)
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('seed', 'maintenance', 1), ('oko', 'shadow', 1)`
    const fake = open(open(github(P1(1), P1(2)), SEED, P1(1)), OKO, P1(1))
    await tick(deps(sql, fake))
    expect(await passes(sql)).toMatchObject([{
      stop: `4 queued item(s) skipped, none started`,
      idle_reason: projectStopped(`broken CI`),
    }])
  })
})

Deno.test(`an idle pass distinguishes newly waiting work without skips from an empty queue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), body: `Needs first: #20` })
    fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
    fake.pullUpdates.set(`${SHOP}#20`, NOW.toISOString())
    await tick(deps(sql, fake))
    expect(await passes(sql)).toMatchObject([{
      stop: `no queued item`,
      skip_counts: {},
      idle_reason: `live work is waiting`,
    }])
  })
})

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

Deno.test(`a shadow project's skipped items stay rows to be read back`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2))))
    const returned = rowsOf(result?.decisions)
    expect(returned.filter(([kind]) => kind === SKIPPED).map(([, issue]) => issue))
      .toEqual([`${SHOP}#2`])
    expect(rowsOf((await decisions(sql)) as never)).toEqual(returned)
    expect((await passes(sql))[0].skip_counts).toEqual({ "shop has 1 of 1 lead runs": 1 })
  })
})

/** Each queue item's last skip reason and the row's version, as `recordSkips` leaves them. */
const skipReasons = (sql: postgres.Sql) =>
  sql`SELECT issue, skip_reason, updated_at, xmin::text AS version FROM queue_items
    ORDER BY issue`

Deno.test(`a live item the load hold skips keeps the hold's reason on its row`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1)), BUSY))
    const [row] = await skipReasons(sql)
    expect(row.skip_reason).toContain(`held: ${WHY}`)
    expect((await passes(sql))[0].idle_reason).toBe(WHY)
  })
})

Deno.test(`a live item its project's lead limit skips keeps that reason, and the started item none`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1), P1(2))))
    expect((await skipReasons(sql)).map((row) => [row.issue, row.skip_reason])).toEqual([
      [`${SHOP}#1`, null],
      [`${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
  })
})

Deno.test(`a queued item the pass never reached after a ceiling stop keeps the stop's reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `max_leads`, `5`)
    await ownCeiling(sql, 1)
    await tickTwo(sql)
    expect((await skipReasons(sql)).map((row) => [row.issue, row.skip_reason])).toEqual([
      [`${SHOP}#1`, null],
      [`${SHOP}#2`, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`a pass that cannot take the lock leaves the last pass's skip reasons`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1)), BUSY))
    const before = await skipReasons(sql)
    expect(before[0].skip_reason).not.toBeNull()
    await sql.begin(async (holder) => {
      await holdTickLock(holder)
      // Without the lock this pass would start the item and clear its reason.
      expect(await tick(deps(sql, github(P1(1))))).toBeNull()
    })
    expect(await skipReasons(sql)).toEqual(before)
  })
})

Deno.test(`a dry pass leaves the last pass's skip reasons`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1)), BUSY))
    const before = await skipReasons(sql)
    expect(before[0].skip_reason).not.toBeNull()
    await dryTick(deps(sql, github(P1(1))))
    expect(await passes(sql)).toHaveLength(1)
    expect(await skipReasons(sql)).toEqual(before)
  })
})

Deno.test(`an item skipped in one pass and started in the next has no skip reason`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1)), BUSY))
    expect((await skipReasons(sql))[0].skip_reason).not.toBeNull()
    await tick(deps(sql, github(P1(1))))
    expect((await skipReasons(sql))[0].skip_reason).toBeNull()
  })
})

Deno.test(`the same skip reason twice leaves the row as it was`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await tick(deps(sql, github(P1(1)), BUSY))
    const [first] = await skipReasons(sql)
    expect(first.skip_reason).not.toBeNull()
    await tick(deps(sql, github(P1(1)), BUSY))
    const [second] = await skipReasons(sql)
    expect(second.skip_reason).toBe(first.skip_reason)
    expect(second.updated_at).toEqual(first.updated_at)
    expect(second.version).toBe(first.version)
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
      {
        tick_id: result?.tickId,
        started_at: NOW,
        duration_ms: 1_500,
        counts,
        stop: null,
        idle_reason: null,
        skip_counts: { "shop has 1 of 1 lead runs": 1 },
      },
    ])
  })
})

Deno.test(`a start, continuation or plan keeps a stopped pass out of idle passes`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    for (const kind of [DecisionKind.Start, DecisionKind.Continue, DecisionKind.Plan]) {
      await sql.begin((tx) =>
        recordPass(tx, {
          tickId: uuidV7(),
          startedAt: NOW,
          endedAt: NOW,
          decisions: [{ kind, reason: `ready` }],
          stop: `full`,
          idleReason: `full`,
        })
      )
    }
    expect((await passes(sql)).map((row) => row.idle_reason)).toEqual([null, null, null])
  })
})

Deno.test(`a pass counts repeated and distinct skip reasons but ignores a stop with the same reason`, async () => {
  await withSchema(async (sql) => {
    const skips = [
      { kind: SKIPPED, reason: `busy` },
      { kind: SKIPPED, reason: `constructor` },
      { kind: SKIPPED, reason: `busy` },
    ]
    for (const decisions of [skips, [...skips, { kind: DecisionKind.Stopped, reason: `busy` }]]) {
      await sql.begin((tx) =>
        recordPass(tx, {
          tickId: uuidV7(),
          startedAt: NOW,
          endedAt: NOW,
          decisions,
          stop: decisions === skips ? null : `busy`,
          idleReason: `busy`,
        })
      )
    }
    expect((await passes(sql)).map((row) => row.skip_counts)).toEqual([
      { busy: 2, constructor: 1 },
      { busy: 2, constructor: 1 },
    ])
  })
})

const backlogs = (sql: postgres.Sql) =>
  sql`SELECT ci_pending, ci_pending_by_repo FROM tick_passes ORDER BY started_at`

Deno.test(`a pass stores the CI backlog it read and its split by repository`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const read = {
      ...signals(0, 3),
      ciBacklog: () => Promise.resolve({ pending: 3, byRepo: SPLIT }),
    }
    await tick(deps(sql, github(issue(1, [`p1-critical`])), read))
    expect(await backlogs(sql)).toEqual([{ ci_pending: 3, ci_pending_by_repo: SPLIT }])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(40, 9)))
    expect(await backlogs(sql)).toEqual([{ ci_pending: 9, ci_pending_by_repo: null }])
  })
})

Deno.test(`a pass that read no backlog stores NULL for both columns`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `paused`, `owner away`)
    await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(0, 9)))
    expect(await backlogs(sql)).toEqual([{ ci_pending: null, ci_pending_by_repo: null }])
  })
})

Deno.test(`a pass announces one change at its commit, and a dry pass none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await liveShop(sql)
    await ownUsage(sql)
    const fake = github(issue(1, [`p1-critical`]))
    expect(await hintsDuring(sql, schema, () => tick(deps(sql, fake)))).toEqual([1])
    expect(await hintsDuring(sql, schema, () => dryTick(deps(sql, fake)))).toEqual([])
  })
})

// The fixture records a waiting read at NOW, so the waiting read before the lock is skipped and
// sends nothing either.
Deno.test(`a pass that cannot take the lock announces nothing`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sql.begin(async (holder) => {
      await holdTickLock(holder)
      expect(await hintsDuring(sql, schema, () => tick(deps(sql, github(issue(1)))))).toEqual([])
    })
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
    await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(50, 9)))
    expect(await passes(sql)).toMatchObject([{
      counts: { [SKIPPED]: 1, [DecisionKind.Stopped]: 1 },
      stop: `host CPU pressure 50% over 40%`,
      idle_reason: null,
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
    const rows = await passes(sql)
    expect(rows.map((row) => row.started_at)).toEqual([ago(29), NOW])
    expect(rows.map((row) => row.skip_counts)).toEqual([null, {}])
  })
})

const boundary = new Date(NOW.getTime() - 30 * 86_400_000)
const old = new Date(boundary.getTime() - 1)

Deno.test(`retention skips only terminal rows older than 30 days without deleting them`, async () => {
  await withSchema(async (sql) => {
    const { Done, Dropped, Queued, Waiting, Claimed, Blocked } = QueueStatus
    const kept = [Done, Dropped, Queued, Waiting, Claimed, Blocked]
    for (const [i, status] of [Done, Dropped, ...kept].entries()) {
      await settledRow(sql, `${SHOP}#${i}`, {})
      const at = i === 2 || i === 3 ? boundary : old
      await sql`UPDATE queue_items SET status = ${status}, updated_at = ${at},
        run_id = ${uuidV7()}, lease_until = ${NOW} WHERE issue = ${SHOP + `#${i}`}`
    }
    const rows = await sql.begin((tx) => readItems(tx, NOW))
    expect(rows.map((row) => row.status)).toEqual(kept)
    expect(await sql`SELECT id FROM queue_items`).toHaveLength(8)
  })
})

Deno.test(`retention requeues reopened old rows once without their handoffs and protects recent done work`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 3)
    await planned(sql)
    for (const n of [1, 2, 3, 4]) {
      await settledRow(sql, `${SHOP}#${n}`, { handoff: `stale` })
      await sql`UPDATE queue_items SET status = ${n === 2 ? QueueStatus.Dropped : QueueStatus.Done},
        updated_at = ${n === 3 ? NOW : old} WHERE issue = ${SHOP + `#${n}`}`
    }
    const ids = await sql`SELECT id FROM queue_items ORDER BY issue`
    for (let pass = 0; pass < 2; pass++) {
      await tick(deps(sql, github(P1(1), P1(2), P1(3))))
      const rows = await sql`SELECT id, status, handoff FROM queue_items ORDER BY issue`
      expect(rows.map(({ id }) => ({ id }))).toEqual(ids)
      expect(rows.map((row) => [row.status, row.handoff])).toEqual([
        [QueueStatus.Queued, null],
        [QueueStatus.Queued, null],
        [QueueStatus.Done, `stale`],
        [QueueStatus.Done, `stale`],
      ])
    }
  })
})

Deno.test(`retention prunes inactive PRs only after a sweep and keeps open PRs and red-CI actions`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const item = `${SHOP}#1`
    const runId = uuidV7()
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, issue, cause)
      VALUES (${runId}, 'lead', 3, 'opus', 'medium', '/', 600, 1, 1, ${old}, ${old}, ${RunStatus.Done},
        ${item}, 'red-ci')`
    await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
      VALUES (${uuidV7()}, 'shop', ${item}, ${`run:${runId}`}, 'action', 'Fix?', ${old})`
    for (const [i, at] of [old, boundary, NOW, old, old].entries()) {
      const pr = i === 4 ? GATE_PR : `${SHOP}#${i}`
      await sql`INSERT INTO gate_adoptions VALUES (${pr}, ${HEAD}, ${at})`
      await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
        VALUES (${pr}, ${HEAD}, 2, ${at}, ${i === 3 ? item : null})`
    }
    const fake = gatePassed(github())
    await tick(deps(sql, fake))
    expect(await adoptions(sql)).toHaveLength(5)
    expect(await sql`SELECT pr FROM ci_red_heads`).toHaveLength(5)
    await sweepDue(sql)
    await tick(deps(sql, fake))
    const kept = [GATE_PR, `${SHOP}#1`, `${SHOP}#2`]
    expect((await sql`SELECT pr FROM gate_adoptions ORDER BY pr`).map((r) => r.pr)).toEqual(kept)
    expect((await sql`SELECT pr FROM ci_red_heads ORDER BY pr`).map((r) => r.pr))
      .toEqual([...kept, `${SHOP}#3`])
  })
})

Deno.test(`retention preserves parked suppression and continuation ancestors past 30 days`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `paused`, `owner away`)
    const parent = await parked(sql)
    const middle = uuidV7()
    const child = uuidV7()
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result)
      VALUES (${child}, 'lead', 3, 'opus', 'medium', '/', 600, 1, 1, ${old}, ${old}, ${RunStatus.Parked},
        '{"handoff":"continue"}')`
    await sql`INSERT INTO tick_parked_events (id, parked_id, kind, detail, at) VALUES
      (${uuidV7()}, ${uuidV7()}, 2, 'gone', ${old}),
      (${uuidV7()}, ${uuidV7()}, 2, 'boundary', ${boundary}),
      (${uuidV7()}, ${uuidV7()}, 2, 'fresh', ${NOW}),
      (${uuidV7()}, ${parent}, 3, 'closed', ${old}),
      (${uuidV7()}, ${child}, 2, 'refused', ${old}),
      (${uuidV7()}, ${uuidV7()}, 1, ${middle}, ${old}),
      (${uuidV7()}, ${middle}, 1, ${child}, ${old})`
    await tick(deps(sql, github()))
    expect((await sql`SELECT detail FROM tick_parked_events`).map((r) => r.detail).sort())
      .toEqual([`boundary`, `fresh`, `closed`, `refused`, middle, child].sort())
    const inputs = await sql.begin((tx) => readInputs(tx))
    expect(inputs.parked.map((p) => [p.id, p.continuations])).toEqual([[child, 2]])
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
    await sql`UPDATE project_lead_limits SET max_leads = 0, updated_by = 1 WHERE project = 'shop'`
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

/**
 * Runs the import of the old engine's settings again, as a first deploy does: on its columns of
 * then, some of which a later migration drops.
 */
async function importSettings(sql: postgres.Sql) {
  await sql`ALTER TABLE engine_load_limits
    ADD COLUMN IF NOT EXISTS ci INT, ADD COLUMN IF NOT EXISTS pressure_other INT,
    ADD COLUMN IF NOT EXISTS ci_other INT, ADD COLUMN IF NOT EXISTS finish_cap INT`
  await sql`ALTER TABLE project_priorities ADD COLUMN IF NOT EXISTS focus_until TIMESTAMPTZ`
  await applyMigrations(sql, [`t_2026_12_21_152900_own_settings.sql`])
}

Deno.test(`a live pass keeps imported planning even when the mirror order becomes invalid`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `planner_order:${SHOP}`, JSON.stringify([`${SHOP}#2`, `${SHOP}#1`]))
    await sql`DELETE FROM initial_planning`
    await importSettings(sql)
    await sql`UPDATE engine_meta SET value = 'broken' WHERE key LIKE 'planner_%'`
    await importSettings(sql)
    expect((await tickTwo(sql))[0][1]).toBe(`${SHOP}#2`)
  })
})

Deno.test(`with a live project, the imported ceiling of 1 stops the pass`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await meta(sql, `max_leads`, `1`)
    await importSettings(sql)
    expect(await tickTwo(sql)).toEqual([
      ...STARTS,
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

/** The own CPU limit, as `engine.load_limits.set` writes it. */
const ownLoadLimits = (sql: postgres.Sql, pressure: number) =>
  sql`INSERT INTO engine_load_limits (pressure, updated_by) VALUES (${pressure}, 1)`

/** The load holds one pass records with CPU pressure at 50%. */
async function busyHolds(sql: postgres.Sql) {
  await tick(deps(sql, github(issue(1, [`p1-critical`])), signals(50, 0)))
  return (await loadHolds(sql)).map((row) => [row.signal, row.lim])
}

Deno.test(`with a live project, the own CPU limit holds a pass at 50% that the mirrored 90% lets through`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `90`)
    await ownLoadLimits(sql, 30)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 30]])
  })
})

Deno.test(`with a live project, the own CPU limit lets a pass at 50% through that the mirrored 10% holds`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    await ownLoadLimits(sql, 90)
    expect(await busyHolds(sql)).toEqual([])
  })
})

Deno.test(`with a live project, the imported 10% holds a pass at 50%`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    await importSettings(sql)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 10]])
  })
})

Deno.test(`with no live project, the own CPU limit is ignored and the mirrored 10% holds a pass at 50%`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await meta(sql, `cpu_pressure_percent`, `10`)
    await ownLoadLimits(sql, 90)
    expect(await busyHolds(sql)).toEqual([[`cpu-pressure`, 10]])
  })
})

/** Puts shop on the `neatsoft` account of another group than `personal`, which cannot stand in. */
async function onNeatsoft(sql: postgres.Sql) {
  await accountInGroup(sql, `neatsoft`, await otherGroup(sql))
  await onAccount(sql, `shop`, `neatsoft`)
}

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

// spy4x/issuemill#2125: the owner keeps an account's quota for manual work.
Deno.test(`a paused account's items wait for its pause, not its usage limit, until the pause ends`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sql`INSERT INTO engine_account_holds (account, until, run_id)
      VALUES ('personal', ${new Date(NOW.getTime() + 3_600_000)}, ${uuidV7()})`
    await sql`INSERT INTO engine_account_pauses (account, reason, updated_by)
      VALUES ('personal', 'saving quota', 1)`
    expect(await tickRows(sql)).toEqual(
      heldOn(`personal is paused: saving quota; it waits until it is resumed`),
    )
    await sql`DELETE FROM engine_account_holds`
    await sql`UPDATE engine_account_pauses SET until = ${NOW}`
    expect(await tickRows(sql)).toEqual(STARTS)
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

// spy4x/issuemill#937: failed leads on one account hold no other account.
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

for (const hand of [null, `broken CI`]) {
  const reason = hand ?? `group ${OTHER_GROUP} was deleted`
  Deno.test(`a deleted group stops only its own projects, saying ${reason}`, async () => {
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
      await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${client}`
      if (hand) {
        await sql`INSERT INTO project_stops (project, reason, updated_by) VALUES ('seed', ${hand}, 1)`
      }
      const fake = github(issue(1, [`p1-critical`]))
      fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
      fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
      expect(rowsOf((await tick(deps(sql, fake)))?.decisions)).toEqual([
        [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
        [DecisionKind.Skipped, `acme/seed#2`, projectStopped(reason)],
      ])
    })
  })
}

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

Deno.test(`with a live project, zero allows another lead alongside three running leads`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 3)
    await ownUsage(sql)
    await sql`UPDATE project_lead_limits SET max_leads = 0, updated_by = 1 WHERE project = 'shop'`
    for (let i = 0; i < 3; i++) await run(sql)
    expect(await tickRows(sql)).toEqual(STARTS)
    const own = await sql.begin(async (tx) =>
      ownInputs(
        tx as unknown as postgres.Sql,
        await readInputs(tx),
        NOW,
        new Set([`shop`]),
      )
    )
    expect(own.focus).toContain(SHOP)
  })
})

Deno.test(`a live project without a limit row keeps its planning input and starts`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', ${SHOP})`
    await onAccount(sql, `shop`, `personal`)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await planned(sql)
    await ownUsage(sql)
    expect(await tickRows(sql)).toEqual(STARTS)
  })
})

Deno.test(`the own focus lists imported projects by position, then added ones, each once`, async () => {
  await withSchema(async (sql) => {
    await project(sql, `acme/seed`, 1, 1)
    await project(sql, SHOP, 1, 0)
    await project(sql, `acme/rostok`, 0, 2)
    await sql`INSERT INTO projects_added (name, repo)
      VALUES ('oko', 'acme/oko')`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES ('oko', 1, 1)`
    const inputs = await sql.begin(async (tx) =>
      await ownInputs(tx as unknown as postgres.Sql, await readInputs(tx), NOW, new Set())
    )
    expect(inputs.focus).toEqual([SHOP, `acme/seed`, `acme/oko`])
  })
})

/** The own priority row of project `name`, as `engine.priorities.set` writes it. */
const ownPriority = (sql: postgres.Sql, name: string, position: number) =>
  sql`INSERT INTO project_priorities (project, position, weight, updated_by)
    VALUES (${name}, ${position}, 1, 1)`

/** The own priority policy row: the priorities are set here from then on. */
const ownPolicy = (sql: postgres.Sql) =>
  sql`INSERT INTO engine_priority_policy (wait_hours, updated_by) VALUES (6, 1)`

Deno.test(`with a live project, the own priorities order reads seed first, over the mirrored order`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0)
    await ownPriority(sql, `shop`, 1)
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
    expect(await readPriorities(sql)).toEqual({
      order: [`shop`, `seed`, `oko`],
      weights: { shop: 1, seed: 1, oko: 1 },
      waitHours: 6,
    })
  })
})

Deno.test(`with no priorities set, a project known only from a lead limit comes after the registered ones, weight 1`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SEED, 1, 1)
    await project(sql, SHOP, 1, 0)
    await leadLimitOnly(sql, `servers`)
    expect(await readPriorities(sql)).toEqual({
      order: [`shop`, `seed`, `servers`],
      weights: { shop: 1, seed: 1, servers: 1 },
      waitHours: 6,
    })
  })
})

Deno.test(`with priorities set, a project known only from a run comes after the own order and the registered ones, weight 1`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SEED, 1, 1)
    await project(sql, SHOP, 1, 0)
    await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros, result)
      VALUES (${uuidV7()}, 'old lead', 3, 'opus', 'medium', '/home/u/sync/code/zond', NULL,
        10800, 100000000, 99999, '[]', ${NOW}, ${NOW}, 'done', 7000000, ${sql.json({})})`
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0)
    expect(await readPriorities(sql)).toEqual({
      order: [`seed`, `shop`, `zond`],
      weights: { seed: 1, shop: 1, zond: 1 },
      waitHours: 6,
    })
  })
})

Deno.test(`a project registered after the priorities were set comes after the own order, weight 1`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await project(sql, SEED, 1, 1)
    await ownPolicy(sql)
    await ownPriority(sql, `seed`, 0)
    await ownPriority(sql, `shop`, 1)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('oko', ${OKO})`
    await sql`INSERT INTO project_lead_limits (project, max_leads, updated_by) VALUES ('oko', 1, 1)`
    expect(await readPriorities(sql)).toEqual({
      order: [`seed`, `shop`, `oko`],
      weights: { seed: 1, shop: 1, oko: 1 },
      waitHours: 6,
    })
    const inputs = await livePassInputs(sql)
    expect(inputs.focus).toEqual([SEED, SHOP, OKO])
  })
})

/**
 * Two live projects, shop before seed in the order, each with room for 5 leads. acme/oko
 * is first with nothing to do, so the ranking orders shop's and seed's items. One lead slot.
 */
async function liveShopAndSeed(sql: postgres.Sql) {
  await project(sql, OKO, 1, 0)
  await project(sql, SHOP, 5, 1)
  await project(sql, SEED, 5, 2)
  for (const repo of [OKO, SHOP, SEED]) await planned(sql, repo)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES ('shop', FALSE, ${NOW}), ('seed', FALSE, ${NOW})`
  await ownCeiling(sql, 1)
  await ownUsage(sql)
}

Deno.test(`a project past the longest wait whose first items are held gets the free slot for its ready one`, async () => {
  await withSchema(async (sql) => {
    await liveShopAndSeed(sql)
    // Shop started an hour ago; seed never did.
    await run(sql, { status: `done`, at: new Date(NOW.getTime() - 3600_000) })
    const fake = open(open(github(P1(1)), SEED, P1(1), P1(2), P1(3)), OKO)
    const dayAgo = new Date(NOW.getTime() - 24 * 3600_000).toISOString()
    for (const held of [1, 2]) {
      fake.closedBy.set(`${SEED}#${held}`, [{
        number: 9,
        state: `OPEN`,
        createdAt: dayAgo,
        updatedAt: dayAgo,
        author: { login: `acme` },
        repository: { nameWithOwner: SEED },
      }])
    }
    const result = await tick(deps(sql, fake))
    const covered = `an open PR closes it: ${SEED}#9`
    expect(rowsOf(result?.decisions).slice(0, 3)).toEqual([
      [DecisionKind.Skipped, `${SEED}#1`, covered],
      [DecisionKind.Skipped, `${SEED}#2`, covered],
      [DecisionKind.Start, `${SEED}#3`, START],
    ])
    const starts = rowsOf(result?.decisions).filter(([kind]) => kind === DecisionKind.Start)
    expect(starts).toHaveLength(1)
  })
})

Deno.test(`with a live project, an own table that cannot be read fails the tick and writes nothing`, async () => {
  for (const table of [`engine_pause`, `engine_account_holds`, `engine_account_pauses`]) {
    await withFreshSchema(async (sql) => {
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

/** A tick's ports on `fake` that run `during` before the gate search, after the sweep's check. */
function searching(sql: postgres.Sql, fake: FakeGh, during: () => Promise<unknown>) {
  const pass = deps(sql, fake)
  const search = pass.github.ownOpenPulls.bind(pass.github)
  pass.github.ownOpenPulls = async (owner) => {
    await during()
    return await search(owner)
  }
  return pass
}

Deno.test(`a pause that begins after the sweep gives its reservation back and merges nothing`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sweepDue(sql)
    const result = await tick(searching(sql, gatePassed(github()), () => ownPause(sql)))
    expect(result?.sweptAt).toBeNull()
    expect(result?.toMerge).toEqual([])
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([])
  })
})

Deno.test(`a paused pass leaves a newer sweep's reservation alone`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sweepDue(sql)
    const result = await tick(searching(sql, gatePassed(github()), async () => {
      await ownPause(sql)
      await sql`UPDATE gate_sweep SET swept_at = ${minutesLater(10)}`
    }))
    expect(result?.sweptAt).toBeNull()
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: minutesLater(10) }])
  })
})

Deno.test(`a failed gate search keeps its reservation also when a pause begins`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    await sweepDue(sql)
    const fake = github()
    fake.search = null
    await tick(searching(sql, fake, () => ownPause(sql)))
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([{ swept_at: NOW }])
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
    expect(result?.sweptAt).toBeNull()
  })
})

/** Adds a running run the old engine marked as finishing, in a folder of its own. */
async function finishingRun(sql: postgres.Sql, cwd: string): Promise<string> {
  const id = await parked(sql, { status: `running`, cwd })
  await event(sql, id, `finishing`)
  return id
}

Deno.test(`a held pass lets an item with a stored handoff through as a finishing handoff run`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await settledRow(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(result?.decisions[0].cause).toBe(`handoff`)
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, `held: ${WHY}`],
      [
        DecisionKind.Stopped,
        null,
        `${WHY}; new work held, 1 repair or finishing run(s) let through`,
      ],
    ])
  })
})

Deno.test(`a repeated park leaves the slot free across passes and resumes at its deadline`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await settledRow(sql, `${SHOP}#1`, { handoff: `Check later` })
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${RUN.id},
      last_run_status = ${RunStatus.Parked}, lease_until = ${NOW}`
    const fake = github(P1(1), P1(2))
    await settleRun(deps(sql, fake), {
      ...RUN,
      mode: RunMode.Lead,
      status: RunStatus.Parked,
      result: { summary: `Still pending`, handoff: `Check the result again` },
    })
    const at = (minutes: number) => tick({ ...deps(sql, fake), now: () => minutesLater(minutes) })
    for (const minute of [0, 29]) {
      expect(rowsOf((await at(minute))?.decisions)).toEqual([
        [
          DecisionKind.Skipped,
          `${SHOP}#1`,
          `parked again without a wake, retry at 2026-11-12T05:30:00.000Z: Still pending`,
        ],
        [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
      ])
    }
    expect((await at(30))?.decisions[0]).toMatchObject({
      kind: DecisionKind.WouldStart,
      issue: `${SHOP}#1`,
      cause: `handoff`,
    })
  })
})

Deno.test(`a dependency replaces a park delay even if no slot opens until the next pass`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const issue = `${SHOP}#1`
    await settledRow(sql, issue, { handoff: `Check later` })
    await sql`UPDATE queue_items SET last_run_status = ${RunStatus.Parked},
      lease_until = ${minutesLater(30)} WHERE issue = ${issue}`
    const fake = github(P1(1))
    const at = (minutes: number) => tick({ ...deps(sql, fake), now: () => minutesLater(minutes) })
    fake.blockedBy.set(issue, [{
      number: 4,
      state: `open`,
      repository_url: `https://api.github.com/repos/${SHOP}`,
    }])
    fake.views.set(`${SHOP}#4`, fake.view(P1(4), SHOP))
    await at(0)
    const [row] = await sql`SELECT status FROM queue_items WHERE issue = ${issue}`
    expect(row.status).toBe(QueueStatus.Waiting)
    fake.blockedBy.clear()
    fake.views.set(`${SHOP}#4`, { ...fake.view(P1(4), SHOP), state: `CLOSED` })
    await run(sql, { issue: `${SHOP}#5` })
    expect((await at(1))?.decisions[0]).toMatchObject({
      kind: DecisionKind.Skipped,
      issue,
      reason: `shop has 1 of 1 lead runs`,
    })
    await sql`UPDATE engine_runs SET status = 'done' WHERE issue = ${`${SHOP}#5`}`
    expect((await at(2))?.decisions[0]).toMatchObject({
      kind: DecisionKind.WouldStart,
      issue,
      cause: `handoff`,
    })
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
    fake.mainCommits.set(SHOP, GREEN_MAIN)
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

Deno.test(`a close-out waits while main is red, keeps its row and takes no lead slot`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, { handoff: `## After the merge` })
    await sql`UPDATE queue_items SET reason = ${AFTER_MERGE}`
    const fake = github(P1(3))
    fake.mainCommits.set(SHOP, [mainAt(`a`, `FAILURE`), mainAt(`b`, `SUCCESS`)])
    const result = await tick(deps(sql, fake))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `${MAIN_WAIT}main of ${SHOP} is red at aaaaaaa`],
      [DecisionKind.Start, `${SHOP}#3`, `next in the queue: p1`],
    ])
    const [row] = await sql`SELECT status, reason, rank, handoff FROM queue_items
      WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason, row.rank, row.handoff])
      .toEqual([QueueStatus.Queued, AFTER_MERGE, 0, `## After the merge`])
  })
})

Deno.test(`a close-out waits out a canceled main pipeline and starts once main is green`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${AFTER_MERGE}`
    const fake = github()
    fake.mainCommits.set(SHOP, [mainAt(`a`, `ERROR`), mainAt(`b`, `SUCCESS`)])
    const first = await tick(deps(sql, fake))
    expect(rowsOf(first?.decisions)[0]).toEqual(
      [
        DecisionKind.Skipped,
        `${SHOP}#1`,
        `${MAIN_WAIT}the pipeline of main of ${SHOP} was canceled at aaaaaaa`,
      ],
    )
    fake.mainCommits.set(SHOP, [mainAt(`c`, `SUCCESS`), mainAt(`a`, `ERROR`)])
    const second = await tick(deps(sql, fake))
    expect(rowsOf(second?.decisions)).toEqual([[DecisionKind.Start, `${SHOP}#1`, AFTER_MERGE]])
  })
})

Deno.test(`a close-out parked on another repository's PR starts once that main is green`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    const runId = uuidV7()
    const answer = {
      summary: `main of rostok is red.`,
      merge: [{ pr: `acme/rostok#12`, head: HEAD, after: `deploy rostok` }],
    }
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
        max_turns, started_at, ended_at, status, result, issue, finishing)
      VALUES (${runId}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code', 10800, 100000000, 99999,
        ${minutesLater(-30)}, ${minutesLater(-10)}, ${RunStatus.Parked}, ${sql.json(answer)},
        ${`${SHOP}#1`}, FALSE)`
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${runId},
        lease_until = ${NOW}`
    await settleRun({
      sql,
      github: {
        isOpen: () => Promise.resolve(false),
        linkBlockedBy: () => Promise.reject(new Error(`no links in this test`)),
        blockerStates: () => Promise.reject(new Error(`no links in this test`)),
        viewIssue: () => Promise.reject(new Error(`no start date in this test`)),
      },
      now: () => NOW,
    }, (await getRun(sql, runId))!)
    const fake = github()
    fake.prStates.set(`acme/rostok#12`, { state: `MERGED` })
    fake.restIssues.set(`${SHOP}#1`, { number: 1, state: `closed`, repository_url: `x` })
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    fake.mainCommits.set(SHOP, GREEN_MAIN)
    fake.mainCommits.set(`acme/rostok`, [mainAt(`a`, `FAILURE`)])
    const red = await tick(deps(sql, fake))
    expect(rowsOf(red?.decisions)[0]).toEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `${MAIN_WAIT}main of acme/rostok is red at aaaaaaa`],
    )
    fake.mainCommits.set(`acme/rostok`, GREEN_MAIN)
    const green = await tick(deps(sql, fake))
    expect(rowsOf(green?.decisions)).toEqual([[DecisionKind.Start, `${SHOP}#1`, AFTER_MERGE]])
    expect(green?.decisions[0].mergeRun).toBe(true)
    const [row] = await sql`SELECT handoff FROM queue_items WHERE issue = ${`${SHOP}#1`}`
    expect(row.handoff).toContain(`- acme/rostok#12: deploy rostok`)
  })
})

Deno.test(`close-outs wait when main cannot be read, which one pass asks once for a repository`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 2)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await settledRow(sql, `${SHOP}#2`, {})
    await sql`UPDATE queue_items SET reason = ${AFTER_MERGE} WHERE issue = ${SHOP + `#1`}`
    await sql`UPDATE queue_items SET reason = ${RELEASE_STOPPED} WHERE issue = ${SHOP + `#2`}`
    // The fake fails the read of a main it was not given.
    const fake = github()
    const result = await tick(deps(sql, fake))
    const rows = rowsOf(result?.decisions).filter(([, issue]) => issue !== null)
    expect(rows.map(([kind, issue]) => [kind, issue])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SHOP}#2`],
    ])
    for (const [, , reason] of rows) expect(reason).toContain(`main of ${SHOP} could not be read: `)
    expect(mainReads(fake)).toBe(1)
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

for (const after of [`check the deploy`, undefined]) {
  const does = after ? `starts a lead for` : `drops`
  const steps = after ? `with` : `without`
  Deno.test(`a pass ${does} a closed unplanned item whose PR closed unmerged ${steps} steps`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      await ownUsage(sql)
      await settledRow(sql, `${SHOP}#1`, {
        merges: [{ pr: `${SHOP}#11`, head: `a`.repeat(40), after }],
      })
      const fake = github(P1(2))
      fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
      fake.prStates.set(`${SHOP}#11`, { state: `CLOSED` })
      const result = await tick(deps(sql, fake))
      const [row] = await sql`SELECT status, reason, handoff FROM queue_items
        WHERE issue = ${SHOP + `#1`}`
      if (!after) {
        expect([row.status, row.reason]).toEqual([QueueStatus.Dropped, `no longer a candidate`])
        return
      }
      const reason = `its PR ${SHOP}#11 was closed unmerged; steps of its merges are left`
      expect(rowsOf(result?.decisions)).toContainEqual([DecisionKind.Start, `${SHOP}#1`, reason])
      expect([row.status, row.reason]).toEqual([QueueStatus.Queued, reason])
      expect(row.handoff).toContain(`- ${SHOP}#11: ${after}`)
    })
  })
}

const RELEASE_REPO = `spy4x/ts-libs`
const RELEASE_ENTRY = { pr: `${RELEASE_REPO}#7`, head: `a`.repeat(40), release: `minor` }
const VALID_RECIPE = JSON.stringify({
  bump: [`deno`, `task`, `bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/platform`],
})

Deno.test(`a live item whose PR head has no passed gate is started again for a lead`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {
      merges: [{ pr: `${SHOP}#11`, head: `a`.repeat(40) }],
    })
    const fake = github(P1(1))
    fake.prStates.set(`${SHOP}#11`, { state: `OPEN`, committedDate: `2000-01-01T00:00:00Z` })
    fake.gateViews.set(`${SHOP}#11`, {
      title: `fix: it`,
      url: `x`,
      author: { login: `acme` },
      headRefOid: `b`.repeat(40),
      comments: [],
      closingIssuesReferences: [],
    })
    await tick(deps(sql, fake))
    const reason = `its PR ${SHOP}#11 cannot merge on green`
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, reason],
    ])
    const [row] = await sql`SELECT status, reason, merges, handoff FROM queue_items`
    expect([row.status, row.reason, row.merges]).toEqual([QueueStatus.Queued, reason, null])
    expect(row.handoff).toContain(`no passed gate on its head bbbbbbb`)
  })
})

Deno.test(`neither its own PR nor a blocker holds an item whose PR cannot merge`, async () => {
  for (const hold of [`needed`, `blocked`]) {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      await ownUsage(sql)
      await settledRow(sql, `${SHOP}#1`, {
        merges: [{ pr: `${SHOP}#11`, head: `a`.repeat(40), after: `tell the app` }],
      })
      const fake = github(P1(1), issue(4))
      const view = {
        ...fake.view(P1(1), SHOP),
        body: hold === `needed` ? `Needs first: ${SHOP}#11` : ``,
      }
      fake.views.set(`${SHOP}#1`, view)
      if (hold === `needed`) {
        fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
        fake.pullUpdates.set(`${SHOP}#11`, NOW.toISOString())
      } else {
        fake.blockedBy.set(`${SHOP}#1`, [{
          number: 4,
          state: `open`,
          repository_url: `https://api.github.com/repos/${SHOP}`,
        }])
      }
      fake.prStates.set(`${SHOP}#11`, { state: `OPEN`, committedDate: `2000-01-01T00:00:00Z` })
      fake.gateViews.set(`${SHOP}#11`, {
        title: `fix: it`,
        url: `x`,
        author: { login: `acme` },
        headRefOid: `b`.repeat(40),
        comments: [],
        closingIssuesReferences: [],
      })
      const reason = `its PR ${SHOP}#11 cannot merge on green`
      // The issue closes after the first pass: the steps must outlive that.
      for (const state of [`OPEN`, `CLOSED`]) {
        fake.views.set(`${SHOP}#1`, { ...view, state })
        const result = await tick(deps(sql, fake))
        expect(rowsOf(result?.decisions)).toContainEqual([DecisionKind.Start, `${SHOP}#1`, reason])
        const [row] = await sql`SELECT status, handoff FROM queue_items
          WHERE issue = ${SHOP + `#1`}`
        expect(row.status).toBe(QueueStatus.Queued)
        expect(row.handoff).toContain(`tell the app`)
      }
    })
  }
})

Deno.test(`a closed issue keeps an item whose other PR cannot merge, inside the lead limit`, async () => {
  for (const replanned of [true, false]) {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      await ownUsage(sql)
      const fake = github(P1(2))
      // A pass before the row exists saves the plan, so the next one does not rebuild it.
      if (!replanned) await tick(deps(sql, fake))
      await settledRow(sql, `${SHOP}#1`, {
        merges: [
          { pr: `${SHOP}#11`, head: `a`.repeat(40), after: `check the deploy` },
          { pr: `${SHOP}#12`, head: `a`.repeat(40), after: `tell the app` },
        ],
      })
      fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
      fake.prStates.set(`${SHOP}#11`, { state: `MERGED` })
      fake.prStates.set(`${SHOP}#12`, { state: `OPEN`, committedDate: `2000-01-01T00:00:00Z` })
      fake.gateViews.set(`${SHOP}#12`, {
        title: `fix: it`,
        url: `x`,
        author: { login: `acme` },
        headRefOid: `a`.repeat(40),
        comments: [],
        closingIssuesReferences: [],
      })
      const result = await tick(deps(sql, fake))
      const reason = `its PR ${SHOP}#12 cannot merge on green`
      expect(rowsOf(result?.decisions)).toEqual([
        [DecisionKind.Start, `${SHOP}#1`, reason],
        [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
      ])
      const [row] = await sql`SELECT status, reason, handoff FROM queue_items
        WHERE issue = ${SHOP + `#1`}`
      expect([row.status, row.reason]).toEqual([QueueStatus.Queued, reason])
      expect(row.handoff).toContain(`check the deploy`)
      expect(row.handoff).toContain(`tell the app`)
    })
  }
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

/** Read the finished lead back as the run host does before settlement. */
async function repairRun(
  sql: postgres.Sql,
  status = RunStatus.Parked,
  cause = `red-ci`,
  start = minutesLater(-10),
) {
  const id = uuidV7()
  const result = {
    handoff: `Check publication`,
    merge: [{ pr: SHOP + `#7`, head: HEAD, release: `patch` }],
    waits_on: [JSR],
  }
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result, issue, cause)
    VALUES (${id}, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/work', 600, 1000000, 10,
      ${start}, ${NOW}, ${status}, ${sql.json(result)}, ${SHOP + `#1`}, ${cause})`
  return (await getRun(sql, id))!
}

Deno.test(`red PR settlement replaces an earlier park and records the release after merge`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, SHOP + `#1`, {})
    const fake = github(P1(1))
    fake.prStates.set(SHOP + `#7`, { state: `MERGED` })
    fake.mainFiles.set(`${SHOP}:.ringmaster/release.json`, VALID_RECIPE)
    const prior = await repairRun(sql, RunStatus.Parked, `handoff`, minutesLater(-30))
    await sql`UPDATE queue_items SET run_id = ${prior.id}`
    const repair = await repairRun(sql)
    const host = deps(sql, fake)
    await settleRun(host, repair)
    expect((await readBriefItem(sql, SHOP + `#1`))?.handoff).toBe(`Check publication`)
    await tick(host)
    expect([...await releaseRows(sql)]).toMatchObject([{ source: SHOP + `#7`, level: `patch` }])
  })
})

Deno.test(`red PR settlement saves a JSR wait once and leaves the next lead its handoff`, async () => {
  await withSchema(async (sql) => {
    await settledRow(sql, SHOP + `#1`, {})
    const repair = await repairRun(sql, RunStatus.Waiting)
    await sql`UPDATE queue_items SET status = ${QueueStatus.Waiting}, waits_on = ARRAY['old']`
    const host = deps(sql, github())
    await settleRun(host, repair)
    const [item] = await readItems(sql, NOW)
    expect(item.status).toBe(QueueStatus.Waiting)
    expect(item.waitsOn).toEqual([JSR])
    expect((await readBriefItem(sql, SHOP + `#1`))?.handoff).toBe(`Check publication`)
    await sql`UPDATE queue_items SET handoff = 'later'`
    await settleRun(host, repair)
    expect((await readItems(sql, NOW))[0].handoff).toBe(`later`)
  })
})

for (const conflict of [`missing`, `claimed`]) {
  Deno.test(`red PR settlement reports a ${conflict} item once without publishing the answer`, async () => {
    await withSchema(async (sql) => {
      const fake = github(P1(1))
      const ref = SHOP + `#1`
      fake.views.set(ref, fake.view(P1(1), SHOP))
      if (conflict === `claimed`) {
        await settledRow(sql, ref, { handoff: `busy` })
        await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${uuidV7()},
          lease_until = ${NOW}`
      }
      const before = await readItems(sql, NOW)
      const repair = await repairRun(sql)
      const host = deps(sql, fake)
      await settleRun(host, repair)
      await settleRun(host, repair)
      expect(await readItems(sql, NOW)).toEqual(before)
      const notes = await sql`SELECT detail FROM run_events WHERE run_id = ${repair.id}`
      expect(notes).toHaveLength(1)
      expect(notes[0].detail).toContain(conflict)
      const comments = fake.views.get(ref)!.comments
      expect(comments).toHaveLength(1)
      expect(comments[0].body).toBe(`<!-- agent -->\n${notes[0].detail}`)
      expect(comments[0].body).not.toContain(`Check publication`)
    })
  })
}

for (const reason of [`an outside author`, `an unreadable issue`]) {
  Deno.test(`red PR settlement logs without commenting for ${reason}`, async () => {
    await withSchema(async (sql) => {
      const fake = github(P1(1))
      const ref = SHOP + `#1`
      fake.views.set(ref, { ...fake.view(P1(1), SHOP), author: { login: `other` } })
      const host = deps(sql, fake)
      if (reason === `an unreadable issue`) {
        host.github.viewIssue = () => Promise.reject(new Error(`unavailable`))
      }
      const repair = await repairRun(sql)
      await settleRun(host, repair)
      expect(await sql`SELECT detail FROM run_events WHERE run_id = ${repair.id}`).toHaveLength(1)
      expect(fake.views.get(ref)!.comments).toHaveLength(0)
    })
  })
}

Deno.test(`red PR settlement respects terminal rows, newer leads and ordinary claims`, async () => {
  await withSchema(async (sql) => {
    const host = deps(sql, github())
    await settledRow(sql, SHOP + `#1`, { handoff: `keep` })
    const repair = await repairRun(sql)
    for (const status of [QueueStatus.Done, QueueStatus.Blocked, QueueStatus.Dropped]) {
      await sql`UPDATE queue_items SET status = ${status}`
      await settleRun(host, repair)
      expect((await readItems(sql, NOW))[0].handoff).toBe(`keep`)
    }
    await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}`
    const done = await repairRun(sql, RunStatus.Done, `red-ci`, minutesLater(-5))
    await settleRun(host, done)
    const other = await repairRun(sql, RunStatus.Waiting, `handoff`, NOW)
    await settleRun(host, other)
    await settleRun(host, repair)
    expect((await readItems(sql, NOW))[0].handoff).toBe(`keep`)
    await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${other.id},
      lease_until = ${NOW}`
    await settleRun(host, other)
    expect((await readItems(sql, NOW))[0].waitsOn).toEqual([JSR])
  })
})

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
    fake.mainCommits.set(SHOP, GREEN_MAIN)
    // The merged PR's repository is read too.
    fake.mainCommits.set(RELEASE_REPO, GREEN_MAIN)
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

/** The `releases` of an item waiting on {@link RELEASE_ENTRY}'s release, `after` its own step. */
const ownStep = (after: string | null = null) => [{ source: RELEASE_ENTRY.pr, after }]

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
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED},
      releases = ${sql.json(ownStep())}`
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
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}, rank = 5,
      releases = ${sql.json(ownStep(`bump the pins of shop`))}`
    // The item's own step is read, not the release row's, which holds the first item's.
    await doneRelease(sql, `the first item's step`)
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    fake.mainCommits.set(SHOP, GREEN_MAIN)
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#1: ${AFTER_MERGE}`)
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, AFTER_MERGE],
    ])
    const [row] = await sql`SELECT status, reason, rank, handoff, releases FROM queue_items
      WHERE issue = ${SHOP + `#1`}`
    expect([row.status, row.reason, row.rank]).toEqual([QueueStatus.Queued, AFTER_MERGE, 0])
    expect(row.releases).toBeNull()
    expect(row.handoff).toContain(
      `## Release done\n\n- The tick released ${RELEASE_REPO} 1.5.0 in code ` +
        `(https://github.com/${RELEASE_REPO}/pull/40, tag v1.5.0); now: bump the pins of shop`,
    )
  })
})

Deno.test(`a renamed row whose release is done lands in the same pass, under the registered name`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `acme/store#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}, rank = 5,
      releases = ${sql.json(ownStep(`bump the pins of shop`))}`
    // The item's own step is read, not the release row's, which holds the first item's.
    await doneRelease(sql, `the first item's step`)
    const fake = github(P1(1))
    fake.renames.set(SHOP, `acme/store`)
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    fake.mainCommits.set(`acme/store`, GREEN_MAIN)
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`landed: ${SHOP}#1: ${AFTER_MERGE}`)
    expect([...await sql`SELECT issue, reason FROM queue_items`]).toEqual([
      { issue: `${SHOP}#1`, reason: AFTER_MERGE },
    ])
  })
})

Deno.test(`a live item whose release failed and whose issue closed starts a lead with the release's state`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 1)
    await ownUsage(sql)
    await settledRow(sql, `${SHOP}#1`, {})
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED}, rank = 5,
      releases = ${sql.json(ownStep())}`
    await doneRelease(sql, null)
    const error = `the tag-build step stopped: the tag build ended failure`
    await sql`UPDATE queue_releases SET stage = 'failed', error = ${error}`
    const fake = github(P1(1))
    fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
    fake.mainCommits.set(SHOP, GREEN_MAIN)
    fake.prStates.set(`${RELEASE_REPO}#40`, { state: `OPEN` })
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
    await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED},
      releases = ${sql.json(ownStep())}`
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

/** A release of ts-libs#`n` at `stage`, recorded for shop's issue 1. */
const releaseAt = (sql: postgres.Sql, n: number, stage: string, after: string | null = null) =>
  sql`INSERT INTO queue_releases (id, source, repo, issue, level, recipe, version, stage, pr, tag,
      after, created_at, updated_at)
    VALUES (${uuidV7()}, ${`${RELEASE_REPO}#${n}`}, ${RELEASE_REPO}, ${SHOP + `#1`}, 'minor',
      ${sql.json(JSON.parse(VALID_RECIPE))}, '1.5.0', ${stage}, ${`${RELEASE_REPO}#${n + 30}`},
      'v1.5.0', ${after}, ${NOW}, ${NOW})`

for (
  const [first, second, status, reason] of [
    [`done`, `done`, QueueStatus.Done, `its release ${RELEASE_REPO} 1.5.0 is out`],
    [`failed`, `done`, QueueStatus.Done, `its release ${RELEASE_REPO} 1.5.0 is out`],
    [`done`, `failed`, QueueStatus.Queued, RELEASE_STOPPED],
  ] as const
) {
  Deno.test(`a second release ${second} settles without the ${first} first one`, async () => {
    await withSchema(async (sql) => {
      await liveShop(sql, 1)
      await ownUsage(sql)
      await settledRow(sql, `${SHOP}#1`, {})
      await sql`UPDATE queue_items SET reason = ${RELEASE_RECORDED},
        releases = ${sql.json(ownStep())}`
      // Settled by an earlier landing, with a step that must not be ordered again.
      await releaseAt(sql, 6, first, `the old step`)
      await releaseAt(sql, 7, second)
      const fake = github(P1(2))
      fake.restIssues.set(`${SHOP}#1`, { number: 1, state: `closed`, repository_url: `x` })
      fake.views.set(`${SHOP}#1`, { ...fake.view(P1(1), SHOP), state: `CLOSED` })
      fake.prStates.set(`${RELEASE_REPO}#37`, { state: `CLOSED` })
      await tick(deps(sql, fake))
      const [row] = await sql`SELECT status, reason, handoff FROM queue_items
        WHERE issue = ${SHOP + `#1`}`
      expect([row.status, row.reason]).toEqual([status, reason])
      expect(row.handoff ?? ``).not.toContain(`${RELEASE_REPO}/pull/36`)
    })
  })
}

/** Shop live with both issues' rows storing {@link RELEASE_ENTRY}, each with its own step. */
async function sharedRelease(sql: postgres.Sql, numbers = [1, 2], release = `minor`) {
  await liveShop(sql, 10)
  await ownUsage(sql)
  for (const n of numbers) {
    await settledRow(sql, `${SHOP}#${n}`, {
      merges: [{ ...RELEASE_ENTRY, release, after: `step ${n}` }],
    })
  }
  const fake = github(P1(1))
  fake.prStates.set(RELEASE_ENTRY.pr, { state: `MERGED` })
  fake.mainFiles.set(`${RELEASE_REPO}:.ringmaster/release.json`, VALID_RECIPE)
  for (const n of [1, 2]) {
    fake.restIssues.set(`${SHOP}#${n}`, { number: n, state: `closed`, repository_url: `x` })
  }
  fake.views.set(`${SHOP}#2`, { ...fake.view(P1(2), SHOP), state: `CLOSED` })
  fake.mainCommits.set(SHOP, GREEN_MAIN)
  return fake
}

const itemRows = (sql: postgres.Sql) =>
  sql`SELECT issue, status, reason, releases, handoff FROM queue_items ORDER BY issue`
const secondRow = async (sql: postgres.Sql) =>
  (await itemRows(sql)).find((row) => row.issue === `${SHOP}#2`)!

for (
  const [first, second, highest] of [
    [`patch`, `major`, `major`],
    [`major`, `patch`, `major`],
    [`patch`, `minor`, `minor`],
    [`minor`, `major`, `major`],
  ]
) {
  Deno.test(`shared release keeps ${highest} for ${first} then ${second} and both replays`, async () => {
    await withSchema(async (sql) => {
      const fake = await sharedRelease(sql, [1], first)
      await tick(deps(sql, fake))
      const [original] = await releaseRows(sql)
      expect(original.level).toBe(first)
      await sql`UPDATE queue_releases SET version = '1.4.3'`
      const entry = (n: number, release: string) => ({
        ...RELEASE_ENTRY,
        release,
        after: `step ${n}`,
      })
      await settledRow(sql, `${SHOP}#2`, { merges: [entry(2, second)] })
      await tick(deps(sql, fake))
      const expected = [{ ...original, level: highest }]
      expect([...await releaseRows(sql)]).toEqual(expected)
      for (const n of [1, 2]) {
        const replay = entry(n, n === 1 ? first : second)
        await sql`UPDATE queue_items SET merges = ${sql.json([replay])}
          WHERE issue = ${`${SHOP}#${n}`}`
        await tick(deps(sql, fake))
        expect([...await releaseRows(sql)]).toEqual(expected)
        expect((await itemRows(sql))[n - 1].releases).toEqual([
          { source: replay.pr, level: replay.release, after: replay.after },
        ])
      }
      await sql`UPDATE queue_releases SET stage = 'done', version = '2.0.0'`
      await tick(deps(sql, fake))
      const rows = await itemRows(sql)
      expect(rows[0].handoff).toContain(`now: step 1`)
      expect(rows[1].handoff).toContain(`now: step 2`)
    })
  })
}

for (
  const [level, latest, tag, comparison] of [
    [`major`, `2.0.1`, `v2.0.0`, `behind`],
    [`minor`, `1.5.1`, `v1.5.0`, `behind`],
    [`major`, `2.1.0`, `v2.0.0`, `behind`],
    [`minor`, `1.4.2`, `v1.4.0`, `ahead`],
    [`major`, `2.0.1`, `v2.0.0`, `missing`],
    [`major`, `2.0.1`, `v2.0.0`, `retry`],
  ]
) {
  Deno.test(`shared release already at ${latest} checks ${tag} for a late ${level}: ${comparison}`, async () => {
    await withSchema(async (sql) => {
      const fake = await sharedRelease(sql, [2], level)
      await releaseAt(sql, 7, `done`, `step 1`)
      await sql`UPDATE queue_releases SET version = ${latest}, pr = NULL, tag = NULL`
      await tick(deps(sql, fake))
      const oid = `f`.repeat(40)
      fake.bumpViews.set(RELEASE_ENTRY.pr, {
        state: `MERGED`,
        headRefOid: `e`.repeat(40),
        headRefName: `fix/bug`,
        baseRefName: `main`,
        author: { login: `acme` },
        title: `fix: a bug`,
        isDraft: false,
        mergeable: `UNKNOWN`,
        statusCheckRollup: [],
        mergeCommit: { oid },
        comments: [],
      })
      const key = `${RELEASE_REPO}:${tag}...${oid}`
      if (comparison === `retry`) {
        fake.failing.add(key)
        await tick(deps(sql, fake))
        expect((await secondRow(sql)).reason).toBe(RELEASE_RECORDED)
        fake.failing.delete(key)
      }
      if (comparison !== `missing`) {
        fake.compares.set(key, comparison === `retry` ? `behind` : comparison)
      }
      await tick(deps(sql, fake))
      const row = await secondRow(sql)
      if (comparison === `ahead` || comparison === `missing`) {
        expect(row.reason).toBe(RELEASE_STOPPED)
        expect(row.handoff).toContain(tag)
        expect(row.handoff).toContain(level)
      } else {
        expect(row.reason).toBe(AFTER_MERGE)
        expect(row.handoff).toContain(`${tag.slice(1)} already shipped`)
        expect(row.handoff).toContain(`now: step 2`)
      }
      expect(row.handoff).toContain(`step 2`)
      expect(row.handoff).not.toContain(`step 1`)
    })
  })
}

for (const stage of [`queued`, `bump-pr`, `done`]) {
  Deno.test(`shared release at ${stage} with a chosen minor sends a late major to a lead`, async () => {
    await withSchema(async (sql) => {
      const fake = await sharedRelease(sql, [2], `major`)
      await releaseAt(sql, 7, stage, `step 1`)
      if (stage === `queued`) {
        await sql`UPDATE queue_releases SET head = ${`b`.repeat(40)}, pr = NULL, tag = NULL`
      }
      const before = await sql`SELECT * FROM queue_releases`
      await tick(deps(sql, fake))
      expect(await sql`SELECT * FROM queue_releases`).toEqual(before)
      if (stage !== `done`) {
        await tick(deps(sql, fake))
        expect((await secondRow(sql)).reason).toBe(RELEASE_RECORDED)
        await sql`UPDATE queue_releases SET stage = 'done', pr = ${`${RELEASE_REPO}#37`},
          tag = 'v1.5.0'`
      }
      await tick(deps(sql, fake))
      const row = await secondRow(sql)
      expect(row.reason).toBe(RELEASE_STOPPED)
      expect(row.handoff).toContain(`${RELEASE_REPO} 1.5.0`)
      expect(row.handoff).toContain(`major`)
      expect(row.handoff).toContain(`step 2`)
      expect(row.handoff).not.toContain(`step 1`)
      expect(row.handoff).not.toContain(`Release done`)
    })
  })
}

Deno.test(`two items on one release PR share its row, and a failure sends each on with its own step`, async () => {
  await withSchema(async (sql) => {
    const fake = await sharedRelease(sql)
    const result = await tick(deps(sql, fake))
    expect((await releaseRows(sql)).length).toBe(1)
    expect([...await itemRows(sql)].map((row) => [row.reason, row.releases])).toEqual([
      [RELEASE_RECORDED, [{ source: RELEASE_ENTRY.pr, level: `minor`, after: `step 1` }]],
      [RELEASE_RECORDED, [{ source: RELEASE_ENTRY.pr, level: `minor`, after: `step 2` }]],
    ])
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, RELEASING],
      [DecisionKind.Skipped, `${SHOP}#2`, RELEASING],
      [DecisionKind.Stopped, null, `2 queued item(s) skipped, none started`],
    ])
    await sql`UPDATE queue_releases SET stage = 'failed', error = 'the queued step stopped: x'`
    await tick(deps(sql, fake))
    const rows = await itemRows(sql)
    expect(rows.map((row) => row.reason)).toEqual([RELEASE_STOPPED, RELEASE_STOPPED])
    expect(rows[0].handoff).toContain(`after it: step 1.`)
    expect(rows[1].handoff).toContain(`after it: step 2.`)
  })
})

Deno.test(`an item joining an unfinished shared release waits for it, outside the plan too`, async () => {
  await withSchema(async (sql) => {
    const fake = await sharedRelease(sql, [2])
    await releaseAt(sql, 7, `bump-pr`)
    for (let pass = 0; pass < 2; pass++) {
      const result = await tick(deps(sql, fake))
      expect(rowsOf(result?.decisions)).toContainEqual(
        [DecisionKind.Skipped, `${SHOP}#2`, RELEASING],
      )
      expect((await secondRow(sql)).status).toBe(QueueStatus.Queued)
    }
    await sql`UPDATE queue_releases SET stage = 'done'`
    await tick(deps(sql, fake))
    const row = await secondRow(sql)
    expect(row.reason).toBe(AFTER_MERGE)
    expect(row.handoff).toContain(`now: step 2`)
  })
})

Deno.test(`an item joining a done shared release is held one pass, then settles with its step`, async () => {
  await withSchema(async (sql) => {
    const fake = await sharedRelease(sql, [2])
    await releaseAt(sql, 7, `done`, `step 1`)
    await tick(deps(sql, fake))
    expect((await secondRow(sql)).reason).toBe(RELEASE_RECORDED)
    await tick(deps(sql, fake))
    const row = await secondRow(sql)
    expect(row.reason).toBe(AFTER_MERGE)
    expect(row.handoff).toContain(`now: step 2`)
    expect(row.handoff).not.toContain(`step 1`)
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
      [
        DecisionKind.Stopped,
        null,
        `${WHY}; new work held, 1 repair or finishing run(s) let through`,
      ],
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

Deno.test(`a held pass continues parked runs and starts handoff items, whatever finishing runs run`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 6)
    await planned(sql)
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/y`)
    await finishingRun(sql, `/home/u/sync/code/worktrees/shop/feat/z`)
    const id = await parked(sql)
    await oldItem(sql, `${SHOP}#1`, { handoff: `Next: open the PR.` })
    await oldItem(sql, `${SHOP}#2`, { handoff: `Next: open the PR.` })
    const result = await tick(deps(sql, github(P1(1), P1(2)), BUSY))
    expect(await held(sql)).toEqual([
      [DecisionKind.WouldContinue, null, `continue parked run ${id}`],
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
      [
        DecisionKind.Stopped,
        null,
        `${WHY}; new work held, 3 repair or finishing run(s) let through`,
      ],
    ])
    expect((await loadHolds(sql))[0].let_through)
      .toEqual([`continue ${id}`, `${SHOP}#1`, `${SHOP}#2`])
    expect(result?.decisions.length).toBe(4)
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
      [
        DecisionKind.Stopped,
        null,
        `${WHY}; new work held, 1 repair or finishing run(s) let through`,
      ],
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
    [`cpu_pressure_percent`, `many`, BUSY, 1],
    [`ci_pending_limit`, `1`, signals(0, 99), 0],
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
  await withFreshSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await sql`DROP TABLE tick_load_holds`
    await sweepDue(sql)
    await expect(tick(deps(sql, github(P1(1)), BUSY))).rejects.toThrow(`tick_load_holds`)
    expect(await sql`SELECT swept_at FROM gate_sweep`).toEqual([])
    expect(await decisions(sql)).toEqual([])
    expect(await items(sql)).toEqual([])
  })
})
