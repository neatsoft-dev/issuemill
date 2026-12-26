/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { allIssuesClosed, type BlockerStates, requeueWaiting, type Rows } from "./build.ts"
import { finishedBlockers, pullRef } from "./finished-blockers.ts"
import { ghCli } from "./github.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { item } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const ITEM = `acme/seed#1`
const OKO = `acme/oko#8`
const OTHER = `acme/oko#9`
const PR = `https://github.com/acme/oko/pull/20`

interface Setup {
  /** Each blocker's GitHub state; `null` stands for a failed refresh. */
  states: Record<string, `open` | `closed`> | null
  /** The queue rows of the blockers, by issue. */
  blockerRows?: Record<string, QueueStatus>
  /** What the newest run with PRs named, by lower-cased blocker; `throw` fails the read. */
  prs?: Record<string, unknown> | `throw`
  /** Each PR's GitHub state; a PR missing here makes `prState` throw. */
  prStates?: Record<string, string>
  waitsOn?: string[]
}

/** Runs {@link finishedBlockers} then {@link requeueWaiting} on one waiting item. */
async function decide(setup: Setup) {
  const rows: Rows = {
    items: new Map<string, QueueItem>([
      [ITEM, item(ITEM, { status: QueueStatus.Waiting, waitsOn: setup.waitsOn ?? [OKO] })],
      ...Object.entries(setup.blockerRows ?? {}).map(([ref, status]) =>
        [ref, item(ref, { status })] as const
      ),
    ]),
    changed: new Set(),
    handoffGone: new Set(),
  }
  const states: BlockerStates | null = setup.states &&
    new Map(
      Object.entries(setup.states).map(([ref, state]) =>
        [ref, { open: state === `open`, title: null }] as const
      ),
    )
  const asked: string[][] = []
  const newestPrs = (refs: readonly string[]) => {
    asked.push([...refs])
    if (setup.prs === `throw`) return Promise.reject(new Error(`connection lost`))
    return Promise.resolve(new Map(Object.entries(setup.prs ?? {})))
  }
  const fake = fakeGh()
  for (const [pr, state] of Object.entries(setup.prStates ?? {})) {
    fake.prStates.set(pr, { state })
  }
  const found = await finishedBlockers(rows, states, newestPrs, ghCli(fake.exec))
  const lines = await requeueWaiting(
    rows,
    states,
    [],
    new Map(),
    NOW,
    found.finished,
    ghCli(fake.exec),
  )
  return {
    found,
    lines,
    status: rows.items.get(ITEM)!.status,
    asked,
    prCalls: fake.calls.filter((call) => call[1] === `pr`),
  }
}

const DROPPED_MERGED: Setup = {
  states: { [OKO]: `open` },
  blockerRows: { [OKO]: QueueStatus.Dropped },
  prs: { [OKO]: [PR] },
  prStates: { [`acme/oko#20`]: `MERGED` },
}

Deno.test(`a waiting item whose blockers are all closed is queued, and no PR is asked about`, async () => {
  const out = await decide({ ...DROPPED_MERGED, states: { [OKO]: `closed` } })
  expect(out.lines).toEqual([`queued ${ITEM} again: every issue it waits on is closed`])
  expect(out.asked).toEqual([])
  expect(out.prCalls).toEqual([])
})

Deno.test(`a waiting item is queued when its open blocker is dropped and that run's PR merged`, async () => {
  const out = await decide(DROPPED_MERGED)
  expect(out.lines).toEqual([
    `queued ${ITEM} again: ${OKO} is dropped and its pull request ${PR} merged`,
  ])
  expect(out.status).toBe(QueueStatus.Queued)
  expect(out.found.lines).toEqual([])
  expect(out.asked).toEqual([[OKO]])
  expect(out.prCalls.length).toBe(1)
})

for (const state of [`OPEN`, `CLOSED`]) {
  Deno.test(`a dropped blocker whose PR is ${state.toLowerCase()} and not merged keeps the item waiting`, async () => {
    const out = await decide({ ...DROPPED_MERGED, prStates: { [`acme/oko#20`]: state } })
    expect(out.lines).toEqual([])
    expect(out.status).toBe(QueueStatus.Waiting)
    expect(out.prCalls.length).toBe(1)
  })
}

Deno.test(`a dropped blocker with no run that named a PR keeps the item waiting, and no PR is asked about`, async () => {
  for (const prs of [{}, { [OKO]: [] }, { [OKO]: `not a list` }]) {
    const out = await decide({ ...DROPPED_MERGED, prs })
    expect(out.lines).toEqual([])
    expect(out.status).toBe(QueueStatus.Waiting)
    expect(out.prCalls).toEqual([])
  }
})

Deno.test(`an open blocker whose queue row is not dropped keeps the item waiting, unread`, async () => {
  const statuses = [
    QueueStatus.Waiting,
    QueueStatus.Queued,
    QueueStatus.Claimed,
    QueueStatus.Blocked,
    QueueStatus.Done,
  ]
  for (const status of [...statuses, null]) {
    const out = await decide({
      ...DROPPED_MERGED,
      blockerRows: status === null ? {} : { [OKO]: status },
    })
    expect(out.lines).toEqual([])
    expect(out.status).toBe(QueueStatus.Waiting)
    expect(out.asked).toEqual([])
    expect(out.prCalls).toEqual([])
  }
})

Deno.test(`a PR GitHub cannot read counts as not merged and logs one line`, async () => {
  const out = await decide({ ...DROPPED_MERGED, prStates: {} })
  expect(out.lines).toEqual([])
  expect(out.status).toBe(QueueStatus.Waiting)
  expect(out.found.lines).toEqual([
    `could not read ${PR}: gh pr view failed: Could not resolve to a PR`,
  ])
})

Deno.test(`a failed read of the blockers' runs keeps the item waiting and logs one line`, async () => {
  const out = await decide({ ...DROPPED_MERGED, prs: `throw` })
  expect(out.lines).toEqual([])
  expect(out.status).toBe(QueueStatus.Waiting)
  expect(out.found.lines).toEqual([`could not read the runs of dropped blockers: connection lost`])
  expect(out.prCalls).toEqual([])
})

Deno.test(`one closed blocker and one dropped with a merged PR queue the item`, async () => {
  const out = await decide({
    ...DROPPED_MERGED,
    states: { [OKO]: `open`, [OTHER]: `closed` },
    waitsOn: [OTHER, OKO],
  })
  expect(out.lines).toEqual([
    `queued ${ITEM} again: ${OKO} is dropped and its pull request ${PR} merged`,
  ])
})

Deno.test(`a dropped blocker with a merged PR beside an open waiting one keeps the item waiting`, async () => {
  const out = await decide({
    ...DROPPED_MERGED,
    states: { [OKO]: `open`, [OTHER]: `open` },
    blockerRows: { [OKO]: QueueStatus.Dropped, [OTHER]: QueueStatus.Waiting },
    waitsOn: [OKO, OTHER],
  })
  expect(out.lines).toEqual([])
  expect(out.status).toBe(QueueStatus.Waiting)
})

Deno.test(`a failed blocker refresh reads no run and asks about no PR`, async () => {
  const out = await decide({ ...DROPPED_MERGED, states: null })
  expect(out.lines).toEqual([])
  expect(out.asked).toEqual([])
  expect(out.prCalls).toEqual([])
})

Deno.test(`an item that waits only on a JSR version or a start date reads no run`, async () => {
  const out = await decide({
    ...DROPPED_MERGED,
    states: {},
    waitsOn: [`jsr:@spy4x/platform@1.2.4`, `not before 2026-12-01`],
  })
  expect(out.lines).toEqual([])
  expect(out.asked).toEqual([])
  expect(out.prCalls).toEqual([])
})

Deno.test(`a blocker's case in waits_on does not hide its dropped row or its runs`, async () => {
  const out = await decide({
    ...DROPPED_MERGED,
    states: { [OKO]: `open` },
    waitsOn: [`Acme/Oko#8`],
  })
  expect(out.lines).toEqual([
    `queued ${ITEM} again: Acme/Oko#8 is dropped and its pull request ${PR} merged`,
  ])
})

Deno.test(`the issues rule counts a finished blocker as closed only beside closed ones`, () => {
  const states = new Map([
    [OKO, { open: true, title: null }],
    [OTHER, { open: false, title: null }],
  ])
  const finished = new Map([[OKO, PR]])
  expect(allIssuesClosed(states, NOW, finished)([OKO, OTHER])).toBe(
    `${OKO} is dropped and its pull request ${PR} merged`,
  )
  expect(allIssuesClosed(states, NOW)([OKO, OTHER])).toBe(null)
  expect(allIssuesClosed(null, NOW, finished)([OKO])).toBe(null)
  expect(allIssuesClosed(states, NOW, finished)([OTHER])).toBe(`every issue it waits on is closed`)
})

Deno.test(`a PR link is read as owner/repo#n, anything else as no PR`, () => {
  expect(pullRef(PR)).toBe(`acme/oko#20`)
  expect(pullRef(`acme/oko#20`)).toBe(`acme/oko#20`)
  expect(pullRef(`https://github.com/acme/oko/issues/20`)).toBe(null)
  expect(pullRef(`https://example.com/acme/oko/pull/20`)).toBe(null)
  expect(pullRef(42)).toBe(null)
})
