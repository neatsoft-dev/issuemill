/** The Relations section's boxes, arrows, list rows and "Finish first", from the open queue. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineQueueItem, QueueBlocker } from "@domain/engine"
import { ENGLISH } from "./shell/i18n-testing.ts"
import { queueRelations as relations } from "./project-relations.ts"

const queueRelations = (items: EngineQueueItem[], project: string) =>
  relations(items, project, ENGLISH)

const item = (
  n: number,
  status = `queued`,
  blockers: QueueBlocker[] = [],
): EngineQueueItem => ({
  issue: `spy4x/seed#${n}`,
  title: `Item ${n}`,
  status,
  source: `backlog`,
  reason: null,
  skipped: null,
  attempts: 0,
  prs: [],
  waitsOn: [],
  blockers,
})

const by = (n: number | string, title: string | null = null): QueueBlocker => ({
  issue: typeof n === `number` ? `spy4x/seed#${n}` : n,
  title,
})

describe(`queueRelations`, () => {
  it(`is null when no item has a blocker, so the section stays hidden`, () => {
    expect(queueRelations([item(1), item(2, `blocked`)], `seed`)).toBeNull()
    expect(queueRelations([], `seed`)).toBeNull()
  })

  it(`draws an arrow from a queued blocker to the item it blocks, labelled and marked by its queue status`, () => {
    const graph = queueRelations([item(1, `waiting`, [by(2)]), item(2, `blocked`)], `seed`)!
    expect(graph.edges).toEqual([{ from: `spy4x/seed#2`, to: `spy4x/seed#1` }])
    const blocker = graph.nodes.find((node) => node.id === `spy4x/seed#2`)
    expect(blocker).toMatchObject({ label: `#2 Item 2`, badge: `Blocked`, tone: `warning` })
    expect(graph.nodes.find((node) => node.id === `spy4x/seed#1`)).toMatchObject({
      label: `#1 Item 1`,
      badge: `Waiting`,
      tone: `neutral`,
    })
  })

  it(`gives a claimed item the accent tone`, () => {
    const graph = queueRelations([item(1, `queued`, [by(2)]), item(2, `claimed`)], `seed`)!
    expect(graph.nodes.find((node) => node.id === `spy4x/seed#2`)?.tone).toBe(`accent`)
  })

  it(`labels a blocker outside the queue with its link's title and says it is not in the queue`, () => {
    const graph = queueRelations([item(1, `queued`, [by(7, `Login`)])], `seed`)!
    expect(graph.nodes.find((node) => node.id === `spy4x/seed#7`)).toMatchObject({
      label: `#7 Login`,
      badge: `Not in the queue`,
      tone: `neutral`,
    })
  })

  it(`labels a blocker outside the queue with no title by its number alone`, () => {
    const graph = queueRelations([item(1, `queued`, [by(7)])], `seed`)!
    expect(graph.nodes.find((node) => node.id === `spy4x/seed#7`)?.label).toBe(`#7`)
  })

  it(`names a blocker in another repository by its short repository name`, () => {
    const graph = queueRelations([item(1, `queued`, [by(`acme/zond#5`, `Probe`)])], `seed`)!
    expect(graph.nodes.find((node) => node.id === `acme/zond#5`)?.label).toBe(`zond#5 Probe`)
  })

  it(`links every box to its GitHub issue`, () => {
    const graph = queueRelations([item(1, `queued`, [by(7)])], `seed`)!
    expect(graph.nodes.map((node) => node.href)).toEqual([
      `https://github.com/spy4x/seed/issues/1`,
      `https://github.com/spy4x/seed/issues/7`,
    ])
  })

  it(`leaves out a queue item that neither waits on nor blocks anything`, () => {
    const graph = queueRelations([item(1, `queued`, [by(2)]), item(2), item(3)], `seed`)!
    expect(graph.nodes.map((node) => node.id)).toEqual([`spy4x/seed#1`, `spy4x/seed#2`])
  })

  it(`draws one arrow for a pair given twice or in two letter cases`, () => {
    const graph = queueRelations(
      [item(1, `queued`, [by(7, `Login`), by(`SPY4X/Seed#7`), by(7)])],
      `seed`,
    )!
    expect(graph.edges).toHaveLength(1)
    expect(graph.rows).toEqual([{
      issue: `spy4x/seed#1`,
      title: `Item 1`,
      blockers: [`spy4x/seed#7`],
    }])
    expect(graph.nodes).toHaveLength(2)
  })

  it(`lists each waiting item with its blockers, in queue order`, () => {
    const graph = queueRelations(
      [item(1, `queued`, [by(9)]), item(2, `blocked`, [by(8), by(9)])],
      `seed`,
    )!
    expect(graph.rows.map((row) => [row.issue, row.blockers])).toEqual([
      [`spy4x/seed#2`, [`spy4x/seed#8`, `spy4x/seed#9`]],
      [`spy4x/seed#1`, [`spy4x/seed#9`]],
    ])
  })

  it(`finishes first the blocker that holds up the most items through chains, and emphasises it`, () => {
    // #9 blocks #1 and #2 directly; #8 blocks #3, which blocks #4, which blocks #5: three in all.
    const graph = queueRelations(
      [
        item(1, `queued`, [by(9)]),
        item(2, `queued`, [by(9)]),
        item(3, `queued`, [by(8, `Root`)]),
        item(4, `queued`, [by(3)]),
        item(5, `queued`, [by(4)]),
      ],
      `seed`,
    )!
    expect(graph.first).toEqual({ issue: `spy4x/seed#8`, title: `Root`, holdsUp: 3 })
    expect(graph.nodes.filter((node) => node.emphasis).map((node) => node.id)).toEqual([
      `spy4x/seed#8`,
    ])
  })

  it(`breaks a tie by queue order, then by issue`, () => {
    const queued = queueRelations([
      item(1, `queued`, [by(3)]),
      item(2, `queued`, [by(4)]),
      item(
        3,
      ),
      item(4, `blocked`),
    ], `seed`)!
    // #4 is blocked, so the queue lists it before #3.
    expect(firstOf(queued)).toBe(`spy4x/seed#4`)
    const outside = queueRelations([item(1, `queued`, [by(12), by(11)])], `seed`)!
    expect(firstOf(outside)).toBe(`spy4x/seed#11`)
    // By number, not as text: #9 comes before #11.
    const numbered = queueRelations([item(1, `queued`, [by(11), by(9)])], `seed`)!
    expect(firstOf(numbered)).toBe(`spy4x/seed#9`)
  })

  it(`ends on a cycle and counts each dependent once`, () => {
    const graph = queueRelations([item(1, `queued`, [by(2)]), item(2, `queued`, [by(1)])], `seed`)!
    expect(graph.edges).toHaveLength(2)
    expect(graph.first).toEqual({ issue: `spy4x/seed#1`, title: `Item 1`, holdsUp: 1 })
  })
})

const firstOf = (relations: { first: { issue: string } }) => relations.first.issue
