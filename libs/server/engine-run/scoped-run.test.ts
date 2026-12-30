import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type EngineRunPage, LABEL_MAX, RunMode, type WaitingRow } from "@domain/engine"
import type { GroupScope } from "@server/engine-settings/+lib.ts"
import { leadingEvents } from "./read-run.ts"
import { scopedRun } from "./scoped-run.ts"

const G1 = `01900000-0000-7000-8000-000000000001`
const G2 = `01900000-0000-7000-8000-000000000002`
const RUN = `01900000-0000-7000-8000-000000000003`
const AT = `2026-11-12T09:00:00.000Z`

/** `inbox`, the run's own project, and `notes` belong to no group. */
const GROUPS = new Map([[`shop`, { group: { id: G1 } }], [`site`, { group: { id: G2 } }]])
const NAMES = [`shop`, `site`, `notes`]
const OPERATOR: GroupScope = { groups: new Set([G1]), unassigned: false }

const TEXT = `acme/shop#1 acme/site#2 inbox#3 https://github.com/acme/notes/pull/4#top`
const CUT = `acme/shop#1 another group's issue inbox#3 another group's issue`

const waiting = (project: string, label: string): WaitingRow => ({
  project,
  kind: `decision`,
  title: TEXT,
  url: `https://github.com/acme/site/issues/2`,
  issue: `acme/${project}#1`,
  runId: RUN,
  reason: TEXT,
  options: [{ label, detail: TEXT }],
  context: TEXT,
  since: AT,
  ask: true,
  askId: RUN,
  answer: { id: RUN, kind: `answer`, option: label, note: TEXT, at: AT },
  pushedAt: null,
})

/** A page where every text and list names issues of the reader's group, of others and its own. */
const page = (): EngineRunPage => ({
  now: AT,
  id: RUN,
  name: TEXT,
  mode: RunMode.Lead,
  model: TEXT,
  issue: `acme/inbox#9`,
  title: TEXT,
  project: `inbox`,
  repo: `acme/inbox`,
  status: `done`,
  activity: TEXT,
  startedAt: AT,
  endedAt: AT,
  costMicros: 1,
  turns: 2,
  report: {
    summary: TEXT,
    prs: [
      `https://github.com/acme/site/pull/2`,
      `https://github.com/acme/inbox/pull/3`,
      `javascript:alert(1)`,
    ],
    needsOwner: TEXT,
    injection: TEXT,
    noticed: [TEXT, ``],
    alert: TEXT,
    goodNews: TEXT,
    handoff: TEXT,
    waitsOn: [`acme/site#2`, `site#2`, `acme/private.ts#2`, `acme/inbox#3`, `jsr:@acme/site@1.2.3`],
    order: [`acme/notes#4`, `acme/private.ts#4`, `acme/shop#1`, `not an issue`],
    relations: [
      { from: `acme/shop#1`, to: `acme/inbox#3`, kind: `blocks`, reason: TEXT },
      { from: `acme/site#2`, to: `acme/shop#1`, kind: `blocks`, reason: `` },
      { from: `acme/shop#1`, to: `acme/site#2`, kind: `blocks`, reason: `` },
    ],
  },
  parent: { id: G1, issue: `acme/site#2`, startedAt: AT, mode: null },
  reviewRounds: 1,
  ciWaitSec: 2,
  events: [{ at: AT, kind: `note`, detail: TEXT }],
  lessons: [{ at: AT, kind: TEXT, detail: TEXT, minutes: 3 }],
  links: [
    { kind: `parent`, issue: `acme/site#2`, open: true },
    { kind: `related`, issue: `acme/private.ts#2`, open: true },
    { kind: `related`, issue: `acme/inbox#3`, open: null },
  ],
  stop: null,
  stoppable: false,
  needsYou: [waiting(`inbox`, TEXT), waiting(`site`, `Ship`)],
  previousId: G1,
  nextId: G2,
  messages: [{ id: RUN, text: TEXT, sentAt: AT, deliveredAt: null }],
})

describe(`scopedRun`, () => {
  it(`names no issue of a group the reader is not in, in any list or text (#2045)`, () => {
    const full = page()
    const own = waiting(`inbox`, CUT)
    expect(scopedRun(full, OPERATOR, GROUPS, NAMES)).toEqual({
      ...full,
      name: CUT,
      model: CUT,
      title: CUT,
      activity: CUT,
      report: {
        summary: CUT,
        prs: [`https://github.com/acme/inbox/pull/3`, `javascript:alert(1)`],
        needsOwner: CUT,
        injection: CUT,
        noticed: [CUT, ``],
        alert: CUT,
        goodNews: CUT,
        handoff: CUT,
        waitsOn: [`acme/inbox#3`, `jsr:@acme/site@1.2.3`],
        order: [`acme/shop#1`, `not an issue`],
        relations: [{ from: `acme/shop#1`, to: `acme/inbox#3`, kind: `blocks`, reason: CUT }],
      },
      parent: { ...full.parent, issue: null },
      events: [{ at: AT, kind: `note`, detail: CUT }],
      lessons: [{ at: AT, kind: CUT, detail: CUT, minutes: 3 }],
      links: [{ kind: `related`, issue: `acme/inbox#3`, open: null }],
      needsYou: [{
        ...own,
        title: CUT,
        url: null,
        reason: CUT,
        context: CUT,
        options: [{ label: CUT, detail: CUT }],
        answer: { ...own.answer, option: CUT, note: CUT },
      }],
      messages: [{ id: RUN, text: CUT, sentAt: AT, deliveredAt: null }],
    })
    expect(full).toEqual(page())
  })

  it(`keeps a missing report, parent, title, activity and answer missing`, () => {
    const row = { ...waiting(`shop`, `Ship`), answer: null }
    const bare = { ...page(), report: null, parent: null, title: null, activity: null }
    const cut = scopedRun({ ...bare, needsYou: [row] }, OPERATOR, GROUPS, NAMES)
    expect(cut).toMatchObject({ report: null, parent: null, title: null, activity: null })
    expect(cut.needsYou[0].answer).toBeNull()
    const nulls = {
      ...row,
      answer: { ...waiting(`shop`, `Ship`).answer!, option: null, note: null },
    }
    expect(scopedRun({ ...bare, needsYou: [nulls] }, OPERATOR, GROUPS, NAMES).needsYou[0].answer)
      .toEqual(nulls.answer)
  })

  it(`keeps an ask of a seen project but not the address or issue of another group it names (#2045)`, () => {
    const seen = { url: `https://github.com/acme/shop/issues/1`, issue: `acme/shop#1` }
    const rows = [
      { ...waiting(`shop`, `Ship`), issue: `acme/site#2` },
      { ...waiting(`shop`, `Ship`), ...seen },
    ]
    const { needsYou } = scopedRun({ ...page(), needsYou: rows }, OPERATOR, GROUPS, NAMES)
    expect(needsYou.map(({ url, issue, askId }) => ({ url, issue, askId })))
      .toEqual([{ url: null, issue: null, askId: RUN }, { ...seen, askId: RUN }])
  })

  it(`cuts an ask's labels by the ask's own project, as its answer does (#2045)`, () => {
    const rows = [waiting(`shop`, `Take inbox#1 and site#2`)]
    const names = [...NAMES, `inbox`]
    const [row] = scopedRun({ ...page(), needsYou: rows }, OPERATOR, GROUPS, names).needsYou
    const label = `Take another group's issue and another group's issue`
    expect([row.options[0].label, row.answer!.option]).toEqual([label, label])
  })

  it(`shows an option no longer than an answer may post it`, () => {
    const long = { ...page(), needsYou: [waiting(`shop`, `site#6 `.repeat(28))] }
    const [row] = scopedRun(long, OPERATOR, GROUPS, NAMES).needsYou
    expect(row.options[0].label).toHaveLength(LABEL_MAX)
    expect(row.answer!.option).toBe(row.options[0].label)
  })

  it(`has no more than the events' total to cut from 500 events of 20,000 characters`, () => {
    const detail = `acme/site#6 `.repeat(2_000).slice(0, 20_000)
    const events = Array.from({ length: 500 }, () => ({ at: AT, kind: `note`, detail }))
    const kept = leadingEvents(events)
    expect(kept.reduce((total, event) => total + event.detail.length, 0)).toBe(200_000)
    expect(scopedRun({ ...page(), events: kept }, OPERATOR, GROUPS, NAMES).events).toHaveLength(10)
  })

  it(`leaves the page of an administrator in every group as the host reads it`, () => {
    const everything = { groups: new Set([G1, G2]), unassigned: true }
    expect(scopedRun(page(), everything, GROUPS, NAMES)).toEqual(page())
  })

  it(`redacts short-form alias references when given ownerOf`, () => {
    const ownerOf = (name: string) => name.toLowerCase() === `site-next` ? `site` : name
    const full = {
      ...page(),
      title: `Fix site-next#42`,
      events: [{ at: AT, kind: `note`, detail: `Blocked on site-next#42` }],
      needsYou: [waiting(`shop`, `Close site-next#42`)],
    }
    const cut = scopedRun(full, OPERATOR, GROUPS, NAMES, ownerOf)
    expect(cut.title).toBe(`Fix another group's issue`)
    expect(cut.events[0].detail).toBe(`Blocked on another group's issue`)
    expect(cut.needsYou[0].options[0].label).toBe(`Close another group's issue`)
    expect(cut.needsYou[0].answer!.option).toBe(`Close another group's issue`)
  })
})
