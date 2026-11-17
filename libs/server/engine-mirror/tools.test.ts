import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  type AnswerRecord,
  type AskRecord,
  type BlockedRecord,
  waitingRows,
} from "@server/engine-overview/waiting.ts"
import { needsMe } from "./tools.ts"

const RUN = `01900000-0000-7000-8000-000000000001`
const at = (hour: number) => new Date(Date.UTC(2026, 10, 12, hour))
const OPTIONS = [{ label: `Ship`, detail: `Today` }, { label: `Wait`, detail: `` }]

const ask = (id: string, over: Partial<AskRecord>): AskRecord => ({
  id: `01900000-0000-7000-8000-0000000000${id}`,
  project: `seed`,
  issue: null,
  runId: null,
  kind: `action`,
  question: `Question ${id}`,
  options: [],
  context: `Context ${id}`,
  url: null,
  createdAt: at(Number.parseInt(id, 16) % 24),
  ...over,
})

const BLOCKED: BlockedRecord = {
  issue: `spy4x/financy#7`,
  title: `Fix sync`,
  reason: `CI red`,
  runId: null,
  updatedAt: at(0),
}

/** Now's rows for the asks and blocked items, through `waitingRows`, as `needs_me` answers them. */
const answer = (asks: AskRecord[], blocked: BlockedRecord[] = [], answers: AnswerRecord[] = []) =>
  needsMe({ rows: waitingRows(asks, blocked, [], answers), checkedAt: null, failures: [] }).rows

describe(`needsMe`, () => {
  it(`puts a decision's id, options and context under ask, with an empty reason`, () => {
    const decision = ask(`a1`, { kind: `decision`, runId: RUN, options: OPTIONS })
    expect(answer([decision])).toEqual([{
      project: `seed`,
      kind: `decision`,
      title: `Question a1`,
      url: null,
      issue: null,
      runId: RUN,
      reason: ``,
      since: decision.createdAt.toISOString(),
      ask: { id: decision.id, options: OPTIONS, context: `Context a1` },
    }])
  })

  it(`leaves out a decision without valid options`, () => {
    expect(answer([ask(`a1`, { kind: `decision`, options: [] })])).toEqual([])
  })

  it(`gives a question, with or without options, and an action no options and its context as the reason`, () => {
    const rows = answer([
      ask(`a1`, { kind: `question`, options: OPTIONS }),
      ask(`a2`, { kind: `question` }),
      ask(`a3`, { kind: `action` }),
    ])
    expect(rows.map((row) => [row.kind, row.reason, row.ask])).toEqual([
      [`question`, `Context a1`, { id: ask(`a1`, {}).id, options: [], context: `` }],
      [`question`, `Context a2`, { id: ask(`a2`, {}).id, options: [], context: `` }],
      [`action`, `Context a3`, { id: ask(`a3`, {}).id, options: [], context: `` }],
    ])
  })

  it(`answers a blocked item with its reason and no ask`, () => {
    expect(answer([], [BLOCKED])).toEqual([{
      project: `financy`,
      kind: `blocked`,
      title: `Fix sync`,
      url: null,
      issue: `spy4x/financy#7`,
      runId: null,
      reason: `CI red`,
      since: at(0).toISOString(),
      ask: null,
    }])
  })

  it(`leaves out the rows answered on Now and keeps the unanswered ones`, () => {
    const done = ask(`a1`, {})
    const live = (over: Partial<AnswerRecord>): AnswerRecord => ({
      id: `01900000-0000-7000-8000-0000000000f1`,
      askId: null,
      issue: null,
      blockedSince: null,
      kind: `done`,
      option: null,
      note: null,
      at: at(5),
      ...over,
    })
    const rows = answer(
      [done, ask(`a2`, {})],
      [BLOCKED, { ...BLOCKED, issue: `spy4x/financy#8` }],
      [live({ askId: done.id }), live({ issue: BLOCKED.issue, blockedSince: BLOCKED.updatedAt })],
    )
    expect(rows.map((row) => row.ask?.id ?? row.issue)).toEqual([
      `spy4x/financy#8`,
      ask(`a2`, {}).id,
    ])
  })

  it(`keeps the GitHub check's time and failures`, () => {
    const failures = [{ repo: `spy4x/seed`, at: at(1).toISOString(), error: `HTTP 502` }]
    expect(needsMe({ rows: [], checkedAt: at(2).toISOString(), failures })).toEqual({
      rows: [],
      checkedAt: at(2).toISOString(),
      failures,
    })
  })
})
