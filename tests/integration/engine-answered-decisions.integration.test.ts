/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type AnswerActor, answerRow, undoAnswer } from "@server/engine-asks/answers.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-mirror/change-notify.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { applyAnswers, decisionSection, readyAnswers } from "@server/engine-queue/answered.ts"
import { ghCli, type GitHub } from "@server/engine-queue/github.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { TEXT_MAX } from "@server/engine-queue/refs.ts"
import { leadBriefText, NO_WHY } from "@server/engine-queue/starter.ts"
import { claimItem, giveBackItem, readBriefItem } from "@server/engine-queue/store.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { tick } from "@server/engine-queue/tick.ts"
import { recordRunAsks } from "@server/engine-runs/asks.ts"
import { type Run, RunStatus } from "@server/engine-runs/run.ts"
import { ANSWER, RUN } from "@server/engine-runs/testing/sample.ts"
import { applyMigrations } from "./migrations.ts"

/**
 * Answered decisions (docs/engine-queue.md, "Answered decisions") on a real Postgres with every
 * migration applied: which answers queue a blocked item again, what the next run's handoff holds,
 * and what Undo and Now do around that. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-19T10:00:00.000Z`)
const EARLIER = new Date(`2026-11-19T09:00:00.000Z`)
const LATER = new Date(`2026-11-19T11:00:00.000Z`)
const FINANCY = `spy4x/financy`
/** Where the starter runs every lead (`engine-queue/starter.ts`). */
const LEAD_CWD = `/home/me/sync/code`
const QUESTION = `Ship v2?`
const OPTIONS = [{ label: `Ship`, detail: `today` }, { label: `Wait`, detail: `a week` }]

/** Runs `body` on a fresh schema: `sql` as the tick connects, `app` as the API does (camel). */
async function withSchema(
  body: (sql: postgres.Sql, app: postgres.Sql, schema: string) => Promise<void>,
): Promise<void> {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const schema = `engine_answered_test_${uuidV7().replaceAll(`-`, ``)}`
  const options = { connection: { options: `-c search_path=${schema}` }, onnotice: () => {} }
  const sql = postgres({ ...settings, max: 4, ...options })
  const app = postgres({ ...settings, max: 4, transform: postgres.camel, ...options })
  try {
    await admin`CREATE SCHEMA ${admin(schema)}`
    await applyMigrations(sql)
    // Checks that just ran, so a pass does not repeat them on the fake `gh`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES ('spy4x/financy', ${NOW})`
    await body(sql, app, schema)
  } finally {
    await app.end({ timeout: 5 })
    await sql.end({ timeout: 5 })
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await admin.end({ timeout: 5 })
  }
}

/** A signed-in operator, as the audit rows name one. */
async function operator(sql: postgres.Sql): Promise<AnswerActor> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return { userId: id, requestId: null }
}

/** A finished lead run of the new engine, in the folder every lead starts in; answers its id. */
async function addRun(sql: postgres.Sql): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', ${LEAD_CWD}, 600, 1000000, 10,
      ${EARLIER}, ${EARLIER}, 4)`
  return id
}

/** Records the decision of the blocked lead run `runId` on `issue`, as `finish` does. */
async function recordDecision(sql: postgres.Sql, runId: string, issue: string): Promise<string> {
  const decision = { question: QUESTION, options: OPTIONS, context: `CI is green` }
  const run: Run = {
    ...RUN,
    id: runId,
    cwd: LEAD_CWD,
    issue,
    status: RunStatus.Blocked,
    result: { ...ANSWER, status: `blocked`, decision, subtype: `success` },
  }
  const push = () => Promise.resolve({ sent: true, detail: `` })
  const { ids } = await recordRunAsks(sql, push, run, EARLIER, `https://example.test/`)
  if (ids.length !== 1) throw new Error(`expected one recorded decision, got ${ids.length}`)
  return ids[0]
}

/** What a {@link scene} lays over a blocked item, its open decision and a live answer. */
interface SceneOver {
  status?: QueueStatus
  /** The item is held by another run than the one that asked. */
  otherRun?: boolean
  handoff?: string | null
  /** The ask's source; `{run}` stands for the asking run's id. */
  source?: string
  kind?: string
  closedAt?: Date | null
  /** The answer; `null` adds none. */
  answer?: {
    kind?: `answer` | `done`
    index?: number | null
    label?: string | null
    note?: string | null
    undoneAt?: Date | null
  } | null
}

let issueNumber = 0

/** Adds a run, its queue item, its ask and the answer, as `over` says; answers their ids. */
async function scene(sql: postgres.Sql, over: SceneOver = {}) {
  const runId = await addRun(sql)
  const itemRun = over.otherRun ? await addRun(sql) : runId
  const issue = `spy4x/financy#${++issueNumber}`
  const status = over.status ?? QueueStatus.Blocked
  const lease = status === QueueStatus.Claimed ? LATER : null
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      waits_on, run_id, lease_until, handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'financy', 'Fix sync', 'p1', 4, ${status}, ${QUESTION},
      ${sql.array([`spy4x/financy#900`])}, ${itemRun}, ${lease}, ${over.handoff ?? null}, 1,
      ${EARLIER}, ${EARLIER})`
  const askId = await recordDecision(sql, runId, issue)
  const source = (over.source ?? `run:{run}`).replace(`{run}`, runId)
  await sql`UPDATE asks SET source = ${source}, kind = ${over.kind ?? `decision`},
      closed_at = ${over.closedAt ?? null}
    WHERE id = ${askId}`
  const answerId = uuidV7()
  if (over.answer !== null) {
    const answer = over.answer ?? {}
    const index = answer.index === undefined ? 0 : answer.index
    const label = answer.label === undefined ? `Ship` : answer.label
    await sql`INSERT INTO ask_answers (id, ask_id, kind, option_index, option_label, note,
        answered_by, answered_at, undone_at)
      VALUES (${answerId}, ${askId}, ${answer.kind ?? `answer`}, ${index}, ${label},
        ${answer.note ?? null}, 1, ${EARLIER}, ${answer.undoneAt ?? null})`
  }
  return { runId, itemRun, issue, askId, answerId }
}

/** Applies the answers with every issue ready, as a pass whose `gh` calls all worked does. */
const apply = (sql: postgres.Sql, at = NOW) =>
  sql.begin(async (tx) => {
    const rows = await tx<{ issue: string }[]>`SELECT issue FROM queue_items`
    return await applyAnswers(tx, at, new Set(rows.map(({ issue }) => issue)))
  })

const itemOf = async (sql: postgres.Sql, issue: string) =>
  (await sql`SELECT status, rank, reason, waits_on, run_id, lease_until, handoff, attempts,
      updated_at FROM queue_items WHERE issue = ${issue}`)[0]

const askOf = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT answer, answered_at, closed_at FROM asks WHERE id = ${id}`)[0]

/** Applies answers and expects `made`'s item and ask to stay exactly as they were. */
async function expectUntouched(sql: postgres.Sql, made: { issue: string; askId: string }) {
  const before = [await itemOf(sql, made.issue), await askOf(sql, made.askId)]
  expect(await apply(sql)).toEqual([])
  expect([await itemOf(sql, made.issue), await askOf(sql, made.askId)]).toEqual(before)
}

Deno.test(`an option alone queues the blocked item at rank 0 and closes the ask`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    expect(await apply(sql)).toEqual([`decision answered: ${made.issue}`])
    expect(await itemOf(sql, made.issue)).toEqual({
      status: QueueStatus.Queued,
      rank: 0,
      reason: null,
      waits_on: [],
      run_id: made.runId,
      lease_until: null,
      handoff: [
        `## The owner's decision`,
        `Question:`,
        `> Ship v2?`,
        `Answer:`,
        `> Picked "Ship".`,
      ].join(`\n\n`),
      attempts: 1,
      updated_at: NOW,
    })
    expect(await askOf(sql, made.askId)).toEqual({
      answer: `Picked "Ship".`,
      answered_at: NOW,
      closed_at: NOW,
    })
  })
})

Deno.test(`an option and a note both reach the section, after the old handoff`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql, {
      handoff: `Next: open the PR.`,
      answer: { note: `Tell the client.\nThen ship.` },
    })
    await apply(sql)
    const answer = `Picked "Ship".\n\nTell the client.\nThen ship.`
    expect((await itemOf(sql, made.issue)).handoff).toBe(
      `Next: open the PR.\n\n${decisionSection(QUESTION, answer)}`,
    )
    expect(decisionSection(QUESTION, answer)).toContain(
      `> Picked "Ship".\n>\n> Tell the client.\n> Then ship.`,
    )
    expect((await askOf(sql, made.askId)).answer).toBe(answer)
  })
})

Deno.test(`a note alone reaches the section without a picked option`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql, { answer: { index: null, label: null, note: `Neither yet.` } })
    await apply(sql)
    expect((await itemOf(sql, made.issue)).handoff).toBe(decisionSection(QUESTION, `Neither yet.`))
  })
})

Deno.test(`an undone answer leaves the item blocked and the ask open`, async () => {
  await withSchema(async (sql) => {
    await expectUntouched(sql, await scene(sql, { answer: { undoneAt: EARLIER } }))
  })
})

Deno.test(`a decision without an answer leaves the item blocked and the ask open`, async () => {
  await withSchema(async (sql) => {
    await expectUntouched(sql, await scene(sql, { answer: null }))
  })
})

Deno.test(`an item blocked on a different run stays blocked and its ask open`, async () => {
  await withSchema(async (sql) => {
    await expectUntouched(sql, await scene(sql, { otherRun: true }))
  })
})

Deno.test(`an item that is not blocked stays as it is and its ask open`, async () => {
  await withSchema(async (sql) => {
    const statuses = [
      QueueStatus.Queued,
      QueueStatus.Claimed,
      QueueStatus.Waiting,
      QueueStatus.Dropped,
      QueueStatus.Done,
    ]
    for (const status of statuses) await expectUntouched(sql, await scene(sql, { status }))
  })
})

Deno.test(`a closed ask's answer changes nothing`, async () => {
  await withSchema(async (sql) => {
    await expectUntouched(sql, await scene(sql, { closedAt: EARLIER }))
  })
})

Deno.test(`an ask that is no run's own decision changes nothing`, async () => {
  await withSchema(async (sql) => {
    const others: SceneOver[] = [
      { source: `ask:{run}` },
      { source: `github:spy4x/financy#1` },
      { kind: `action`, answer: { index: null, label: null, note: `Done.` } },
    ]
    for (const over of others) await expectUntouched(sql, await scene(sql, over))
  })
})

Deno.test(`Mark done on a decision is no answer and changes nothing`, async () => {
  await withSchema(async (sql) => {
    const answer = { kind: `done` as const, index: null, label: null }
    await expectUntouched(sql, await scene(sql, { answer }))
  })
})

Deno.test(`a handoff near the cap is shortened and the section stays whole`, async () => {
  await withSchema(async (sql) => {
    const note = `Keep every word of this.`
    const made = await scene(sql, { handoff: `h`.repeat(TEXT_MAX - 10), answer: { note } })
    await apply(sql)
    const { handoff } = await itemOf(sql, made.issue)
    const section = decisionSection(QUESTION, `Picked "Ship".\n\n${note}`)
    expect(handoff).toHaveLength(TEXT_MAX)
    expect(handoff.endsWith(`h\n\n${section}`)).toBe(true)
  })
})

Deno.test(`a second call changes nothing`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql, { handoff: `Next: open the PR.` })
    await apply(sql)
    const before = [await itemOf(sql, made.issue), await askOf(sql, made.askId)]
    expect(await apply(sql, LATER)).toEqual([])
    expect([await itemOf(sql, made.issue), await askOf(sql, made.askId)]).toEqual(before)
  })
})

Deno.test(`Undo of an applied answer reports undone already and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    await apply(sql)
    expect(await undoAnswer(app, made.answerId, actor)).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${made.answerId}`
    expect(answer.undone_at).toBeNull()
    expect(await sql`SELECT 1 FROM audit_events WHERE entity_id = ${made.answerId}`).toHaveLength(0)
  })
})

Deno.test(`Undo before the tick takes the answer back, so the item stays blocked`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    expect(await undoAnswer(app, made.answerId, actor)).toBe(`undone`)
    await expectUntouched(sql, made)
  })
})

Deno.test(`Undo during a pass that applies the answer waits and reports undone already`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    let undo: Promise<unknown> = Promise.resolve()
    await sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx) => {
      await applyAnswers(tx, NOW, new Set([made.issue]))
      undo = undoAnswer(app, made.answerId, actor)
      const deadline = Date.now() + 5000
      while (true) {
        const waiting = await sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%ask_answers%'`
        if (waiting.length > 0) break
        if (Date.now() > deadline) throw new Error(`Undo never waited for the pass`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    })
    expect(await undo).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${made.answerId}`
    expect(answer.undone_at).toBeNull()
  })
})

Deno.test(`Undo committed after a pass began fails that pass, so the item stays blocked`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    const pass = sql.begin(`ISOLATION LEVEL REPEATABLE READ`, async (tx) => {
      await tx`SELECT 1 FROM queue_items`
      expect(await undoAnswer(app, made.answerId, actor)).toBe(`undone`)
      await applyAnswers(tx, NOW, new Set([made.issue]))
    })
    await expect(pass).rejects.toThrow(`could not serialize access`)
    await expectUntouched(sql, made)
  })
})

Deno.test(`a paused tick queues the answered item anyway`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    const made = await scene(sql)
    const result = await tickWith(sql, githubWith(made.issue, [`p1-critical`]))
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
  })
})

Deno.test(`applying an answer tells open dashboards to read again`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const notices: string[] = []
    const listener = postgres({ ...buildPostgresOptions(requireDbConnection()), max: 1 })
    try {
      await listener.listen(ENGINE_CHANGE_CHANNEL, (payload) => void notices.push(payload))
      await scene(sql)
      await apply(sql)
      const heard = () => notices.some((payload) => JSON.parse(payload).schema === schema)
      const deadline = Date.now() + 5000
      while (!heard() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(heard()).toBe(true)
    } finally {
      await listener.end({ timeout: 5 })
    }
  })
})

Deno.test(`Now lists a run's open decision blocked on it and a GitHub ask, and hides every other ask`, async () => {
  await withSchema(async (sql, app) => {
    const listed = await scene(sql, { answer: null })
    await scene(sql, { answer: null, otherRun: true })
    await scene(sql, { answer: null, status: QueueStatus.Queued })
    await scene(sql, { answer: null, closedAt: EARLIER })
    await scene(sql, { answer: null, source: `ask:{run}` })
    const github = await scene(sql, { answer: null, source: `github:spy4x/financy#1` })
    await scene(sql, { answer: null, kind: `action` })
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.askId).sort()).toEqual([listed.askId, github.askId].sort())
    expect(rows.find((row) => row.askId === listed.askId)).toMatchObject({
      kind: `decision`,
      issue: listed.issue,
      project: `financy`,
    })
    expect((await readWaiting(app, `financy`)).rows).toHaveLength(2)
    expect((await readWaiting(app, `seed`)).rows).toHaveLength(0)
  })
})

Deno.test(`a lead's decision is listed under its issue's project, not its folder's`, async () => {
  await withSchema(async (sql, app) => {
    const made = await scene(sql, { answer: null })
    const listed = await readWaiting(app, `financy`)
    expect(listed.rows.map((row) => row.askId)).toEqual([made.askId])
    expect((await readWaiting(app, `workspace`)).rows).toEqual([])
  })
})

Deno.test(`an own decision takes a valid option and refuses an index past its options`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql, { answer: null })
    expect(await answerRow(app, { askId: made.askId, option: 2 }, actor))
      .toEqual({ outcome: `option_invalid` })
    expect(await sql`SELECT 1 FROM ask_answers WHERE ask_id = ${made.askId}`).toHaveLength(0)
    expect(await answerRow(app, { askId: made.askId, option: 1 }, actor)).toMatchObject({
      outcome: `answered`,
      answer: { option: `Wait` },
    })
  })
})

/** The fake `gh` with financy's issue `ref` open, labelled `labels`; `in-progress` is an hour old. */
function githubWith(ref: string, labels: string[]) {
  const fake = fakeGh()
  const open = sampleIssue(Number(ref.split(`#`)[1]), labels)
  fake.issues.set(FINANCY, [open])
  for (const repo of [`spy4x/dotfiles`, `spy4x/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(ref, fake.view(open, FINANCY))
  fake.labeled.set(ref, [[EARLIER.toISOString()]])
  return fake
}

/** Makes financy the focus project, so a pass plans and checks its issues. */
async function focusFinancy(sql: postgres.Sql) {
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('financy', ${FINANCY}, ${NOW}, 0)`
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES ('financy', 1, ${NOW})`
}

/** A secret scan that finds nothing. */
const clean = () => Promise.resolve(true)

const tickOn = (sql: postgres.Sql, github: GitHub) =>
  tick({ sql, github, now: () => NOW, signals: signals(), conditions: conditions(), scan: clean })

const tickWith = (sql: postgres.Sql, fake: ReturnType<typeof fakeGh>) =>
  tickOn(sql, ghCli(fake.exec))

/** The label removals `fake` was asked for. */
const removals = (fake: ReturnType<typeof fakeGh>) =>
  fake.calls.filter((call) => call[1] === `issue` && call[2] === `edit`)

/** The one removal of `needs-decision` from `ref`, as `gh` receives it. */
const removalOf = (ref: string) => {
  const [repo, n] = ref.split(`#`)
  return [`gh`, `issue`, `edit`, n, `-R`, repo, `--remove-label`, `needs-decision`]
}

const LABELLED = [`p1-critical`, `needs-decision`, `in-progress`]

/** The lines of `result` that say an answer has to wait for the next pass. */
const waits = (result: { lines: string[] } | null) =>
  result?.lines.filter((line) => line.startsWith(`decision answer waits:`))

/** Expects `made`'s item still blocked on its run and its ask still open. */
async function expectStillBlocked(sql: postgres.Sql, made: { issue: string; askId: string }) {
  expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Blocked)
  expect((await askOf(sql, made.askId)).closed_at).toBeNull()
}

Deno.test(`an answer removes needs-decision once and its item survives the pass`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, LABELLED)
    const result = await tickWith(sql, fake)
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    await expectRequeued(sql, made.issue)
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([removalOf(made.issue)])
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: made.runId,
      handoff: expect.stringContaining(`## The owner's decision`),
    })
  })
})

Deno.test(`an answer on an issue without needs-decision removes no label`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`an issue GitHub cannot show keeps its item blocked until a pass can`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, LABELLED)
    fake.failing.add(made.issue)
    expect(waits(await tickWith(sql, fake))).toEqual([
      `decision answer waits: ${made.issue}: gh issue view failed: Could not resolve to an issue`,
    ])
    expect(removals(fake)).toEqual([])
    await expectStillBlocked(sql, made)
    fake.failing.delete(made.issue)
    expect(waits(await tickWith(sql, fake))).toEqual([])
    expect(removals(fake)).toEqual([removalOf(made.issue)])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a refused label removal keeps the item blocked until a pass succeeds`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, LABELLED)
    fake.refused.add(`label ${made.issue}`)
    expect(waits(await tickWith(sql, fake))).toEqual([
      `decision answer waits: ${made.issue}: gh issue edit failed: GitHub refused the label removal`,
    ])
    await expectStillBlocked(sql, made)
    fake.refused.delete(`label ${made.issue}`)
    expect(waits(await tickWith(sql, fake))).toEqual([])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a long gh error reaches the pass as one line of at most 300 characters`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    const github = {
      ...ghCli(fakeGh().exec),
      viewIssue: () => Promise.reject(new Error(`bad\ngateway `.repeat(100))),
    }
    const { ready, lines } = await readyAnswers(sql, github)
    expect(ready.size).toBe(0)
    const prefix = `decision answer waits: ${made.issue}: `
    expect(lines).toEqual([`${prefix}${`bad gateway `.repeat(100).slice(0, 300)}`])
  })
})

Deno.test(`an answer undone before the pass removes no label and stays blocked`, async () => {
  await withSchema(async (sql, app) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    expect(await undoAnswer(app, made.answerId, await operator(sql))).toBe(`undone`)
    const fake = githubWith(made.issue, LABELLED)
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([])
    await expectStillBlocked(sql, made)
  })
})

Deno.test(`an answer that arrives after the labels were read waits for the next pass`, async () => {
  await withSchema(async (sql, app) => {
    await focusFinancy(sql)
    const first = await scene(sql)
    const late = await scene(sql, { answer: null })
    const actor = await operator(sql)
    const fake = githubWith(first.issue, [`p1-critical`])
    const other = githubWith(late.issue, [`p1-critical`, `needs-decision`])
    fake.issues.set(FINANCY, [...fake.issues.get(FINANCY)!, ...other.issues.get(FINANCY)!])
    fake.views.set(late.issue, other.views.get(late.issue)!)
    const github = ghCli(fake.exec)
    // The pass that posts answers reads the first issue before the label read does, so the late
    // answer arrives at the second read of it.
    let reads = 0
    const result = await tickOn(sql, {
      ...github,
      viewIssue: async (ref) => {
        if (ref === first.issue && ++reads === 2) {
          await answerRow(app, { askId: late.askId, option: 0 }, actor)
        }
        return await github.viewIssue(ref)
      },
    })
    expect(result?.lines).toContain(`decision answered: ${first.issue}`)
    expect(result?.lines).not.toContain(`decision answered: ${late.issue}`)
    expect(removals(fake)).toEqual([])
    await expectStillBlocked(sql, late)
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([removalOf(late.issue)])
    await expectRequeued(sql, late.issue)
  })
})

Deno.test(`an answered item given back keeps its place while its lead's label is on`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    await tickWith(sql, fake)
    const next = await addRun(sql)
    expect(await claimItem(sql, made.issue, next, LATER, NOW)).toBe(true)
    await giveBackItem(sql, next, NOW)
    await tickWith(sql, fake)
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: next,
      lease_until: null,
      handoff: expect.stringContaining(`## The owner's decision`),
    })
  })
})

Deno.test(`an answered item whose lease expired keeps its place and its handoff`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    await tickWith(sql, fake)
    await sql`UPDATE queue_items SET attempts = 0 WHERE issue = ${made.issue}`
    const next = await addRun(sql)
    expect(await claimItem(sql, made.issue, next, EARLIER, EARLIER)).toBe(true)
    const result = await tickWith(sql, fake)
    expect(result?.lines).toContain(`lease expired: ${made.issue}`)
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Queued,
      run_id: next,
      attempts: 1,
      handoff: expect.stringContaining(`## The owner's decision`),
    })
  })
})

Deno.test(`a later claim replaces the run a give-back kept`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    await apply(sql)
    const failed = await addRun(sql)
    await claimItem(sql, made.issue, failed, LATER, NOW)
    await giveBackItem(sql, failed, NOW)
    expect((await itemOf(sql, made.issue)).run_id).toBe(failed)
    const next = await addRun(sql)
    expect(await claimItem(sql, made.issue, next, LATER, NOW)).toBe(true)
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: next,
      lease_until: LATER,
    })
  })
})

/** Expects `issue`'s item queued first, with the owner's decision in its handoff. */
async function expectRequeued(sql: postgres.Sql, issue: string) {
  const item = await itemOf(sql, issue)
  expect(item).toMatchObject({ status: QueueStatus.Queued, rank: 0, reason: null })
  expect(item.handoff).toContain(`## The owner's decision`)
}

Deno.test(`a pass that plans nothing keeps an answered item its lead left in-progress`, async () => {
  await withSchema(async (sql, app) => {
    await focusFinancy(sql)
    const made = await scene(sql, { answer: null })
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    // The first pass saves the plan, so the pass that applies the answer has no reason to plan.
    await tickWith(sql, fake)
    await answerRow(app, { askId: made.askId, option: 0 }, await operator(sql))
    const result = await tickWith(sql, fake)
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    expect(result?.lines.filter((line) => line.startsWith(`planned `))).toEqual([])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a pass that plans again keeps an answered item its lead left in-progress`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const result = await tickWith(sql, githubWith(made.issue, [`p1-critical`, `in-progress`]))
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    expect(result?.lines.some((line) => line.startsWith(`planned 1 item(s)`))).toBe(true)
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a pass queues an answered item whose issue has no in-progress label`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const made = await scene(sql)
    const result = await tickWith(sql, githubWith(made.issue, [`p1-critical`]))
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a new run's claim replaces the run an answered item kept`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    await apply(sql)
    expect((await itemOf(sql, made.issue)).run_id).toBe(made.runId)
    const next = await addRun(sql)
    expect(await claimItem(sql, made.issue, next, LATER, NOW)).toBe(true)
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Claimed,
      run_id: next,
      lease_until: LATER,
    })
  })
})

Deno.test(`a queued item that names no run is still passed over while in-progress`, async () => {
  await withSchema(async (sql) => {
    await focusFinancy(sql)
    const ref = `${FINANCY}#${++issueNumber}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
        attempts, planned_at, updated_at)
      VALUES (${uuidV7()}, ${ref}, 'financy', 'Fix sync', 'p1', 1, ${QueueStatus.Queued},
        ${sql.array([] as string[])}, 0, ${EARLIER}, ${EARLIER})`
    await tickWith(sql, githubWith(ref, [`p1-critical`, `in-progress`]))
    expect(await itemOf(sql, ref)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
    })
  })
})

Deno.test(`the next run's brief carries the question and the answer`, async () => {
  await withSchema(async (sql, app) => {
    const made = await scene(sql, { answer: { note: `Tell the client.` } })
    await apply(sql)
    const item = await readBriefItem(app, made.issue)
    if (!item) throw new Error(`the queue row is gone`)
    const brief = leadBriefText(`The lead brief.`, item, NO_WHY, NO_FACTS)
    expect(brief).toContain(`## The owner's decision`)
    expect(brief).toContain(`> Ship v2?`)
    expect(brief).toContain(`> Picked "Ship".\n>\n> Tell the client.`)
  })
})
