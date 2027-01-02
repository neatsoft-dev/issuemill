import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { aliasMap, asIs, canonOf } from "./aliases.ts"
import type { BlockerStates, Rows } from "./build.ts"
import { ghCli, type GitHub } from "./github.ts"
import { DecisionKind, type QueueItem, QueueStatus } from "./queue.ts"
import { scheduledItems } from "./rank.ts"
import { repoOf } from "./refs.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { conditions, item } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"
import { checkBeforeStart } from "./tick.ts"
import {
  addStates,
  type Blockers,
  Hold,
  holdsStart,
  judgeWaits,
  type Moving,
  PULL_FRESH_MS,
  queueMoves,
  releaseWaiting,
  urlRef,
  waitsFor,
} from "./waits.ts"

const NOW = new Date(`2026-11-12T05:00:00Z`)
const ONE = `acme/shop#1`
const TWO = `acme/shop#2`
const THREE = `acme/shop#3`
const PULL = `acme/shop#20`
const JSR = `jsr:@spy4x/platform@1.2.3`

const moving = (items: QueueItem[] = [], over: Partial<Moving> = {}): Moving => ({
  items: new Map(items.map((row) => [row.issue, row])),
  owner: new Set(),
  running: new Set(),
  registered: new Set([`shop`]),
  live: new Set([`shop`]),
  stopped: new Set(),
  focus: [`acme/shop`],
  stale: new Set(),
  watched: new Set(),
  unread: new Set(),
  identified: null,
  now: NOW,
  canon: asIs,
  ...over,
})
const waiting = (ref: string, ...waitsOn: string[]) =>
  item(ref, { status: QueueStatus.Waiting, waitsOn, reason: `blocked` })
/** An open issue with `labels`. */
const open = (...labels: string[]) => ({ open: true, title: `t`, labels })
const CLOSED = { open: false, title: `t`, labels: [] }
/** An open pull request last updated `ago` ms before {@link NOW}. */
const pull = (ago: number) => ({
  open: true,
  title: `t`,
  updatedAt: new Date(NOW.getTime() - ago).toISOString(),
})
const blockers = (
  states: Record<string, ReturnType<typeof open> | ReturnType<typeof pull>>,
  workers: Record<string, string[]> = {},
): Blockers => ({
  states: new Map(Object.entries(states)) as BlockerStates,
  workers: new Map(Object.entries(workers)),
  failed: new Map(),
})
const rowsOf = (...items: QueueItem[]): Rows => ({
  items: new Map(items.map((row) => [row.issue, row])),
  changed: new Set(),
  handoffGone: new Set(),
})

/** What GitHub says of an issue when it is read: its body and "blocked by" links, or `null` to fail. */
type Named = Record<string, { body?: string; links?: string[] } | null>

/** The refs {@link released} read, and the failures `releaseWaiting` recorded. */
let reads: string[] = []
let lastFailed: ReadonlyMap<string, string> = new Map()

/** The lines of {@link releaseWaiting}, for a GitHub that answers `named` and the states of `known`. */
async function released(
  rows: Rows,
  facts: Moving,
  known: Blockers,
  repeats: Parameters<typeof releaseWaiting>[3] = new Map(),
  named: Named = {},
): Promise<string[]> {
  reads = []
  const fake = fakeGh()
  const github: GitHub = {
    ...ghCli(fake.exec),
    viewIssue: (ref) => {
      reads.push(ref)
      if (named[ref] === null) return Promise.reject(new Error(`HTTP 502`))
      const view = fake.view(issue(Number(ref.split(`#`)[1])), ref.split(`#`)[0])
      return Promise.resolve({ ...view, body: named[ref]?.body ?? `` })
    },
    openBlockedBy: (ref) => Promise.resolve(named[ref]?.links ?? []),
    parent: () => Promise.resolve(null),
    blockerStates: (refs) =>
      Promise.resolve(
        new Map(refs.flatMap((ref) => {
          const state = known.states?.get(ref.toLowerCase())
          return state ? [[ref.toLowerCase(), state] as const] : []
        })),
      ),
  }
  // The pass knows only what its rows name; the rest it reads.
  const stored = new Set(
    [...rows.items.values()].flatMap(({ waitsOn }) => waitsOn)
      .flatMap((ref) => [ref.toLowerCase(), facts.canon(ref).toLowerCase()]),
  )
  const states = known.states && new Map([...known.states].filter(([ref]) => stored.has(ref)))
  const out = await releaseWaiting(
    github,
    rows,
    {
      moving: facts,
      blockers: { ...known, states },
      workers: () => Promise.resolve(known.workers),
    },
    repeats,
  )
  lastFailed = out.facts.blockers.failed
  return out.lines
}

Deno.test(`a blocker holds for as long as something moves it`, () => {
  const row = (status: QueueStatus, ref = TWO) => moving([item(ref, { status })])
  const cases: [string, Moving, ReturnType<typeof open> | null, Hold | null, string?][] = [
    [`a closed issue`, row(QueueStatus.Queued), CLOSED, null],
    [`a closed issue on the owner's list`, moving([], { owner: new Set([TWO]) }), CLOSED, null],
    [`on the owner's list`, moving([], { owner: new Set([TWO]) }), open(), Hold.Owner],
    [`a run works on it`, moving([], { running: new Set([TWO]) }), open(), Hold.Running],
    [`queued`, row(QueueStatus.Queued), open(), Hold.Queued],
    [`claimed`, row(QueueStatus.Claimed), open(), Hold.Running],
    [`blocked on the owner`, row(QueueStatus.Blocked), open(), Hold.Owner],
    [`done, still open`, row(QueueStatus.Done), open(), null],
    [`dropped, still open`, row(QueueStatus.Dropped), open(), null],
    [`no row at all`, moving(), open(), null],
    [`labelled manual`, moving(), open(`manual`), Hold.Owner],
    [`labelled needs-decision`, moving(), open(`needs-decision`), Hold.Owner],
    [`claimed by a label`, moving(), open(`in-progress`), Hold.Running],
    [`a stale claim`, moving([], { stale: new Set([TWO]) }), open(`in-progress`), null],
    [
      `a claim in a project no run starts for`,
      moving([], { registered: new Set() }),
      open(`in-progress`),
      null,
    ],
    [
      `queued in a project no run starts for`,
      moving([item(TWO)], { registered: new Set() }),
      open(),
      null,
    ],
    [
      `a claim in another owner's repository of a registered name`,
      moving([], { registered: new Set([`shop`, `lib`]) }),
      open(`in-progress`),
      null,
      `other/lib#2`,
    ],
    [
      `queued in a project the owner stopped`,
      moving([item(TWO)], { stopped: new Set([`shop`]) }),
      open(),
      Hold.Stopped,
    ],
    [`not read`, moving(), null, Hold.Unread],
    [`not read before it was queued`, moving([], { unread: new Set([TWO]) }), open(), Hold.Unread],
  ]
  for (const [name, facts, state, want, ref = TWO] of cases) {
    const judge = judgeWaits(facts, blockers(state ? { [ref]: state } : {}))
    expect([name, judge.hold(ref, ONE)]).toEqual([name, want])
  }
})

Deno.test(`a live issue does not wait for one queued in a project that starts nothing`, () => {
  const LIB = `acme/lib#4`
  const hold = (live: string[], ...rows: QueueItem[]) => {
    const facts = { registered: new Set([`shop`, `lib`]), live: new Set(live) }
    return judgeWaits(moving(rows, facts), blockers({ [LIB]: open(), [TWO]: open() })).hold(
      LIB,
      ONE,
    )
  }
  expect(hold([`shop`], item(LIB))).toBe(null)
  expect(hold([`shop`], waiting(LIB, TWO), item(TWO))).toBe(null)
  expect(hold([`shop`, `lib`], item(LIB))).toBe(Hold.Queued)
  // Neither starts anything: the pass shows what it would decide if both were live.
  expect(hold([], item(LIB))).toBe(Hold.Queued)
})

Deno.test(`a live issue does not wait for a pull request only a project that starts nothing works on`, () => {
  const old = blockers({ [PULL]: pull(PULL_FRESH_MS) }, { [PULL]: [`acme/lib#4`] })
  const hold = (live: string[]) =>
    judgeWaits(
      moving([item(`acme/lib#4`)], {
        registered: new Set([`shop`, `lib`]),
        live: new Set(live),
      }),
      old,
    ).hold(PULL, ONE)
  expect(hold([`shop`])).toBe(null)
  expect(hold([`shop`, `lib`])).toBe(Hold.PullRequest)
})

Deno.test(`an issue that names itself is not held by the claim of its own run`, () => {
  const judge = judgeWaits(moving(), blockers({ [ONE]: open(`in-progress`) }))
  expect(judge.hold(ONE, ONE)).toBe(null)
  expect(judge.hold(ONE, TWO)).toBe(Hold.Running)
})

Deno.test(`a blocker named under another name or in another letter case is the same issue`, () => {
  const canon = canonOf(aliasMap([{ repo: `acme/shop`, id: 7, name: `acme/store` }]), [`acme/shop`])
  const states = blockers({ [`acme/shop#2`]: open(), [`acme/store#2`]: open() })
  const queued = judgeWaits(moving([item(TWO)], { canon }), states)
  const running = judgeWaits(moving([], { canon, running: new Set([TWO]) }), states)
  for (const ref of [`acme/SHOP#2`, `acme/store#2`]) {
    expect(queued.hold(ref, ONE)).toBe(Hold.Queued)
    expect(running.hold(ref, ONE)).toBe(Hold.Running)
  }
})

Deno.test(`a start date, a JSR version and a pipeline hold until the wakes end them`, () => {
  const judge = judgeWaits(moving(), { states: null, workers: new Map(), failed: new Map() })
  expect(judge.hold(JSR, ONE)).toBe(Hold.Condition)
  expect(judge.hold(`not before 2026-12-01`, ONE)).toBe(Hold.Condition)
})

Deno.test(`a pull request holds while it is fresh or an issue whose run named it moves`, () => {
  const old = pull(PULL_FRESH_MS)
  const hold = (state: ReturnType<typeof pull>, facts = moving(), workers: string[] = []) =>
    judgeWaits(facts, blockers({ [TWO]: state }, { [TWO]: workers })).hold(TWO, ONE)
  expect(hold(pull(PULL_FRESH_MS - 1))).toBe(Hold.PullRequest)
  expect(hold(old)).toBe(null)
  expect(hold(old, moving(), [THREE])).toBe(null)
  expect(hold(old, moving([item(THREE)]), [THREE])).toBe(Hold.PullRequest)
  // The issue's own run alone does not keep an old pull request moving.
  expect(hold(old, moving([item(ONE)]), [ONE])).toBe(null)
})

const ownPull = { ...pull(0), closes: ONE }

Deno.test(`an ended run's fresh PR releases its explicit wait after a real dependency closes`, async () => {
  const row = waiting(ONE, TWO)
  row.handoff = `Keep the tests`
  const rows = rowsOf(row)
  const facts = moving([row])
  await released(rows, facts, blockers({ [TWO]: CLOSED }))
  expect(row.status).toBe(QueueStatus.Queued)
  row.status = QueueStatus.Waiting
  row.waitsOn = [PULL]
  const known = blockers({ [PULL]: ownPull }, { [PULL]: [ONE] })
  await released(rows, facts, known, new Map([[ONE, { key: PULL, since: NOW }]]))
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.waitsOn).toEqual([])
  expect(row.reason).toContain(PULL)
  expect(row.handoff).toBe(`Keep the tests`)
})

Deno.test(`the next start continues the same branch even when issue text names its own PR`, async () => {
  const canon = canonOf(aliasMap([{ repo: `acme/shop`, id: 7, name: `acme/store` }]), [`acme/shop`])
  const row = waiting(ONE, TWO)
  const renamed = { ...ownPull, closes: `acme/store#1` }
  const known = blockers({ [PULL]: renamed, [TWO]: CLOSED }, {
    [PULL]: [`acme/SHOP#1`],
  })
  const facts = moving([row], { canon })
  await released(rowsOf(row), facts, known, new Map(), { [ONE]: { body: `Needs first: #20` } })
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toContain(PULL)
  const github = {
    ...ghCli(fakeGh().exec),
    blockerStates: () => Promise.resolve(new Map(known.states)),
  }
  expect(
    await holdsStart(github, ONE, [PULL], {
      moving: facts,
      blockers: known,
      workers: () => Promise.resolve(known.workers),
    }),
  ).toEqual({ held: [], resume: PULL })
})

Deno.test(`only the own PR leaves a mixed wait and its stored reason`, async () => {
  const row = waiting(ONE, PULL, TWO)
  const rows = rowsOf(row)
  const other = { ...pull(0), closes: THREE }
  const known = blockers({ [PULL]: ownPull, [TWO]: other }, { [PULL]: [ONE], [TWO]: [ONE] })
  await released(rows, moving([row]), known)
  expect(row.waitsOn).toEqual([TWO])
  expect(rows.changed.has(ONE)).toBe(true)
  expect(row.status).toBe(QueueStatus.Waiting)
  const shared = blockers({ [TWO]: CLOSED, [PULL]: ownPull }, { [PULL]: [ONE, THREE] })
  await released(rows, moving([row], { running: new Set([THREE]) }), shared)
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toContain(PULL)
  await released(rows, moving([row]), shared)
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toContain(PULL)
})

const continuation = `Continue on the branch of ${PULL} if still open.`

/** Start a later pass with an empty blocker cache and no PR in the issue text. */
function coldStart(row: QueueItem, known: Blockers) {
  const fake = fakeGh()
  const github = {
    ...ghCli(fake.exec),
    viewIssue: () => Promise.resolve(fake.view(issue(1))),
    openBlockedBy: () => Promise.resolve([]),
    blockerStates: () => Promise.resolve(new Map(known.states)),
  }
  return checkBeforeStart(github, conditions(), row, false, NOW, false, {
    moving: moving([row], { running: new Set([THREE]) }),
    blockers: blockers({}),
    workers: () => Promise.resolve(known.workers),
  })
}

Deno.test(`a queued continuation waits for another worker even without a link in the issue`, async () => {
  const row = item(ONE, { reason: continuation })
  const known = blockers({ [PULL]: ownPull }, { [PULL]: [ONE, THREE] })
  expect(await coldStart(row, known)).toMatchObject({ kind: DecisionKind.Waiting, waitsOn: [PULL] })
})

Deno.test(`an unread continuation skips the start and keeps the ref for a retry`, async () => {
  const row = item(ONE, { reason: continuation })
  expect(await coldStart(row, blockers({}))).toMatchObject({ kind: DecisionKind.Skipped })
  expect(row.reason).toBe(continuation)
})

Deno.test(`a closed or reassigned PR loses the branch instruction before release and start`, async () => {
  const other = { ...pull(PULL_FRESH_MS), closes: THREE }
  for (const state of [CLOSED, other]) {
    const known = blockers({ [PULL]: state, [TWO]: CLOSED }, { [PULL]: [ONE] })
    const row = waiting(ONE, TWO)
    row.reason = continuation
    await released(rowsOf(row), moving([row]), known)
    expect(row.reason).toBeNull()
    row.reason = continuation
    expect(await coldStart(row, known)).toEqual({ stale: false })
    expect(row.reason).toBeNull()
  }
})

Deno.test(`a live claim, missing evidence or another moving worker keeps a fresh PR held`, () => {
  const known = blockers({ [PULL]: ownPull }, { [PULL]: [ONE] })
  for (const ref of [ONE, PULL]) {
    const facts = moving([], { running: new Set([ref]) })
    expect(judgeWaits(facts, known, ONE).hold(PULL, ONE)).not.toBeNull()
  }
  expect(judgeWaits(moving(), blockers({ [PULL]: ownPull })).hold(PULL, ONE)).toBe(Hold.PullRequest)
  expect(judgeWaits(moving(), blockers({ [PULL]: pull(0) }, { [PULL]: [ONE] })).hold(PULL, ONE))
    .toBe(Hold.PullRequest)
  const shared = blockers({ [PULL]: ownPull }, { [PULL]: [ONE, TWO] })
  expect(judgeWaits(moving([item(TWO)]), shared).hold(PULL, ONE)).toBe(Hold.PullRequest)
})

Deno.test(`a waiting blocker holds while the end of its chain moves, and a circle holds nothing`, () => {
  const chain = [waiting(ONE, TWO), waiting(TWO, THREE)]
  const states = blockers({ [ONE]: open(), [TWO]: open(), [THREE]: open() })
  expect(judgeWaits(moving([...chain, item(THREE)]), states).hold(TWO, ONE)).toBe(Hold.Waiting)
  expect(judgeWaits(moving(chain), states).hold(TWO, ONE)).toBe(null)
  const circle = judgeWaits(moving([...chain, waiting(THREE, ONE)]), states)
  expect([ONE, TWO, THREE].map((ref) => circle.hold(ref, `acme/shop#9`))).toEqual([
    null,
    null,
    null,
  ])
  // One more blocker that moves keeps the whole circle waiting.
  const held = judgeWaits(moving([...chain, waiting(THREE, ONE, JSR)]), states)
  expect(held.hold(TWO, ONE)).toBe(Hold.Waiting)
})

Deno.test(`a waiting row with a pipeline watch moves, whatever it names`, () => {
  const row = waiting(TWO)
  const judge = judgeWaits(
    moving([row], { watched: new Set([TWO]) }),
    blockers({ [TWO]: open() }),
  )
  expect(judge.waits(row)).toBe(true)
  expect(judge.hold(TWO, ONE)).toBe(Hold.Waiting)
})

Deno.test(`a row waits for the owner's answer to itself, unless every blocker it names closed`, () => {
  const states = blockers({ [ONE]: open(), [TWO]: open(), [THREE]: CLOSED })
  const waits = (row: QueueItem, over: Partial<Moving> = { owner: new Set([ONE]) }) =>
    judgeWaits(moving([row], over), states).waits(row)
  expect(waits(waiting(ONE))).toBe(true)
  expect(waits(waiting(ONE), {})).toBe(false)
  expect(waits(waiting(ONE, TWO, THREE))).toBe(true)
  expect(waits(waiting(ONE, THREE))).toBe(false)
})

Deno.test(`the item a start asks for holds nothing that waits on it`, () => {
  const facts = moving([item(ONE), waiting(TWO, ONE)])
  const states = blockers({ [ONE]: open(), [TWO]: open() })
  expect(judgeWaits(facts, states).hold(TWO, ONE)).toBe(Hold.Waiting)
  expect(judgeWaits(facts, states, ONE).hold(TWO, ONE)).toBe(null)
})

Deno.test(`the item a start asks for does not hold itself through a pull request its run opened`, () => {
  const facts = moving([item(ONE), waiting(TWO, PULL)])
  const states = blockers({ [TWO]: open(), [PULL]: pull(PULL_FRESH_MS) }, { [PULL]: [ONE] })
  expect(judgeWaits(facts, states).hold(TWO, ONE)).toBe(Hold.Waiting)
  expect(judgeWaits(facts, states, ONE).hold(TWO, ONE)).toBe(null)
})

Deno.test(`while a lookup of names failed, an open blocker under a name nobody knows holds`, () => {
  const states = blockers({ "acme/store#2": open(), "acme/store#3": CLOSED, [TWO]: open() })
  const hold = (ref: string, identified: ReadonlySet<string> | null) =>
    judgeWaits(moving([], { identified }), states).hold(ref, ONE)
  const known = new Set([`acme/shop`])
  expect(hold(`Acme/Store#2`, known)).toBe(Hold.Unread)
  expect(hold(`acme/store#3`, known)).toBe(null)
  expect(hold(TWO, known)).toBe(null)
  expect(hold(`acme/store#2`, null)).toBe(null)
})

Deno.test(`the claim of a blocker outside the pass's repositories holds only while it is fresh`, async () => {
  const LIB = `acme/lib#2`
  const claim = async (over: Partial<Moving>, set: (fake: ReturnType<typeof fakeGh>) => void) => {
    const fake = fakeGh()
    fake.views.set(LIB, fake.view(issue(2, [`in-progress`]), `acme/lib`))
    set(fake)
    const facts = await addStates(ghCli(fake.exec), {
      moving: moving([], { registered: new Set([`shop`, `lib`]), ...over }),
      blockers: { states: null, workers: new Map(), failed: new Map() },
      workers: () => Promise.resolve(new Map()),
    }, new Map([[LIB, open(`in-progress`)]]))
    return [judgeWaits(facts.moving, facts.blockers).hold(LIB, ONE), fake.calls.length > 0]
  }
  const dead = () => {}
  expect(await claim({}, dead)).toEqual([null, true])
  const alive = {
    __typename: `IssueComment`,
    createdAt: NOW.toISOString(),
    body: `Working on it. My session id is 1.`,
    author: { login: `acme` },
  }
  expect(await claim({}, (fake) => fake.activity.set(LIB, [alive]))).toEqual([Hold.Running, true])
  expect(await claim({}, (fake) => fake.failing.add(LIB))).toEqual([Hold.Running, true])
  // The pass read the claims of its own repositories already.
  expect(await claim({ focus: [`Acme/Lib`] }, dead)).toEqual([Hold.Running, false])
})

Deno.test(`a renamed repository's blocker is judged under its registered name`, () => {
  const canon = (ref: string) => ref.replace(`acme/store#`, `acme/shop#`)
  const judge = judgeWaits(
    moving([item(TWO)], { canon }),
    blockers({ "acme/store#2": open() }),
  )
  expect(judge.hold(`acme/store#2`, ONE)).toBe(Hold.Queued)
  // The row can be stored under the old name too, as can the one a pull request's run named.
  const stored = judgeWaits(
    moving([item(`acme/store#2`)], { canon }),
    blockers({ [TWO]: open(), [PULL]: pull(PULL_FRESH_MS) }, { [PULL]: [TWO] }),
  )
  expect(stored.hold(TWO, ONE)).toBe(Hold.Queued)
  expect(stored.hold(PULL, ONE)).toBe(Hold.PullRequest)
})

Deno.test(`a waiting row says what it waits for, why and since when`, () => {
  const row = {
    ...waiting(ONE, TWO, THREE, JSR),
    waitingSince: new Date(`2026-11-09T23:00:00Z`),
  }
  const judge = judgeWaits(
    moving([row, item(TWO)]),
    blockers({ [TWO]: open(), [THREE]: CLOSED }),
  )
  expect(waitsFor(row, judge, NOW)).toBe(
    `it has waited since 2026-11-09 for ${TWO} (queued), ${JSR} (not met yet)`,
  )
  expect(waitsFor(waiting(ONE), judge, NOW)).toBe(
    `it has waited since 2026-11-12, and its project gets no new work now`,
  )
  const asked = judgeWaits(moving([row], { owner: new Set([ONE]) }), blockers({}))
  expect(waitsFor(waiting(ONE), asked, NOW)).toBe(
    `it has waited since 2026-11-12 for your answer`,
  )
})

Deno.test(`a released row goes back to the queue, and holds the rows that wait on it`, async () => {
  const rows = rowsOf(waiting(ONE, TWO), waiting(TWO, THREE), item(`acme/shop#4`))
  const lines = await released(
    rows,
    moving([...rows.items.values()]),
    blockers({ [ONE]: open(), [TWO]: open(), [THREE]: open() }),
  )
  expect(lines).toEqual([`queued ${TWO} again: nothing moves ${THREE}`])
  expect(rows.items.get(TWO)).toMatchObject({
    status: QueueStatus.Queued,
    waitsOn: [],
    reason: null,
  })
  expect(rows.items.get(ONE)?.status).toBe(QueueStatus.Waiting)
  expect([...rows.changed]).toEqual([TWO])
})

Deno.test(`of a circle only one row is released`, async () => {
  const rows = rowsOf(waiting(ONE, TWO), waiting(TWO, ONE))
  const lines = await released(
    rows,
    moving([...rows.items.values()]),
    blockers({ [ONE]: open(), [TWO]: open() }),
  )
  expect(lines).toEqual([`queued ${ONE} again: nothing moves ${TWO}`])
  expect(rows.items.get(TWO)?.status).toBe(QueueStatus.Waiting)
})

Deno.test(`a repeated sample wait stays waiting without a GitHub blocker read`, async () => {
  const key = `sample acme/shop 600 after 8676`
  const rows = rowsOf(waiting(ONE, key))
  const repeats = new Map([[ONE, { key, since: NOW }]])
  expect(await released(rows, moving([...rows.items.values()]), blockers({}), repeats)).toEqual([])
  expect(rows.items.get(ONE)?.status).toBe(QueueStatus.Waiting)
  expect(reads).toEqual([])
})

Deno.test(`a row that waits on a pull request is released after the issue that works on it`, async () => {
  const release = (rows: Rows, repeats = new Map()) =>
    released(
      rows,
      moving([...rows.items.values()]),
      blockers({ [TWO]: open(), [THREE]: open(), [PULL]: pull(PULL_FRESH_MS) }, { [PULL]: [TWO] }),
      repeats,
    )
  const chain = rowsOf(waiting(ONE, PULL), waiting(TWO, THREE))
  expect(await release(chain, new Map([[ONE, { key: PULL, since: NOW }]]))).toEqual([
    `queued ${TWO} again: nothing moves ${THREE}`,
  ])
  expect(chain.items.get(ONE)?.status).toBe(QueueStatus.Waiting)
  // The first row only waits on the circle of the other two, so it is not the one to break it.
  const circle = rowsOf(waiting(ONE, TWO), waiting(TWO, THREE), waiting(THREE, PULL))
  expect(await release(circle)).toEqual([`queued ${TWO} again: nothing moves ${THREE}`])
})

Deno.test(`of circles that wait on each other, the one that waits on no other is broken`, async () => {
  const FOUR = `acme/shop#4`
  const rows = rowsOf(
    waiting(ONE, TWO, THREE),
    waiting(TWO, ONE),
    waiting(THREE, FOUR),
    waiting(FOUR, THREE),
  )
  const all = blockers({ [ONE]: open(), [TWO]: open(), [THREE]: open(), [FOUR]: open() })
  expect(await released(rows, moving([], { items: rows.items }), all))
    .toEqual([`queued ${THREE} again: nothing moves ${FOUR}`])
})

Deno.test(`a chain through a row outside the focus is released from its end`, async () => {
  const LIB = `acme/lib#2`
  const rows = rowsOf(waiting(ONE, LIB), waiting(LIB, THREE), waiting(THREE, `acme/shop#4`))
  const both = new Set([`shop`, `lib`])
  const lines = await released(
    rows,
    moving([], { items: rows.items, registered: both, live: both }),
    blockers({ [LIB]: open(), [THREE]: open(), [`acme/shop#4`]: open() }),
    new Map([[ONE, { key: LIB, since: NOW }]]),
  )
  expect(lines).toEqual([`queued ${THREE} again: nothing moves acme/shop#4`])
  expect(rows.items.get(ONE)?.status).toBe(QueueStatus.Waiting)
})

Deno.test(`a circle through a project that starts nothing is broken at the live issue`, async () => {
  const LIB = `acme/lib#2`
  const rows = rowsOf(waiting(LIB, ONE), waiting(ONE, LIB))
  const lines = await released(
    rows,
    moving([], {
      items: rows.items,
      registered: new Set([`shop`, `lib`]),
      focus: [`acme/shop`, `acme/lib`],
    }),
    blockers({ [LIB]: open(), [ONE]: open() }),
  )
  expect(lines).toEqual([`queued ${ONE} again: nothing moves ${LIB}`])
  expect(rows.items.get(LIB)?.status).toBe(QueueStatus.Waiting)
})

Deno.test(`rows stored under an old repository name are released in the same order`, async () => {
  const canon = (ref: string) => ref.replace(`acme/store#`, `acme/shop#`)
  const rows = rowsOf(waiting(ONE, `acme/store#2`), waiting(`acme/store#2`, THREE))
  const all = blockers({ [ONE]: open(), [TWO]: open(), [THREE]: open() })
  const over = { items: rows.items, canon, focus: [`acme/shop`, `acme/store`] }
  expect(await released(rows, moving([], over), all))
    .toEqual([`queued acme/store#2 again: nothing moves ${THREE}`])
})

Deno.test(`rows outside the focus, and all rows when GitHub did not answer, keep waiting`, async () => {
  const rows = rowsOf(waiting(ONE, TWO))
  const items = [...rows.items.values()]
  const none = blockers({ [TWO]: open() })
  expect(await released(rows, moving(items, { focus: [`acme/seed`] }), none)).toEqual([])
  expect(
    await released(rows, moving(items), { states: null, workers: new Map(), failed: new Map() }),
  ).toEqual([])
  expect(rows.changed.size).toBe(0)
})

Deno.test(`a row whose last two runs waited on the same open issue goes to the owner`, async () => {
  const release = async (stuck: string, state: ReturnType<typeof open> & { closedAt?: string }) => {
    const rows = rowsOf(waiting(ONE, TWO))
    const lines = await released(
      rows,
      moving([...rows.items.values()]),
      blockers({ [TWO]: state }),
      new Map([[ONE, { key: stuck, since: NOW }]]),
    )
    return [rows.items.get(ONE)?.status, ...lines]
  }
  expect(await release(TWO, open())).toEqual([
    QueueStatus.Blocked,
    `blocked ${ONE}: its last two runs waited on ${TWO}`,
  ])
  // Closed since, or another issue than the runs named: a run can go on.
  expect((await release(TWO, CLOSED))[0]).toBe(QueueStatus.Queued)
  expect((await release(THREE, open()))[0]).toBe(QueueStatus.Queued)
  expect((await release(TWO, { ...CLOSED, closedAt: `2026-11-12T05:00:01Z` }))[0]).toBe(
    QueueStatus.Queued,
  )
  // Closed before the first of the two runs started, and both still named it.
  expect((await release(TWO, { ...CLOSED, closedAt: `2026-11-12T04:59:59Z` }))[0]).toBe(
    QueueStatus.Blocked,
  )
})

Deno.test(`a row is not released or given to the owner while a blocker its row does not name moves`, async () => {
  const states = blockers({ [TWO]: open(), [THREE]: open() })
  const release = async (named: Named, repeats = new Map()) => {
    const rows = rowsOf(waiting(ONE, TWO), item(THREE))
    const lines = await released(
      rows,
      moving([], { items: rows.items }),
      states,
      repeats,
      named,
    )
    const { status, waitsOn } = rows.items.get(ONE)!
    return { status, waitsOn, lines, changed: [...rows.changed] }
  }
  const kept = {
    status: QueueStatus.Waiting,
    waitsOn: [TWO, THREE],
    lines: [],
    changed: [ONE],
  }
  const stuck = new Map([[ONE, { key: TWO, since: NOW }]])
  for (const repeats of [new Map(), stuck]) {
    expect(await release({ [ONE]: { links: [THREE] } }, repeats)).toEqual(kept)
    expect(await release({ [ONE]: { body: `Needs first: #3` } }, repeats)).toEqual(kept)
  }
  expect((await release({}, stuck)).status).toBe(QueueStatus.Blocked)
})

Deno.test(`a row stays while a new blocker is one the next pass queues, and leaves for any other`, async () => {
  const release = async (state: ReturnType<typeof open>, repeats = new Map(), dropped = false) => {
    const rows = rowsOf(
      waiting(ONE, TWO),
      ...dropped ? [item(THREE, { status: QueueStatus.Dropped })] : [],
    )
    const facts = moving([], { items: rows.items })
    const states = blockers({ [TWO]: CLOSED, [THREE]: state })
    await released(rows, facts, states, repeats, { [ONE]: { links: [THREE] } })
    const { status, waitsOn } = rows.items.get(ONE)!
    return { status, waitsOn }
  }
  const stuck = new Map([[ONE, { key: TWO, since: NOW }]])
  // The next pass queues what a row names in `waitsOn` only.
  const kept = { status: QueueStatus.Waiting, waitsOn: [TWO, THREE] }
  for (const repeats of [new Map(), stuck]) {
    expect(await release(open(), repeats)).toEqual(kept)
    expect(await release(open(), repeats, true)).toEqual(kept)
  }
  expect((await release(CLOSED)).status).toBe(QueueStatus.Queued)
})

Deno.test(`a row stays and says why while GitHub cannot say what blocks it`, async () => {
  const release = async (named: Named, known = blockers({ [TWO]: CLOSED })) => {
    const rows = rowsOf(waiting(ONE, TWO))
    const lines = await released(rows, moving([], { items: rows.items }), known, new Map(), named)
    return [rows.items.get(ONE)?.status, rows.items.get(ONE)?.waitsOn, ...lines]
  }
  expect(await release({ [ONE]: null })).toEqual([QueueStatus.Waiting, [TWO]])
  // GitHub names a blocker and does not answer for it: not stored, so the next pass reads again.
  expect(await release({ [ONE]: { links: [THREE] } })).toEqual([QueueStatus.Waiting, [TWO]])
  // The same when it says that blocker is open, but cannot read it to tell whether the next pass
  // queues it.
  expect(
    await release(
      { [ONE]: { links: [THREE] }, [THREE]: null },
      blockers({ [TWO]: CLOSED, [THREE]: open() }),
    ),
  ).toEqual([QueueStatus.Waiting, [TWO]])
  expect((await release({}))[0]).toBe(QueueStatus.Queued)
  const judge = judgeWaits(moving(), {
    ...blockers({ [TWO]: CLOSED }),
    failed: new Map([[ONE, `gh could not read it`]]),
  })
  expect(waitsFor(waiting(ONE, TWO), judge, NOW)).toBe(
    `it has waited since 2026-11-12 for what blocks it (gh could not read it)`,
  )
})

Deno.test(`only a row about to be released is read`, async () => {
  const FOUR = `acme/shop#4`
  const rows = rowsOf(waiting(ONE, FOUR), waiting(TWO, THREE), item(FOUR))
  await released(
    rows,
    moving([], { items: rows.items }),
    blockers({ [THREE]: open(), [FOUR]: open() }),
  )
  expect(reads).toEqual([TWO])
})

Deno.test(`a row that goes to the owner holds the live issue that waits on it`, async () => {
  const LIB = `acme/lib#2`
  const FAR = `other/thing#9`
  const rows = rowsOf(waiting(ONE, LIB), waiting(LIB, FAR))
  const lines = await released(
    rows,
    moving([], {
      items: rows.items,
      registered: new Set([`shop`, `lib`]),
      focus: [`acme/shop`, `acme/lib`],
    }),
    blockers({ [LIB]: open(), [FAR]: open() }),
    new Map([[LIB, { key: FAR, since: NOW }]]),
  )
  expect(lines).toEqual([`blocked ${LIB}: its last two runs waited on ${FAR}`])
  expect(rows.items.get(ONE)).toMatchObject({ status: QueueStatus.Waiting, waitsOn: [LIB] })
})

Deno.test(`of a circle over two projects the live issues run, and none goes to the owner`, async () => {
  const [LIB, NEXT] = [`acme/lib#1`, `acme/lib#2`]
  const rows = rowsOf(
    waiting(LIB, THREE),
    waiting(NEXT, TWO),
    waiting(TWO, LIB),
    waiting(THREE, NEXT),
  )
  const lines = await released(
    rows,
    moving([], {
      items: rows.items,
      registered: new Set([`shop`, `lib`]),
      focus: [`acme/shop`, `acme/lib`],
    }),
    blockers({ [LIB]: open(), [NEXT]: open(), [TWO]: open(), [THREE]: open() }),
    new Map([[LIB, { key: THREE, since: NOW }], [NEXT, { key: TWO, since: NOW }]]),
  )
  expect(lines).toEqual([
    `queued ${TWO} again: nothing moves ${LIB}`,
    `queued ${THREE} again: nothing moves ${NEXT}`,
  ])
})

Deno.test(`an issue that does not go to the owner after all frees what waited on it`, async () => {
  const [ASKED, HELD, FREE] = [`acme/lib#5`, `acme/lib#1`, `acme/lib#3`]
  const FAR = `other/thing#9`
  // Only the first project is worked on, so the rows of the live one stay as they are.
  const rows = rowsOf(
    waiting(ASKED, FAR),
    waiting(HELD, TWO),
    waiting(FREE, ONE),
    waiting(ONE, HELD),
    waiting(TWO, ASKED),
  )
  const lines = await released(
    rows,
    moving([], { items: rows.items, registered: new Set([`shop`, `lib`]), focus: [`acme/lib`] }),
    blockers(
      Object.fromEntries([ASKED, HELD, FREE, ONE, TWO, FAR].map((ref) => [ref, open()])),
    ),
    new Map([[ASKED, { key: FAR, since: NOW }], [HELD, { key: TWO, since: NOW }]]),
  )
  expect(lines).toEqual([
    `queued ${FREE} again: nothing moves ${ONE}`,
    `blocked ${ASKED}: its last two runs waited on ${FAR}`,
  ])
  expect(rows.items.get(HELD)?.status).toBe(QueueStatus.Waiting)
})

Deno.test(`of two rows that cannot both go to the owner, the first in the queue does`, async () => {
  const [LIB, WORK] = [`acme/lib#1`, `acme/lib#20`]
  // Only the first project is worked on; the other is the live one.
  const rows = rowsOf(waiting(ONE, LIB), waiting(TWO, LIB), waiting(LIB, WORK))
  const lines = await released(
    rows,
    moving([], {
      items: rows.items,
      registered: new Set([`shop`, `lib`]),
      live: new Set([`lib`]),
      focus: [`acme/shop`],
    }),
    blockers({ [LIB]: open(), [ONE]: open(), [TWO]: open(), [WORK]: pull(PULL_FRESH_MS) }, {
      [WORK]: [ONE, TWO],
    }),
    new Map([[ONE, { key: LIB, since: NOW }], [TWO, { key: LIB, since: NOW }]]),
  )
  expect(lines).toEqual([`blocked ${ONE}: its last two runs waited on ${LIB}`])
})

/** `[0, 1)` numbers that are the same in every run. */
function numbers(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647
}

/** A queue of issues that wait on each other at random, over two projects and an old name. */
function randomQueue(random: () => number) {
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]
  const canon = (ref: string) => ref.toLowerCase().replace(`acme/old#`, `acme/shop#1`)
  const issues = [ONE, TWO, `Acme/Shop#3`, `acme/lib#1`, `acme/lib#2`, `acme/old#1`, `other/shop#1`]
  const pulls = [PULL, `acme/lib#20`]
  const refs = [...issues, ...pulls, JSR]
  const few = (chance: number) => issues.filter(() => random() < chance).map(canon)
  const rows = rowsOf(
    ...issues.filter(() => random() > 0.15).map((ref) =>
      random() < 0.85
        ? waiting(ref, pick(refs), ...random() < 0.4 ? [pick(refs)] : [])
        : item(ref, { status: pick([QueueStatus.Queued, QueueStatus.Done, QueueStatus.Dropped]) })
    ),
  )
  const states = new Map(
    [
      ...issues.map((ref) =>
        [
          ref,
          random() < 0.15 ? CLOSED : open(...few(0.03).slice(0, 1).map(() => `in-progress`)),
        ] as const
      ),
      ...pulls.map((ref) => [ref, random() < 0.2 ? CLOSED : pull(PULL_FRESH_MS)] as const),
    ].filter(() => random() > 0.03).map(([ref, state]) => [ref.toLowerCase(), state] as const),
  )
  const facts = moving([], {
    items: rows.items,
    canon,
    registered: new Set([`shop`, `lib`]),
    live: new Set(pick([[`shop`], [`lib`], [`shop`, `lib`], []])),
    stopped: new Set(pick([[], [], [`lib`]])),
    focus: pick([[`acme/shop`, `acme/old`], [`acme/lib`], [`acme/shop`, `acme/lib`, `acme/old`]]),
    owner: new Set(few(0.03)),
    running: new Set(few(0.03)),
    unread: new Set(few(0.03)),
    watched: new Set(few(0.03)),
    identified: pick([null, null, null, new Set([`acme/shop`])]),
  })
  // GitHub answers for either name of a renamed repository.
  for (const [ref, state] of [...states]) states.set(canon(ref), state)
  const known = blockers(Object.fromEntries(states), {
    [PULL]: [canon(pick(issues))],
    [`acme/lib#20`]: [canon(pick(issues)), canon(pick(issues))],
  })
  const repeats = new Map(
    [...rows.items.values()].filter(({ waitsOn }) => waitsOn.length > 0 && random() < 0.3)
      .map((
        { issue, waitsOn },
      ) => [issue, { key: waitsOn.map(canon).sort().join(`, `), since: NOW }]),
  )
  // What GitHub names beyond the rows, never the issue itself, and a few issues it cannot read.
  const other = (ref: string) =>
    pick([...issues, ...pulls].filter((each) => canon(each) !== canon(ref)))
  const named: Named = Object.fromEntries(
    [...rows.items.keys()].map((ref) => [
      ref,
      random() < 0.05 ? null : {
        links: random() < 0.2 ? [other(ref)] : [],
        body: random() < 0.2 ? `Needs first: ${other(ref)}` : ``,
      },
    ]),
  )
  return { rows, facts, known, repeats, named }
}

Deno.test(`in any mix, the check before a start agrees with every row released and kept`, async () => {
  const random = numbers(1)
  let left = 0
  let kept = 0
  for (let mix = 0; mix < 3000; mix++) {
    const { rows, facts, known, repeats, named } = randomQueue(random)
    const asked = [...rows.items.values()].filter((row) => row.status === QueueStatus.Waiting)
      .map((row) => ({ row, waitsOn: [...row.waitsOn] }))
    await released(rows, facts, known, repeats, named)
    const focus = new Set(facts.focus)
    const extras = (issue: string) => [
      ...named[issue]?.links ?? [],
      ...named[issue]?.body ? [named[issue].body.split(`: `)[1]] : [],
    ]
    // A new blocker that GitHub cannot read, or that nothing moves yet and the next pass queues.
    const next = (issue: string, stored: string[]) =>
      extras(issue).map(facts.canon).find((ref) => {
        const state = known.states?.get(ref.toLowerCase())
        if (stored.map(facts.canon).includes(ref)) return false
        return !state || state.open && !state.updatedAt &&
            queueMoves(facts, ref, facts.canon(issue).toLowerCase()) &&
            [...rows.items.values()].every((each) =>
              facts.canon(each.issue) !== ref || each.status === QueueStatus.Dropped
            )
      })
    // Those the release read: one it did not need to read still waits for what its row names. In
    // another repository only a claim is read.
    const failed = lastFailed
    for (const { row, waitsOn } of asked) {
      if (!focus.has(repoOf(row.issue).toLowerCase())) continue
      const waits = row.status === QueueStatus.Waiting
      const judge = judgeWaits(facts, { ...known, failed }, row.issue)
      const held = judge.waits({ ...row, waitsOn: [...waitsOn, ...extras(row.issue)] }) ||
        next(row.issue, waitsOn) !== undefined
      if (held !== waits) throw new Error(`mix ${mix}: ${row.issue} held ${held}, waits ${waits}`)
      if (waits) kept++
      else left++
    }
  }
  expect(Math.min(left, kept)).toBeGreaterThan(1000)
})

Deno.test(`the ref of a GitHub address is read from issues and pull requests only`, () => {
  expect(urlRef(`https://github.com/acme/shop/issues/3`)).toBe(THREE)
  expect(urlRef(`https://github.com/acme/shop/pull/3#issuecomment-1`)).toBe(THREE)
  expect(urlRef(`https://github.com/acme/shop/actions/3`)).toBe(null)
  expect(urlRef(`https://example.com/acme/shop/issues/3`)).toBe(null)
})

Deno.test(`a project turn skips work waiting on another project's blocker and starts independent work`, async () => {
  const dependency = `acme/lib#4`
  const fake = fakeGh()
  fake.views.set(dependency, fake.view(issue(4), `acme/lib`))
  const github = ghCli(fake.exec)
  const items = [
    item(dependency, { source: `unblock:${ONE}` }),
    item(`acme/lib#5`, { source: `unblock:${THREE}` }),
    item(ONE, { waitsOn: [dependency] }),
    item(TWO),
  ]
  const live = new Set([`shop`, `lib`])
  const facts = moving(items, { registered: live, live })
  const started: string[] = []
  const ranking = { policy: { waitHours: 0 }, standings: [] }
  for (const row of scheduledItems(items, ranking, NOW, (row) => started.includes(row.issue))) {
    const result = await holdsStart(github, row.issue, row.waitsOn, {
      moving: facts,
      blockers: { states: null, workers: new Map(), failed: new Map() },
      workers: () => Promise.resolve(new Map()),
    })
    if (row.issue === ONE) expect(result).toEqual({ held: [dependency] })
    if (`held` in result && !result.held.length) started.push(row.issue)
    if (started.length === 2) break
  }
  expect(started).toEqual([dependency, TWO])
})

Deno.test(`a start waits for a blocker that moves or that the next pass queues, and for no other`, async () => {
  const fake = fakeGh()
  fake.views.set(TWO, fake.view(issue(2), `acme/shop`))
  fake.views.set(`other/lib#4`, fake.view(issue(4), `other/lib`))
  const starts = (refs: string[], facts = moving([item(ONE)])) =>
    holdsStart(ghCli(fake.exec), ONE, refs, {
      moving: facts,
      blockers: { states: null, workers: new Map(), failed: new Map() },
      workers: () => Promise.resolve(new Map()),
    })
  expect(await starts([])).toEqual({ held: [] })
  // Nobody has queued #2 yet, but it is a candidate of a registered project.
  expect(await starts([TWO])).toEqual({ held: [TWO] })
  expect(await starts([`other/lib#4`])).toEqual({ held: [] })
  // A finished one is not queued again, so it holds nothing.
  expect(await starts([TWO], moving([item(TWO, { status: QueueStatus.Done })])))
    .toEqual({ held: [] })
  const canon = (ref: string) => ref.replace(`acme/store#`, `acme/shop#`)
  const done = item(`acme/store#2`, { status: QueueStatus.Done })
  expect(await starts([TWO], moving([done], { canon }))).toEqual({ held: [] })
  expect(await starts([THREE])).toEqual({ unread: THREE })
  fake.failing.add(TWO)
  expect(await starts([TWO])).toEqual({ unread: TWO })
})

const OWNER_REPLACED = (body: string) => [{ author: { login: `acme` }, body }]

/** Runs `releaseWaiting` or `holdsStart` against a fake GitHub with comments and states. */
function replacedGh(
  states: Record<string, ReturnType<typeof open> | ReturnType<typeof pull>>,
  views: Record<
    string,
    {
      body?: string
      comments?: { author: { login: string } | null; body: string }[]
      links?: string[]
    } | null
  >,
  fake = fakeGh(),
) {
  const viewed: string[] = []
  const github: GitHub = {
    ...ghCli(fake.exec),
    viewIssue: (ref) => {
      viewed.push(ref)
      const entry = views[ref]
      if (entry === null) return Promise.reject(new Error(`HTTP 502`))
      const base = fake.views.get(ref) ??
        fake.view(issue(Number(ref.split(`#`)[1])), ref.split(`#`)[0])
      return Promise.resolve({
        ...base,
        body: entry?.body ?? base.body,
        comments: entry?.comments ?? [],
      })
    },
    openBlockedBy: (ref) => Promise.resolve(views[ref]?.links ?? []),
    parent: () => Promise.resolve(null),
    blockerStates: (refs) =>
      Promise.resolve(
        new Map(refs.flatMap((ref) => {
          const state = states[ref.toLowerCase()]
          return state ? [[ref.toLowerCase(), state] as const] : []
        })),
      ),
  }
  return { github, viewed }
}

const waitFacts = (facts: Moving, known: Blockers): WaitFacts => ({
  moving: facts,
  blockers: known,
  workers: () => Promise.resolve(known.workers),
})

type WaitFacts = Parameters<typeof releaseWaiting>[2]

Deno.test(`releaseWaiting rewrites a closed blocker replaced by an open moving issue and keeps waiting`, async () => {
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row, item(THREE))
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: open() },
    { [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) } },
  )
  await releaseWaiting(
    github,
    rows,
    waitFacts(moving([...rows.items.values()]), blockers({ [TWO]: CLOSED })),
  )
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([THREE])
  expect(rows.changed.has(ONE)).toBe(true)
})

Deno.test(`releaseWaiting holds via failed when a closed blocker is replaced by an open issue queued next pass`, async () => {
  const fake = fakeGh()
  fake.views.set(THREE, fake.view(issue(3), `acme/shop`))
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: open() },
    { [TWO]: { comments: OWNER_REPLACED(`Replaced by ${THREE}`) } },
    fake,
  )
  const done = await releaseWaiting(
    github,
    rows,
    waitFacts(moving([row]), blockers({ [TWO]: CLOSED })),
  )
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([THREE])
  expect(done.facts.blockers.failed.get(ONE)).toBe(`the next pass queues ${THREE}`)
})

Deno.test(`releaseWaiting releases when a closed blocker is replaced by an unmoved open issue`, async () => {
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: open(`manual`), [`other/lib#4`]: open() },
    { [TWO]: { comments: OWNER_REPLACED(`Moved to other/lib#4`) } },
  )
  const done = await releaseWaiting(
    github,
    rows,
    waitFacts(moving([row]), blockers({ [TWO]: CLOSED })),
  )
  expect(row.status).toBe(QueueStatus.Queued)
  expect(rows.changed.has(ONE)).toBe(true)
  expect(done.lines.some((line) => line.includes(`queued ${ONE} again`))).toBe(true)
})

Deno.test(`releaseWaiting follows a replacement chain to an open moving issue`, async () => {
  const four = `acme/shop#4`
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row, item(four))
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: CLOSED, [four]: open() },
    {
      [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) },
      [THREE]: { comments: OWNER_REPLACED(`Replaced by ${four}`) },
    },
  )
  await releaseWaiting(
    github,
    rows,
    waitFacts(moving([...rows.items.values()]), blockers({ [TWO]: CLOSED })),
  )
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([four])
})

Deno.test(`releaseWaiting releases when a replacement chain ends at a normal closed issue`, async () => {
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: CLOSED },
    {
      [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) },
      [THREE]: { comments: [] },
    },
  )
  await releaseWaiting(github, rows, waitFacts(moving([row]), blockers({ [TWO]: CLOSED })))
  expect(row.status).toBe(QueueStatus.Queued)
})

Deno.test(`releaseWaiting stops on replacement cycles and self-references and releases`, async () => {
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const cycle = replacedGh(
    { [TWO]: CLOSED, [THREE]: CLOSED },
    {
      [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) },
      [THREE]: { comments: OWNER_REPLACED(`Superseded by ${TWO}`) },
    },
  )
  await releaseWaiting(cycle.github, rows, waitFacts(moving([row]), blockers({ [TWO]: CLOSED })))
  expect(row.status).toBe(QueueStatus.Queued)

  const selfRow = waiting(ONE, TWO)
  const selfRows = rowsOf(selfRow)
  const self = replacedGh(
    { [TWO]: CLOSED },
    { [TWO]: { comments: OWNER_REPLACED(`Superseded by ${ONE}`) } },
  )
  await releaseWaiting(
    self.github,
    selfRows,
    waitFacts(moving([selfRow]), blockers({ [TWO]: CLOSED })),
  )
  expect(selfRow.status).toBe(QueueStatus.Queued)
})

Deno.test(`releaseWaiting does not inspect closed pull request blockers with viewIssue`, async () => {
  const closedPull = { open: false, title: `t`, updatedAt: NOW.toISOString() }
  const row = waiting(ONE, PULL)
  const rows = rowsOf(row)
  const { github, viewed } = replacedGh({ [PULL]: closedPull }, {})
  await releaseWaiting(github, rows, waitFacts(moving([row]), blockers({ [PULL]: closedPull })))
  expect(row.status).toBe(QueueStatus.Queued)
  expect(viewed).not.toContain(PULL)
})

Deno.test(`releaseWaiting fails closed when viewIssue fails on a closed blocker`, async () => {
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const { github } = replacedGh({ [TWO]: CLOSED }, { [TWO]: null })
  const done = await releaseWaiting(
    github,
    rows,
    waitFacts(moving([row]), blockers({ [TWO]: CLOSED })),
  )
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(done.facts.blockers.failed.get(ONE)).toBe(`gh could not read ${TWO}`)
})

Deno.test(`releaseWaiting caches viewIssue replacement lookups for a shared closed blocker`, async () => {
  const four = `acme/shop#4`
  const first = waiting(ONE, TWO)
  const second = waiting(THREE, TWO)
  const rows = rowsOf(first, second, item(four))
  const { github, viewed } = replacedGh(
    { [TWO]: CLOSED, [four]: open() },
    { [TWO]: { comments: OWNER_REPLACED(`Superseded by ${four}`) } },
  )
  await releaseWaiting(
    github,
    rows,
    waitFacts(moving([...rows.items.values()]), blockers({ [TWO]: CLOSED })),
  )
  expect(viewed.filter((ref) => ref === TWO)).toEqual([TWO])
  expect(first.waitsOn).toEqual([four])
  expect(second.waitsOn).toEqual([four])
})

Deno.test(`releaseWaiting follows a newly discovered closed-as-replaced blocker from readNamed`, async () => {
  const four = `acme/shop#4`
  const row = waiting(ONE)
  const rows = rowsOf(row, item(four))
  const { github } = replacedGh(
    { [TWO]: CLOSED, [four]: open() },
    {
      [ONE]: { body: `Blocked by ${TWO}` },
      [TWO]: { comments: OWNER_REPLACED(`Superseded by ${four}`) },
    },
  )
  await releaseWaiting(github, rows, waitFacts(moving([...rows.items.values()]), blockers({})))
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([four])
})

Deno.test(`holdsStart returns the replacement ref when a closed blocker is replaced by an open moving issue`, async () => {
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: open() },
    { [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) } },
  )
  const result = await holdsStart(
    github,
    ONE,
    [TWO],
    waitFacts(moving([item(ONE), item(THREE)]), blockers({})),
  )
  expect(result).toEqual({ held: [THREE] })
})

Deno.test(`holdsStart returns unread when viewIssue fails on a closed blocker`, async () => {
  const { github } = replacedGh({ [TWO]: CLOSED }, { [TWO]: null })
  const result = await holdsStart(github, ONE, [TWO], waitFacts(moving([item(ONE)]), blockers({})))
  expect(result).toEqual({ unread: TWO })
})

Deno.test(`holdsStart returns empty held when a closed blocker is not replaced`, async () => {
  const { github } = replacedGh({ [TWO]: CLOSED }, { [TWO]: { comments: [] } })
  const result = await holdsStart(github, ONE, [TWO], waitFacts(moving([item(ONE)]), blockers({})))
  expect(result).toEqual({ held: [] })
})

Deno.test(`releaseWaiting releases a waiting needs-consumer item when readNamed finds an open unqueued blocker`, async () => {
  const rows = rowsOf(waiting(ONE, TWO))
  const facts = moving([...rows.items.values()], { needsConsumer: new Set([ONE.toLowerCase()]) })
  const states = blockers({ [TWO]: CLOSED, [THREE]: open(`needs-consumer`) })
  await released(rows, facts, states, new Map(), { [ONE]: { links: [THREE] } })
  expect(rows.items.get(ONE)?.status).toBe(QueueStatus.Queued)
  expect(lastFailed.has(ONE)).toBe(false)
})

Deno.test(`releaseWaiting releases a waiting needs-consumer item when a closed blocker is replaced by an open unqueued blocker`, async () => {
  const fake = fakeGh()
  fake.views.set(THREE, fake.view(issue(3, [`needs-consumer`]), `acme/shop`))
  const row = waiting(ONE, TWO)
  const rows = rowsOf(row)
  const { github } = replacedGh(
    { [TWO]: CLOSED, [THREE]: open(`needs-consumer`) },
    { [TWO]: { comments: OWNER_REPLACED(`Superseded by ${THREE}`) } },
    fake,
  )
  const done = await releaseWaiting(
    github,
    rows,
    waitFacts(
      moving([...rows.items.values()], { needsConsumer: new Set([ONE.toLowerCase()]) }),
      blockers({ [TWO]: CLOSED }),
    ),
  )
  expect(row.status).toBe(QueueStatus.Queued)
  expect(done.facts.blockers.failed.has(ONE)).toBe(false)
})

Deno.test(`holdsStart does not hold a needs-consumer unblock item wanted by a needs-consumer root`, async () => {
  const fake = fakeGh()
  fake.views.set(TWO, fake.view(issue(2, [`needs-consumer`]), `acme/shop`))
  const row = item(ONE, { source: `unblock:${THREE}` })
  const facts = waitFacts(
    moving([row], { needsConsumer: new Set([ONE.toLowerCase(), THREE.toLowerCase()]) }),
    blockers({}),
  )
  const { github } = replacedGh({ [TWO]: open(`needs-consumer`) }, {}, fake)
  const result = await holdsStart(github, ONE, [TWO], facts)
  expect(result).toEqual({ held: [] })
})

Deno.test(`holdsStart holds a needs-consumer unblock item wanted by a real root on an open unqueued blocker`, async () => {
  const fake = fakeGh()
  fake.views.set(TWO, fake.view(issue(2, [`needs-consumer`]), `acme/shop`))
  const row = item(ONE, { source: `unblock:${THREE}` })
  const facts = waitFacts(
    moving([row], { needsConsumer: new Set([ONE.toLowerCase()]) }),
    blockers({}),
  )
  const { github } = replacedGh({ [TWO]: open(`needs-consumer`) }, {}, fake)
  const result = await holdsStart(github, ONE, [TWO], facts)
  expect(result).toEqual({ held: [TWO] })
})
