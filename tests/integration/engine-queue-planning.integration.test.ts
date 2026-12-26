import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  AGENT_REMOVED,
  anotherRunWorks,
  claimParked,
  claimPlan,
  DecisionKind,
  dryTick,
  emptyParkHeld,
  ghCli,
  type GitHub,
  HOLD_UNTIL_UNPAUSED,
  MANUAL_CHILDREN,
  MERGING,
  NO_FOCUS,
  notRegistered,
  oldQueueHolds,
  PLAN_MAX_AGE_MS,
  PLAN_MIN_GAP_MS,
  projectFull,
  projectHeld,
  QueueStatus,
  readInputs,
  readLinkVersions,
  readParked,
  readRelatedTargets,
  RELATED_AT_MS,
  saveBlockerStates,
  STALE_NOTE,
  tick,
  tickCli as main,
  type TickResult,
  UNREAD_PULLS,
  unreadClosing,
  waitsInQueue,
} from "@server/engine-queue/+lib.ts"
import { readWaiting } from "@server/engine-overview/waiting.ts"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { type FakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue } from "@server/engine-queue/testing/sample.ts"
import {
  decisions,
  deps,
  event,
  github,
  items,
  JSR,
  leftRow,
  liveShop,
  meta,
  NOW,
  oldItem,
  OPEN_PULL,
  ownCeiling,
  ownUsage,
  P1,
  parked,
  planned,
  project,
  published,
  readsNamedPulls,
  rowsOf,
  run,
  SEED,
  SHOP,
  withMilestone,
  withSchema,
} from "./engine-queue-fixture.ts"

Deno.test(`each stop records one stopped row, asks GitHub nothing and builds no queue`, async () => {
  const cases: [string, (sql: postgres.Sql) => Promise<unknown>][] = [
    [`paused: owner away`, (sql) => meta(sql, `paused`, `owner away`)],
    [`a lead run is active`, async (sql) => {
      await meta(sql, `max_leads`, `1`)
      await run(sql)
    }],
    [
      `no registered project has a lead limit above 0; set one on the dashboard`,
      (sql) => sql`UPDATE engine_project_limits SET max_leads = 0`,
    ],
  ]
  for (const [reason, arrange] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      await arrange(sql)
      const fake = github(issue(1, [`p1-critical`]))
      const result = await tick(deps(sql, fake))
      expect(result?.decisions.length).toBe(1)
      expect(await decisions(sql)).toEqual([{
        kind: DecisionKind.Stopped,
        issue: null,
        project: null,
        reason,
        rank: null,
        waits_on: [],
      }])
      expect(fake.calls).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`today's spend over the old engine's budget and its fresh usage at 99% stop nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `daily_budget_usd`, `5`)
    await run(sql, { mode: 1, status: `done`, cost: 9_000_000 })
    await meta(
      sql,
      `usage_cache`,
      JSON.stringify({ at: NOW.getTime() - 60_000, usage: { session: 99, weekly: 99 } }),
    )
    const result = await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect(result?.decisions.map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`each queued item is skipped, dropped, waiting or would start, by rank`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#9` })
    const p1 = (n: number) => issue(n, [`p1-critical`])
    const fake = github(p1(1), p1(2), p1(3), p1(4), p1(5), p1(6), p1(7), p1(8), p1(9), p1(10))
    // 1 waits on an open issue in another repository; 2 is closed; 3 is gone.
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`${SHOP}#2`, { ...fake.view(p1(2), SHOP), state: `CLOSED` })
    fake.views.delete(`${SHOP}#3`)
    // 4: what blocks it is unreadable. 5 needs 11 first, open. 6 lost its claim to candidacy.
    fake.raw.set(`api repos/${SHOP}/issues/4/dependencies/blocked_by?per_page=100`, `oops`)
    fake.views.set(`${SHOP}#5`, { ...fake.view(p1(5), SHOP), body: `Needs first: #11` })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    fake.views.set(`${SHOP}#6`, fake.view(issue(6, [`p1-critical`, `in-progress`]), SHOP))
    const result = await tick(deps(sql, fake))
    // 1 waits from the plan on, so the pass never reaches it; 4's unreadable list keeps it queued.
    expect(result?.lines).toContain(`${SHOP}#1 waits: blocked by acme/seed#4`)
    expect(result?.decisions.length).toBe(10)
    const rows = await decisions(sql)
    const row = (kind: DecisionKind, n: number, reason: string, waitsOn: string[] = []) => ({
      kind,
      issue: `${SHOP}#${n}`,
      project: `shop`,
      reason,
      rank: n,
      waits_on: waitsOn,
    })
    expect(rows).toEqual([
      row(DecisionKind.Skipped, 1, `it waits in the new queue on acme/seed#4`),
      row(DecisionKind.Dropped, 2, `closed`),
      row(DecisionKind.Skipped, 3, `gh could not read it`),
      row(DecisionKind.Skipped, 4, `gh could not read what blocks it`),
      row(DecisionKind.Waiting, 5, `blocked by acme/shop#11`, [`acme/shop#11`]),
      row(DecisionKind.Dropped, 6, `no longer a candidate`),
      row(DecisionKind.WouldStart, 7, `next in the queue: p1`),
      row(DecisionKind.WouldStart, 8, `next in the queue: p1`),
      row(DecisionKind.Skipped, 9, `shop has 2 of 2 lead runs`),
      row(DecisionKind.Skipped, 10, `shop has 2 of 2 lead runs`),
    ])
    const queue = await items(sql)
    expect(queue.map((q) => [q.issue, q.status])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting],
      [`${SHOP}#10`, QueueStatus.Queued],
      [`${SHOP}#2`, QueueStatus.Dropped],
      [`${SHOP}#3`, QueueStatus.Queued],
      [`${SHOP}#4`, QueueStatus.Queued],
      [`${SHOP}#5`, QueueStatus.Waiting],
      [`${SHOP}#6`, QueueStatus.Dropped],
      [`${SHOP}#7`, QueueStatus.Queued],
      [`${SHOP}#8`, QueueStatus.Queued],
      [`${SHOP}#9`, QueueStatus.Queued],
    ])
  })
})

Deno.test(`an issue another run works on is skipped, and a pass that starts nothing says so`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await run(sql, { mode: 1, issue: `${SHOP}#1` })
    await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Skipped, `another run works on acme/shop#1`],
      [DecisionKind.Stopped, `1 queued item(s) skipped, none started`],
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await tick(deps(sql, github()))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Stopped, `no queued item`],
    ])
  })
})

Deno.test(`an issue whose closing PR a run works on is skipped, and a failed read skips it too`, async () => {
  const closing = [{ number: 1, repository: { name: `shop`, owner: { login: `acme` } } }]
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#12` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.closing.set(`${SHOP}#12`, closing)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      anotherRunWorks(`${SHOP}#12`),
    ])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await run(sql, { mode: 1, issue: `${SHOP}#12` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.closing.set(`${SHOP}#12`, closing)
    fake.failing.add(`${SHOP}#12`)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      unreadClosing(`${SHOP}#12`),
    ])
  })
})

Deno.test(`an item naming over 50 issues it needs first is skipped without asking about each`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const needs = Array.from({ length: 51 }, (_, i) => `#${i + 100}`).join(` `)
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: ${needs}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      `it names 51 issues it needs first, over 50`,
    ])
    expect(fake.calls.filter((argv) => argv.includes(`state,url`))).toEqual([])
  })
})

Deno.test(`an issue under its repository's new name is queued once, under the registered name`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // GitHub renamed shop to store. A stale row holds shop#2 under the new name, and shop#1 needs
    // it first under that name too.
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
        updated_at)
      VALUES (${uuidV7()}, 'acme/store#2', 'store', 't', 'p1', 2, ${QueueStatus.Queued}, ${NOW},
        ${NOW})`
    const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
    fake.renames.set(SHOP, `acme/store`)
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: acme/store#2`,
    })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`renamed acme/store#2 to ${SHOP}#2`)
    expect((await items(sql)).map((row) => row.issue)).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    const rows = await decisions(sql)
    expect(rows.filter((row) => row.issue === `${SHOP}#1`).map((row) => row.waits_on)).toEqual([
      [`${SHOP}#2`],
    ])
    expect(rows.filter((row) => !String(row.issue).startsWith(`${SHOP}#`))).toEqual([])
  })
})

Deno.test(`an item whose "Needs first" issue cannot be read is skipped, never started`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
    // 1 needs 11, whose read fails; 2 needs 12, which is closed.
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: #11`,
    })
    fake.views.set(`${SHOP}#11`, fake.view(issue(11), SHOP))
    fake.failing.add(`${SHOP}#11`)
    fake.views.set(`${SHOP}#2`, {
      ...fake.view(issue(2, [`p1-critical`]), SHOP),
      body: `Needs first: #12`,
    })
    fake.views.set(`${SHOP}#12`, { ...fake.view(issue(12), SHOP), state: `CLOSED` })
    await tick(deps(sql, fake))
    const rows = (await decisions(sql)).filter((d) => String(d.issue).startsWith(`${SHOP}#`))
    expect(rows.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
    expect(rows[0].reason).toBe(`gh could not read ${SHOP}#11`)
  })
})

Deno.test(`an item whose "Needs first" names its open parent epic is not held by it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: #50`,
    })
    fake.views.set(`${SHOP}#50`, fake.view(issue(50, [`epic`]), SHOP))
    fake.parents.set(`${SHOP}#1`, {
      number: 50,
      state: `open`,
      repository_url: `https://api.github.com/repos/${SHOP}`,
    })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.waits_on])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, []],
    ])
  })
})

Deno.test(`an item whose parent gh cannot read is skipped and stays queued, not parked behind its epic`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Needs first: #50`,
    })
    fake.views.set(`${SHOP}#50`, fake.view(issue(50, [`epic`]), SHOP))
    fake.raw.set(`api repos/${SHOP}/issues/1/parent`, `oops`)
    await tick(deps(sql, fake))
    expect((await decisions(sql))[0]).toMatchObject({
      kind: DecisionKind.Skipped,
      issue: `${SHOP}#1`,
      reason: `gh could not read its parent`,
      waits_on: [],
    })
    expect((await items(sql)).map((q) => [q.issue, q.status])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued],
    ])
  })
})

/**
 * A queue of the umbrella `#1`, whose task list names `#60` and whose sub-issue is `#61`, each
 * open with `labels`, or closed when `labels` is `null`.
 */
async function umbrella(sql: postgres.Sql, labels60: string[] | null, labels61: string[] | null) {
  await project(sql, SHOP, 1)
  const fake = github(issue(1, [`p1-critical`]))
  fake.views.set(`${SHOP}#1`, {
    ...fake.view(issue(1, [`p1-critical`]), SHOP),
    body: `## Children\n\n- [ ] #60 Home (screen demo)\n\nDone when #70 is fixed.`,
  })
  fake.views.set(`${SHOP}#60`, {
    ...fake.view(issue(60, labels60 ?? [`manual`]), SHOP),
    state: labels60 ? `OPEN` : `CLOSED`,
  })
  fake.subIssues.set(`${SHOP}#1`, [{
    number: 61,
    state: labels61 ? `open` : `closed`,
    repository_url: `https://api.github.com/repos/${SHOP}`,
    labels: (labels61 ?? []).map((name) => ({ name })),
  }])
  await tick(deps(sql, fake))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])
}

Deno.test(`an umbrella whose open children are all manual waits, naming them`, async () => {
  await withSchema(async (sql) => {
    expect(await umbrella(sql, [`manual`], [`manual`, `p2`])).toEqual([
      [
        DecisionKind.Waiting,
        `${SHOP}#1`,
        `${MANUAL_CHILDREN}${SHOP}#60, ${SHOP}#61`,
        [`${SHOP}#60`, `${SHOP}#61`],
      ],
      // Nothing else is queued, so the pass stops after it.
      [DecisionKind.Stopped, null, `no queued item`, []],
    ])
  })
})

Deno.test(`an umbrella with an open child without manual would start`, async () => {
  await withSchema(async (sql) => {
    const rows = await umbrella(sql, [`manual`], [`p2`])
    expect(rows.map(([kind, issue]) => [kind, issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
  })
})

Deno.test(`an umbrella with no open children would start as before`, async () => {
  await withSchema(async (sql) => {
    const rows = await umbrella(sql, null, null)
    expect(rows.map(([kind, issue]) => [kind, issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
  })
})

Deno.test(`an item naming the owner's fresh open PR waits on it and is queued again once it merges`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Base PR: #20`,
    })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    // The wake reads the waited-on ref with `issueOrPullRequest`, answered from `views`.
    fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason, d.waits_on])[0]).toEqual(
      [DecisionKind.Waiting, `${SHOP}#1`, `blocked by ${SHOP}#20`, [`${SHOP}#20`]],
    )
    fake.views.set(`${SHOP}#20`, { ...fake.view(issue(20), SHOP), state: `MERGED` })
    fake.namedPulls.set(`${SHOP}#20`, { ...OPEN_PULL, state: `MERGED` })
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, []],
    ])
  })
})

Deno.test(`an item waiting on the owner's open PR is queued again and starts once the PR is 8 days untouched`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, {
      ...fake.view(issue(1, [`p1-critical`]), SHOP),
      body: `Base PR: #20`,
    })
    fake.namedPulls.set(`${SHOP}#20`, OPEN_PULL)
    fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#20`]],
    ])
    // The PR stays open, last updated a day before `NOW`, and the clock moves 8 days.
    const later = new Date(NOW.getTime() + 8 * 86_400_000)
    await tick({ ...deps(sql, fake), now: () => later })
    expect((await items(sql)).map((q) => [q.issue, q.status, q.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, []],
    ])
    expect((await decisions(sql)).filter((d) => d.issue === `${SHOP}#1`).map((d) => d.kind).at(-1))
      .toBe(DecisionKind.WouldStart)
  })
})

Deno.test(`an item naming no issue or pull request makes no read of named pull requests`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
    expect(fake.calls.filter(readsNamedPulls)).toEqual([])
  })
})

Deno.test(`an item whose named pull requests gh cannot read is skipped with a reason`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#1`, { ...fake.view(issue(1, [`p1-critical`]), SHOP), body: `See #20` })
    fake.failing.add(`${SHOP}#20`)
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])[0]).toEqual([
      DecisionKind.Skipped,
      UNREAD_PULLS,
    ])
  })
})

/**
 * #1 repairs the owner's open PR #20, which closes #99. `block` makes GitHub say #99 is blocked by
 * #1, so that each would wait on the other.
 */
function repair(body = `Repairs #20.`, label = `p1-critical`) {
  const fake = github(issue(1, [label]))
  const view = { ...fake.view(issue(1, [label]), SHOP), body }
  fake.views.set(`${SHOP}#1`, view)
  fake.views.set(`${SHOP}#20`, fake.view(issue(20), SHOP))
  fake.namedPulls.set(`${SHOP}#20`, {
    ...OPEN_PULL,
    files: { nodes: [{ path: `cn/join.ts` }], pageInfo: { hasNextPage: false } },
  })
  const block = () =>
    fake.blockedBy.set(`${SHOP}#99`, [
      { number: 1, state: `open`, repository_url: `https://api.github.com/repos/${SHOP}` },
    ])
  return { fake, view, block }
}

const AGAIN = `queued ${SHOP}#1 again: ${SHOP}#20 closes an issue that waits on it`
const rowStates = async (sql: postgres.Sql) =>
  (await items(sql)).map((q) => [q.issue, q.status, q.waits_on])
const WAITS = [[`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#20`]]]
const kinds = (result: TickResult | null) => result?.decisions.map((d) => d.kind)

Deno.test(`an item naming a pull request whose issue waits on it would start`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake, block } = repair()
    block()
    expect(kinds(await tick(deps(sql, fake)))).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`a row waiting on a pull request whose issue waits on it is queued again once, and would start`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake, block } = repair()
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual(WAITS)
    block()
    const second = await tick(deps(sql, fake))
    expect(second?.lines).toContain(AGAIN)
    expect(kinds(second)).toEqual([DecisionKind.WouldStart])
    const third = await tick(deps(sql, fake))
    expect(third?.lines).not.toContain(AGAIN)
    expect(kinds(third)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`an unreadable blocker list of the closed issue keeps the wait until it can be read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake, block } = repair()
    block()
    fake.failing.add(`${SHOP}#99`)
    await tick(deps(sql, fake))
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual(WAITS)
    fake.failing.delete(`${SHOP}#99`)
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(AGAIN)
    expect(kinds(result)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`of two pull requests only the one that is no loop holds, and a row on both stays`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const real = {
      ...OPEN_PULL,
      closingIssuesReferences: { nodes: [{ number: 98, repository: { nameWithOwner: SHOP } }] },
    }
    const { fake, block } = repair(`Repairs #20, after #21.`)
    fake.views.set(`${SHOP}#21`, fake.view(issue(21), SHOP))
    fake.namedPulls.set(`${SHOP}#21`, real)
    await tick(deps(sql, fake))
    const both = [[`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#20`, `${SHOP}#21`]]]
    expect(await rowStates(sql)).toEqual(both)
    block()
    const result = await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual(both)
    expect(result?.lines.filter((line) => line.includes(`again`))).toEqual([])
    // Planned afresh, the item waits on the real one only.
    await sql`DELETE FROM queue_items`
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual([[`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#21`]]])
  })
})

Deno.test(`an item released from a loop is still not started when claimed or held by the owner`, async () => {
  await withSchema(async (sql) => {
    // The owner's hold is read for live projects only.
    await liveShop(sql)
    await ownUsage(sql)
    const { fake, view, block } = repair()
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual(WAITS)
    block()
    fake.history.set(`${SHOP}#1`, [{
      __typename: `UnlabeledEvent`,
      createdAt: `2026-11-11T05:00:00Z`,
      label: { name: `manual` },
    }, {
      __typename: `IssueComment`,
      createdAt: `2026-11-11T05:01:00Z`,
      body: `<!-- agent --> relabelled`,
      author: { login: `acme` },
    }])
    const held = await tick(deps(sql, fake))
    expect(held?.lines).toContain(AGAIN)
    expect(kinds(held)).toEqual([DecisionKind.Skipped, DecisionKind.Stopped])
    expect(held?.decisions[0].reason).toContain(AGENT_REMOVED)
    fake.history.delete(`${SHOP}#1`)
    fake.views.set(`${SHOP}#1`, { ...view, labels: [{ name: `in-progress` }] })
    const claimed = kinds(await tick(deps(sql, fake)))
    expect(claimed).toContain(DecisionKind.Dropped)
    expect(claimed).not.toContain(DecisionKind.Start)
  })
})

const IDLE_AGAIN = `queued ${SHOP}#1 again: no run is working on ${SHOP}#20`
const tooling = () => repair(`Repairs #20.`, `p1-tooling`)

Deno.test(`a p1-tooling item naming an idle pull request would start, a p1-critical one waits`, async () => {
  const cases: [string, DecisionKind][] = [
    [`p1-tooling`, DecisionKind.WouldStart],
    [`p1-critical`, DecisionKind.Waiting],
  ]
  for (const [label, kind] of cases) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      const { fake } = repair(`Repairs #20.`, label)
      expect([label, kinds(await tick(deps(sql, fake)))?.[0]]).toEqual([label, kind])
    })
  }
})

Deno.test(`a p1-tooling row waits while a run works on its pull request's issue, then is queued again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await run(sql, { mode: 1, issue: `${SHOP}#99` })
    const { fake } = tooling()
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual(WAITS)
    await sql`DELETE FROM engine_runs`
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(IDLE_AGAIN)
    expect(kinds(result)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`a p1-tooling item waits on a pull request whose issue starts earlier in the pass`, async () => {
  await withSchema(async (sql) => {
    // Three slots: the planning run of the pass takes one.
    await project(sql, SHOP, 3)
    const { fake } = tooling()
    const both = github(issue(99, [`p1-critical`]), issue(1, [`p1-tooling`]))
    for (const [ref, view] of fake.views) both.views.set(ref, view)
    both.namedPulls = fake.namedPulls
    const result = await tick(deps(sql, both))
    const onIssues = result?.decisions.filter((d) => d.issue !== null)
    expect(onIssues?.map((d) => [d.issue, d.kind]).slice(0, 2)).toEqual([
      [`${SHOP}#99`, DecisionKind.WouldStart],
      [`${SHOP}#1`, DecisionKind.Waiting],
    ])
  })
})

Deno.test(`a p1-tooling item naming an idle pull request waits on an open blocker GitHub lists`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake } = tooling()
    // Planned and startable first, so that the start check is what reads the blocker.
    await tick(deps(sql, fake))
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 50, state: `open`, repository_url: `https://api.github.com/repos/${SHOP}` },
    ])
    await tick(deps(sql, fake))
    expect(await rowStates(sql)).toEqual([[`${SHOP}#1`, QueueStatus.Waiting, [`${SHOP}#50`]]])
  })
})

/** {@link repair}, with #20 changing `path`. */
function repairOf(path: string, body: string) {
  const found = repair(body)
  found.fake.namedPulls.set(`${SHOP}#20`, {
    ...OPEN_PULL,
    files: { nodes: [{ path }], pageInfo: { hasNextPage: false } },
  })
  return found
}

Deno.test(`a fix that cites a pull request's test in its Evidence starts`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const evidence = `<details><summary>Evidence</summary>\n\ncn/join.test.ts:12\n\n</details>`
    const { fake, block } = repairOf(`cn/join.test.ts`, `Repairs #20.\n\n${evidence}`)
    block()
    const result = await tick(deps(sql, fake))
    expect(kinds(result)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`a fix that may share a pull request's files says so, and starts on the owner's comment`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake, view, block } = repairOf(`cn/join.ts`, `Repairs #20 in cn/join.ts.`)
    block()
    const hinted = `blocked by ${SHOP}#20; ${SHOP}#20 also waits on this issue, but may change ` +
      `the same files: comment "Independent of ${SHOP}#20" to start it`
    const rows = async () => (await items(sql)).map((q) => [q.status, q.reason])
    await tick(deps(sql, fake))
    expect(await rows()).toEqual([[QueueStatus.Waiting, hinted]])
    await tick(deps(sql, fake))
    expect(await rows()).toEqual([[QueueStatus.Waiting, hinted]])
    fake.views.set(`${SHOP}#1`, {
      ...view,
      comments: [{ author: { login: `acme` }, body: `Independent of ${SHOP}#20` }],
    })
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(AGAIN)
    expect(kinds(result)).toEqual([DecisionKind.WouldStart])
  })
})

Deno.test(`a fix that another pull request also holds is told of no way to start it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const { fake, block } = repairOf(`cn/join.ts`, `Repairs #20 in cn/join.ts, after #21.`)
    fake.views.set(`${SHOP}#21`, fake.view(issue(21), SHOP))
    fake.namedPulls.set(`${SHOP}#21`, { ...OPEN_PULL, closingIssuesReferences: { nodes: [] } })
    block()
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => q.reason)).toEqual([`blocked by ${SHOP}#20, ${SHOP}#21`])
  })
})

Deno.test(`the queue keeps its order until the old engine would plan again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // A is queued; the older X loses `needs-decision` after the plan.
    const a = issue(5)
    const fake = github(a, issue(1, [`needs-decision`]))
    const first = await tick(deps(sql, fake))
    expect(first?.lines).toEqual([`planned 1 item(s): no queued item in ${SHOP}`])
    const raised = issue(1)
    fake.issues.set(SHOP, [a, raised])
    fake.views.set(`${SHOP}#1`, fake.view(raised, SHOP))
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#5`],
    ])
    expect(second?.lines).toEqual([])
    // A new p1-critical issue plans again, and the freed X joins the plan with it.
    const urgent = issue(9, [`p1-critical`])
    fake.issues.set(SHOP, [a, raised, urgent])
    fake.views.set(`${SHOP}#9`, fake.view(urgent, SHOP))
    const third = await tick(deps(sql, fake))
    expect(third?.lines).toEqual([`planned 3 item(s): the p1-critical or tooling issues changed`])
    expect(third?.decisions.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#9`],
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SHOP}#5`],
    ])
    expect(await sql`SELECT planned_at FROM queue_plan`).toEqual([{ planned_at: NOW }])
  })
})

/** Live acme/shop with a new issue 1, and acme/seed with none, after their first pass. */
async function twoProjects(sql: postgres.Sql) {
  await project(sql, SHOP, 1)
  await project(sql, SEED, 1, 1)
  await planned(sql)
  await planned(sql, SEED)
  const fake = github(issue(1))
  fake.issues.set(SEED, [])
  await tick(deps(sql, fake))
  return fake
}

/** The `planned …` lines of the next pass. */
const planLines = async (sql: postgres.Sql, fake: FakeGh) =>
  (await tick(deps(sql, fake)))?.lines.filter((line) => line.startsWith(`planned `))

Deno.test(`a drained project is planned while another has a queued item`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoProjects(sql)
    fake.issues.set(SEED, [issue(2)])
    fake.views.set(`${SEED}#2`, fake.view(issue(2), SEED))
    expect(await planLines(sql, fake)).toEqual([`planned 2 item(s): no queued item in ${SEED}`])
  })
})

Deno.test(`a project with nothing to add is not planned again, whatever the queue holds`, async () => {
  await withSchema(async (sql) => {
    const fake = await twoProjects(sql)
    expect(await planLines(sql, fake)).toEqual([])
    for (const status of [QueueStatus.Waiting, QueueStatus.Blocked]) {
      await sql`UPDATE queue_items SET status = ${status}, waits_on = ${[`other/lib#4`]},
        reason = 'held'`
      expect(await planLines(sql, fake)).toEqual([])
    }
  })
})

Deno.test(`a queued item with a handoff survives a plan from a full issue list without it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    const ref = `${SHOP}#2000`
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${ref}, 'shop', 't', 'p1', 1, ${QueueStatus.Queued},
        'Next: open the PR.', ${NOW}, ${NOW})`
    const fake = github()
    fake.issues.set(SHOP, Array.from({ length: 1000 }, (_, i) => issue(i + 1, [`manual`])))
    fake.views.set(ref, fake.view(issue(2000, [`p1-critical`]), SHOP))
    const result = await tick(deps(sql, fake))
    expect(result?.lines).toContain(`planned 0 item(s): the project list changed`)
    expect(await sql`SELECT status, handoff FROM queue_items WHERE issue = ${ref}`).toEqual([
      { status: QueueStatus.Queued, handoff: `Next: open the PR.` },
    ])
  })
})

Deno.test(`p2-high fixes in acme/dotfiles and acme/ringmaster are queued as tooling`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github()
    fake.issues.set(`acme/dotfiles`, [issue(2, [`p2-high`])])
    fake.issues.set(`acme/ringmaster`, [issue(3, [`p2-high`])])
    await tick(deps(sql, fake))
    expect((await items(sql)).map((q) => [q.issue, q.source])).toEqual([
      [`acme/dotfiles#2`, `tooling`],
      [`acme/ringmaster#3`, `tooling`],
    ])
  })
})

Deno.test(`tooling goes behind its project's milestone items, and all start with free slots`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    // A handoff is no new start, so all three fit under the cap of new starts.
    await oldItem(sql, `${SHOP}#3`, { handoff: `Next: open the PR.`, source: `milestone:Now` })
    await tick(deps(sql, withMilestone()))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`, `next in the queue: milestone:Now`],
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: milestone:Now`],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1-tooling`],
    ])
  })
})

Deno.test(`a milestone item takes its project's one free lead slot before tooling`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await tick(deps(sql, withMilestone()))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`, `next in the queue: milestone:Now`],
      [DecisionKind.Skipped, `${SHOP}#1`, projectFull(`shop`, 1, 1)],
      [DecisionKind.Skipped, `${SHOP}#2`, projectFull(`shop`, 1, 1)],
    ])
  })
})

Deno.test(`a tooling item starts in a free slot while a milestone item is claimed and running`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
        lease_until, planned_at, updated_at) VALUES (${uuidV7()}, ${`${SHOP}#3`}, 'shop', 't',
        'milestone:Now', 1, ${QueueStatus.Claimed}, ${uuidV7()},
        ${new Date(NOW.getTime() + 3_600_000)}, ${NOW}, ${NOW})`
    await run(sql, { issue: `${SHOP}#3` })
    const fake = github(issue(2, [`p1-tooling`]), issue(3, [`p1-tooling`], `Now`))
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1-tooling`],
    ])
    expect((await items(sql))[1]).toMatchObject({
      issue: `${SHOP}#3`,
      status: QueueStatus.Claimed,
    })
  })
})

Deno.test(`a would-start fills the ceiling and the pass stops there`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await meta(sql, `max_leads`, `1`)
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an exclusive item holds its project: the next item is skipped`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    await tick(deps(sql, github(issue(1, [`p1-critical`, `exclusive`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop runs alone: acme/shop#1`],
    ])
  })
})

Deno.test(`an item the old tick merges in code is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an item the old tick merges in code is skipped before a full ceiling ends the pass`, async () => {
  await withSchema(async (sql) => {
    // No planning input: the planning run takes the only slot under the ceiling.
    await project(sql, SHOP, 5)
    await meta(sql, `max_leads`, `1`)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    await tick(deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldPlan, null, `plan ${SHOP}: 2 candidates`],
      [DecisionKind.Skipped, `${SHOP}#1`, MERGING],
      [DecisionKind.Stopped, null, `1 of 1 lead runs are active overall`],
    ])
  })
})

Deno.test(`an item whose last run parked with nothing done is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    // One empty park after a done run: the done run ends the streak, so the hold is 1 hour.
    // Named `tick`, so no continuation of the park is decided.
    const before = new Date(NOW.getTime() - 30 * 60_000)
    await parked(sql, { name: `tick`, issue: `${SHOP}#1`, at: before })
    await parked(sql, {
      name: `tick`,
      issue: `${SHOP}#1`,
      status: `done`,
      at: new Date(before.getTime() - 60_000),
    })
    // A park with a PR on issue 2 holds nothing.
    await parked(sql, { issue: `${SHOP}#2`, at: before, result: { prs: [`acme/shop#9`] } })
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1), p1(2))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [
        DecisionKind.Skipped,
        `${SHOP}#1`,
        emptyParkHeld(new Date(before.getTime() + 3600_000)),
      ],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an item of an idle-held project is skipped; another project's hold or an ended one is not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await meta(sql, `idle_hold:seed`, HOLD_UNTIL_UNPAUSED)
    await meta(sql, `idle_hold:shop`, new Date(NOW.getTime() - 1).toISOString())
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`],
    ])
    await sql`UPDATE engine_meta SET value = ${HOLD_UNTIL_UNPAUSED} WHERE key = 'idle_hold:shop'`
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, github(p1(1))))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, projectHeld(HOLD_UNTIL_UNPAUSED)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`the inputs hold each issue's last six ended runs, newest first, and each idle hold`, async () => {
  await withSchema(async (sql) => {
    const ref = `${SHOP}#1`
    for (let n = 0; n < 7; n++) {
      await parked(sql, { issue: ref, at: new Date(NOW.getTime() - n * 60_000) })
    }
    await parked(sql, { issue: ref, status: `running`, at: new Date(NOW.getTime() + 60_000) })
    await parked(sql, { issue: `${SHOP}#2`, result: null })
    await meta(sql, `idle_hold:seed`, HOLD_UNTIL_UNPAUSED)
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    const runs = inputs.endedRuns.get(ref)!
    expect(runs.map((run) => run.startedAt.getTime())).toEqual(
      [0, 1, 2, 3, 4, 5].map((n) => NOW.getTime() - n * 60_000),
    )
    expect(runs[0]).toEqual({
      status: `parked`,
      startedAt: NOW,
      endedAt: null,
      result: { handoff: `Next: open the PR.` },
    })
    expect(inputs.endedRuns.get(`${SHOP}#2`)?.[0].result).toBe(null)
    expect(inputs.idleHolds).toEqual(new Map([[`seed`, HOLD_UNTIL_UNPAUSED]]))
  })
})

Deno.test(`an item the old queue holds done, blocked or waiting is skipped and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `done` })
    await oldItem(sql, `${SHOP}#2`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting` })
    await oldItem(sql, `${SHOP}#4`)
    const p1 = (n: number) => issue(n, [`p1-critical`])
    await tick(deps(sql, github(p1(1), p1(2), p1(3), p1(4), p1(5))))
    // 4's old row is queued and 5 has none: both take the project's two slots.
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`done`)],
      [DecisionKind.Skipped, `${SHOP}#2`, oldQueueHolds(`blocked`)],
      [DecisionKind.Skipped, `${SHOP}#3`, oldQueueHolds(`waiting`)],
      [DecisionKind.WouldStart, `${SHOP}#4`, `next in the queue: p1`],
      [DecisionKind.WouldStart, `${SHOP}#5`, `next in the queue: p1`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status])).toEqual(
      [1, 2, 3, 4, 5].map((n) => [`${SHOP}#${n}`, QueueStatus.Queued]),
    )
  })
})

/**
 * The decisions of one tick with shop at one lead, issue 1 planned and the old queue holding it
 * `waiting` on `acme/seed#4`, whose state is `seed4`; `edited` moves issue 1's `updatedAt` past
 * the old row's `updated_at`, with the owner's edit of its body as the cause.
 */
async function oldWaiting(sql: postgres.Sql, seed4: `OPEN` | `CLOSED`, edited = false) {
  await project(sql, SHOP, 1)
  await planned(sql)
  await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
  const one = issue(1, [`p1-critical`])
  const at = `2026-11-12T05:01:00Z`
  const fake = github(edited ? { ...one, updatedAt: at } : one)
  if (edited) fake.changes.set(`${SHOP}#1`, { lastEditedAt: at, editor: { login: `acme` } })
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: seed4 })
  await tick(deps(sql, fake))
  return (await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])
}

Deno.test(`an old waiting item whose issue changed since its row is not skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `OPEN`, true)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an old waiting item whose blocker closed is not skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `CLOSED`)).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`an old waiting item, unchanged, with an open blocker is skipped`, async () => {
  await withSchema(async (sql) => {
    expect(await oldWaiting(sql, `OPEN`)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, oldQueueHolds(`waiting`)],
      [DecisionKind.Stopped, null, `1 queued item(s) skipped, none started`],
    ])
  })
})

Deno.test(`the inputs hold each old item done, blocked or waiting with its status, no other`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`acme/seed#4`] })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`)
    await oldItem(sql, `${SHOP}#4`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#5`, { status: `claimed` })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    const held = (n: number, status: string, waitsOn: string[] = []) =>
      [`${SHOP}#${n}`, {
        issue: `${SHOP}#${n}`,
        title: `t`,
        source: `p1`,
        rank: 1,
        status,
        reason: null,
        updatedAt: NOW,
        waitsOn,
      }] as const
    expect(inputs.held).toEqual(
      new Map([held(1, `waiting`, [`acme/seed#4`]), held(2, `done`), held(4, `blocked`)]),
    )
    expect(inputs.blockedOrDone).toEqual([`${SHOP}#2`, `${SHOP}#4`])
  })
})

/** Shop's issue 9, which other items wait on, `OPEN` or `CLOSED`. */
const BLOCKER = `${SHOP}#9`

/** Shop live at `leads` with own usage; answers a fake `gh` with `issues` open and 9 in `state`. */
async function liveShopWith(sql: postgres.Sql, leads = 1) {
  await liveShop(sql, leads)
  await ownUsage(sql)
  return (state: `OPEN` | `CLOSED`, ...issues: ReturnType<typeof issue>[]) => {
    const fake = github(...issues)
    fake.views.set(BLOCKER, { ...fake.view(issue(9), SHOP), state })
    return fake
  }
}

/** Adds `ref`'s new queue row, waiting on `waitsOn`. */
const ownWaiting = (sql: postgres.Sql, ref: string, waitsOn: string[]) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${ref}, ${ref.split(`/`)[1].split(`#`)[0]}, 't', 'p1', 1,
      ${QueueStatus.Waiting}, ${waitsOn}::text[], ${NOW}, ${NOW})`

Deno.test(`a live project's old waiting item waits in the new queue and starts when its blocker closes`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [BLOCKER] })
    const first = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(first?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([BLOCKER])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.waits_on])).toEqual([
      [`${SHOP}#1`, QueueStatus.Waiting, [BLOCKER]],
    ])
    const second = await tick(deps(sql, gh(`CLOSED`, P1(1))))
    expect(rowsOf(second?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's old blocked, done and waiting items are carried once, never skipped as old holds`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql, 2)
    await oldItem(sql, `${SHOP}#1`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting`, waitsOn: [BLOCKER] })
    const open = () => gh(`OPEN`, P1(1), P1(2), P1(3), P1(4))
    const result = await tick(deps(sql, open()))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#3`, waitsInQueue([BLOCKER])],
      [DecisionKind.Start, `${SHOP}#4`, `next in the queue: p1`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Blocked, `carried from the old queue, blocked`],
      [`${SHOP}#2`, QueueStatus.Done, `carried from the old queue, done`],
      [`${SHOP}#3`, QueueStatus.Waiting, `carried from the old queue, waiting`],
      [`${SHOP}#4`, QueueStatus.Queued, null],
    ])
    // An answer queues 1 again: its old row still says blocked, and no later pass carries it.
    await sql`UPDATE queue_items SET status = ${QueueStatus.Queued}, reason = NULL
      WHERE issue = ${`${SHOP}#1`}`
    const again = await tick(deps(sql, open()))
    expect(rowsOf(again?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#3`, waitsInQueue([BLOCKER])],
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Start, `${SHOP}#4`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's item waiting on a JSR version in the new queue only is woken when it is published`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1)), signals(), published))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `woken: ${JSR} is published`],
    ])
  })
})

Deno.test(`a live project's JSR wake bumps its pins before the requeue, and its reason says so`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR])
    const asked: [string, readonly string[]][] = []
    const pins = (issue: string, refs: readonly string[]) => {
      asked.push([issue, refs])
      return Promise.resolve(`The tick bumped it.`)
    }
    const result = await tick({ ...deps(sql, gh(`OPEN`, P1(1)), signals(), published), pins })
    expect(asked).toEqual([[`${SHOP}#1`, [JSR]]])
    expect(result?.lines).toContain(`pin bump of ${SHOP}#1: The tick bumped it.`)
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `woken: ${JSR} is published`],
    ])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Queued, `${JSR} is published. The tick bumped it.`],
    ])
  })
})

Deno.test(`a JSR wake of two waits one newer version meets bumps that version once`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    const [older, newer] = [`1.2.2`, `1.2.4`].map((v) => `jsr:@spy4x/platform@${v}`)
    await ownWaiting(sql, `${SHOP}#1`, [JSR, older])
    const asked: [string, readonly string[]][] = []
    const pins = (issue: string, refs: readonly string[]) => {
      asked.push([issue, refs])
      return Promise.resolve(`The tick bumped it.`)
    }
    const reads = conditions({ jsrMet: () => Promise.resolve(newer) })
    await tick({ ...deps(sql, gh(`OPEN`, P1(1)), signals(), reads), pins })
    expect(asked).toEqual([[`${SHOP}#1`, [newer]]])
    expect((await items(sql)).map((row) => row.reason)).toEqual([
      `${newer} is published, newer than the awaited ${JSR}. The tick bumped it.`,
    ])
  })
})

Deno.test(`a live project's frozen old wait no longer wakes its item`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    // Carried already; since then the new queue put 1 waiting on an open issue of its own.
    await sql`UPDATE queue_projects SET holds_carried_at = ${NOW}`
    await oldItem(sql, `${SHOP}#1`, { status: `waiting`, waitsOn: [`not before 2026-11-01`] })
    await ownWaiting(sql, `${SHOP}#1`, [BLOCKER])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([BLOCKER])],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a waiting item that names nothing it waits on is skipped until its issue changes or for 24 hours`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [
        DecisionKind.Skipped,
        `${SHOP}#1`,
        `it waits in the new queue until its issue changes or for 24 hours: ` +
        `it names nothing it waits on`,
      ],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`waiting items on a wait cycle are skipped with the cycle in their reason`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [`${SHOP}#2`])
    await ownWaiting(sql, `${SHOP}#2`, [`${SHOP}#1`])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1), P1(2))))
    const cycle = (a: number, b: number) =>
      `; a wait cycle holds it: ${SHOP}#${a} → ${SHOP}#${b} → ${SHOP}#${a}`
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `${waitsInQueue([`${SHOP}#2`])}${cycle(1, 2)}`],
      [DecisionKind.Skipped, `${SHOP}#2`, `${waitsInQueue([`${SHOP}#1`])}${cycle(2, 1)}`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a waiting item's skip names every wait in stored order, a JSR version included`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await ownWaiting(sql, `${SHOP}#1`, [JSR, BLOCKER])
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `it waits in the new queue on ${JSR}, ${BLOCKER}`],
      [DecisionKind.Stopped, null, `no queued item`],
    ])
  })
})

Deno.test(`a live project's item whose old row still merges a PR is started, not skipped as merging`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 12 } })
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
  })
})

Deno.test(`a live project's old pipeline watch neither wakes nor holds its item`, async () => {
  await withSchema(async (sql) => {
    const gh = await liveShopWith(sql)
    // An empty list counts as passed: a shadow project's item wakes on it (see below).
    await oldItem(sql, `${SHOP}#1`, { watches: [] })
    const result = await tick(deps(sql, gh(`OPEN`, P1(1))))
    expect(rowsOf(result?.decisions)).toEqual([
      [DecisionKind.Start, `${SHOP}#1`, `next in the queue: p1`],
    ])
    expect(result?.lines.filter((line) => line.startsWith(`pipeline watch`))).toEqual([])
  })
})

Deno.test(`the inputs name only queued old items with a PR to merge`, async () => {
  await withSchema(async (sql) => {
    await oldItem(sql, `${SHOP}#1`, { merges: { pr: 1 } })
    await oldItem(sql, `${SHOP}#2`, { status: `waiting`, merges: { pr: 2 } })
    await oldItem(sql, `${SHOP}#3`)
    await oldItem(sql, `${SHOP}#4`, { merges: { pr: 4 } })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.merging).toEqual([`${SHOP}#1`, `${SHOP}#4`])
  })
})

Deno.test(`old items blocked, done or claimed settle their milestone, so the plan reaches the backlog`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await oldItem(sql, `${SHOP}#1`, { status: `blocked` })
    await oldItem(sql, `${SHOP}#2`, { status: `done` })
    await oldItem(sql, `${SHOP}#3`, { status: `waiting` })
    await oldItem(sql, `${SHOP}#5`, { status: `claimed` })
    const inputs = await sql.begin((tx) => readInputs(tx, NOW))
    expect(inputs.blockedOrDone).toEqual([`${SHOP}#1`, `${SHOP}#2`])
    expect(inputs.taken).toEqual([`${SHOP}#5`])
    const fake = github(issue(1, [], `Now`), issue(2, [], `Now`), issue(5, [], `Now`), issue(4))
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    const result = await tick(deps(sql, fake))
    expect(result?.lines[0]).toBe(`planned 1 item(s): no queued item in ${SHOP}`)
    expect((await items(sql)).map((row) => [row.issue, row.source])).toEqual([
      [`${SHOP}#4`, `backlog`],
    ])
  })
})

Deno.test(`in a full project, a blocked item waits from its plan on and its blocker elsewhere would start first`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, SEED, 1, 1)
    await planned(sql)
    await planned(sql, SEED)
    await run(sql)
    const fake = github(issue(1, [`p1-critical`]), issue(2))
    fake.issues.set(SEED, [])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`p4-low`]), `acme/seed`))
    const first = await tick(deps(sql, fake))
    expect(first?.lines).toEqual([
      `planned 2 item(s): no queued item in ${SHOP}`,
      `${SHOP}#1 waits: blocked by acme/seed#4`,
      `queued acme/seed#4 first: acme/shop#1 waits on it`,
    ])
    expect(first?.decisions.map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [
        DecisionKind.WouldStart,
        `acme/seed#4`,
        `acme/shop#1 waits on it; it runs outside its project's lead limit`,
      ],
      [DecisionKind.Skipped, `${SHOP}#2`, `shop has 1 of 1 lead runs`],
    ])
    expect((await items(sql)).find((row) => row.issue === `${SHOP}#1`)).toMatchObject({
      status: QueueStatus.Waiting,
      waits_on: [`acme/seed#4`],
    })
  })
})

Deno.test(`the tick never runs anything but gh, in shadow mode or off it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    await project(sql, `acme/seed`, 2, 1)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('seed', FALSE, ${NOW})`
    await ownUsage(sql)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(`acme/seed`, [issue(2, [`p1-critical`])])
    fake.views.set(`acme/seed#2`, fake.view(issue(2, [`p1-critical`]), `acme/seed`))
    const runs = await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#1`, `next in the queue: p1`],
      [DecisionKind.Start, `acme/seed#2`, `next in the queue: p1`],
    ])
    expect(fake.calls.length).toBeGreaterThan(0)
    expect(fake.calls.filter((argv) => argv[0] !== `gh`)).toEqual([])
    expect(await sql`SELECT COUNT(*)::INT AS n FROM engine_runs`).toEqual(runs)
  })
})

/**
 * One tick under a ceiling of 1, with shop registered, its #1 blocked by seed#4 (queued first as
 * its blocker) and its #2 next; `arrange` registers seed or not. Answers each item's decision.
 */
async function seedBlocks(sql: postgres.Sql, arrange: (fake: FakeGh) => Promise<unknown>) {
  await project(sql, SHOP, 5)
  await planned(sql)
  await meta(sql, `max_leads`, `1`)
  await ownCeiling(sql, 1)
  const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
  fake.blockedBy.set(`${SHOP}#1`, [
    { number: 4, state: `open`, repository_url: `https://api.github.com/repos/${SEED}` },
  ])
  fake.views.set(`${SEED}#4`, fake.view(issue(4, [`p4-low`]), SEED))
  await arrange(fake)
  await tick(deps(sql, fake))
  return (await decisions(sql)).filter((d) => d.issue !== null).map((d) => [
    d.kind,
    d.issue,
    ...d.kind === DecisionKind.Skipped && d.issue !== `${SHOP}#1` ? [d.reason] : [],
  ])
}

/**
 * A queued row of unregistered seed's issue 4 that the plan keeps (it has a stored merge), since
 * `queueBlockers` no longer queues one as a blocker.
 */
const seedParked = (sql: postgres.Sql) =>
  leftRow(sql, `${SEED}#4`, { merges: [{ pr: `${SEED}#9`, head: `a`.repeat(40) }] })

Deno.test(`an item of a project live in queue_projects starts`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async (fake) => {
        await project(sql, SEED, 2, 1)
        await sql`INSERT INTO queue_projects (project, shadow, updated_at)
          VALUES ('seed', FALSE, ${NOW})`
        await ownUsage(sql)
        fake.issues.set(SEED, [])
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Start, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of a project only queue_projects holds, in shadow mode, would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, () =>
        sql`INSERT INTO queue_projects (project, shadow, updated_at)
          VALUES ('seed', TRUE, ${NOW})`),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of an imported project would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async (fake) => {
        await project(sql, SEED, 2, 1)
        fake.issues.set(SEED, [])
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of a project only projects_added holds would start`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async () => {
        await sql`INSERT INTO projects_added (name, repo) VALUES ('seed', ${SEED})`
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.WouldStart, `${SEED}#4`],
    ])
  })
})

Deno.test(`an item of an unregistered project is skipped and takes no slot under the ceiling`, async () => {
  await withSchema(async (sql) => {
    expect(await seedBlocks(sql, () => seedParked(sql))).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`an unblock item of an unregistered project is dropped and never skipped as not registered`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const fake = github(P1(1))
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/${SEED}` },
    ])
    fake.views.set(`${SEED}#4`, fake.view(issue(4, [`p4-low`]), SEED))
    await leftRow(sql, `${SEED}#4`)
    await sql`UPDATE queue_items SET source = ${`unblock:${SHOP}#1`} WHERE issue = ${`${SEED}#4`}`
    const skips: number[] = []
    for (let tickNo = 0; tickNo < 3; tickNo++) {
      await tick(deps(sql, fake))
      skips.push((await decisions(sql)).filter((d) => d.reason === notRegistered(`seed`)).length)
    }
    expect(skips).toEqual([0, 0, 0])
    expect((await items(sql)).find((row) => row.issue === `${SEED}#4`)).toMatchObject({
      status: QueueStatus.Dropped,
      reason: `no longer a candidate`,
    })
  })
})

Deno.test(`an item of an unregistered project is skipped even when it finishes a merge`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async () => {
        await seedParked(sql)
        await oldItem(sql, `${SEED}#4`, { merges: { pr: 12 } })
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`an item of an unregistered project is skipped even when it holds a handoff`, async () => {
  await withSchema(async (sql) => {
    expect(
      await seedBlocks(sql, async () => {
        await seedParked(sql)
        await oldItem(sql, `${SEED}#4`, { handoff: `Next: open the PR.` })
      }),
    ).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SEED}#4`, notRegistered(`seed`)],
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a start takes its project's lead slot, so the next item waits for one`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql)
    await ownUsage(sql)
    const result = await tick(
      deps(sql, github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))),
    )
    const rows = (result?.decisions ?? []).filter((d) => d.issue !== null)
    expect(rows.map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.Start, `${SHOP}#1`],
      [DecisionKind.Skipped, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a gh list that fails or answers bad JSON fails the tick and writes nothing`, async () => {
  for (const raw of [null, `<html>rate limited</html>`]) {
    await withSchema(async (sql) => {
      await project(sql, SHOP, 1)
      const fake = github(issue(1, [`p1-critical`]))
      if (raw === null) fake.failing.add(SHOP)
      else fake.raw.set(`issue list -R ${SHOP}`, raw)
      const outcome = await main([], deps(sql, fake))
      expect(outcome.code).toBe(1)
      expect(outcome.body.success).toBe(false)
      expect(await decisions(sql)).toEqual([])
      expect(await items(sql)).toEqual([])
    })
  }
})

Deno.test(`a planner order that is no list of refs fails the tick and writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await meta(sql, `planner_order:${SHOP}`, `{"not": "a list"}`)
    const outcome = await main([], deps(sql, github(issue(1, [`p1-critical`]))))
    expect(outcome).toEqual({
      code: 1,
      body: {
        success: false,
        error: `engine_meta planner_order:acme/shop is no list of owner/repo#n`,
      },
    })
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`a tick another tick holds back writes nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('engine-queue-tick:' || current_schema()))`
      expect(await main([], deps(sql, fake))).toEqual({
        code: 0,
        body: { success: true, output: { skipped: `another tick runs` } },
      })
    })
    expect(fake.calls).toEqual([])
    expect(await decisions(sql)).toEqual([])
  })
})

Deno.test(`the dry run prints the plan while another tick holds the lock`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('engine-queue-tick:' || current_schema()))`
      const dry = await main([`--dry-run`], deps(sql, fake))
      expect(dry.code).toBe(0)
      expect(dry.body).toMatchObject({
        success: true,
        output: {
          dryRun: true,
          decisions: [{ kind: `would_start`, issue: `${SHOP}#1` }],
        },
      })
    })
    expect(fake.calls.filter((argv) => !isRead(argv))).toEqual([])
    expect(await decisions(sql)).toEqual([])
    expect(await items(sql)).toEqual([])
  })
})

Deno.test(`the dry run prints the tick's decisions and keeps nothing, in the database or on GitHub`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const dry = await main([`--dry-run`], deps(sql, fake))
    expect(dry.code).toBe(0)
    expect(fake.calls.filter((argv) => !isRead(argv))).toEqual([])
    expect(await decisions(sql)).toEqual([])
    expect(await items(sql)).toEqual([])
    const real = await main([], deps(sql, fake))
    const printed = (outcome: typeof real) =>
      outcome.body.success ? (outcome.body.output as { decisions: unknown[] }).decisions : null
    expect(dry.body).toMatchObject({ success: true, output: { dryRun: true } })
    expect(printed(dry)).toEqual(printed(real))
    expect(printed(real)).toMatchObject([{ kind: `would_start`, issue: `${SHOP}#1` }])
    expect((await decisions(sql)).length).toBeGreaterThan(0)
  })
})

Deno.test(`the command refuses any argument but --dry-run and prints its decisions by name`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    expect((await main([`--dry`], deps(sql, fake))).code).toBe(2)
    expect(fake.calls).toEqual([])
    const outcome = await main([], deps(sql, fake))
    expect(outcome.code).toBe(0)
    expect(outcome.body).toMatchObject({
      success: true,
      output: { decisions: [{ kind: `would_start`, issue: `${SHOP}#1` }] },
    })
  })
})

/**
 * A {@link GitHub} port over `fake` that fails the test on a call to any method but the reads the
 * tick makes, and checks every `gh` command it runs is a read: `issue list` or `view`, `pr list`
 * or `view`, `search prs`, the blocker query, or `api` without a method or a field.
 */
function readsOnly(fake: FakeGh): GitHub {
  const github = ghCli(fake.exec)
  const reads = new Set([
    `listIssues`,
    `listMilestones`,
    `viewIssue`,
    `openBlockedBy`,
    `blockerLists`,
    `parent`,
    `isOpenIssue`,
    `isOpen`,
    `labelledSince`,
    `claimActivity`,
    `ownerChanges`,
    `ownOpenPulls`,
    `gateView`,
    `closes`,
    `repoIdentity`,
  ])
  return new Proxy(github, {
    get(target, name) {
      if (!reads.has(String(name))) throw new Error(`the tick called GitHub.${String(name)}`)
      return target[name as keyof GitHub]
    },
  })
}

/** The only GraphQL operation the two-candidate plan needs. */
const blockerFields = `repository { nameWithOwner } blockedBy(first: 100) {
          totalCount pageInfo { hasNextPage } nodes { number state repository { nameWithOwner } }
        }`
const blockerAliases = [1, 2].map((n, i) =>
  `r${i}: repository(owner: "acme", name: "shop") { issue(number: ${n}) { ${blockerFields} } }`
)
const blockerQuery = `query=query { ${blockerAliases.join(` `)} }`

/** Whether `argv` is a `gh` command that only reads. */
const isRead = (argv: string[]) =>
  argv[0] === `gh` &&
  ([`issue list`, `issue view`, `pr list`, `pr view`, `search prs`].includes(
    argv.slice(1, 3).join(` `),
  ) ||
    argv.length === 5 && argv.slice(1, 4).join(` `) === `api graphql -f` &&
      argv[4] === blockerQuery ||
    argv[1] === `api` &&
      !argv.some((arg) => [`-X`, `--method`, `-f`, `-F`, `--field`, `--raw-field`].includes(arg)))

Deno.test(`a parked run and a repository worth planning are decisions, and nothing starts`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 2)
    // A last planning input with an unreadable time counts as none, though it holds every candidate.
    await meta(
      sql,
      `planner_input:${SHOP}`,
      JSON.stringify({ at: `soon`, refs: [`${SHOP}#1`, `${SHOP}#2`] }),
    )
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const fake = github(issue(1), issue(2))
    const unblocked = {
      issue: {
        repository: { nameWithOwner: SHOP },
        blockedBy: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false } },
      },
    }
    fake.raw.set(
      `api graphql -f ${blockerQuery}`,
      JSON.stringify({ data: { r0: unblocked, r1: unblocked } }),
    )
    fake.views.set(`${SHOP}#7`, fake.view(issue(7), SHOP))
    const before = await sql`SELECT
      (SELECT COUNT(*)::INT FROM engine_runs) AS runs,
      (SELECT COUNT(*)::INT FROM engine_events) AS events,
      (SELECT COUNT(*)::INT FROM engine_queue) AS queue,
      (SELECT value FROM engine_meta WHERE key = ${`planner_input:${SHOP}`}) AS input`
    const result = await tick({ ...deps(sql, fake), github: readsOnly(fake) })
    expect((await decisions(sql)).map((d) => [d.kind, d.project, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `shop`, `${SHOP}#7`, `continue parked run ${id}`],
      [DecisionKind.WouldPlan, `shop`, null, `plan ${SHOP}: 2 candidates`],
      [DecisionKind.Skipped, `shop`, `${SHOP}#1`, `shop has 2 of 2 lead runs`],
      [DecisionKind.Skipped, `shop`, `${SHOP}#2`, `shop has 2 of 2 lead runs`],
      [DecisionKind.Stopped, null, null, `2 queued item(s) skipped, none started`],
    ])
    expect(result?.decisions.length).toBe(5)
    expect(fake.calls.filter((argv) => argv[2] === `graphql`)).toEqual([
      [`gh`, `api`, `graphql`, `-f`, blockerQuery],
    ])
    expect(fake.calls.filter((argv) => !isRead(argv))).toEqual([])
    expect(
      await sql`SELECT
      (SELECT COUNT(*)::INT FROM engine_runs) AS runs,
      (SELECT COUNT(*)::INT FROM engine_events) AS events,
      (SELECT COUNT(*)::INT FROM engine_queue) AS queue,
      (SELECT value FROM engine_meta WHERE key = ${`planner_input:${SHOP}`}) AS input`,
    )
      .toEqual(before)
    const outcome = await main([], { ...deps(sql, fake), github: readsOnly(fake) })
    const body = outcome.body as { output: { decisions: { kind: string }[] } }
    expect(body.output.decisions.map((d) => d.kind).slice(0, 2)).toEqual([
      `would_continue`,
      `would_plan`,
    ])
  })
})

Deno.test(`only top-level parked lead runs with a handoff, unclaimed, not continued, refused under twice`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
    const later = await parked(sql, { at: at(1) })
    const older = await parked(sql, { at: at(5) })
    const once = await parked(sql, { at: at(3) })
    await event(sql, once, `refused`)
    const twice = await parked(sql)
    await event(sql, twice, `refused`)
    await event(sql, twice, `refused`)
    await event(sql, await parked(sql), `continued`)
    const claimed = await parked(sql)
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
        updated_at) VALUES ('acme/shop#99', 't', 'backlog', 1, 'claimed', ${claimed}, ${NOW},
        ${NOW})`
    await parked(sql, { status: `done` })
    await parked(sql, { mode: 2 })
    await parked(sql, { parent: uuidV7() })
    await parked(sql, { name: `tick` })
    await parked(sql, { result: { handoff: `` } })
    await parked(sql, { result: { summary: `no handoff` } })
    await parked(sql, { result: null })
    const fake = github()
    await tick(deps(sql, fake))
    expect(
      (await decisions(sql)).filter((d) => d.kind === DecisionKind.WouldContinue).map((d) =>
        d.reason
      ),
    ).toEqual([older, once, later].map((id) => `continue parked run ${id}`))
  })
})

Deno.test(`a refused continuation is a skipped row, written nowhere else, and takes no slot`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`${SHOP}#7`, { ...fake.view(issue(7), SHOP), author: { login: `x` } })
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.Skipped, `continue ${id}: acme/shop#7 is not by acme`],
      [DecisionKind.WouldStart, `next in the queue: p1`],
    ])
    expect(await sql`SELECT COUNT(*)::INT AS n FROM engine_events`).toEqual([{ n: 0 }])
  })
})

Deno.test(`a planning run refused for the same reason on two ticks is one skipped row`, async () => {
  await withSchema(async (sql) => {
    // A focus repository the starter refuses as no owner/name: its live plan is refused each tick.
    const repo = `acme/..`
    await project(sql, repo, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('..', FALSE, ${NOW})`
    await ownUsage(sql)
    await sql`INSERT INTO waiting_checks (repo, checked_at) VALUES (${repo}, ${NOW})`
    const fake = github()
    fake.issues.set(repo, [issue(1), issue(2)])
    const reason = `planning ${repo}: its repository ${repo} is no owner/name`
    const refusals = async () =>
      (await sql`SELECT project, reason FROM tick_decisions
        WHERE kind = ${DecisionKind.Skipped} AND issue IS NULL AND reason LIKE 'planning %'`)
        .map((row) => [row.project, row.reason])
    await tick(deps(sql, fake))
    expect(await refusals()).toEqual([[`..`, reason]])
    await tick(deps(sql, fake))
    expect(await sql`SELECT COUNT(DISTINCT tick_id)::INT AS n FROM tick_decisions`)
      .toEqual([{ n: 2 }])
    expect(await refusals()).toEqual([[`..`, reason]])
  })
})

Deno.test(`continuations that fill the ceiling end the pass before GitHub is read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await meta(sql, `max_leads`, `1`)
    const id = await parked(sql)
    const fake = github(issue(1, [`p1-critical`]))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${id}`],
      [DecisionKind.Stopped, `1 of 1 lead runs are active overall`],
    ])
    expect(fake.calls).toEqual([])
    expect(await items(sql)).toEqual([])
  })
})

Deno.test(`a parked run continues before the stop for no project with a lead limit`, async () => {
  await withSchema(async (sql) => {
    // oko has a lead limit but is not registered, so it is no focus repository.
    await sql`INSERT INTO engine_project_limits (project, max_leads, updated_at)
      VALUES ('oko', 1, ${NOW})`
    const id = await parked(sql, { cwd: `/home/u/sync/code/oko` })
    const fake = github()
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.project, d.reason])).toEqual([
      [DecisionKind.WouldContinue, `oko`, `continue parked run ${id}`],
      [DecisionKind.Stopped, null, NO_FOCUS],
    ])
    expect(fake.calls).toEqual([])
  })
})

/** A fake `gh` that shows shop's issue 7 by `author` and in `state`. */
function parkedOn(author: string, state = `open`): FakeGh {
  const fake = github()
  fake.views.set(`${SHOP}#7`, { ...fake.view(issue(7), SHOP), author: { login: author } })
  fake.restIssues.set(`${SHOP}#7`, { number: 7, state, repository_url: `x` })
  return fake
}

/** The reasons of the tick's rows about the parked run `id`. */
async function aboutRun(sql: postgres.Sql, id: string) {
  return [...await decisions(sql)].filter((d) => d.reason.includes(id)).map((
    d,
  ) => [d.kind, d.reason])
}

/**
 * The decisions the passes returned about the parked run `id`, for a live project, whose `skipped`
 * ones are no row.
 */
const returnedAbout = (passes: (TickResult | null)[], id: string) =>
  passes.flatMap((pass) => pass?.decisions ?? []).filter((d) => d.reason.includes(id))
    .map((d) => [d.kind, d.reason])

const parkedEvents = (sql: postgres.Sql) =>
  sql`SELECT parked_id, kind, detail FROM tick_parked_events ORDER BY id`

Deno.test(`a live parked run is decided as a continue, and a shadow one only would continue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, id)).toEqual([[DecisionKind.Continue, `continue parked run ${id}`]])
    expect(result?.decisions.find((d) => d.kind === DecisionKind.Continue)?.parked).toBe(id)
    await sql`UPDATE queue_projects SET shadow = TRUE`
    await tick(deps(sql, parkedOn(`acme`)))
    expect((await aboutRun(sql, id)).at(-1)).toEqual([
      DecisionKind.WouldContinue,
      `continue parked run ${id}`,
    ])
  })
})

Deno.test(`a queued item on the issue of a continuation in the same pass is skipped, in any letter case`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await ownUsage(sql)
    // Another case in the owner only: the repository part names the project, shop.
    const ref = `ACME/shop#1`
    const id = await parked(sql, { issue: ref })
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(ref, fake.view(issue(1), SHOP))
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toContainEqual(
      [DecisionKind.Skipped, `${SHOP}#1`, `another run works on ${ref}`],
    )
    expect(await aboutRun(sql, id)).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${id}`],
    ])
  })
})

Deno.test(`a live project's own planning input holds its next plan until it is 12 hours old`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await ownUsage(sql)
    // The mirrored input is a week old; the starter's own, newer one is the last input.
    await meta(
      sql,
      `planner_input:${SHOP}`,
      JSON.stringify({ at: new Date(NOW.getTime() - PLAN_MAX_AGE_MS).toISOString(), refs: [] }),
    )
    await claimPlan(sql, SHOP, [`${SHOP}#1`], new Date(NOW.getTime() - PLAN_MIN_GAP_MS + 1))
    const plans = async () =>
      (await tick(deps(sql, github(issue(1), issue(2)))))?.decisions
        .filter((d) => d.kind === DecisionKind.Plan).map((d) => d.plan)
    expect(await plans()).toEqual([])
    await sql`UPDATE tick_plan_inputs SET at = ${new Date(NOW.getTime() - PLAN_MIN_GAP_MS)}`
    expect(await plans()).toEqual([{
      repo: SHOP,
      candidates: [
        { issue: `${SHOP}#1`, title: `Issue 1`, source: expect.any(String) },
        { issue: `${SHOP}#2`, title: `Issue 2`, source: expect.any(String) },
      ],
    }])
  })
})

Deno.test(`a live project's next plan follows the order its last planning run gave`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await sql`INSERT INTO queue_projects (project, shadow, updated_at)
      VALUES ('shop', FALSE, ${NOW})`
    await ownUsage(sql)
    await claimPlan(sql, SHOP, [`${SHOP}#1`, `${SHOP}#2`], NOW)
    await sql`UPDATE tick_plan_inputs SET order_refs = ${[`${SHOP}#2`, `${SHOP}#1`]}::text[]`
    await tick(deps(sql, github(issue(1), issue(2))))
    const rows = await sql`SELECT issue FROM queue_items ORDER BY rank, issue`
    expect(rows.map((row) => row.issue)).toEqual([`${SHOP}#2`, `${SHOP}#1`])
  })
})

Deno.test(`two lasting refusals give a live parked run up; an unreadable author never counts`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const stranger = await parked(sql, { issue: `${SHOP}#7` })
    // Issue 8 is open, but `gh issue view` cannot read its author.
    const unread = await parked(sql, { issue: `${SHOP}#8` })
    const fake = parkedOn(`stranger`)
    fake.restIssues.set(`${SHOP}#8`, { number: 8, state: `open`, repository_url: `x` })
    const passes = []
    for (let i = 0; i < 3; i++) passes.push(await tick(deps(sql, fake)))
    const refused = [DecisionKind.Skipped, `continue ${stranger}: ${SHOP}#7 is not by acme`]
    expect(returnedAbout(passes, stranger)).toEqual([refused, refused])
    const waits = [
      DecisionKind.Skipped,
      `continue ${unread}: could not read the author of ${SHOP}#8`,
    ]
    expect(returnedAbout(passes, unread)).toEqual([waits, waits, waits])
    const why = `${SHOP}#7 is not by acme`
    expect(await parkedEvents(sql)).toEqual([
      { parked_id: stranger, kind: 2, detail: why },
      { parked_id: stranger, kind: 2, detail: why },
    ])
  })
})

Deno.test(`a closed issue ends a live parked run, and reopening it does not bring the run back`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    const passes = [
      await tick(deps(sql, parkedOn(`acme`, `closed`))),
      await tick(deps(sql, parkedOn(`acme`))),
    ]
    expect(returnedAbout(passes, id)).toEqual([
      [DecisionKind.Skipped, `continue ${id}: ${SHOP}#7 is closed, so the run ends`],
    ])
    expect(await parkedEvents(sql)).toEqual([{ parked_id: id, kind: 3, detail: `${SHOP}#7` }])
  })
})

/** Records that the new engine's run `child` continues the parked run `parent`. */
const continued = (sql: postgres.Sql, parent: string, child: string) =>
  sql`INSERT INTO tick_parked_events (id, parked_id, kind, detail, at)
    VALUES (${uuidV7()}, ${parent}, 1, ${child}, ${NOW})`

/** Adds the new engine's lead run on shop's issue 7 that ended parked with a handoff. */
async function ownParked(sql: postgres.Sql, id = uuidV7()): Promise<string> {
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, result, issue)
    VALUES (${id}, ${`lead ${SHOP}#7`}, 3, 'opus', 'medium',
      '/home/u/sync/code/worktrees/shop/feat/x', 10800, 100000000, 99999, ${NOW}, ${NOW}, 3,
      ${sql.json({ status: `parked`, handoff: `Next: wait for CI.` })}, ${`${SHOP}#7`})`
  return id
}

Deno.test(`an already-continued parked run is never decided again`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const id = await parked(sql, { issue: `${SHOP}#7` })
    await continued(sql, id, uuidV7())
    await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, id)).toEqual([])
  })
})

Deno.test(`a continuation that parks again is continued once more, and the next park stays parked`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    const first = await parked(sql, { issue: `${SHOP}#7` })
    const second = await ownParked(sql)
    await continued(sql, first, second)
    // A parked run of the new engine that continues nothing has its handoff on its queue item.
    const own = await ownParked(sql)
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, second)).toEqual([
      [DecisionKind.Continue, `continue parked run ${second}`],
    ])
    expect(result?.decisions.find((d) => d.kind === DecisionKind.Continue)?.parked).toBe(second)
    expect(await aboutRun(sql, own)).toEqual([])
    // The starter reads the settings from the `runs` row.
    expect(await readParked(sql, second)).toEqual({
      id: second,
      issue: `${SHOP}#7`,
      cwd: `/home/u/sync/code/worktrees/shop/feat/x`,
      model: `opus`,
      handoff: `Next: wait for CI.`,
    })
    expect(await readParked(sql, own)).toBe(null)
    const third = await ownParked(sql)
    expect(await claimParked(sql, second, third, NOW)).toBe(true)
    const passes = [
      await tick(deps(sql, parkedOn(`acme`))),
      await tick(deps(sql, parkedOn(`acme`))),
    ]
    const why = `its chain holds 2 continuations, the limit, so it stays parked`
    expect(returnedAbout(passes, third)).toEqual([[
      DecisionKind.Skipped,
      `continue ${third}: ${why}`,
    ]])
    expect((await parkedEvents(sql)).at(-1)).toEqual({ parked_id: third, kind: 4, detail: why })
  })
})

Deno.test(`a continuation that parks again on a shadow project only would continue`, async () => {
  await withSchema(async (sql) => {
    await liveShop(sql, 5)
    await ownUsage(sql)
    await sql`UPDATE queue_projects SET shadow = TRUE`
    const first = await parked(sql, { issue: `${SHOP}#7` })
    const second = await ownParked(sql)
    await continued(sql, first, second)
    const result = await tick(deps(sql, parkedOn(`acme`)))
    expect(await aboutRun(sql, second)).toEqual([
      [DecisionKind.WouldContinue, `continue parked run ${second}`],
    ])
    expect(result?.decisions.some((d) => d.kind === DecisionKind.Continue)).toBe(false)
    expect((await parkedEvents(sql)).length).toBe(1)
  })
})

Deno.test(`an old-engine chain counts toward the limit: its second continuation stays parked`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const [first, second, third] = [uuidV7(), uuidV7(), uuidV7()]
    for (const id of [first, second]) await parked(sql, { id })
    await event(sql, first, `continued`, second)
    await event(sql, second, `continued`, third)
    const deep = await parked(sql, { id: third })
    await tick(deps(sql, github()))
    expect(await aboutRun(sql, deep)).toEqual([
      [
        DecisionKind.Skipped,
        `continue ${deep}: its chain holds 2 continuations, the limit, so it stays parked`,
      ],
    ])
  })
})

Deno.test(`a stale claim and the old engine's own claim are planned and would start; a live one is not`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const old = new Date(NOW.getTime() - 30 * 3600_000).toISOString()
    const fresh = new Date(NOW.getTime() - 3600_000).toISOString()
    // Adding a label updates the issue.
    const claim = (n: number) => ({ ...issue(n, [`p1-critical`, `in-progress`]), updatedAt: fresh })
    const fake = github(claim(3), claim(4), claim(5), claim(6))
    fake.labeled.set(`${SHOP}#3`, [[old]])
    fake.labeled.set(`${SHOP}#4`, [[fresh]])
    fake.labeled.set(`${SHOP}#5`, [[fresh]])
    fake.labeled.set(`${SHOP}#6`, [[old]])
    // 5 is the old engine's own claim; a run of the old engine works on the stale 6.
    await sql`INSERT INTO engine_queue (issue, title, source, rank, status, run_id, planned_at,
        updated_at) VALUES (${`${SHOP}#5`}, 't', 'p1', 1, 'claimed', ${uuidV7()}, ${NOW},
        ${NOW})`
    await run(sql, { mode: 1, issue: `${SHOP}#6` })
    const result = await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`, `next in the queue: p1; ${STALE_NOTE}`],
      [DecisionKind.WouldStart, `${SHOP}#5`, `next in the queue: p1`],
    ])
    // The starter's brief reads the flag, not the reason's text.
    const starts = result?.decisions.filter((d) => d.kind === DecisionKind.WouldStart)
    expect(starts?.map((d) => [d.issue, d.stale])).toEqual([
      [`${SHOP}#3`, true],
      [`${SHOP}#5`, undefined],
    ])
  })
})

Deno.test(`a queued item that keeps its run id is not dropped for its fresh in-progress label (spy4x/issuemill#1651)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    await planned(sql)
    const fresh = new Date(NOW.getTime() - 3600_000).toISOString()
    // Adding a label updates the issue.
    const claim = (n: number) => ({ ...issue(n, [`p1-critical`, `in-progress`]), updatedAt: fresh })
    const fake = github(claim(3), claim(4))
    for (const n of [3, 4]) fake.labeled.set(`${SHOP}#${n}`, [[fresh]])
    // 3 is a parked run's item, queued again with its run id; 4 has no run id.
    for (const [n, runId] of [[3, uuidV7()], [4, null]] as const) {
      await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, run_id,
          planned_at, updated_at)
        VALUES (${uuidV7()}, ${`${SHOP}#${n}`}, 'shop', 't', 'p1', ${n}, 1, ${runId}, ${NOW}, ${NOW})`
    }
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`],
    ])
    const rows = await sql`SELECT issue, status FROM queue_items ORDER BY issue`
    expect(rows.map((row) => [row.issue, row.status])).toEqual([
      [`${SHOP}#3`, QueueStatus.Queued],
      [`${SHOP}#4`, QueueStatus.Dropped],
    ])
  })
})

Deno.test(`a parked lead run's dropped item whose claim went stale is taken again (spy4x/issuemill#1210)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    const old = new Date(NOW.getTime() - 30 * 3600_000).toISOString()
    const fake = github({ ...issue(3, [`p1-critical`, `in-progress`]), updatedAt: old })
    fake.labeled.set(`${SHOP}#3`, [[old]])
    // GitHub refuses a pull request list that asks for commits: too many nodes.
    fake.raw.set(`pr list -R ${SHOP}`, `requesting up to 1,000,000 possible nodes`)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${`${SHOP}#3`}, 'shop', 't', 'p1', 1, ${QueueStatus.Dropped},
        'no longer a candidate', ${NOW}, ${NOW})`
    await tick(deps(sql, fake))
    expect((await decisions(sql)).map((d) => [d.kind, d.issue])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#3`],
    ])
  })
})

Deno.test(`a pass says which claims it could not read, without the gh error`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 9)
    const fake = github(issue(3, [`p1-critical`, `in-progress`]))
    fake.failing.add(`${SHOP}#3`)
    const result = await tick(deps(sql, fake))
    expect(result?.lines.filter((line) => line.includes(`claim`))).toEqual([
      `${SHOP}: could not read the claims on #3; they stay claimed`,
    ])
  })
})

Deno.test(`an unblock item outside the focus checks its own stale claim`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, SEED, 1, 1)
    await planned(sql)
    await planned(sql, SEED)
    const fake = github(issue(1, [`p1-critical`]))
    fake.issues.set(SEED, [])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`in-progress`]), `acme/seed`))
    fake.labeled.set(`acme/seed#4`, [[`2026-11-10T00:00:00Z`]])
    await tick(deps(sql, fake))
    const second = await tick(deps(sql, fake))
    expect(second?.decisions.map((d) => [d.kind, d.issue, d.reason])).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, waitsInQueue([`acme/seed#4`])],
      [
        DecisionKind.WouldStart,
        `acme/seed#4`,
        `acme/shop#1 waits on it; it runs outside its project's lead limit; ${STALE_NOTE}`,
      ],
    ])
  })
})

Deno.test(`#1907 an unfinished item with a stale claim outside the plan starts with its handoff`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await project(sql, SEED, 1, 1)
    await planned(sql, SEED)
    const fake = github(issue(1, [`manual`]))
    fake.issues.set(SEED, [])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`in-progress`]), `acme/seed`))
    fake.labeled.set(`acme/seed#4`, [[`2026-11-10T00:00:00Z`]])
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, handoff,
        planned_at, updated_at)
      VALUES (${uuidV7()}, 'acme/seed#4', 'seed', 't', 'unfinished', 0, ${QueueStatus.Queued},
        'Continue on fix/x.', ${NOW}, ${NOW})`
    const result = await tick(deps(sql, fake))
    expect(result?.decisions.map((d) => [d.kind, d.issue, d.stale])).toEqual([
      [DecisionKind.WouldStart, `acme/seed#4`, true],
    ])
    expect(await sql`SELECT source, rank, status, handoff FROM queue_items`).toEqual([
      { source: `unfinished`, rank: 0, status: QueueStatus.Queued, handoff: `Continue on fix/x.` },
    ])
  })
})

Deno.test(`a waiting milestone item holds no tooling, and is dropped once its own issue closes`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 5)
    await planned(sql)
    const tooling = issue(2, [`p1-tooling`])
    const fake = github(issue(1, [], `Now`), tooling)
    fake.milestones.set(SHOP, [{
      number: 1,
      title: `Now`,
      due_on: null,
      open_issues: 1,
      closed_issues: 0,
    }])
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    await sql`DELETE FROM tick_decisions`
    await tick(deps(sql, fake))
    const perIssue = async () =>
      (await decisions(sql)).filter((d) => d.issue).map((d) => [d.kind, d.issue, d.reason])
    expect(await perIssue()).toEqual([
      [DecisionKind.Skipped, `${SHOP}#1`, `it waits in the new queue on acme/seed#4`],
      [DecisionKind.WouldStart, `${SHOP}#2`, `next in the queue: p1-tooling`],
    ])
    // The milestone issue closes while what it waited on stays open.
    fake.issues.set(SHOP, [tooling])
    fake.views.set(`${SHOP}#1`, { ...fake.view(issue(1, [], `Now`), SHOP), state: `CLOSED` })
    await sql`DELETE FROM tick_decisions`
    const closed = await tick(deps(sql, fake))
    expect(closed?.lines).toContain(`dropped ${SHOP}#1: its issue is closed`)
    expect((await items(sql))[0]).toMatchObject({
      issue: `${SHOP}#1`,
      status: QueueStatus.Dropped,
      reason: `closed`,
      waits_on: [],
    })
    expect((await perIssue()).map(([kind, ref]) => [kind, ref])).toEqual([
      [DecisionKind.WouldStart, `${SHOP}#2`],
    ])
  })
})

Deno.test(`a waiting item is queued again when what it waits on closes or its issue changes, and the blocker state is recorded`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const seed4 = {
      number: 4,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/seed`,
    }
    fake.blockedBy.set(`${SHOP}#1`, [seed4])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    expect((await items(sql))[0]).toMatchObject({ status: QueueStatus.Waiting })
    // Nothing changed: it keeps waiting.
    const same = await tick(deps(sql, fake))
    expect(same?.lines.filter((line) => line.includes(`again`))).toEqual([])
    expect((await items(sql))[0]).toMatchObject({ status: QueueStatus.Waiting })
    const links = () => sql`SELECT from_issue, to_issue, open, title FROM issue_links`
    expect(await links()).toEqual([
      { from_issue: `${SHOP}#1`, to_issue: `acme/seed#4`, open: true, title: `Issue 4` },
    ])
    fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
    fake.blockedBy.set(`${SHOP}#1`, [])
    const closed = await tick(deps(sql, fake))
    expect(closed?.lines[0]).toBe(`queued ${SHOP}#1 again: every issue it waits on is closed`)
    expect(closed?.decisions.map((d) => d.kind)).toEqual([DecisionKind.WouldStart])
    // The closed state is recorded, so the report reads it with no GitHub call of its own.
    expect((await links()).map((link) => link.open)).toEqual([false])
  })
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.blockedBy.set(`${SHOP}#1`, [
      { number: 4, state: `open`, repository_url: `https://api.github.com/repos/acme/seed` },
    ])
    fake.views.set(`acme/seed#4`, fake.view(issue(4, [`manual`]), `acme/seed`))
    await tick(deps(sql, fake))
    const edited = { ...issue(1, [`p1-critical`]), updatedAt: `2026-11-12T05:01:00Z` }
    fake.issues.set(SHOP, [edited])
    fake.changes.set(`${SHOP}#1`, { lastEditedAt: edited.updatedAt, editor: { login: `acme` } })
    const later = { ...deps(sql, fake), now: () => new Date(`2026-11-12T05:02:00Z`) }
    const changed = await tick(later)
    expect(changed?.lines[0]).toBe(`queued ${SHOP}#1 again: its issue changed`)
    // Still blocked: the pass finds it waiting again.
    expect(changed?.decisions.map((d) => d.kind)).toEqual([
      DecisionKind.Waiting,
      DecisionKind.Stopped,
    ])
  })
})

Deno.test(`a recorded related link takes the other issue's closed state on the next tick`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    fake.views.set(`acme/seed#5`, { ...fake.view(issue(5), `acme/seed`), state: `CLOSED` })
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
      VALUES (${`${SHOP}#1`}, ${`acme/seed#5`}, 'related', true, 'Issue 5', ${NOW})`
    await tick(deps(sql, fake))
    expect(await sql`SELECT kind, open FROM issue_links`).toEqual([
      { kind: `related`, open: false },
    ])
  })
})

/** Every issue link with the marks any write or row lock leaves on it, by the issue it names. */
const linkVersions = (sql: postgres.Sql) =>
  sql`SELECT to_issue, kind, open, title, at, ctid::text, xmin::text, xmax::text
    FROM issue_links ORDER BY to_issue, kind`

Deno.test(`a tick that finds every linked issue as recorded writes no issue link, and one changed title is stored`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    const blocker = (n: number) => ({
      number: n,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/seed`,
    })
    fake.blockedBy.set(`${SHOP}#1`, [blocker(4), blocker(5)])
    for (const n of [4, 5, 6]) {
      fake.views.set(`acme/seed#${n}`, fake.view(issue(n, [`manual`]), `acme/seed`))
    }
    await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
      VALUES (${`${SHOP}#1`}, 'acme/seed#6', 'related', true, 'Issue 6', ${NOW})`
    const pass = (ms: number) =>
      tick({ ...deps(sql, fake), now: () => new Date(NOW.getTime() + ms) })
    // The first pass finds the blockers, the second records them.
    await pass(0)
    await pass(1000)
    const before = await linkVersions(sql)
    expect(before.map((link) => [link.to_issue, link.kind])).toEqual([
      [`acme/seed#4`, `blocked_by`],
      [`acme/seed#5`, `blocked_by`],
      [`acme/seed#6`, `related`],
    ])
    await pass(RELATED_AT_MS - 1)
    expect(await linkVersions(sql)).toEqual(before)
    // However old they get, only a related link's time moves: nothing orders blockers by it.
    await pass(24 * RELATED_AT_MS)
    expect((await linkVersions(sql)).slice(0, 2)).toEqual(before.slice(0, 2))
    fake.views.set(`acme/seed#4`, {
      ...fake.view(issue(4, [`manual`]), `acme/seed`),
      title: `Renamed`,
    })
    await pass(25 * RELATED_AT_MS)
    const [renamed, same] = await linkVersions(sql)
    expect([renamed.title, renamed.at]).toEqual([
      `Renamed`,
      new Date(NOW.getTime() + 25 * RELATED_AT_MS),
    ])
    expect(same).toEqual(before[1])
  })
})

Deno.test(`the refresh of related links still reaches every link in turn when one pass cannot read them all`, async () => {
  await withSchema(async (sql) => {
    const refs = [1, 2, 3, 4, 5].map((n) => `acme/seed#${n}`)
    for (const ref of refs) {
      await sql`INSERT INTO issue_links (from_issue, to_issue, kind, open, at)
        VALUES (${`${SHOP}#1`}, ${ref}, 'related', true, ${NOW})`
    }
    /** One pass `minutes` after the links were recorded, reading two of them, none changed. */
    const pass = (minutes: number) =>
      sql.begin(async (tx) => {
        const read = await readRelatedTargets(tx, 2)
        const states = new Map(read.map((ref) => [ref, { open: true, title: null }]))
        const at = new Date(NOW.getTime() + minutes * 60_000)
        await saveBlockerStates(tx, [], states, await readLinkVersions(tx), at)
        return read
      })
    const round = async (minutes: number[]) => {
      const read: string[] = []
      for (const at of minutes) read.push(...await pass(at))
      return [...new Set(read)].sort()
    }
    expect(await round([60, 61, 62])).toEqual(refs)
    expect(await round([120, 121, 122])).toEqual(refs)
    // Frequent passes read the first two again until their time moves, 10 minutes after it last did.
    const close = Array.from({ length: 10 }, (_, minute) => 123 + minute)
    expect(await round(close)).toEqual(refs)
  })
})

/** Adds shop's waiting row on issue `n`, which waits on the closed `acme/seed#4` of `fake`. */
async function waitsOnClosed(sql: postgres.Sql, fake: FakeGh, n: number) {
  await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, waits_on,
      planned_at, updated_at)
    VALUES (${uuidV7()}, ${`${SHOP}#${n}`}, 'shop', 't', 'p1', 1, ${QueueStatus.Waiting},
      ${[`acme/seed#4`]}::text[], ${NOW}, ${NOW})`
  fake.views.set(`acme/seed#4`, { ...fake.view(issue(4), `acme/seed`), state: `CLOSED` })
}

Deno.test(`a waiting item whose blocker closes this pass still records that link as closed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    const fake = github(issue(1, [`p1-critical`]))
    await waitsOnClosed(sql, fake, 1)
    await tick(deps(sql, fake))
    expect((await items(sql))[0]).toMatchObject({ status: QueueStatus.Queued, waits_on: [] })
    expect(await sql`SELECT from_issue, to_issue, open FROM issue_links`).toEqual([
      { from_issue: `${SHOP}#1`, to_issue: `acme/seed#4`, open: false },
    ])
  })
})

/**
 * A live acme/shop, never planned and renamed to acme/store, so one pass stores its repository id,
 * renames a row, deletes one, records a blocker state and replans.
 */
async function everyWrite(sql: postgres.Sql): Promise<FakeGh> {
  await project(sql, SHOP, 1)
  await sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('shop', FALSE, ${NOW})`
  for (const ref of [`${SHOP}#1`, `acme/store#1`, `acme/store#2`]) await leftRow(sql, ref)
  const fake = github(...[1, 2, 3].map((n) => issue(n, [`p1-critical`])))
  fake.renames.set(SHOP, `acme/store`)
  await waitsOnClosed(sql, fake, 3)
  return fake
}

Deno.test(`a tick writes no repository id, alias row, blocker state or plan before its last gh call`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const fake = await everyWrite(sql)
    /** Every statement sent and every `gh` call made, in order. */
    const log: string[] = []
    const logged = postgres({
      ...buildPostgresOptions(requireDbConnection()),
      database: schema,
      connection: { options: `-c search_path=${schema}` },
      onnotice: () => {},
      debug: (_, query) => log.push(query.replace(/\s+/g, ` `).trim()),
    })
    try {
      await tick({
        ...deps(logged, fake),
        github: ghCli((...args) => {
          log.push(`gh`)
          return fake.exec(...args)
        }),
      })
    } finally {
      await logged.end({ timeout: 5 })
    }
    const lastRead = log.lastIndexOf(`gh`)
    expect(lastRead).toBeGreaterThan(-1)
    for (
      const write of [
        /^UPDATE queue_projects SET repo_id/,
        /^UPDATE queue_items SET issue =/,
        /^DELETE FROM queue_items/,
        /^UPDATE issue_links SET open/,
        /^INSERT INTO issue_links/,
        /^INSERT INTO queue_plan/,
      ]
    ) {
      const sent = log.findIndex((entry) => write.test(entry))
      expect([write.source, sent > lastRead]).toEqual([write.source, true])
    }
  })
})

Deno.test(`a dry pass keeps no repository id, alias row, blocker state or plan`, async () => {
  await withSchema(async (sql) => {
    const fake = await everyWrite(sql)
    const saved = async () => ({
      projects: await sql`SELECT project, repo_id FROM queue_projects ORDER BY project`,
      items: await sql`SELECT issue, status, updated_at FROM queue_items ORDER BY issue`,
      links: await sql`SELECT from_issue, to_issue, open FROM issue_links`,
      plan: await sql`SELECT * FROM queue_plan`,
    })
    const before = await saved()
    const result = await dryTick(deps(sql, fake))
    expect(result.lines).toContain(`renamed acme/store#2 to ${SHOP}#2`)
    expect(result.lines).toContain(`deleted acme/store#1: ${SHOP}#1 holds the issue`)
    expect(await saved()).toEqual(before)
  })
})

/** `fake` as the tick's `gh`, running `change` once when it reads acme/shop's repository. */
function during(fake: FakeGh, change: () => PromiseLike<unknown>): GitHub {
  let done = false
  return ghCli(async (argv, options) => {
    if (!done && argv[2] === `repos/${SHOP}`) {
      done = true
      await change()
    }
    return await fake.exec(argv, options)
  })
}

/** Another writer's change to `issue`'s row. */
const theirs = (sql: postgres.Sql, issue: string) =>
  sql`UPDATE queue_items SET reason = 'theirs', updated_at = ${new Date(NOW.getTime() + 1000)}
    WHERE issue = ${issue}`

const keptOf = (result: TickResult | null) =>
  result?.lines.filter((line) => line.startsWith(`kept `))

Deno.test(`a tick keeps an alias row changed before its rename, and records no skip of it`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await leftRow(sql, `acme/store#2`)
    const fake = github(issue(1, [`p1-critical`]), issue(2, [`p1-critical`]))
    fake.renames.set(SHOP, `acme/store`)
    fake.views.delete(`${SHOP}#2`)
    const result = await tick({
      ...deps(sql, fake),
      github: during(fake, () => theirs(sql, `acme/store#2`)),
    })
    expect(keptOf(result)).toEqual([`kept acme/store#2 as it changed during the pass`])
    expect((await decisions(sql)).filter((row) => row.issue?.endsWith(`#2`))).toEqual([])
    expect((await items(sql)).filter((row) => row.issue.endsWith(`#2`))).toMatchObject([
      { issue: `acme/store#2`, reason: `theirs` },
    ])
  })
})

Deno.test(`a refused alias delete is kept, and the registered row is still saved`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP, 1)
    await planned(sql)
    await leftRow(sql, `${SHOP}#1`)
    await leftRow(sql, `acme/store#1`)
    const fake = github(issue(1, [`p1-critical`]))
    fake.renames.set(SHOP, `acme/store`)
    fake.views.set(`${SHOP}#1`, { ...fake.view(issue(1), SHOP), state: `CLOSED` })
    const result = await tick({
      ...deps(sql, fake),
      github: during(fake, () => theirs(sql, `acme/store#1`)),
    })
    expect(keptOf(result)).toEqual([`kept acme/store#1 as it changed during the pass`])
    expect((await items(sql)).map((row) => [row.issue, row.status, row.reason])).toEqual([
      [`${SHOP}#1`, QueueStatus.Dropped, `closed`],
      [`acme/store#1`, QueueStatus.Queued, `theirs`],
    ])
    expect((await decisions(sql)).map((row) => [row.kind, row.issue])).toContainEqual([
      DecisionKind.Dropped,
      `${SHOP}#1`,
    ])
  })
})

Deno.test(`a replan leaves an unchanged blocked issue's row where it was`, async () => {
  await withSchema(async (sql, app) => {
    await liveShop(sql)
    const since = new Date(NOW.getTime() - 3_600_000)
    await sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, reason,
        planned_at, updated_at)
      VALUES (${uuidV7()}, ${`${SHOP}#1`}, 'shop', 't', 'p1', 1, ${QueueStatus.Blocked},
        'Needs a key', ${since}, ${since})`
    await tick(deps(sql, github(issue(1, [`p1-critical`]))))
    // The plan restamped the row, which is what used to turn it into a new one.
    expect(await sql`SELECT status, reason, updated_at FROM queue_items`).toEqual([
      { status: QueueStatus.Blocked, reason: `Needs a key`, updated_at: NOW },
    ])
    const { rows } = await readWaiting(app)
    expect(rows.map((row) => [row.kind, row.issue, row.since])).toEqual([
      [`blocked`, `${SHOP}#1`, since.toISOString()],
    ])
  })
})
