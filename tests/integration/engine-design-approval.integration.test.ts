import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { RunMode } from "@domain/engine"
import { designGate, readDesignState, reopenRefused } from "@server/engine-queue/design-approval.ts"
import { ghCli } from "@server/engine-queue/github.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { settleRun } from "@server/engine-queue/settle.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { tick } from "@server/engine-queue/tick.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { type EngineDeps, finish, start, supervise } from "@server/engine-runs/lifecycle.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { getRun, runEvents } from "@server/engine-runs/store.ts"
import { fakeFiles } from "@server/engine-runs/testing/fake-files.ts"
import { fakeRunner } from "@server/engine-runs/testing/fake-runner.ts"
import { fakeEngineDeps } from "@server/engine-runs/testing/fake-engine-deps.ts"
import { resultLine } from "@server/engine-runs/testing/sample.ts"
import { migratedSchema } from "./migrated-schema.ts"
import { onAccount } from "./engine-groups.ts"

/**
 * The design gate (docs/engine-queue.md, "Design approval") on a real Postgres with every migration
 * applied: where a design's current decision stands, what `finish` stores for a done run of an
 * unapproved design, and the tick's reopen of the issue. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const T0 = new Date(`2026-11-12T10:00:00.000Z`)
const HOUR = 3_600_000
const ISSUE = `acme/shop#7`
const OPTIONS = [{ label: `Approve`, detail: `build it` }, { label: `Change`, detail: `redo` }]

const { withSchema } = migratedSchema({
  // The tick's transaction needs a second connection beside the one that runs its pass.
  max: 4,
  seed: async (sql) => {
    await onAccount(sql, `shop`, `personal`)
    // Checks that just ran, so a tick pass does not repeat them on the fake `gh`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${T0})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES ('acme/shop', ${T0})`
  },
})

/** An ended lead run of `issue` that started `agoMs` before {@link T0}; answers its id. */
async function earlierLead(sql: postgres.Sql, issue: string, agoMs: number): Promise<string> {
  const id = uuidV7()
  const at = new Date(T0.getTime() - agoMs)
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/work', ${issue}, 600, 1000000, 10,
      ${at}, ${at}, ${RunStatus.Blocked})`
  return id
}

/**
 * A decision ask of run `runId` created `agoMs` before {@link T0}, kind `kind`, recorded by the
 * run's own answer (`by` `run`) or raised by `engine:ask` (`by` `ask`); answers its id.
 */
async function askOf(
  sql: postgres.Sql,
  runId: string,
  agoMs: number,
  kind = `decision`,
  by: `run` | `ask` = `run`,
) {
  const id = uuidV7()
  await sql`INSERT INTO asks (id, project, issue, run_id, source, kind, question, options,
      created_at)
    VALUES (${id}, 'shop', ${ISSUE}, ${runId}, ${`${by}:${runId}`}, ${kind}, ${`Design ${id}?`},
      ${sql.json(OPTIONS)}, ${new Date(T0.getTime() - agoMs)})`
  return id
}

/** A live answer, or an undone one, to ask `askId`: option `index` (none for a note alone). */
async function answerTo(
  sql: postgres.Sql,
  askId: string,
  over: { index?: number; note?: string; undone?: boolean } = {},
) {
  const { index, note, undone } = over
  await sql`INSERT INTO ask_answers (id, ask_id, kind, option_index, option_label, note,
      answered_by, answered_at, undone_at)
    VALUES (${uuidV7()}, ${askId}, 'answer', ${index ?? null},
      ${index === undefined ? null : OPTIONS[index].label}, ${note ?? null}, 1, ${T0},
      ${undone ? T0 : null})`
}

/** The state of {@link ISSUE} for a run that started at {@link T0}. */
const stateNow = (sql: postgres.Sql) => readDesignState(sql, ISSUE, T0)

Deno.test(`a design that was never asked a decision is none`, async () => {
  await withSchema(async (sql) => {
    await earlierLead(sql, ISSUE, 2 * HOUR)
    expect(await stateNow(sql)).toBe(`none`)
  })
})

Deno.test(`an asked decision reads unanswered, approved, changes or note by its live answer`, async () => {
  await withSchema(async (sql) => {
    const run = await earlierLead(sql, ISSUE, 2 * HOUR)
    const ask = await askOf(sql, run, 2 * HOUR)
    expect(await stateNow(sql)).toBe(`unanswered`)
    await answerTo(sql, ask, { index: 0, note: `looks good` })
    expect(await stateNow(sql)).toBe(`approved`)
    await sql`DELETE FROM ask_answers`
    await answerTo(sql, ask, { index: 1 })
    expect(await stateNow(sql)).toBe(`changes`)
    await sql`DELETE FROM ask_answers`
    await answerTo(sql, ask, { note: `what about mobile?` })
    expect(await stateNow(sql)).toBe(`note`)
  })
})

Deno.test(`an approve that was undone reads unanswered`, async () => {
  await withSchema(async (sql) => {
    const run = await earlierLead(sql, ISSUE, 2 * HOUR)
    const ask = await askOf(sql, run, 2 * HOUR)
    await answerTo(sql, ask, { index: 0, undone: true })
    expect(await stateNow(sql)).toBe(`unanswered`)
  })
})

Deno.test(`an approve on an older decision is never read once a newer decision is unanswered`, async () => {
  await withSchema(async (sql) => {
    const old = await earlierLead(sql, ISSUE, 4 * HOUR)
    await answerTo(sql, await askOf(sql, old, 4 * HOUR), { index: 0 })
    expect(await stateNow(sql)).toBe(`approved`)
    const newer = await earlierLead(sql, ISSUE, 2 * HOUR)
    await askOf(sql, newer, 2 * HOUR)
    expect(await stateNow(sql)).toBe(`unanswered`)
  })
})

Deno.test(`a decision of a run that started after the finishing run is not read`, async () => {
  await withSchema(async (sql) => {
    const later = await earlierLead(sql, ISSUE, -HOUR)
    await askOf(sql, later, -HOUR)
    expect(await stateNow(sql)).toBe(`none`)
  })
})

Deno.test(`only a decision ask of a lead run of the same issue counts`, async () => {
  await withSchema(async (sql) => {
    const other = await earlierLead(sql, `acme/shop#8`, 2 * HOUR)
    await askOf(sql, other, 2 * HOUR)
    const run = await earlierLead(sql, ISSUE, 3 * HOUR)
    await askOf(sql, run, 2 * HOUR, `action`)
    expect(await stateNow(sql)).toBe(`none`)
  })
})

/**
 * What an earlier lead run's own decision and a later `engine:ask` one leave the gate reading:
 * the answers' option indexes, `null` for no answer and `undefined` for no own decision.
 */
const STAND_INS = [
  {
    name: `an engine:ask approval is no design approval when the run asked none`,
    own: undefined,
    ask: 0,
    state: `none`,
  },
  {
    name: `a newer engine:ask approval does not answer the run's open decision`,
    own: null,
    ask: 0,
    state: `unanswered`,
  },
  {
    name: `a newer engine:ask approval does not overrule asked changes`,
    own: 1,
    ask: 0,
    state: `changes`,
  },
  {
    name: `a newer open engine:ask decision leaves the run's approval standing`,
    own: 0,
    ask: null,
    state: `approved`,
  },
] as const

for (const { name, own, ask, state } of STAND_INS) {
  Deno.test(name, async () => {
    await withSchema(async (sql) => {
      const run = await earlierLead(sql, ISSUE, 2 * HOUR)
      if (own !== undefined) {
        const id = await askOf(sql, run, 2 * HOUR)
        if (own !== null) await answerTo(sql, id, { index: own })
      }
      const raised = await askOf(sql, run, HOUR, `decision`, `ask`)
      if (ask !== null) await answerTo(sql, raised, { index: ask })
      expect(await stateNow(sql)).toBe(state)
    })
  })
}

/** The engine over fakes with the real gate and settle, and a `claude` whose answer is `done`. */
function world(
  sql: postgres.Sql,
  labels: string[],
  gate?: EngineDeps[`designGate`],
) {
  const gh = fakeGh()
  const open = sampleIssue(7, labels)
  gh.issues.set(`acme/shop`, [open])
  gh.views.set(ISSUE, gh.view(open, `acme/shop`))
  const github = ghCli(gh.exec)
  const files = fakeFiles()
  const clock = { at: T0.getTime() }
  const env = new Map([[`PATH`, `/usr/bin`], [`HOME`, `/home/owner`]])
  const now = () => new Date(clock.at)
  const push = () => Promise.resolve({ sent: false, detail: `` })
  const deps = fakeEngineDeps(sql, {
    runner: fakeRunner(),
    files,
    exec(argv) {
      files.append(argv.find((arg) => arg.endsWith(`/events.jsonl`))!, `${resultLine()}\n`)
      return Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` })
    },
    now,
    sleep(ms) {
      clock.at += ms
      return Promise.resolve()
    },
    env: { get: (name) => env.get(name) },
    push,
    settle: (run, refusal) => settleRun({ sql, github, now, push }, run, refusal),
    designGate: gate ?? designGate({ sql, github }),
  })
  env.set(`SERVICE_RESULT`, `success`)
  return { deps, gh, github, clock }
}

/** Runs a lead run on {@link ISSUE} that answers done, holding its queue item; finishes it. */
async function doneLead(w: ReturnType<typeof world>, sql: postgres.Sql) {
  const outcome = await start(w.deps, {
    name: `lead`,
    mode: RunMode.Lead,
    model: `opus`,
    effort: `medium`,
    cwd: `/work`,
    issue: ISSUE,
    deadlineSec: 600,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [],
    brief: `x`,
  })
  if (!outcome.body.success) throw new Error(outcome.body.error)
  const { id } = outcome.body.output as { id: string }
  await sql`UPDATE queue_items SET status = ${QueueStatus.Claimed}, run_id = ${id},
      lease_until = ${new Date(w.clock.at + HOUR)} WHERE issue = ${ISSUE}`
  await supervise(w.deps, id)
  const finished = await finish(w.deps, id)
  w.clock.at += HOUR
  if (!finished.body.success) throw new Error(finished.body.error)
  return { id, output: finished.body.output as { designRefused?: string } }
}

const itemOf = async (sql: postgres.Sql) =>
  (await sql`SELECT status, reason, attempts, handoff FROM queue_items WHERE issue = ${ISSUE}`)[0]

async function seedItem(sql: postgres.Sql) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${ISSUE}, 'shop', 'Design', 'p1', 4, ${QueueStatus.Queued}, '{}',
      'old handoff', 0, ${T0}, ${T0})`
}

Deno.test(`finish stores a done run of an unapproved design failed, with its reason on the item and no failure hold`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql, [`design`])
    await seedItem(sql)
    await askOf(sql, await earlierLead(sql, ISSUE, 5 * HOUR), 5 * HOUR)
    const first = await doneLead(w, sql)
    expect(first.output.designRefused).toBe(
      `design not approved: the decision has no answer`,
    )
    expect((await getRun(sql, first.id))!.status).toBe(RunStatus.Failed)
    expect((await runEvents(sql, first.id)).map((event) => event.kind)).toContain(
      RunEventKind.Error,
    )
    const item = await itemOf(sql)
    expect(item).toMatchObject({
      status: QueueStatus.Queued,
      reason: `design not approved: the decision has no answer`,
      attempts: 1,
    })
    expect(item.handoff).toContain(`Approve as the first option`)
    // A second refusal blocks the item, and two failed leads in a row still hold no account.
    const second = await doneLead(w, sql)
    expect((await getRun(sql, second.id))!.status).toBe(RunStatus.Failed)
    expect((await itemOf(sql)).status).toBe(QueueStatus.Blocked)
    expect(await sql`SELECT account FROM engine_account_holds`).toEqual([])
  })
})

Deno.test(`finish keeps a done run done when its design was approved, was never asked, or lost its label`, async () => {
  await withSchema(async (sql) => {
    // Never asked a decision: not gated, and `gh` is not asked for the label.
    const w = world(sql, [`design`])
    await seedItem(sql)
    const never = await doneLead(w, sql)
    expect((await getRun(sql, never.id))!.status).toBe(RunStatus.Done)
    expect(w.gh.calls.some((call) => call.includes(`view`) && call.includes(ISSUE))).toBe(false)
    // Approved.
    const ask = await askOf(sql, await earlierLead(sql, ISSUE, 5 * HOUR), 5 * HOUR)
    await answerTo(sql, ask, { index: 0 })
    expect((await getRun(sql, (await doneLead(w, sql)).id))!.status).toBe(RunStatus.Done)
    // Unapproved, but the label was removed since.
    await sql`DELETE FROM ask_answers`
    const plain = world(sql, [])
    expect((await getRun(sql, (await doneLead(plain, sql)).id))!.status).toBe(RunStatus.Done)
  })
})

Deno.test(`finish keeps the run done and records an error event when the gate throws`, async () => {
  await withSchema(async (sql) => {
    const w = world(sql, [`design`], () => Promise.reject(new Error(`db down`)))
    await seedItem(sql)
    const { id } = await doneLead(w, sql)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Done)
    const errors = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Error)
    expect(errors.map((event) => event.detail)).toEqual([
      `the design approval was not checked: db down`,
    ])
  })
})

Deno.test(`finish keeps the run done and records an error event when gh cannot show the labels`, async () => {
  await withSchema(async (sql) => {
    // An ordinary issue whose decision got its second option: a gh failure must not refuse it.
    const w = world(sql, [])
    w.gh.failing.add(ISSUE)
    await seedItem(sql)
    const ask = await askOf(sql, await earlierLead(sql, ISSUE, 5 * HOUR), 5 * HOUR)
    await answerTo(sql, ask, { index: 1 })
    const { id } = await doneLead(w, sql)
    expect((await getRun(sql, id))!.status).toBe(RunStatus.Done)
    const errors = (await runEvents(sql, id)).filter((event) => event.kind === RunEventKind.Error)
    expect(errors.map((event) => event.detail)).toEqual([
      expect.stringContaining(`the design approval was not checked: `),
    ])
  })
})

Deno.test(`the tick step reopens a closed design once, rewrites the reason, and retries a failed reopen`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const open = sampleIssue(7, [`design`])
    gh.views.set(ISSUE, { ...gh.view(open, `acme/shop`), state: `CLOSED` })
    gh.restIssues.set(ISSUE, {
      number: 7,
      state: `closed`,
      repository_url: `https://api.github.com/repos/acme/shop`,
    })
    const github = ghCli(gh.exec)
    await seedItem(sql)
    const reason = `design not approved: the owner asked for changes`
    await sql`UPDATE queue_items SET reason = ${reason}`
    gh.refused.add(`reopen ${ISSUE}`)
    const failed = await reopenRefused(sql, github)
    expect(failed).toEqual([expect.stringContaining(`design reopen waits: ${ISSUE}`)])
    expect((await itemOf(sql)).reason).toBe(reason)
    gh.refused.delete(`reopen ${ISSUE}`)
    expect(await reopenRefused(sql, github)).toEqual([`design reopened: ${ISSUE}`])
    expect((await itemOf(sql)).reason).toBe(
      `design not approved (reopened): the owner asked for changes`,
    )
    const reopens = () => gh.calls.filter((call) => call.includes(`reopen`)).length
    const calls = gh.calls.length
    expect(reopens()).toBe(2)
    expect(await reopenRefused(sql, github)).toEqual([])
    expect(gh.calls.length).toBe(calls)
  })
})

Deno.test(`a tick pass reopens a closed design whose run was refused`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    gh.restIssues.set(ISSUE, {
      number: 7,
      state: `closed`,
      repository_url: `https://api.github.com/repos/acme/shop`,
    })
    await seedItem(sql)
    await sql`UPDATE queue_items SET reason = 'design not approved: the decision has no answer'`
    await tick({
      sql,
      github: ghCli(gh.exec),
      now: () => T0,
      signals: signals(),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    })
    expect(gh.calls.filter((call) => call.includes(`reopen`))).toHaveLength(1)
    expect((await itemOf(sql)).reason).toBe(
      `design not approved (reopened): the decision has no answer`,
    )
  })
})
