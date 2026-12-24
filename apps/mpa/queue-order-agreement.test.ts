/**
 * The post's toy queue (`islands/post/QueueOrder.tsx`) against the queue itself: `buildPlan`,
 * `ordered` and `milestoneFirst`, for every case of three issues.
 */
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { milestoneFirst } from "@server/engine-queue/milestone-first.ts"
import { buildPlan, ordered } from "@server/engine-queue/plan.ts"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { inputs, item } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import { type Label, queueOrder, type ToyIssue } from "./islands/post/QueueOrder.tsx"

const LABELS: Label[] = [`p1-critical`, `p1-tooling`, ``, `p4-low`]
const NUMBERS = [1, 2, 3]
const ref = (number: number) => `acme/shop#${number}`

/** Every list that takes one choice from each of `choices`. */
function product<T>(choices: T[][]): T[][] {
  return choices.reduce<T[][]>(
    (lists, options) => lists.flatMap((list) => options.map((option) => [...list, option])),
    [[]],
  )
}

/** Each way three issues can be labelled, put in the milestone and blocked by one of the others. */
function cases(): ToyIssue[][] {
  return product(
    NUMBERS.map((number) =>
      LABELS.flatMap((label) =>
        [true, false].flatMap((milestone) =>
          [null, ...NUMBERS.filter((other) => other !== number)].map(
            (blockedBy): ToyIssue => ({ number, label, milestone, blockedBy }),
          )
        )
      )
    ),
  )
}

/** What the queue does with `toys`, where a blocked issue waits: its order, and what is left out. */
function queue(toys: ToyIssue[]): { startable: string[]; out: string[] } {
  const blocked = new Set(toys.filter((t) => t.blockedBy !== null).map((t) => ref(t.number)))
  const plan = ordered(buildPlan(
    {
      repo: `acme/shop`,
      issues: toys.map((t) =>
        issue(t.number, t.label ? [t.label] : [], t.milestone ? `M` : undefined)
      ),
      milestones: [{ number: 1, title: `M`, due_on: null, open_issues: 3, closed_issues: 0 }],
    },
    [],
    blocked,
  ))
  const rows = plan.map((candidate, index) => {
    const toy = toys.find((t) => ref(t.number) === candidate.issue)!
    return item(candidate.issue, {
      source: candidate.source,
      rank: index + 1,
      status: blocked.has(candidate.issue) ? QueueStatus.Waiting : QueueStatus.Queued,
      waitsOn: toy.blockedBy === null ? [] : [ref(toy.blockedBy)],
    })
  })
  const queued = rows.filter((row) => row.status === QueueStatus.Queued)
  const planned = new Set(plan.map((candidate) => candidate.issue))
  // A milestone whose issues all wait has no entry in the plan; its issues wait, none is left out.
  const out = toys.filter((t) =>
    !planned.has(ref(t.number)) && !(t.milestone && blocked.has(ref(t.number)))
  )
  return {
    startable: milestoneFirst(queued, rows, inputs(), () => false).map((row) => row.issue),
    out: out.map((t) => ref(t.number)),
  }
}

/** The same two lists as the figure draws them. */
function figure(toys: ToyIssue[]): { startable: string[]; out: string[] } {
  const places = queueOrder(toys)
  return {
    startable: places.filter((p) => p.state === `next` || p.state === `queued`)
      .map((p) => ref(p.number)),
    out: places.filter((p) => p.state === `out`).map((p) => ref(p.number)).sort(),
  }
}

Deno.test(`the post's toy queue starts and leaves out the same issues as the queue`, () => {
  const all = cases()
  const differ = all.filter((toys) => JSON.stringify(figure(toys)) !== JSON.stringify(queue(toys)))

  expect(all.length).toBe(13_824)
  expect({
    differing: differ.length,
    first: differ.slice(0, 1).map((toys) => ({ toys, figure: figure(toys), queue: queue(toys) })),
  }).toEqual({ differing: 0, first: [] })
})
