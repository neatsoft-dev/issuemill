import "@server/engine-settings/testing.ts"
import type postgres from "postgres"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { BLOCKED_REASON } from "@domain/engine"
import { fromOldQueue } from "@server/engine-queue/+lib.ts"
import {
  type AnswerRecord,
  type AskRecord,
  type BlockedRecord,
  firstPushAt,
  readAnswers,
  waitingRows,
} from "./waiting.ts"

const RUN = `01900000-0000-7000-8000-000000000001`
const OTHER_RUN = `01900000-0000-7000-8000-000000000002`
const at = (hour: number) => new Date(Date.UTC(2026, 10, 12, hour))

const ASK = `01900000-0000-7000-8000-0000000000a1`

const ask = (over: Partial<AskRecord> = {}): AskRecord => ({
  id: ASK,
  project: `seed`,
  issue: `spy4x/seed#1`,
  runId: RUN,
  kind: `decision`,
  question: `Which way?`,
  options: [{ label: `A`, detail: `` }],
  context: `Some context`,
  url: null,
  source: `run:${RUN}`,
  createdAt: at(2),
  ...over,
})

const blocked = (over: Partial<BlockedRecord> = {}): BlockedRecord => ({
  issue: `acme/shop#7`,
  title: `Fix sync`,
  reason: null,
  runId: OTHER_RUN,
  blockedAt: at(1),
  ...over,
})

describe(`waitingRows`, () => {
  it(`leaves failed checks and unanswered failures to agents, keeping real approvals`, () => {
    const repeated = `Which change should resolve the repeated review finding on #8?`
    const approval = `Approve the pipeline for #9`
    const required = `Approve the CI run for acme/shop#8`
    const unapproved = `Get approval for acme/shop#14 at aaaaaaa`
    const rows = waitingRows([
      ask({ kind: `no-green-check` }),
      ask({ kind: `no-green-check`, question: required }),
      ask({ kind: `no-green-check`, question: unapproved }),
      ask({ kind: `gate-failed` }),
      ask({ kind: `gate-failed`, question: repeated }),
      ask({ kind: `action`, question: approval }),
    ], [blocked({ reason: `failed: no answer` }), blocked({ reason: `timeout: no answer` })])
    expect(rows.map((row) => row.title)).toEqual([required, unapproved, repeated, approval])
  })

  it(`groups copies of a manual request across runs without losing distinct actions`, () => {
    const issue = `spy4x/seed#1`
    const manual = ask({ kind: `manual`, runId: null, question: `Upload a recording` })
    const action = ask({ kind: `action`, question: `Sign in` })
    const rows = waitingRows([
      manual,
      { ...manual, kind: `action`, runId: OTHER_RUN },
      action,
      { ...action, runId: OTHER_RUN },
      { ...action, issue: `spy4x/seed#2` },
    ], [blocked({ issue, title: manual.question, runId: null })])
    expect(rows.map((row) => [row.kind, row.issue])).toEqual([
      [`manual`, manual.issue],
      [`action`, manual.issue],
      [`action`, `spy4x/seed#2`],
    ])
  })

  it(`keeps a changed blocker or separate approval under the same manual issue title`, () => {
    const manual = ask({ kind: `manual`, question: `Release`, context: `Upload build` })
    const rows = waitingRows([
      manual,
      { ...manual, kind: `action`, context: `Approve pipeline` },
    ], [blocked({ issue: `spy4x/seed#1`, title: `Release`, reason: `Sign in` })])
    expect(rows.map((row) => row.reason)).toEqual([`Sign in`, `Upload build`, `Approve pipeline`])
  })

  it(`keeps outside items and design approvals even with an exact disposition`, () => {
    const options = [{ label: `Approve`, detail: `` }]
    const rows = waitingRows([ask({ kind: `outside` }), ask({ options })], [], [], [], [
      {
        project: `seed`,
        key: `ask:${ASK}`,
        whileStopped: false,
        request: [`outside`, `spy4x/seed#1`, RUN, `Which way?`, `Some context`, ``, []],
      },
      {
        project: `seed`,
        key: `ask:${ASK}`,
        whileStopped: false,
        request: [`decision`, `spy4x/seed#1`, RUN, `Which way?`, ``, `Some context`, [[
          `Approve`,
          ``,
        ]]],
      },
    ])
    expect(rows.map((row) => row.kind)).toEqual([`outside`, `decision`])
  })

  it(`lists asks and blocked items oldest first`, () => {
    const rows = waitingRows([ask()], [blocked()])
    expect(rows.map((row) => [row.kind, row.since])).toEqual([
      [`blocked`, at(1).toISOString()],
      [`decision`, at(2).toISOString()],
    ])
  })

  it(`gives a blocked item without a reason the default one and its issue's project`, () => {
    const [row] = waitingRows([], [blocked()])
    expect(row).toMatchObject({
      project: `shop`,
      reason: BLOCKED_REASON,
      ask: false,
      url: null,
    })
  })

  it(`leaves out a decision whose options are not valid, but keeps a question's`, () => {
    const rows = waitingRows([
      ask({ options: [] }),
      ask({ kind: `question`, options: `nonsense`, context: `Why?` }),
    ], [])
    expect(rows.map((row) => [row.kind, row.reason])).toEqual([[`question`, `Why?`]])
  })

  it(`hides a blocked item whose run asked a decision or an action, not a question`, () => {
    expect(waitingRows([ask()], [blocked({ runId: RUN })]).map((row) => row.kind))
      .toEqual([`decision`])
    expect(waitingRows([ask({ kind: `action` })], [blocked({ runId: RUN })]).length).toBe(1)
    expect(
      waitingRows([ask({ kind: `question` })], [blocked({ runId: RUN })]).map((row) => row.kind),
    ).toEqual([`blocked`, `question`])
  })

  it(`keeps a blocked item listed beside its run's engine:ask decision or action`, () => {
    for (const kind of [`decision`, `action`]) {
      const rows = waitingRows(
        [ask({ kind, source: `ask:${RUN}` })],
        [blocked({ runId: RUN })],
      )
      expect(rows.map((row) => row.kind)).toEqual([`blocked`, kind])
    }
  })

  it(`hides a blocked item whose run has an own and an engine:ask action, listing both`, () => {
    const rows = waitingRows([
      ask({ kind: `action`, question: `Rotate the key`, source: `ask:${RUN}` }),
      ask({ kind: `action`, question: `Sign in`, createdAt: at(3) }),
    ], [blocked({ runId: RUN })])
    expect(rows.map((row) => row.title)).toEqual([`Rotate the key`, `Sign in`])
  })

  /** An open action of `runId`, raised at `hour` by `source`; its id ends in `id`. */
  const action = (id: string, hour: number, source: string, runId: string | null = RUN) =>
    ask({ id, kind: `action`, runId, source, createdAt: at(hour) })
  /** The asks listed when `copies` of one action wait and `held` names the blocked item's run. */
  const kept = (copies: AskRecord[], held: string | null = null) =>
    waitingRows(copies, held === null ? [] : [blocked({ runId: held })])
      .flatMap((row) => row.askId ?? [])

  it(`keeps a run's own action over an older engine:ask copy of the same run`, () => {
    expect(kept([action(`ask`, 2, `ask:${RUN}`), action(`own`, 3, `run:${RUN}`)]))
      .toEqual([`own`])
  })

  it(`keeps a run's own action over a newer engine:ask copy`, () => {
    expect(kept([action(`own`, 2, `run:${RUN}`), action(`ask`, 3, `ask:${RUN}`)]))
      .toEqual([`own`])
  })

  it(`keeps a run's own action over an older session copy`, () => {
    expect(kept([action(`session`, 2, `ask:session`, null), action(`own`, 3, `run:${RUN}`)]))
      .toEqual([`own`])
  })

  it(`keeps the older of two engine:ask copies`, () => {
    expect(kept([action(`old`, 2, `ask:session`, null), action(`new`, 3, `ask:${RUN}`)]))
      .toEqual([`old`])
  })

  it(`keeps the own action of the run that holds the blocked item`, () => {
    expect(kept([
      action(`a`, 2, `run:${RUN}`),
      action(`b`, 3, `run:${OTHER_RUN}`, OTHER_RUN),
    ], OTHER_RUN)).toEqual([`b`])
  })

  it(`keeps the older of two own actions when neither run holds a blocked item`, () => {
    expect(kept([action(`a`, 2, `run:${RUN}`), action(`b`, 3, `run:${OTHER_RUN}`, OTHER_RUN)]))
      .toEqual([`a`])
  })

  it(`does not let an invalid decision hide its blocked item`, () => {
    expect(waitingRows([ask({ options: [] })], [blocked({ runId: RUN })]).map((row) => row.kind))
      .toEqual([`blocked`])
  })

  it(`shows a decision's reason as empty and another ask's context as its reason`, () => {
    const [decision, action] = waitingRows([ask(), ask({ kind: `action`, createdAt: at(3) })], [])
    expect([decision.reason, action.reason]).toEqual([``, `Some context`])
  })

  it(`gives a decision its options and context, and every other row none`, () => {
    const options = [{ label: `A`, detail: `the quick way` }, { label: `B`, detail: `` }]
    const rows = waitingRows(
      [ask({ options }), ask({ kind: `action`, createdAt: at(3) })],
      [blocked({ blockedAt: at(4) })],
    )
    expect(rows.map((row) => [row.kind, row.options, row.context])).toEqual([
      [`decision`, options, `Some context`],
      [`action`, [], ``],
      [`blocked`, [], ``],
    ])
  })

  it(`gives a GitHub question its valid parsed options and keeps its context as the reason`, () => {
    const options = [{ label: `MIT`, detail: `` }, { label: `AGPL`, detail: `` }]
    const rows = waitingRows([
      ask({ kind: `question`, options, context: `Pick one.` }),
      ask({ kind: `question`, options: [{ label: 7 }], createdAt: at(3) }),
      ask({ kind: `action`, options, createdAt: at(4) }),
    ], [])
    expect(rows.map((row) => [row.kind, row.options, row.reason])).toEqual([
      [`question`, options, `Pick one.`],
      [`question`, [], `Some context`],
      [`action`, [], `Some context`],
    ])
  })

  it(`passes on only the label and detail of a decision's untrusted options`, () => {
    const [row] = waitingRows([
      ask({ options: [{ label: `A`, detail: ``, html: `<script>`, extra: { deep: 1 } }] }),
    ], [])
    expect(row.options).toEqual([{ label: `A`, detail: `` }])
  })

  it(`dates a blocked row and its push from the time its block began`, () => {
    const pushes = [{ runId: RUN, at: at(2) }, { runId: RUN, at: at(5) }]
    // The queue row was written again after the block began.
    const item = { ...blocked({ blockedAt: at(4), runId: RUN }), updatedAt: at(9) }
    const [row] = waitingRows([], [item], pushes)
    expect([row.since, row.pushedAt]).toEqual([at(4).toISOString(), at(5).toISOString()])
  })

  it(`keeps asks before blocked items of the same moment`, () => {
    const rows = waitingRows([ask({ createdAt: at(1) })], [blocked({ blockedAt: at(1) })])
    expect(rows.map((row) => row.ask)).toEqual([true, false])
  })
})

describe(`waitingRows answers`, () => {
  const answer = (over: Partial<AnswerRecord> = {}): AnswerRecord => ({
    id: `01900000-0000-7000-8000-0000000000b1`,
    askId: null,
    issue: null,
    blockedSince: null,
    blockedReason: null,
    kind: `done`,
    option: null,
    note: null,
    at: at(5),
    ...over,
  })

  it(`keeps an answer available for Undo even on a technical alert`, () => {
    const [row] = waitingRows([ask({ kind: `gate-failed` })], [], [], [answer({ askId: ASK })])
    expect(row.answer?.kind).toBe(`done`)
  })

  it(`addresses an ask by its id and a blocked item by nothing but its issue and since`, () => {
    const rows = waitingRows([ask()], [blocked()])
    expect(rows.map((row) => [row.kind, row.askId, row.issue, row.answer])).toEqual([
      [`blocked`, null, `acme/shop#7`, null],
      [`decision`, ASK, `spy4x/seed#1`, null],
    ])
  })

  it(`gives an ask its answer by the ask's id and keeps it listed`, () => {
    const [row] = waitingRows([ask()], [], [], [
      answer({ askId: ASK, kind: `answer`, option: `A`, note: `go` }),
    ])
    expect(row.answer).toEqual({
      id: `01900000-0000-7000-8000-0000000000b1`,
      kind: `answer`,
      option: `A`,
      note: `go`,
      at: at(5).toISOString(),
    })
    expect(waitingRows([ask()], [], [], [answer({ askId: OTHER_RUN })])[0].answer).toBeNull()
  })

  it(`gives a blocked item the answer of the block it is in, not of an earlier one`, () => {
    const done = answer({ issue: `acme/shop#7`, blockedSince: at(1) })
    expect(waitingRows([], [blocked()], [], [done])[0].answer?.kind).toBe(`done`)
    expect(waitingRows([], [blocked({ blockedAt: at(3) })], [], [done])[0].answer).toBeNull()
    expect(
      waitingRows([], [blocked({ issue: `acme/shop#8` })], [], [done])[0].answer,
    ).toBeNull()
  })

  it(`gives a blocked item dated later, with the reason the owner saw, its answer`, () => {
    const done = answer({ issue: `acme/shop#7`, blockedSince: at(1), blockedReason: `Needs a key` })
    const later = blocked({ blockedAt: at(3), reason: `Needs a key` })
    expect(waitingRows([], [later], [], [done])[0].answer?.kind).toBe(`done`)
  })

  it(`gives a blocked item the carry-over re-stamped its answer`, () => {
    const done = answer({ issue: `acme/shop#7`, blockedSince: at(1), blockedReason: `Needs a key` })
    const carried = blocked({
      blockedAt: at(3),
      reason: fromOldQueue({ status: `blocked`, reason: `Needs a key` }),
    })
    expect(waitingRows([], [carried], [], [done])[0].answer?.kind).toBe(`done`)
  })

  it(`leaves a blocked item blocked again for another reason unanswered`, () => {
    const done = answer({ issue: `acme/shop#7`, blockedSince: at(1), blockedReason: `Needs a key` })
    const again = blocked({ blockedAt: at(3), reason: `Needs a review` })
    expect(waitingRows([], [again], [], [done])[0].answer).toBeNull()
    expect(waitingRows([], [blocked({ blockedAt: at(3) })], [], [done])[0].answer).toBeNull()
    const unsaid = answer({ issue: `acme/shop#7`, blockedSince: at(1) })
    expect(waitingRows([], [blocked({ blockedAt: at(3), reason: `x` })], [], [unsaid])[0].answer)
      .toBeNull()
  })

  it(`drops a non-holding answered ask once commented or applied`, () => {
    const row = ask({ kind: `action` })
    expect(waitingRows([row], [], [], [answer({ askId: ASK, commentedAt: at(6) })])).toEqual([])
    expect(waitingRows([row], [], [], [answer({ askId: ASK, appliedAt: at(6) })])).toEqual([])
    expect(
      waitingRows([row], [], [], [answer({ askId: ASK, commentedAt: null, appliedAt: null })])
        .map((item) => [item.askId, item.answer?.kind]),
    ).toEqual([[ASK, `done`]])
  })

  it(`keeps an answered blocked item until its answer is applied`, () => {
    const item = blocked()
    const commented = answer({
      issue: item.issue,
      blockedSince: item.blockedAt,
      commentedAt: at(6),
    })
    const applied = answer({ issue: item.issue, blockedSince: item.blockedAt, appliedAt: at(6) })
    expect(
      waitingRows([], [item], [], [commented]).map((row) => [row.kind, row.answer?.kind]),
    ).toEqual([[`blocked`, `done`]])
    expect(waitingRows([], [item], [], [applied])).toEqual([])
  })

  it(`keeps a run ask holding a blocked item until applied, but drops an engine:ask copy on comment`, () => {
    const item = blocked({ runId: RUN })
    const own = ask({ kind: `action`, runId: RUN, source: `run:${RUN}` })
    const raised = ask({ kind: `action`, runId: RUN, source: `ask:${RUN}` })
    const commented = answer({ askId: ASK, commentedAt: at(6) })
    const applied = answer({ askId: ASK, appliedAt: at(6) })
    expect(
      waitingRows([own], [item], [], [commented]).map((row) => [row.askId, row.answer?.kind]),
    ).toEqual([[ASK, `done`]])
    expect(waitingRows([own], [item], [], [applied])).toEqual([])
    expect(
      waitingRows([raised], [item], [], [commented]).map((row) => row.kind),
    ).toEqual([`blocked`])
  })

  it(`keeps an answered outside row even after commented or applied`, () => {
    const row = ask({ kind: `outside` })
    for (
      const settled of [
        { commentedAt: at(6) },
        { appliedAt: at(6) },
        { commentedAt: at(6), appliedAt: at(7) },
      ]
    ) {
      expect(
        waitingRows([row], [], [], [answer({ askId: ASK, ...settled })])
          .map((item) => [item.kind, item.answer?.kind]),
      ).toEqual([[`outside`, `done`]])
    }
  })

  it(`drops a settled manual row before dedup so it does not hide an unanswered action`, () => {
    const manualId = `01900000-0000-7000-8000-0000000000m1`
    const actionId = `01900000-0000-7000-8000-0000000000a2`
    const manual = ask({
      id: manualId,
      kind: `manual`,
      runId: null,
      question: `Upload a recording`,
      context: `Steps`,
    })
    const action = ask({
      id: actionId,
      kind: `action`,
      runId: OTHER_RUN,
      source: `run:${OTHER_RUN}`,
      question: `Upload a recording`,
      context: `Steps`,
    })
    const rows = waitingRows(
      [manual, action],
      [],
      [],
      [answer({ askId: manualId, commentedAt: at(6) })],
    )
    expect(rows.map((row) => [row.kind, row.askId, row.answer])).toEqual([
      [`action`, actionId, null],
    ])
  })
})

describe(`readAnswers`, () => {
  it(`asks the database nothing when there are no rows`, async () => {
    const sql = (() => {
      throw new Error(`queried`)
    }) as unknown as postgres.Sql
    expect(await readAnswers(sql, [], [])).toEqual([])
  })
})

describe(`firstPushAt`, () => {
  it(`gives the earliest push of the row's run at or after the row appeared`, () => {
    const pushes = [
      { runId: RUN, at: at(5) },
      { runId: RUN, at: at(2) },
      { runId: RUN, at: at(1) },
      { runId: OTHER_RUN, at: at(3) },
    ]
    expect(firstPushAt(pushes, RUN, at(2))).toBe(at(2).toISOString())
  })

  it(`is null for a push before the row, another run's push, or a row without a run`, () => {
    expect(firstPushAt([{ runId: RUN, at: at(1) }], RUN, at(2))).toBeNull()
    expect(firstPushAt([{ runId: OTHER_RUN, at: at(3) }], RUN, at(2))).toBeNull()
    expect(firstPushAt([{ runId: RUN, at: at(3) }], null, at(2))).toBeNull()
  })

  it(`stamps each waiting row with its own run's first push`, () => {
    const rows = waitingRows([ask()], [blocked()], [
      { runId: RUN, at: at(4) },
      { runId: OTHER_RUN, at: at(0) },
    ])
    expect(rows.map((row) => [row.kind, row.pushedAt])).toEqual([
      [`blocked`, null],
      [`decision`, at(4).toISOString()],
    ])
  })
})
