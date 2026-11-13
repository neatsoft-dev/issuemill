import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { BLOCKED_REASON } from "@domain/engine"
import { type AskRecord, type BlockedRecord, firstPushAt, waitingRows } from "./waiting.ts"

const RUN = `01900000-0000-7000-8000-000000000001`
const OTHER_RUN = `01900000-0000-7000-8000-000000000002`
const at = (hour: number) => new Date(Date.UTC(2026, 10, 12, hour))

const ask = (over: Partial<AskRecord> = {}): AskRecord => ({
  project: `seed`,
  issue: `spy4x/seed#1`,
  runId: RUN,
  kind: `decision`,
  question: `Which way?`,
  options: [{ label: `A`, detail: `` }],
  context: `Some context`,
  url: null,
  createdAt: at(2),
  ...over,
})

const blocked = (over: Partial<BlockedRecord> = {}): BlockedRecord => ({
  issue: `spy4x/financy#7`,
  title: `Fix sync`,
  reason: null,
  runId: OTHER_RUN,
  updatedAt: at(1),
  ...over,
})

describe(`waitingRows`, () => {
  it(`lists asks and blocked items oldest first`, () => {
    const rows = waitingRows([ask()], [blocked()])
    expect(rows.map((row) => [row.kind, row.since])).toEqual([
      [`blocked`, at(1).toISOString()],
      [`decision`, at(2).toISOString()],
    ])
  })

  it(`gives a blocked item without a reason the default one and its issue's project`, () => {
    const [row] = waitingRows([], [blocked()])
    expect(row).toMatchObject({ project: `financy`, reason: BLOCKED_REASON, ask: false, url: null })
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

  it(`does not let an invalid decision hide its blocked item`, () => {
    expect(waitingRows([ask({ options: [] })], [blocked({ runId: RUN })]).map((row) => row.kind))
      .toEqual([`blocked`])
  })

  it(`shows a decision's reason as empty and another ask's context as its reason`, () => {
    const [decision, action] = waitingRows([ask(), ask({ kind: `action`, createdAt: at(3) })], [])
    expect([decision.reason, action.reason]).toEqual([``, `Some context`])
  })

  it(`keeps asks before blocked items of the same moment`, () => {
    const rows = waitingRows([ask({ createdAt: at(1) })], [blocked({ updatedAt: at(1) })])
    expect(rows.map((row) => row.ask)).toEqual([true, false])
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
