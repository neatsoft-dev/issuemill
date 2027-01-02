import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { UserRole } from "@domain/identity"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type AnswerActor, answerRow, recordAsk, undoAnswer } from "@server/engine-asks/+lib.ts"
import { ENGINE_CHANGE_CHANNEL } from "@server/engine-events/change-notify.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import {
  applyAnswers,
  applyDone,
  applyEvidence,
  claimItem,
  decisionSection,
  doneSection,
  dryTick,
  evidenceSection,
  fromOldQueue,
  ghCli,
  type GitHub,
  giveBackItem,
  leadBriefText,
  NO_WHY,
  QueueStatus,
  readBriefItem,
  readyAnswers,
  TEXT_MAX,
  tick,
} from "@server/engine-queue/+lib.ts"
import { fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, NO_FACTS, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { type Run, RunStatus, storeRunAsks } from "@server/engine-runs/+lib.ts"
import { ANSWER, RUN } from "@server/engine-runs/testing/sample.ts"
import { landsFirst, undo } from "./lands-first.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * Answered decisions (docs/queue-answers.md, "Answered decisions") on a real Postgres with every
 * migration applied: which answers queue a blocked item again, what the next run's handoff holds,
 * and what Undo and Now do around that. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe
 * in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-19T10:00:00.000Z`)
const EARLIER = new Date(`2026-11-19T09:00:00.000Z`)
const LATER = new Date(`2026-11-19T11:00:00.000Z`)
const SHOP = `acme/shop`
/** A lead from before the starter used the issue checkout. Its folder gives no project. */
const LEAD_CWD = `/home/u/sync/code`
const QUESTION = `Ship v2?`
const OPTIONS = [{ label: `Ship`, detail: `today` }, { label: `Wait`, detail: `a week` }]

/** Runs `body` on a reset schema: `sql` as the tick connects, `app` as the API does (camel). */
const { withSchema } = migratedSchema({
  max: 4,
  appMax: 4,
  seed: async (sql) => {
    // Checks that just ran, so a pass does not repeat them on the fake `gh`.
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES ('acme/shop', ${NOW})`
  },
})

/** A signed-in operator, as the audit rows name one. */
async function operator(sql: postgres.Sql): Promise<AnswerActor> {
  const [{ id }] = await sql<{ id: number }[]>`
    WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
    INSERT INTO users (id, first_name, last_name, role)
    SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id`
  return { userId: id, requestId: null }
}

/** A finished lead run of the new engine. Returns its id. */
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
  const stored = await storeRunAsks(sql, run, EARLIER)
  if (stored.length !== 1) throw new Error(`expected one recorded decision, got ${stored.length}`)
  return stored[0].id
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
  const issue = `acme/shop#${++issueNumber}`
  const status = over.status ?? QueueStatus.Blocked
  const lease = status === QueueStatus.Claimed ? LATER : null
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      waits_on, run_id, lease_until, handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'Fix sync', 'p1', 4, ${status}, ${QUESTION},
      ${[`acme/shop#900`]}::text[], ${itemRun}, ${lease}, ${over.handoff ?? null}, 1,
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
      { source: `github:acme/shop#1` },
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
    expect(await undoAnswer(app, made.answerId, actor, null)).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${made.answerId}`
    expect(answer.undone_at).toBeNull()
    expect(await sql`SELECT 1 FROM audit_events WHERE entity_id = ${made.answerId}`).toHaveLength(0)
  })
})

Deno.test(`Undo before the tick takes the answer back, so the item stays blocked`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    expect(await undoAnswer(app, made.answerId, actor, null)).toBe(`undone`)
    await expectUntouched(sql, made)
  })
})

Deno.test(`Undo during a pass that applies the answer waits and reports undone already`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql)
    let undo: Promise<unknown> = Promise.resolve()
    await sql.begin(async (tx) => {
      await applyAnswers(tx, NOW, new Set([made.issue]))
      undo = undoAnswer(app, made.answerId, actor, null)
      const deadline = Date.now() + 5000
      while (true) {
        const waiting = await sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND application_name = current_setting('application_name')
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

Deno.test(`an answer undone while a pass applies it leaves the item blocked and the pass going`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    const other = await scene(sql)
    expect(await landsFirst(sql, (tx) => undo(tx, made.answerId), () => apply(sql)))
      .toEqual([`decision answered: ${other.issue}`])
    await expectUntouched(sql, made)
  })
})

Deno.test(`an answer applied by a pass that then fails stays applied, once`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, [`p1-critical`])
    const broken = { ...ghCli(fake.exec), listIssues: () => Promise.reject(new Error(`gh is out`)) }
    await expect(tickOn(sql, broken)).rejects.toThrow(`gh is out`)
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    const { handoff } = await itemOf(sql, made.issue)
    const next = await tickWith(sql, fake)
    expect(next?.lines).not.toContain(`decision answered: ${made.issue}`)
    expect((await itemOf(sql, made.issue)).handoff).toBe(handoff)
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
    const listener = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      max: 1,
    })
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

Deno.test(`Now lists a run's open decision blocked on it, a run's open action, a GitHub ask and a run's engine:ask ask, and hides every other ask`, async () => {
  await withSchema(async (sql, app) => {
    const listed = await scene(sql, { answer: null })
    await scene(sql, { answer: null, otherRun: true })
    await scene(sql, { answer: null, status: QueueStatus.Queued })
    await scene(sql, { answer: null, closedAt: EARLIER })
    const fromRun = await scene(sql, { answer: null, source: `ask:{run}` })
    const github = await scene(sql, { answer: null, source: `github:acme/shop#1` })
    const action = await scene(sql, { answer: null, kind: `action` })
    await scene(sql, { answer: null, kind: `action`, closedAt: EARLIER })
    // The item Now reads as blocked on the action's run: the action stands for it.
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, reason, run_id,
        planned_at, updated_at)
      VALUES (${action.issue}, 'Fix sync', 'p1', 4, 'blocked', ${QUESTION}, ${action.runId},
        ${EARLIER}, ${EARLIER})`
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.askId).sort()).toEqual(
      [listed.askId, fromRun.askId, github.askId, action.askId].sort(),
    )
    expect(rows.find((row) => row.askId === listed.askId)).toMatchObject({
      kind: `decision`,
      issue: listed.issue,
      project: `shop`,
    })
    expect(rows.find((row) => row.askId === action.askId)).toMatchObject({
      kind: `action`,
      issue: action.issue,
    })
    expect((await readWaiting(app, `shop`)).rows).toHaveLength(4)
    expect((await readWaiting(app, `seed`)).rows).toHaveLength(0)
  })
})

/** Takes `shop` out of shadow mode, so Now reads its blocked items from `queue_items`. */
const liveShop = (sql: postgres.Sql) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', FALSE, ${NOW})`

Deno.test(`Now keeps a blocked item listed beside its run's engine:ask decision`, async () => {
  await withSchema(async (sql, app) => {
    await liveShop(sql)
    const made = await scene(sql, { answer: null, source: `ask:{run}` })
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => [row.kind, row.issue, row.askId])).toEqual([
      [`decision`, made.issue, made.askId],
      [`blocked`, made.issue, null],
    ])
  })
})

Deno.test(`Mark done on the one listed copy of a run's action releases its item`, async () => {
  await withSchema(async (sql, app) => {
    await liveShop(sql)
    const made = await scene(sql, { answer: null, kind: `action` })
    const copy = await recordAsk(sql, new Date(`2026-11-19T08:00:00.000Z`), {
      project: `shop`,
      issue: made.issue,
      runId: made.runId,
      source: `ask:${made.runId}`,
      kind: `action`,
      question: QUESTION,
      options: [],
      context: `CI is green`,
    })
    expect(copy).not.toBeNull()
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => row.kind)).toEqual([`action`])
    const answered = await answerRow(app, { askId: rows[0].askId! }, await operator(sql), null)
    expect(answered.outcome).toBe(`answered`)
    await markDone(sql)
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
  })
})

Deno.test(`a lead's decision is listed under its issue's project, not its folder's`, async () => {
  await withSchema(async (sql, app) => {
    const made = await scene(sql, { answer: null })
    const listed = await readWaiting(app, `shop`)
    expect(listed.rows.map((row) => row.askId)).toEqual([made.askId])
    expect((await readWaiting(app, `workspace`)).rows).toEqual([])
  })
})

Deno.test(`an own decision takes a valid option and refuses an index past its options`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await scene(sql, { answer: null })
    expect(await answerRow(app, { askId: made.askId, option: 2 }, actor, null))
      .toEqual({ outcome: `option_invalid` })
    expect(await sql`SELECT 1 FROM ask_answers WHERE ask_id = ${made.askId}`).toHaveLength(0)
    expect(await answerRow(app, { askId: made.askId, option: 1 }, actor, null)).toMatchObject({
      outcome: `answered`,
      answer: { option: `Wait` },
    })
  })
})

/** The fake `gh` with shop's issue `ref` open, labelled `labels`; `in-progress` is an hour old. */
function githubWith(ref: string, labels: string[]) {
  const fake = fakeGh()
  const at = EARLIER.toISOString()
  const open = {
    ...sampleIssue(Number(ref.split(`#`)[1]), labels),
    createdAt: at,
    updatedAt: at,
  }
  fake.issues.set(SHOP, [open])
  for (const repo of [`acme/dotfiles`, `acme/ringmaster`]) fake.issues.set(repo, [])
  fake.views.set(ref, fake.view(open, SHOP))
  fake.labeled.set(ref, [[at]])
  return fake
}

/** Makes shop the focus project, so a pass plans and checks its issues. */
async function focusShop(sql: postgres.Sql) {
  await sql`INSERT INTO engine_projects (name, repo, added_at, position)
    VALUES ('shop', ${SHOP}, ${NOW}, 0)`
  await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'acme/shop')`
  await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
    VALUES ('shop', 1, ${NOW})`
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

/** The one removal of `label` from `ref`, as `gh` receives it. */
const removalOf = (ref: string, label = `needs-decision`) => {
  const [repo, n] = ref.split(`#`)
  return [`gh`, `issue`, `edit`, n, `-R`, repo, `--remove-label`, label]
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

for (const casing of [`matching`, `mixed`]) {
  Deno.test(`a run answer waits for a session decision with ${casing} repo casing`, async () => {
    await withSchema(async (sql) => {
      await focusShop(sql)
      const made = await scene(sql)
      const sibling = uuidV7()
      const issue = casing === `mixed` ? made.issue.toUpperCase() : made.issue
      await sql`INSERT INTO asks (id, project, issue, source, kind, question, created_at)
        VALUES (${sibling}, 'shop', ${issue}, ${`ask:${sibling}`}, 'decision', 'When?', ${EARLIER})`
      const fake = githubWith(made.issue, LABELLED)
      // Both spellings share one issue and its labels on GitHub.
      const github = ghCli((args, options) =>
        fake.exec(args.map((arg) => arg === SHOP.toUpperCase() ? SHOP : arg), options)
      )
      await tickOn(sql, github)
      await expectStillBlocked(sql, made)
      expect(removals(fake)).toEqual([])

      await sql`INSERT INTO ask_answers (id, ask_id, kind, note, answered_by, answered_at)
        VALUES (${uuidV7()}, ${sibling}, 'answer', 'Today', 1, ${NOW})`
      await tickOn(sql, github)
      await expectRequeued(sql, made.issue)
      expect(removals(fake)).toEqual([removalOf(made.issue)])
    })
  })
}

Deno.test(`a run answer waits without a label while a sibling answer can be undone or was undone`, async () => {
  await withSchema(async (sql) => {
    const made = await scene(sql)
    const sibling = uuidV7()
    await sql`INSERT INTO engine_asks (id, project, issue, source, kind, question, created_at)
      VALUES (${sibling}, 'shop', ${made.issue}, 'old:ask', 'question', 'When?', ${EARLIER})`
    await sql`INSERT INTO ask_answers (id, ask_id, kind, note, answered_by, answered_at)
      VALUES (${uuidV7()}, ${sibling}, 'answer', 'Today', 1, ${NOW})`
    const github = ghCli(githubWith(made.issue, []).exec)
    expect((await readyAnswers(sql, github)).ready.size).toBe(0)
    await sql`UPDATE ask_answers SET undone_at = ${LATER} WHERE ask_id = ${sibling}`
    expect((await readyAnswers(sql, github)).ready.size).toBe(0)
  })
})

Deno.test(`an answer removes needs-decision once and its item survives the pass`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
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
    await focusShop(sql)
    const made = await scene(sql)
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`an issue GitHub cannot show keeps its item blocked until a pass can`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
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
    await focusShop(sql)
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
    await focusShop(sql)
    const made = await scene(sql)
    expect(await undoAnswer(app, made.answerId, await operator(sql), null)).toBe(`undone`)
    const fake = githubWith(made.issue, LABELLED)
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([])
    await expectStillBlocked(sql, made)
  })
})

Deno.test(`an answer that arrives after the labels were read waits for the next pass`, async () => {
  await withSchema(async (sql, app) => {
    await focusShop(sql)
    const first = await scene(sql)
    const late = await scene(sql, { answer: null })
    const actor = await operator(sql)
    const fake = githubWith(first.issue, [`p1-critical`])
    const other = githubWith(late.issue, [`p1-critical`, `needs-decision`])
    fake.issues.set(SHOP, [...fake.issues.get(SHOP)!, ...other.issues.get(SHOP)!])
    fake.views.set(late.issue, other.views.get(late.issue)!)
    const github = ghCli(fake.exec)
    // The pass that posts answers reads the first issue before the label read does, so the late
    // answer arrives at the second read of it.
    let reads = 0
    const result = await tickOn(sql, {
      ...github,
      viewIssue: async (ref) => {
        if (ref === first.issue && ++reads === 2) {
          await answerRow(app, { askId: late.askId, option: 0 }, actor, null)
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
    await focusShop(sql)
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
    await focusShop(sql)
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
    await focusShop(sql)
    const made = await scene(sql, { answer: null })
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    // The first pass saves the plan, so the pass that applies the answer has no reason to plan.
    await tickWith(sql, fake)
    await answerRow(app, { askId: made.askId, option: 0 }, await operator(sql), null)
    const result = await tickWith(sql, fake)
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    expect(result?.lines.filter((line) => line.startsWith(`planned `))).toEqual([])
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a pass that plans again keeps an answered item its lead left in-progress`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await scene(sql)
    const result = await tickWith(sql, githubWith(made.issue, [`p1-critical`, `in-progress`]))
    expect(result?.lines).toContain(`decision answered: ${made.issue}`)
    expect(result?.lines.some((line) => line.startsWith(`planned 1 item(s)`))).toBe(true)
    await expectRequeued(sql, made.issue)
  })
})

Deno.test(`a pass queues an answered item whose issue has no in-progress label`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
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
    await focusShop(sql)
    const ref = `${SHOP}#${++issueNumber}`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
        attempts, planned_at, updated_at)
      VALUES (${uuidV7()}, ${ref}, 'shop', 'Fix sync', 'p1', 1, ${QueueStatus.Queued},
        ${[] as string[]}::text[], 0, ${EARLIER}, ${EARLIER})`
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

/** The reason a blocked item without an ask gives (docs/queue-review.md, "Marked done"). */
const BLOCK_REASON = `Needs the owner's deploy key`

/** What {@link blockedDone} lays over a blocked item and the owner's Mark done of it. */
interface BlockedDoneOver {
  status?: QueueStatus
  /** When the item was last changed; the Mark done names {@link EARLIER}. */
  updatedAt?: Date
  handoff?: string | null
  note?: string | null
  undoneAt?: Date | null
  /** The item names no run, as every blocked item of the live queue does. */
  noRun?: boolean
  /** The item's reason now; the Mark done saw {@link BLOCK_REASON}. */
  reason?: string
  /** The reason the Mark done stored; `null` when the item had none. */
  answerReason?: string | null
}

/** Adds a blocked item of its own run and the owner's Mark done of it; answers their ids. */
async function blockedDone(sql: postgres.Sql, over: BlockedDoneOver = {}) {
  const runId = over.noRun ? null : await addRun(sql)
  const issue = `acme/shop#${++issueNumber}`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      waits_on, run_id, lease_until, handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'Fix sync', 'p1', 4,
      ${over.status ?? QueueStatus.Blocked}, ${over.reason ?? BLOCK_REASON},
      ${[`acme/shop#900`]}::text[], ${runId}, null, ${over.handoff ?? null}, 1,
      ${EARLIER}, ${over.updatedAt ?? EARLIER})`
  const answerId = uuidV7()
  await sql`INSERT INTO ask_answers (id, issue, blocked_since, blocked_reason, kind, note,
      answered_by, answered_at, undone_at)
    VALUES (${answerId}, ${issue}, ${EARLIER},
      ${over.answerReason === undefined ? BLOCK_REASON : over.answerReason}, 'done',
      ${over.note === undefined ? `Key added.` : over.note}, 1, ${EARLIER},
      ${over.undoneAt ?? null})`
  return { runId, issue, answerId }
}

/** A run's open action ask, its item, and the owner's Mark done of it. */
const actionDone = (sql: postgres.Sql, over: SceneOver = {}) =>
  scene(sql, {
    kind: `action`,
    answer: { kind: `done`, index: null, label: null, note: `Deployed.` },
    ...over,
  })

/**
 * Applies the live Mark done answers in a transaction of its own, as of `at`, with every issue
 * ready, as a pass whose `gh` calls all worked does; answers its lines.
 */
const markDone = (sql: postgres.Sql, at = NOW) =>
  sql.begin(async (tx) => {
    const rows = await tx<{ issue: string }[]>`SELECT issue FROM queue_items`
    return await applyDone(tx, at, new Set(rows.map(({ issue }) => issue)))
  })

const appliedAt = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT applied_at FROM ask_answers WHERE id = ${id}`)[0].applied_at

/** Applies Mark done answers and expects `made`'s item and answer to stay as they were. */
async function expectDoneUntouched(sql: postgres.Sql, made: { issue: string; answerId: string }) {
  const before = await itemOf(sql, made.issue)
  expect(await markDone(sql)).toEqual([])
  expect(await itemOf(sql, made.issue)).toEqual(before)
  expect(await appliedAt(sql, made.answerId)).toBeNull()
}

Deno.test(`Mark done of a blocked item queues it at rank 0 with the reason and the note`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedDone(sql, { handoff: `Next: open the PR.` })
    expect(await markDone(sql)).toEqual([`done applied: ${made.issue}`])
    expect(await itemOf(sql, made.issue)).toEqual({
      status: QueueStatus.Queued,
      rank: 0,
      reason: null,
      waits_on: [],
      run_id: made.runId,
      lease_until: null,
      handoff: [
        `Next: open the PR.`,
        `## The owner marked this done`,
        `What was asked:`,
        `> Needs the owner's deploy key`,
        `Note:`,
        `> Key added.`,
      ].join(`\n\n`),
      attempts: 1,
      updated_at: NOW,
    })
    expect(await appliedAt(sql, made.answerId)).toEqual(NOW)
  })
})

Deno.test(`Mark done without a note leaves the note out of the section`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedDone(sql, { note: null })
    await markDone(sql)
    expect((await itemOf(sql, made.issue)).handoff).toBe(doneSection(BLOCK_REASON, null))
    expect(doneSection(BLOCK_REASON, null)).not.toContain(`Note:`)
    expect(doneSection(null, null)).toBe(`## The owner marked this done`)
  })
})

Deno.test(`Mark done of an item blocked again for another reason changes nothing`, async () => {
  await withSchema(async (sql) => {
    await expectDoneUntouched(
      sql,
      await blockedDone(sql, { updatedAt: LATER, reason: `Needs the owner's review` }),
    )
  })
})

Deno.test(`Mark done of an item dated later with the same reason queues it once`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedDone(sql, { updatedAt: LATER })
    expect(await markDone(sql)).toEqual([`done applied: ${made.issue}`])
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
    expect(await appliedAt(sql, made.answerId)).toEqual(NOW)
  })
})

Deno.test(`Mark done of an item the carry-over re-stamped queues it once`, async () => {
  await withSchema(async (sql) => {
    const reason = `failed: I didn't start "x"\nnext line`
    const made = await blockedDone(sql, {
      updatedAt: LATER,
      reason: fromOldQueue({ status: `blocked`, reason }),
      answerReason: reason,
    })
    expect(await markDone(sql)).toEqual([`done applied: ${made.issue}`])
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
    expect(await appliedAt(sql, made.answerId)).toEqual(NOW)
  })
})

Deno.test(`Mark done that saw no reason leaves an item blocked at a later time blocked`, async () => {
  await withSchema(async (sql) => {
    await expectDoneUntouched(
      sql,
      await blockedDone(sql, { updatedAt: LATER, answerReason: null }),
    )
  })
})

Deno.test(`two Mark done answers for one block queue its item once and both apply`, async () => {
  await withSchema(async (sql) => {
    const old = await blockedDone(sql, { updatedAt: LATER })
    await sql`INSERT INTO ask_answers (id, issue, blocked_since, blocked_reason, kind, note,
        answered_by, answered_at)
      VALUES (${uuidV7()}, ${old.issue}, ${LATER}, ${BLOCK_REASON}, 'done', 'Again.', 1, ${NOW})`
    expect(await markDone(sql)).toEqual([`done applied: ${old.issue}`])
    expect(await sql`SELECT id FROM ask_answers WHERE applied_at IS NULL`).toEqual([])
  })
})

Deno.test(`Mark done of an item that is no longer blocked changes nothing`, async () => {
  await withSchema(async (sql) => {
    for (const status of [QueueStatus.Queued, QueueStatus.Done]) {
      await expectDoneUntouched(sql, await blockedDone(sql, { status }))
    }
  })
})

Deno.test(`an undone Mark done leaves the item blocked`, async () => {
  await withSchema(async (sql) => {
    await expectDoneUntouched(sql, await blockedDone(sql, { undoneAt: EARLIER }))
  })
})

Deno.test(`a second Mark done pass changes nothing`, async () => {
  await withSchema(async (sql) => {
    const blocked = await blockedDone(sql)
    const action = await actionDone(sql)
    await markDone(sql)
    const before = [
      await itemOf(sql, blocked.issue),
      await itemOf(sql, action.issue),
      await askOf(sql, action.askId),
    ]
    expect(await markDone(sql, LATER)).toEqual([])
    expect([
      await itemOf(sql, blocked.issue),
      await itemOf(sql, action.issue),
      await askOf(sql, action.askId),
    ]).toEqual(before)
  })
})

Deno.test(`Mark done of a run's action closes it and queues the item blocked on that run`, async () => {
  await withSchema(async (sql) => {
    const made = await actionDone(sql)
    expect(await markDone(sql)).toEqual([`done applied: ${made.issue}`])
    expect(await askOf(sql, made.askId)).toEqual({
      answer: `Marked done.\n\nDeployed.`,
      answered_at: NOW,
      closed_at: NOW,
    })
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Queued,
      rank: 0,
      reason: null,
      waits_on: [],
      run_id: made.runId,
      attempts: 1,
      handoff: doneSection(QUESTION, `Deployed.`),
    })
    expect(await appliedAt(sql, made.answerId)).toEqual(NOW)
  })
})

Deno.test(`Mark done of a run's action without a blocked item still closes the action`, async () => {
  await withSchema(async (sql) => {
    const made = await actionDone(sql, { status: QueueStatus.Queued })
    const before = await itemOf(sql, made.issue)
    expect(await markDone(sql)).toEqual([`done applied: ${made.issue}`])
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    expect(await itemOf(sql, made.issue)).toEqual(before)
  })
})

Deno.test(`Mark done of a run's action leaves an item blocked on another run blocked`, async () => {
  await withSchema(async (sql) => {
    const made = await actionDone(sql, { otherRun: true })
    const before = await itemOf(sql, made.issue)
    await markDone(sql)
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    expect(await itemOf(sql, made.issue)).toEqual(before)
  })
})

Deno.test(`Mark done of a GitHub ask or a run's decision is not applied`, async () => {
  await withSchema(async (sql) => {
    const others: SceneOver[] = [
      { source: `github:acme/shop#1` },
      { kind: `action`, source: `github:acme/shop#2` },
      { kind: `decision` },
    ]
    for (const over of others) {
      const made = await actionDone(sql, over)
      const before = [await itemOf(sql, made.issue), await askOf(sql, made.askId)]
      expect(await markDone(sql)).toEqual([])
      expect([await itemOf(sql, made.issue), await askOf(sql, made.askId)]).toEqual(before)
      expect(await appliedAt(sql, made.answerId)).toBeNull()
    }
  })
})

Deno.test(`Undo of an applied Mark done reports undone already and writes nothing`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await blockedDone(sql)
    await markDone(sql)
    expect(await undoAnswer(app, made.answerId, actor, null)).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at FROM ask_answers WHERE id = ${made.answerId}`
    expect(answer.undone_at).toBeNull()
    expect(await sql`SELECT 1 FROM audit_events WHERE entity_id = ${made.answerId}`).toHaveLength(0)
  })
})

Deno.test(`Undo during a pass that applies a Mark done waits and reports undone already`, async () => {
  await withSchema(async (sql, app) => {
    const actor = await operator(sql)
    const made = await blockedDone(sql)
    let undo: Promise<unknown> = Promise.resolve()
    await sql.begin(async (tx) => {
      await applyDone(tx, NOW, new Set([made.issue]))
      undo = undoAnswer(app, made.answerId, actor, null)
      const deadline = Date.now() + 5000
      while (true) {
        const waiting = await sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND application_name = current_setting('application_name')
            AND query LIKE '%ask_answers%'`
        if (waiting.length > 0) break
        if (Date.now() > deadline) throw new Error(`Undo never waited for the pass`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    })
    expect(await undo).toBe(`undone_already`)
    const [answer] = await sql`SELECT undone_at, applied_at FROM ask_answers
      WHERE id = ${made.answerId}`
    expect(answer).toEqual({ undone_at: null, applied_at: NOW })
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
  })
})

Deno.test(`a Mark done undone while a pass applies it leaves the item blocked and the pass going`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedDone(sql)
    const other = await blockedDone(sql)
    expect(await landsFirst(sql, (tx) => undo(tx, made.answerId), () => markDone(sql)))
      .toEqual([`done applied: ${other.issue}`])
    await expectDoneUntouched(sql, made)
  })
})

Deno.test(`a Mark done of an action undone while a pass applies it leaves its ask open`, async () => {
  await withSchema(async (sql) => {
    const made = await actionDone(sql)
    expect(await landsFirst(sql, (tx) => undo(tx, made.answerId), () => markDone(sql))).toEqual([])
    expect((await askOf(sql, made.askId)).closed_at).toBeNull()
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Blocked)
  })
})

Deno.test(`a paused tick applies a Mark done anyway`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    const made = await blockedDone(sql)
    const result = await tickWith(sql, githubWith(made.issue, [`p1-critical`]))
    expect(result?.lines).toContain(`done applied: ${made.issue}`)
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
  })
})

Deno.test(`Mark done near the handoff cap shortens the old handoff and keeps the section whole`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedDone(sql, { handoff: `h`.repeat(TEXT_MAX - 10) })
    await markDone(sql)
    const { handoff } = await itemOf(sql, made.issue)
    expect(handoff).toHaveLength(TEXT_MAX)
    expect(handoff.endsWith(`h\n\n${doneSection(BLOCK_REASON, `Key added.`)}`)).toBe(true)
  })
})

/** Expects `issue`'s item queued with the Mark done section in its handoff. */
async function expectDoneQueued(sql: postgres.Sql, issue: string) {
  expect(await itemOf(sql, issue)).toMatchObject({
    status: QueueStatus.Queued,
    handoff: expect.stringContaining(`## The owner marked this done`),
  })
}

/** A focus item that names no run, on an issue its lead left `in-progress`, and its Mark done. */
async function noRunDone(sql: postgres.Sql) {
  await focusShop(sql)
  const made = await blockedDone(sql, { noRun: true })
  return { made, fake: githubWith(made.issue, [`p1-critical`, `in-progress`]) }
}

Deno.test(`Mark done of an item with no run removes in-progress, so a paused pass and the next keep it`, async () => {
  await withSchema(async (sql) => {
    const { made, fake } = await noRunDone(sql)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    expect((await tickWith(sql, fake))?.lines).toContain(`done applied: ${made.issue}`)
    await sql`DELETE FROM engine_meta WHERE key = 'paused'`
    const next = await tickWith(sql, fake)
    expect(next?.lines.some((line) => line.startsWith(`planned `))).toBe(true)
    await expectDoneQueued(sql, made.issue)
    expect(removals(fake)).toEqual([removalOf(made.issue, `in-progress`)])
  })
})

Deno.test(`Mark done of an item with no run keeps it queued through two unpaused passes`, async () => {
  await withSchema(async (sql) => {
    const { made, fake } = await noRunDone(sql)
    expect((await tickWith(sql, fake))?.lines).toContain(`done applied: ${made.issue}`)
    await tickWith(sql, fake)
    await expectDoneQueued(sql, made.issue)
    expect(removals(fake)).toEqual([removalOf(made.issue, `in-progress`)])
  })
})

Deno.test(`Mark done of a run's action leaves its lead's in-progress label on the issue`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await actionDone(sql)
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    expect((await tickWith(sql, fake))?.lines).toContain(`done applied: ${made.issue}`)
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([])
    await expectDoneQueued(sql, made.issue)
    expect((await itemOf(sql, made.issue)).run_id).toBe(made.runId)
  })
})

Deno.test(`Mark done removes needs-decision so its item survives the pass`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedDone(sql, { noRun: true })
    const fake = githubWith(made.issue, [`p1-critical`, `needs-decision`])
    expect((await tickWith(sql, fake))?.lines).toContain(`done applied: ${made.issue}`)
    await expectDoneQueued(sql, made.issue)
    expect(removals(fake)).toEqual([removalOf(made.issue)])
  })
})

/**
 * Marks done an item with no run on an issue labelled `labels`, has GitHub refuse the label's
 * removal, and expects one waiting line, the item still blocked and the answer unapplied.
 */
async function expectRefusedRemovalWaits(sql: postgres.Sql, labels: string[]) {
  await focusShop(sql)
  const made = await blockedDone(sql, { noRun: true })
  const fake = githubWith(made.issue, labels)
  fake.refused.add(`label ${made.issue}`)
  const result = await tickWith(sql, fake)
  expect(result?.lines.filter((line) => line.startsWith(`done answer waits:`))).toEqual([
    `done answer waits: ${made.issue}: gh issue edit failed: GitHub refused the label removal`,
  ])
  expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Blocked)
  expect(await appliedAt(sql, made.answerId)).toBeNull()
}

Deno.test(`a refused needs-decision removal keeps a done item blocked and its answer unapplied`, async () => {
  await withSchema((sql) => expectRefusedRemovalWaits(sql, [`p1-critical`, `needs-decision`]))
})

Deno.test(`a refused in-progress removal keeps a done item blocked and its answer unapplied`, async () => {
  await withSchema((sql) => expectRefusedRemovalWaits(sql, [`p1-critical`, `in-progress`]))
})

Deno.test(`Mark done of a run's action with no blocked item closes it while GitHub is down`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    const made = await actionDone(sql, { status: QueueStatus.Queued })
    const down = ghCli(() => Promise.reject(new Error(`gh unreachable`)))
    expect((await tickOn(sql, down))?.lines).toContain(`done applied: ${made.issue}`)
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    expect(await appliedAt(sql, made.answerId)).toEqual(NOW)
  })
})

/** What {@link blockedEvidence} lays over a blocked item and one run's evidence for it. */
interface EvidenceOver {
  status?: QueueStatus
  /** The reason the evidence was recorded against; the item's own is {@link BLOCK_REASON}. */
  recordedReason?: string | null
  handoff?: string | null
  /** No evidence row at all. */
  none?: boolean
  /** The issue as the evidence row spells it. */
  spelled?: (issue: string) => string
}

/** Adds a blocked item with its run and an open action of that run, and a run's evidence for it. */
async function blockedEvidence(sql: postgres.Sql, over: EvidenceOver = {}) {
  const runId = await addRun(sql)
  const recorder = await addRun(sql)
  const issue = `acme/shop#${++issueNumber}`
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
      waits_on, run_id, lease_until, handoff, attempts, planned_at, updated_at)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'Fix sync', 'p1', 4,
      ${over.status ?? QueueStatus.Blocked}, ${BLOCK_REASON},
      ${[`acme/shop#900`]}::text[], ${runId}, null, ${over.handoff ?? null}, 1,
      ${EARLIER}, ${EARLIER})`
  const askId = await recordDecision(sql, runId, issue)
  await sql`UPDATE asks SET source = ${`run:${runId}`}, kind = 'action' WHERE id = ${askId}`
  const evidenceId = uuidV7()
  if (!over.none) {
    await sql`INSERT INTO queue_evidence (id, issue, run_id, reason, evidence, created_at)
      VALUES (${evidenceId}, ${(over.spelled ?? ((i: string) => i))(issue)}, ${recorder},
        ${over.recordedReason === undefined ? BLOCK_REASON : over.recordedReason},
        ${`Both servers report 19.0.`}, ${EARLIER})`
  }
  return { runId, recorder, issue, askId, evidenceId }
}

const applyProof = (sql: postgres.Sql, at = NOW) =>
  sql.begin(async (tx) => {
    const rows = await tx<{ issue: string }[]>`SELECT issue FROM queue_items`
    return await applyEvidence(tx, at, new Set(rows.map(({ issue }) => issue)))
  })

const evidenceApplied = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT applied_at FROM queue_evidence WHERE id = ${id}`)[0].applied_at

/** Applies evidence and expects `made`'s item, ask and evidence row to stay as they were. */
async function expectEvidenceUntouched(
  sql: postgres.Sql,
  made: { issue: string; askId: string; evidenceId: string },
) {
  const before = [await itemOf(sql, made.issue), await askOf(sql, made.askId)]
  expect(await applyProof(sql)).toEqual([])
  expect([await itemOf(sql, made.issue), await askOf(sql, made.askId)]).toEqual(before)
  expect(await evidenceApplied(sql, made.evidenceId)).toBeNull()
}

Deno.test(`an item blocked for another reason while a pass applies evidence stays blocked`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    const other = await blockedEvidence(sql)
    const block = (tx: postgres.TransactionSql) =>
      tx`UPDATE queue_items SET reason = 'another block' WHERE issue = ${made.issue}`
    expect(await landsFirst(sql, block, () => applyProof(sql)))
      .toEqual([`evidence applied: ${other.issue}`])
    expect(await itemOf(sql, made.issue)).toMatchObject({
      status: QueueStatus.Blocked,
      reason: `another block`,
    })
    await expectEvidenceUntouched(sql, made)
  })
})

Deno.test(`evidence queues its blocked item at rank 0 with the section, closes the run's ask`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql, { handoff: `Next: open the PR.` })
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
    expect(await itemOf(sql, made.issue)).toEqual({
      status: QueueStatus.Queued,
      rank: 0,
      reason: null,
      waits_on: [],
      run_id: made.runId,
      lease_until: null,
      handoff: `Next: open the PR.\n\n${
        evidenceSection(made.recorder, `Both servers report 19.0.`, BLOCK_REASON)
      }`,
      attempts: 1,
      updated_at: NOW,
    })
    expect(evidenceSection(made.recorder, `Both servers report 19.0.`, BLOCK_REASON)).toBe([
      `## Another run recorded this as done`,
      `Run ${made.recorder} recorded:`,
      `> Both servers report 19.0.`,
      `What was blocked:`,
      `> ${BLOCK_REASON}`,
      `Check that it holds and take the next step; never repeat the action.`,
    ].join(`\n\n`))
    expect(await askOf(sql, made.askId)).toEqual({
      answer: `Done by run ${made.recorder}.\n\nBoth servers report 19.0.`,
      answered_at: NOW,
      closed_at: NOW,
    })
    expect(await evidenceApplied(sql, made.evidenceId)).toEqual(NOW)
  })
})

Deno.test(`the section leaves out what was blocked when the item had no reason`, () => {
  expect(evidenceSection(`r1`, `ok`, null)).not.toContain(`What was blocked`)
})

Deno.test(`evidence still releases an item whose updated_at the tick moved after it was recorded`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    await sql`UPDATE queue_items SET updated_at = ${LATER} WHERE issue = ${made.issue}`
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
  })
})

Deno.test(`evidence names the issue in any case`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql, { spelled: (issue) => issue.toUpperCase() })
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
  })
})

Deno.test(`evidence for a block with another reason changes nothing`, async () => {
  await withSchema(async (sql) => {
    await expectEvidenceUntouched(sql, await blockedEvidence(sql, { recordedReason: `Old block` }))
  })
})

Deno.test(`evidence for an item that is no longer blocked changes nothing`, async () => {
  await withSchema(async (sql) => {
    for (const status of [QueueStatus.Queued, QueueStatus.Done]) {
      await expectEvidenceUntouched(sql, await blockedEvidence(sql, { status }))
    }
  })
})

Deno.test(`a blocked item without evidence stays blocked`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql, { none: true })
    const before = await itemOf(sql, made.issue)
    expect(await applyProof(sql)).toEqual([])
    expect(await itemOf(sql, made.issue)).toEqual(before)
  })
})

/** Opens an ask of `kind` of run `runId`, sourced `<prefix>:<run id>`; answers its id. */
async function openAsk(sql: postgres.Sql, runId: string, kind: string, prefix = `run`) {
  if (kind === `injection`) {
    // Legacy rows inserted before injection asks were retired.
    const id = uuidV7()
    await sql`INSERT INTO asks (id, project, source, kind, question, run_id, options, context,
        created_at)
      VALUES (${id}, 'shop', ${`${prefix}:${runId}`}, 'injection', 'A injection for the owner',
        ${runId}, '[]'::jsonb, '', ${EARLIER})`
    return id
  }
  const id = await recordAsk(sql, EARLIER, {
    project: `shop`,
    source: `${prefix}:${runId}`,
    kind,
    question: `A ${kind} for the owner`,
    issue: null,
    runId,
    options: kind === `decision` ? OPTIONS : [],
    context: ``,
  })
  if (!id) throw new Error(`the ${kind} was not recorded`)
  return id
}

const closeAsk = (sql: postgres.Sql, id: string) =>
  sql`UPDATE asks SET closed_at = ${NOW} WHERE id = ${id}`

Deno.test(`evidence never releases an item whose run has an open decision, and applies once it closed`, async () => {
  await withSchema(async (sql) => {
    // Recorded by the run's answer or with `engine:ask` inside it.
    for (const prefix of [`run`, `ask`]) {
      const made = await blockedEvidence(sql)
      await closeAsk(sql, made.askId)
      // The evidence row is there already when the ask opens.
      const askId = await openAsk(sql, made.runId, `decision`, prefix)
      await expectEvidenceUntouched(sql, { ...made, askId })
      await closeAsk(sql, askId)
      expect(await applyProof(sql, LATER)).toEqual([`evidence applied: ${made.issue}`])
      expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
      expect((await askOf(sql, askId)).answer).toBeNull()
    }
  })
})

Deno.test(`a legacy open injection ask does not hold back evidence`, async () => {
  await withSchema(async (sql) => {
    for (const prefix of [`run`, `ask`]) {
      const made = await blockedEvidence(sql)
      const askId = await openAsk(sql, made.runId, `injection`, prefix)
      expect(await applyProof(sql, LATER)).toEqual([`evidence applied: ${made.issue}`])
      expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
      expect((await askOf(sql, askId)).closed_at).toBeNull()
    }
  })
})

Deno.test(`another run's open decision does not hold the item, and evidence leaves it open`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    const askId = await openAsk(sql, made.recorder, `decision`)
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
    expect((await askOf(sql, askId)).closed_at).toBeNull()
  })
})

Deno.test(`evidence queues a blocked item that names no run`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    await sql`UPDATE queue_items SET run_id = NULL WHERE issue = ${made.issue}`
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
    expect((await askOf(sql, made.askId)).closed_at).toBeNull()
  })
})

Deno.test(`applied evidence closes the run's action only, no other kind of ask`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    const askId = await openAsk(sql, made.runId, `info`)
    expect(await applyProof(sql)).toEqual([`evidence applied: ${made.issue}`])
    expect((await askOf(sql, made.askId)).closed_at).toEqual(NOW)
    expect((await askOf(sql, askId)).closed_at).toBeNull()
  })
})

Deno.test(`a pass leaves needs-decision on an item with evidence whose decision is open`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedEvidence(sql)
    await openAsk(sql, made.runId, `decision`)
    const fake = githubWith(made.issue, LABELLED)
    const lines = (await tickWith(sql, fake))?.lines ?? []
    expect(removals(fake)).toEqual([])
    expect(lines.filter((line) => line.startsWith(`evidence`))).toEqual([])
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Blocked)
    expect(await evidenceApplied(sql, made.evidenceId)).toBeNull()
  })
})

Deno.test(`a second evidence pass changes nothing`, async () => {
  await withSchema(async (sql) => {
    const made = await blockedEvidence(sql)
    await applyProof(sql)
    const before = [await itemOf(sql, made.issue), await askOf(sql, made.askId)]
    expect(await applyProof(sql, LATER)).toEqual([])
    expect([await itemOf(sql, made.issue), await askOf(sql, made.askId)]).toEqual(before)
    expect(await evidenceApplied(sql, made.evidenceId)).toEqual(NOW)
  })
})

Deno.test(`a pass releases a blocked item on evidence and removes its labels`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedEvidence(sql)
    const fake = githubWith(made.issue, LABELLED)
    expect((await tickWith(sql, fake))?.lines).toContain(`evidence applied: ${made.issue}`)
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Queued)
    expect(removals(fake)).toEqual([removalOf(made.issue)])
    const again = await tickWith(sql, fake)
    expect(again?.lines.filter((line) => line.startsWith(`evidence`))).toEqual([])
  })
})

Deno.test(`a refused label removal keeps an item with evidence blocked and says so`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedEvidence(sql)
    const fake = githubWith(made.issue, LABELLED)
    fake.refused.add(`label ${made.issue}`)
    expect((await tickWith(sql, fake))?.lines).toContain(
      `evidence answer waits: ${made.issue}: gh issue edit failed: GitHub refused the label removal`,
    )
    expect((await itemOf(sql, made.issue)).status).toBe(QueueStatus.Blocked)
    expect(await evidenceApplied(sql, made.evidenceId)).toBeNull()
  })
})

Deno.test(`a pass takes in-progress off an item with evidence that names no run`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedEvidence(sql)
    await sql`UPDATE queue_items SET run_id = NULL WHERE issue = ${made.issue}`
    const fake = githubWith(made.issue, [`p1-critical`, `in-progress`])
    await tickWith(sql, fake)
    expect(removals(fake)).toEqual([removalOf(made.issue, `in-progress`)])
  })
})

Deno.test(`a dry pass leaves evidence unapplied`, async () => {
  await withSchema(async (sql) => {
    await focusShop(sql)
    const made = await blockedEvidence(sql)
    await dryTick({
      sql,
      github: ghCli(githubWith(made.issue, LABELLED).exec),
      now: () => NOW,
      signals: signals(),
      conditions: conditions(),
      scan: clean,
    })
    expect(await evidenceApplied(sql, made.evidenceId)).toBeNull()
  })
})
