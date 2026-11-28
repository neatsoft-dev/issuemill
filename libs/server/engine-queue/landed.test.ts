import type postgres from "postgres"
import { expect } from "@std/expect"
import type { Rows } from "./build.ts"
import { ghCli } from "./github.ts"
import { AFTER_MERGE, afterMerge, ISSUE_STILL_OPEN, landedReason, landMerges } from "./landed.ts"
import { type QueueItem, QueueStatus, type RunMerge } from "./queue.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { item, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-20T10:00:00Z`)
const ISSUE = `spy4x/ringmaster-next#261`
const PR_1 = `spy4x/ringmaster-next#293`
const PR_2 = `spy4x/ringmaster-next#294`
const HEAD = `a`.repeat(40)
const LIVE = new Set([`ringmaster-next`])

/** A transaction that records each update's values and answers `count`. */
function fakeTx(count = 1) {
  const updates: unknown[][] = []
  const tx = (_strings: TemplateStringsArray, ...values: unknown[]) => {
    updates.push(values)
    return Promise.resolve({ count })
  }
  return { tx: tx as unknown as postgres.TransactionSql, updates }
}

interface Setup {
  merges?: RunMerge[]
  over?: Partial<QueueItem>
  states?: Record<string, string>
  issue?: `open` | `closed`
  count?: number
  live?: ReadonlySet<string>
  runningIssue?: string
  failing?: string[]
}

/** One queued row of {@link ISSUE} with `merges`, landed once against a fake `gh`. */
async function land(setup: Setup = {}) {
  const fake: FakeGh = fakeGh()
  for (const ref of setup.failing ?? []) fake.failing.add(ref)
  for (const [pr, state] of Object.entries(setup.states ?? {})) fake.prStates.set(pr, { state })
  if (setup.issue) {
    fake.restIssues.set(ISSUE, { number: 261, state: setup.issue, repository_url: `x` })
  }
  const row = item(ISSUE, {
    rank: 4,
    handoff: `## Handoff\n\nThe earlier run's notes.`,
    merges: setup.merges ?? [{ pr: PR_1, head: HEAD }],
    ...setup.over,
  })
  const rows: Rows = { items: new Map([[ISSUE, row]]), changed: new Set(), handoffGone: new Set() }
  const { tx, updates } = fakeTx(setup.count)
  const runs = setup.runningIssue
    ? [running({ issue: setup.runningIssue, project: `ringmaster-next` })]
    : []
  const lines = await landMerges(
    tx,
    rows,
    ghCli(fake.exec),
    { running: runs },
    setup.live ?? LIVE,
    NOW,
  )
  return { row, rows, lines, updates, fake }
}

const untouched = (row: QueueItem, merges: RunMerge[] = [{ pr: PR_1, head: HEAD }]) => {
  expect(row.merges).toEqual(merges)
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.rank).toBe(4)
  expect(row.reason).toBeNull()
}

Deno.test(`a project in shadow mode keeps its merging item untouched and reads no PR`, async () => {
  const { row, lines, updates, fake } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    live: new Set([`seed`]),
  })
  untouched(row)
  expect([lines, updates, fake.calls]).toEqual([[], [], []])
})

Deno.test(`an item that is not queued keeps its merges`, async () => {
  for (const status of [QueueStatus.Waiting, QueueStatus.Blocked, QueueStatus.Done]) {
    const { row, updates, fake } = await land({
      states: { [PR_1]: `MERGED` },
      issue: `closed`,
      over: { status },
    })
    expect(row.status).toBe(status)
    expect(row.merges).not.toBeNull()
    expect([updates, fake.calls]).toEqual([[], []])
  }
})

Deno.test(`an item a running run holds keeps its merges`, async () => {
  const { row, updates, fake } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    runningIssue: ISSUE,
  })
  untouched(row)
  expect([updates, fake.calls]).toEqual([[], []])
})

Deno.test(`a PR that cannot be read keeps the item merging with one line`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  // PR_2 closed unmerged, but PR_1's read fails first: nothing is decided on half the answers.
  for (const answer of [undefined, `merged`]) {
    const states: Record<string, string> = { [PR_2]: `CLOSED` }
    if (answer) states[PR_1] = answer
    const { row, lines, updates } = await land({ merges, states })
    untouched(row, merges)
    expect(updates).toEqual([])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^landed: ${ISSUE} stays merging: gh pr view`))
  }
})

Deno.test(`stored merges that are no list of PRs keep the item merging with one line`, async () => {
  for (const merges of [[], [{ pr: 12 }], { pr: PR_1 }] as unknown as RunMerge[][]) {
    const { row, lines, updates } = await land({ merges, states: { [PR_1]: `MERGED` } })
    expect(row.merges).toEqual(merges)
    expect(updates).toEqual([])
    expect(lines).toEqual([`landed: ${ISSUE} stays merging: its stored merges are no list of PRs`])
  }
})

Deno.test(`a PR closed unmerged queues the item first with that reason and every PR's state`, async () => {
  const pr3 = `spy4x/ringmaster-next#295`
  const merges = [
    { pr: PR_1, head: HEAD, after: `deploy` },
    { pr: PR_2, head: HEAD },
    { pr: pr3, head: HEAD },
  ]
  const { row, lines, updates, fake } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [PR_2]: `CLOSED`, [pr3]: `OPEN` },
  })
  const reason = `its PR ${PR_2} was closed unmerged`
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0, reason })
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## A PR closed unmerged`,
      `The tick saw the PRs this item asked to merge:`,
      `- Closed unmerged: ${PR_2}\n- Merged: ${PR_1}\n- Still open: ${pr3}`,
    ].join(`\n\n`),
  )
  expect(updates).toHaveLength(1)
  expect(lines).toEqual([`landed: ${ISSUE}: ${reason}`])
  expect(landedReason(row)).toBe(reason)
  // The issue is not read: the lead starts on the closed PR whatever its state.
  expect(fake.calls.some((argv) => argv[1] === `api`)).toBe(false)
})

Deno.test(`every closed PR is named in the reason`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  const { row } = await land({ merges, states: { [PR_1]: `CLOSED`, [PR_2]: `CLOSED` } })
  expect(row.reason).toBe(`its PR ${PR_1}, ${PR_2} was closed unmerged`)
  expect(landedReason(row)).toBe(row.reason)
})

Deno.test(`a PR still open keeps the item merging`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  const { row, lines, updates } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [PR_2]: `OPEN` },
    issue: `closed`,
  })
  untouched(row, merges)
  expect([lines, updates]).toEqual([[], []])
})

Deno.test(`merged PRs with steps after them queue the item first with those steps`, async () => {
  const merges: RunMerge[] = [
    { pr: PR_1, head: HEAD, after: `check the deploy` },
    { pr: `spy4x/ts-libs#7`, head: HEAD, release: `minor` },
    { pr: PR_2, head: HEAD },
  ]
  const { row, rows, lines, fake } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [`spy4x/ts-libs#7`]: `MERGED`, [PR_2]: `MERGED` },
    issue: `closed`,
  })
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0 })
  expect(row.reason).toBe(AFTER_MERGE)
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## After the merge`,
      `The tick saw these PRs merged. Do what each one leaves:`,
      `- ${PR_1}: check the deploy`,
      `- spy4x/ts-libs#7: cut a minor release of spy4x/ts-libs`,
      `- ${PR_2}: merged, nothing after it`,
    ].join(`\n\n`),
  )
  expect(lines).toEqual([`landed: ${ISSUE}: ${AFTER_MERGE}`])
  expect(afterMerge(rows)).toEqual([ISSUE])
  // The steps decide alone: a closed issue does not end the item.
  expect(fake.calls.some((argv) => argv[1] === `api`)).toBe(false)
})

Deno.test(`merged PRs with nothing after them and a closed or gone issue end the item done`, async () => {
  for (const issue of [`closed`, undefined] as const) {
    const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
    const { row, rows, lines } = await land({
      merges,
      states: { [PR_1]: `MERGED`, [PR_2]: `MERGED` },
      issue,
    })
    const reason = `its PRs merged: ${PR_1}, ${PR_2}`
    expect(row).toMatchObject({ status: QueueStatus.Done, merges: null, rank: 4, reason })
    expect(row.handoff).toBe(`## Handoff\n\nThe earlier run's notes.`)
    expect(lines).toEqual([`landed: ${ISSUE}: ${reason}`])
    expect(afterMerge(rows)).toEqual([])
  }
})

Deno.test(`merged PRs with an issue still open queue the item first for a lead`, async () => {
  const { row, rows } = await land({ states: { [PR_1]: `MERGED` }, issue: `open` })
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0 })
  expect(row.reason).toBe(ISSUE_STILL_OPEN)
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## PRs merged, issue open`,
      `The tick saw these PRs merged, but ${ISSUE} is still open: ${PR_1}.`,
    ].join(`\n\n`),
  )
  expect(landedReason(row)).toBe(ISSUE_STILL_OPEN)
  expect(afterMerge(rows)).toEqual([])
})

Deno.test(`an issue that cannot be read keeps the item merging with one line`, async () => {
  const { row, lines, updates } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    failing: [ISSUE],
  })
  untouched(row)
  expect(updates).toEqual([])
  expect(lines).toEqual([`landed: ${ISSUE} stays merging: gh api failed: HTTP 502: Bad Gateway`])
})

Deno.test(`a row the update no longer finds stays as it was in memory`, async () => {
  const { row, lines } = await land({ states: { [PR_1]: `MERGED` }, issue: `closed`, count: 0 })
  untouched(row)
  expect(lines).toEqual([])
})

Deno.test(`landedReason names only this step's reasons on a queued row`, () => {
  expect(landedReason(item(ISSUE, { reason: AFTER_MERGE }))).toBe(AFTER_MERGE)
  expect(landedReason(item(ISSUE, { reason: `next in the queue: backlog` }))).toBeNull()
  expect(landedReason(item(ISSUE, { reason: AFTER_MERGE, status: QueueStatus.Claimed }))).toBeNull()
  expect(landedReason(item(ISSUE))).toBeNull()
})
