import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { PushKind } from "@server/engine-pushes/+lib.ts"
import { RunEventKind } from "@server/engine-runs/+lib.ts"
import {
  leadingEvents,
  MAX_EVENTS_TEXT,
  type RunPageRow,
  timelineDetail,
  toRunPage,
} from "./read-run.ts"

const NOW = new Date(`2026-11-12T10:00:00.000Z`)
const RUN = `01900000-0000-7000-8000-000000000001`
const PARENT = `01900000-0000-7000-8000-000000000002`

const row = (over: Partial<RunPageRow> = {}): RunPageRow => ({
  id: RUN,
  name: `tick`,
  mode: 3,
  model: `opus`,
  cwd: `/home/u/sync/code/worktrees/seed/fix`,
  parent: null,
  issue: null,
  startedAt: new Date(`2026-11-12T09:00:00.000Z`),
  endedAt: null,
  status: `running`,
  activity: `Reading the diff.`,
  costMicros: `1250000`,
  turns: 4,
  resultJson: null,
  title: null,
  parentIssue: null,
  parentStartedAt: null,
  parentMode: null,
  ...over,
})

const lists = { events: [], lessons: [], links: [] }

describe(`toRunPage`, () => {
  it(`omits raw provider details from a failed job even when its result subtype says success`, () => {
    const job = row({ status: `failed`, resultJson: `{"subtype":"success"}` })
    const end = { kind: `end`, at: NOW.toISOString(), detail: `failed (provider message)` }
    const note = { ...end, kind: `note`, detail: `Preparing recording kit` }
    const page = toRunPage(job, undefined, { ...lists, events: [note, end] }, NOW)
    expect(page.status).toBe(`failed`)
    expect(page.events).toEqual([note])
    expect(page.signInAccount).toBeUndefined()
  })

  it(`names the project from the issue, else from the worktree folder`, () => {
    expect(toRunPage(row(), undefined, lists, NOW).project).toBe(`seed`)
    expect(toRunPage(row({ issue: `acme/shop#3` }), undefined, lists, NOW).project)
      .toBe(`shop`)
  })

  it(`parses the cost as integer micros and keeps a missing cost and missing turns as missing`, () => {
    expect(toRunPage(row(), undefined, lists, NOW)).toMatchObject({
      costMicros: 1_250_000,
      turns: 4,
    })
    expect(toRunPage(row({ costMicros: null, turns: null }), undefined, lists, NOW))
      .toMatchObject({ costMicros: null, turns: null })
  })

  it(`keeps review rounds and CI wait missing without a transcript, and zero when it has one`, () => {
    expect(toRunPage(row(), undefined, lists, NOW)).toMatchObject({
      reviewRounds: null,
      ciWaitSec: null,
    })
    expect(toRunPage(row(), { reviewRounds: 0, ciWaitSec: `61.6` }, lists, NOW)).toMatchObject({
      reviewRounds: 0,
      ciWaitSec: 61.6,
    })
  })

  it(`gives a parent whose row is gone the run's own start and no mode`, () => {
    expect(toRunPage(row({ parent: PARENT }), undefined, lists, NOW).parent).toEqual({
      id: PARENT,
      issue: null,
      startedAt: `2026-11-12T09:00:00.000Z`,
      mode: null,
    })
    const known = row({
      parent: PARENT,
      parentIssue: `spy4x/seed#1`,
      parentStartedAt: new Date(`2026-11-12T08:00:00.000Z`),
      parentMode: 3,
    })
    expect(toRunPage(known, undefined, lists, NOW).parent).toEqual({
      id: PARENT,
      issue: `spy4x/seed#1`,
      startedAt: `2026-11-12T08:00:00.000Z`,
      mode: 3,
    })
    expect(toRunPage(row(), undefined, lists, NOW).parent).toBeNull()
  })

  it(`writes every time as ISO and parses the answer into a report`, () => {
    const page = toRunPage(
      row({ endedAt: new Date(`2026-11-12T09:30:00.000Z`), resultJson: `{"summary":"ok"}` }),
      undefined,
      lists,
      NOW,
    )
    expect([page.now, page.startedAt, page.endedAt]).toEqual([
      `2026-11-12T10:00:00.000Z`,
      `2026-11-12T09:00:00.000Z`,
      `2026-11-12T09:30:00.000Z`,
    ])
    expect(page.report?.summary).toBe(`ok`)
  })
})

describe(`timelineDetail`, () => {
  const REQUEST = `01a22c19-3e60-7003-b4cf-d385a54d6aa7`

  it(`shows a push request as its title and body`, () => {
    for (const kind of [PushKind.Good, PushKind.Notice, PushKind.Urgent]) {
      const detail = JSON.stringify({ kind, title: `Merged #12`, body: `CI green` })
      expect(timelineDetail(RunEventKind.PushRequest, detail)).toBe(`Merged #12\nCI green`)
    }
  })

  it(`shows a push request it cannot read, such as one cut short, as its stored text`, () => {
    const cut = `{"kind":2,"title":"Merged #12","body":"CI gr`
    expect(timelineDetail(RunEventKind.PushRequest, cut)).toBe(cut)
    expect(timelineDetail(RunEventKind.PushRequest, `{"kind":9}`)).toBe(`{"kind":9}`)
  })

  it(`shows a push result's outcome, sent, held or failed, without the request's id`, () => {
    const outcomes = [`sent`, `held: 3 good-news pushes went out today`, `the push failed: x`]
    for (const outcome of outcomes) {
      expect(timelineDetail(RunEventKind.PushSent, `${REQUEST} ${outcome}`)).toBe(outcome)
    }
    expect(timelineDetail(RunEventKind.PushSent, REQUEST)).toBe(REQUEST)
  })

  it(`keeps any other event's detail as it is`, () => {
    expect(timelineDetail(RunEventKind.Note, `${REQUEST} merged`)).toBe(`${REQUEST} merged`)
  })
})

describe(`leadingEvents`, () => {
  /** Events of these detail lengths; the answer is the kept ones' lengths. */
  const kept = (...lengths: number[]) =>
    leadingEvents(lengths.map((length) => ({ detail: `x`.repeat(length) })))
      .map((event) => event.detail.length)

  it(`keeps every event at or under the total, in order`, () => {
    expect(kept(1, 2, 3)).toEqual([1, 2, 3])
    expect(kept(MAX_EVENTS_TEXT - 3, 1, 2)).toEqual([MAX_EVENTS_TEXT - 3, 1, 2])
  })

  it(`drops the first event over the total and every one after it`, () => {
    expect(kept(MAX_EVENTS_TEXT - 3, 1, 3, 1)).toEqual([MAX_EVENTS_TEXT - 3, 1])
  })

  it(`keeps the first event even when it alone is over the total`, () => {
    expect(kept(MAX_EVENTS_TEXT + 1, 0)).toEqual([MAX_EVENTS_TEXT + 1])
  })

  it(`keeps an empty list empty`, () => {
    expect(kept()).toEqual([])
  })
})
