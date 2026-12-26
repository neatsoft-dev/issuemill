import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import { NO_QUEUED_ITEM, noneStarted } from "./stops.ts"
import { projectHeld } from "./holds.ts"
import type { LoadHold } from "./load-hold.ts"
import {
  type ActiveHandoff,
  CI_STUCK_KEY,
  DRY_KEY,
  ghKey,
  handoffKey,
  STALE_HANDOFF_MS,
  type TroubleDeps,
  troublePushes,
} from "./trouble-pushes.ts"

const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const TODAY = localDayBounds(NOW).start.toISOString()
const YESTERDAY = localDayBounds(new Date(NOW.getTime() - 86_400_000)).start.toISOString()
const SITE = `gh could not read it`
const NAMED = `gh could not read an issue`

const decision = (
  kind: DecisionKind,
  reason: string,
  project: string | null = `shop`,
  issue: string | null = `acme/${project}#1`,
): Decision => ({ kind, reason, project, issue, rank: null, waitsOn: [] })

/** A pass that skips an item for a failed read and starts another, so no "nothing to start" push. */
const ghFailed = (project = `shop`) => [
  decision(DecisionKind.Skipped, SITE, project),
  decision(DecisionKind.Start, `start`, project, `acme/${project}#9`),
]
const allHeld = (project = `shop`) => [
  decision(DecisionKind.Skipped, `shop has 0 of 1 lead runs`, project),
  decision(DecisionKind.Skipped, `shop has 0 of 1 lead runs`, project, `acme/${project}#2`),
  decision(DecisionKind.Waiting, `waits on spy4x/seed#9`, project, `acme/${project}#3`),
  decision(DecisionKind.Stopped, noneStarted(2), null, null),
]

/** Fake deps with marks in a map; `sent` says whether the fake pusher's push went out. */
function fake(
  options: {
    live?: string[]
    lead?: boolean
    sent?: boolean
    activeHandoffs?: readonly ActiveHandoff[]
  } = {},
) {
  const marks = new Map<string, string>()
  const pushes: Push[] = []
  const log: string[] = []
  const deps: TroubleDeps = {
    marks: {
      get: (key) => Promise.resolve(marks.get(key) ?? null),
      set: (key, value) => Promise.resolve(void marks.set(key, value)),
      clear: (key) => Promise.resolve(void marks.delete(key)),
    },
    live: () => Promise.resolve(new Set(options.live ?? [`shop`])),
    leadActive: () => Promise.resolve(options.lead ?? false),
    activeHandoffs: () => Promise.resolve(options.activeHandoffs ?? []),
    push: (push): Promise<PushOutcome> => {
      pushes.push(push)
      const sent = options.sent ?? true
      return Promise.resolve({ sent, detail: sent ? `sent` : `ntfy refused` })
    },
    now: () => NOW,
    log: (text) => log.push(text),
  }
  return { deps, marks, pushes, log }
}

Deno.test(`gh-1: a failed gh read of a live project sends one urgent push and marks today`, async () => {
  const { deps, marks, pushes } = fake()
  await troublePushes(ghFailed(), deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Urgent)
  expect(pushes[0].title).toBe(`Engine: ${NAMED}`)
  expect(pushes[0].body).toContain(`acme/shop#1`)
  expect(pushes[0].body).toContain(
    `The tick skipped each item this pass; it stays queued and is read again on a later pass.`,
  )
  expect(pushes[0].body).toContain(`next push about this read is tomorrow`)
  expect(marks.get(ghKey(NAMED))).toBe(TODAY)
})

Deno.test(`gh-2: a failed gh read already pushed today sends nothing`, async () => {
  const { deps, marks, pushes } = fake()
  marks.set(ghKey(NAMED), TODAY)
  await troublePushes(ghFailed(), deps)
  expect(pushes).toEqual([])
})

Deno.test(`gh-3: a failed gh read pushed yesterday is pushed again`, async () => {
  const { deps, marks, pushes } = fake()
  marks.set(ghKey(NAMED), YESTERDAY)
  await troublePushes(ghFailed(), deps)
  expect(pushes).toHaveLength(1)
  expect(marks.get(ghKey(NAMED))).toBe(TODAY)
})

Deno.test(`gh-4: a gh push that did not go out sets no mark, so the next pass pushes`, async () => {
  const { deps, marks, pushes } = fake({ sent: false })
  await troublePushes(ghFailed(), deps)
  expect(marks.has(ghKey(NAMED))).toBe(false)
  await troublePushes(ghFailed(), deps)
  expect(pushes).toHaveLength(2)
})

Deno.test(`gh-5: failed gh reads of a shadow project send nothing`, async () => {
  const { deps, pushes } = fake()
  await troublePushes(ghFailed(`oko`), deps)
  expect(pushes).toEqual([])
})

Deno.test(`gh-6: a pass without failed gh reads sends no gh push`, async () => {
  const { deps, pushes } = fake()
  await troublePushes([decision(DecisionKind.Start, `start`)], deps)
  expect(pushes).toEqual([])
})

Deno.test(`gh: two items failing the same read send one push naming both`, async () => {
  const { deps, pushes } = fake()
  const other = decision(DecisionKind.Skipped, SITE, `shop`, `acme/shop#2`)
  await troublePushes([...ghFailed(), other], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(`acme/shop#1, acme/shop#2`)
})

Deno.test(`gh: each failed read site gets its own push and mark, refs left out`, async () => {
  const { deps, marks, pushes } = fake({ live: [`shop`, `seed`] })
  const closes = decision(DecisionKind.Skipped, `gh could not read what spy4x/seed#4 closes`)
  const other = decision(DecisionKind.Skipped, `gh could not read what spy4x/seed#5 closes`)
  await troublePushes([...ghFailed(), closes, other], deps)
  expect(pushes.map((push) => push.title)).toEqual([
    `Engine: ${NAMED}`,
    `Engine: gh could not read what an issue closes`,
  ])
  expect([...marks.keys()]).toEqual([
    ghKey(NAMED),
    ghKey(`gh could not read what an issue closes`),
  ])
})

Deno.test(`dry-1: live items all held with no lead run send one push with the top reasons`, async () => {
  const { deps, marks, pushes } = fake()
  await troublePushes(allHeld(), deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Ask)
  expect(pushes[0].title).toBe(`Engine: nothing to start`)
  expect(pushes[0].body).toContain(`- 2× shop has 0 of 1 lead runs\n- 1× waits on spy4x/seed#9`)
  expect(marks.get(DRY_KEY)).toBe(NOW.toISOString())
})

Deno.test(`dry-1: a pass of only waiting items counts as nothing to start`, async () => {
  const { deps, pushes } = fake()
  const waiting = decision(DecisionKind.Waiting, `waits on spy4x/seed#9`)
  await troublePushes([waiting, decision(DecisionKind.Stopped, NO_QUEUED_ITEM, null, null)], deps)
  expect(pushes).toHaveLength(1)
})

Deno.test(`dry: items held only by their project's idle hold send no nothing-to-start push`, async () => {
  const { deps, pushes } = fake()
  const idle = projectHeld(`2026-11-20T11:00:00.000Z`)
  await troublePushes([
    decision(DecisionKind.Skipped, idle),
    decision(DecisionKind.Skipped, idle, `shop`, `acme/shop#2`),
    decision(DecisionKind.Stopped, noneStarted(2), null, null),
  ], deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry: an idle hold next to other held items pushes only the other reasons`, async () => {
  const { deps, pushes } = fake()
  const idle = decision(DecisionKind.Skipped, projectHeld(`2026-11-20T11:00:00.000Z`))
  await troublePushes([idle, ...allHeld(`shop`)], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(`- 2× shop has 0 of 1 lead runs\n- 1× waits on spy4x/seed#9`)
  expect(pushes[0].body).not.toContain(`its project is held`)
})

Deno.test(`dry-2: nothing to start already pushed sends nothing`, async () => {
  const { deps, marks, pushes } = fake()
  marks.set(DRY_KEY, NOW.toISOString())
  await troublePushes(allHeld(), deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry-3: a pass that starts a run clears the mark and sends nothing`, async () => {
  const { deps, marks, pushes } = fake()
  marks.set(DRY_KEY, NOW.toISOString())
  await troublePushes([decision(DecisionKind.Start, `start`), ...allHeld()], deps)
  expect(marks.has(DRY_KEY)).toBe(false)
  expect(pushes).toEqual([])
})

Deno.test(`dry-4: all held again after a start sends one push`, async () => {
  const { deps, pushes } = fake()
  await troublePushes(allHeld(), deps)
  await troublePushes([decision(DecisionKind.Continue, `continue`)], deps)
  await troublePushes(allHeld(), deps)
  expect(pushes).toHaveLength(2)
})

Deno.test(`dry-5: a running lead run of a live project sends nothing`, async () => {
  const { deps, pushes } = fake({ lead: true })
  await troublePushes(allHeld(), deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry-6: an empty live queue sends nothing`, async () => {
  const { deps, pushes } = fake()
  await troublePushes([decision(DecisionKind.Stopped, NO_QUEUED_ITEM, null, null)], deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry-7: only shadow items held send nothing`, async () => {
  const { deps, pushes } = fake()
  await troublePushes(allHeld(`oko`), deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry: a pass a pause or load hold ended sends nothing`, async () => {
  const { deps, pushes } = fake()
  const held = allHeld().slice(0, 3)
  await troublePushes([...held, decision(DecisionKind.Stopped, `load is high`, null, null)], deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry: a nothing-to-start push that did not go out sets no mark`, async () => {
  const { deps, marks, pushes } = fake({ sent: false })
  await troublePushes(allHeld(), deps)
  expect(pushes).toHaveLength(1)
  expect(marks.has(DRY_KEY)).toBe(false)
})

Deno.test(`no live project reads no mark and sends nothing`, async () => {
  const { deps, pushes } = fake({ live: [] })
  deps.marks.get = () => Promise.reject(new Error(`read a mark`))
  await troublePushes([ghFailed()[0], ...allHeld()], deps)
  expect(pushes).toEqual([])
})

Deno.test(`err: a pusher that throws logs a line and the other push still runs`, async () => {
  const { deps, log, marks } = fake()
  let calls = 0
  deps.push = () => {
    calls++
    return Promise.reject(new Error(`ntfy down`))
  }
  await troublePushes([ghFailed()[0], ...allHeld()], deps)
  expect(calls).toBe(2)
  expect(marks.size).toBe(0)
  expect(log).toEqual([
    `trouble-push: the gh push failed: ntfy down`,
    `trouble-push: the nothing-to-start push failed: ntfy down`,
  ])
})

Deno.test(`err: a store that throws logs a line and throws nothing`, async () => {
  const { deps, log, pushes } = fake()
  deps.marks.get = () => Promise.reject(new Error(`db away`))
  deps.live = () => Promise.resolve(new Set([`shop`]))
  await troublePushes([ghFailed()[0], ...allHeld()], deps)
  expect(pushes).toEqual([])
  expect(log).toEqual([
    `trouble-push: the gh push failed: db away`,
    `trouble-push: the nothing-to-start push failed: db away`,
  ])
  deps.live = () => Promise.reject(new Error(`db gone`))
  await troublePushes(ghFailed(), deps)
  expect(log.at(-1)).toBe(`trouble-push: reading the live projects failed: db gone`)
})

const ci = (value: number): LoadHold => ({
  signal: `ci-pending`,
  value,
  limit: 4,
  why: `CI backlog ${value} pending over 4`,
})
const MINUTE = 60_000

/** Runs one pass held by `hold` (`undefined`: not read) at `minutes` after {@link NOW}. */
async function passAt(deps: TroubleDeps, minutes: number, hold: LoadHold | null | undefined) {
  deps.now = () => new Date(NOW.getTime() + minutes * MINUTE)
  await troublePushes([], deps, hold)
}

Deno.test(`ci-1: a CI backlog that does not fall for an hour sends one urgent push`, async () => {
  const { deps, pushes, marks } = fake()
  await passAt(deps, 0, ci(106))
  await passAt(deps, 30, ci(110))
  expect(pushes).toEqual([])
  await passAt(deps, 61, ci(106))
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Urgent)
  expect(pushes[0].title).toBe(`Engine: CI backlog stuck`)
  expect(pushes[0].body).toContain(`106 pending over the limit of 4, its lowest 106 since`)
  expect(JSON.parse(marks.get(CI_STUCK_KEY)!).pushed).toBe(true)
})

Deno.test(`ci-2: a CI backlog that keeps falling sends nothing`, async () => {
  const { deps, pushes } = fake()
  for (const [minutes, value] of [[0, 106], [40, 90], [80, 70], [120, 50], [160, 30]]) {
    await passAt(deps, minutes, ci(value))
  }
  expect(pushes).toEqual([])
})

Deno.test(`ci-3: a stuck CI backlog is pushed once per hold, across restarts`, async () => {
  const { deps, pushes, marks } = fake()
  await passAt(deps, 0, ci(50))
  await passAt(deps, 61, ci(50))
  // A restart keeps only the marks: a fresh deps on the same marks.
  const again = fake()
  for (const [key, value] of marks) again.marks.set(key, value)
  for (const minutes of [62, 120, 300]) await passAt(again.deps, minutes, ci(55))
  // A fall and a new stall in the same hold send nothing either.
  await passAt(again.deps, 310, ci(20))
  await passAt(again.deps, 400, ci(20))
  expect(pushes).toHaveLength(1)
  expect(again.pushes).toEqual([])
})

Deno.test(`ci-4: a pass the CI backlog does not hold ends the episode`, async () => {
  const { deps, pushes, marks } = fake()
  await passAt(deps, 0, ci(50))
  await passAt(deps, 61, ci(50))
  await passAt(deps, 62, null)
  expect(marks.has(CI_STUCK_KEY)).toBe(false)
  await passAt(deps, 63, ci(50))
  await passAt(deps, 124, ci(50))
  expect(pushes).toHaveLength(2)
})

Deno.test(`ci-5: a pass the CPU pressure holds leaves the episode as it is`, async () => {
  const { deps, pushes } = fake()
  const pressure: LoadHold = { signal: `cpu-pressure`, value: 50, limit: 40, why: `x` }
  await passAt(deps, 0, ci(50))
  await passAt(deps, 30, pressure)
  await passAt(deps, 61, ci(50))
  expect(pushes).toHaveLength(1)
})

Deno.test(`ci-6: a push ntfy refused is tried again next pass`, async () => {
  const refused = fake({ sent: false })
  await passAt(refused.deps, 0, ci(50))
  await passAt(refused.deps, 61, ci(50))
  await passAt(refused.deps, 62, ci(50))
  expect(refused.pushes).toHaveLength(2)
  expect(JSON.parse(refused.marks.get(CI_STUCK_KEY)!).pushed).toBe(false)
})

/** A stored episode at 50 pending since {@link NOW}, not pushed yet. */
const EPISODE = JSON.stringify({ since: NOW.toISOString(), low: 50, pushed: false })

Deno.test(`ci-7: with no live project the episode mark is cleared and nothing is sent`, async () => {
  for (const hold of [undefined, null, ci(50)]) {
    const shadow = fake({ live: [] })
    shadow.marks.set(CI_STUCK_KEY, EPISODE)
    await passAt(shadow.deps, 61, hold)
    expect(shadow.pushes).toEqual([])
    expect(shadow.marks.has(CI_STUCK_KEY)).toBe(false)
  }
})

Deno.test(`ci-7: a failed clear with no live project logs one line and throws nothing`, async () => {
  const { deps, log, pushes } = fake({ live: [] })
  deps.marks.clear = () => Promise.reject(new Error(`db away`))
  await passAt(deps, 61, ci(50))
  expect(pushes).toEqual([])
  expect(log).toEqual([`trouble-push: clearing the CI backlog mark failed: db away`])
})

Deno.test(`ci-8: a pass that read no backlog leaves the episode as it is`, async () => {
  const { deps, pushes, marks } = fake()
  marks.set(CI_STUCK_KEY, EPISODE)
  await passAt(deps, 61, undefined)
  expect(pushes).toEqual([])
  expect(marks.get(CI_STUCK_KEY)).toBe(EPISODE)
  await passAt(deps, 61, ci(50))
  expect(pushes).toHaveLength(1)
})

const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const handoff = (
  ageMs: number,
  overrides: Partial<ActiveHandoff> = {},
): ActiveHandoff => ({
  issue: `acme/shop#42`,
  project: `shop`,
  merges: [{ pr: `acme/shop#99`, head: `abc123` }],
  updatedAt: new Date(NOW.getTime() - ageMs),
  ...overrides,
})

Deno.test(`handoff-1: advancing updated_at does not reset the 2-day clock`, async () => {
  const { deps, marks, pushes, log } = fake()
  const merges = [{ pr: `acme/shop#99`, head: `abc123` }, { pr: `acme/shop#100`, head: `def456` }]
  const at = (ms: number) => {
    const t = new Date(NOW.getTime() + ms)
    deps.now = () => t
    deps.activeHandoffs = () => Promise.resolve([handoff(0, { merges, updatedAt: t })])
  }
  at(0)
  await troublePushes([], deps)
  expect(pushes).toEqual([])
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!)).toEqual({
    fingerprint: `acme/shop#100@def456,acme/shop#99@abc123`,
    since: NOW.toISOString(),
    pushed: false,
  })

  // Simulate replan() resetting updated_at every 36 hours.
  at(36 * HOUR)
  await troublePushes([], deps)
  expect(pushes).toEqual([])

  at(STALE_HANDOFF_MS)
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Ask)
  expect(pushes[0].title).toBe(`Engine: merge hand-off stuck on acme/shop#42`)
  expect(pushes[0].body).toContain(`acme/shop#42`)
  expect(pushes[0].body).toContain(`acme/shop#99, acme/shop#100`)
  expect(pushes[0].body).toContain(NOW.toISOString())
  expect(pushes[0].body).toContain(`2 days`)
  expect(pushes[0].body).toContain(`This push is sent once for this hand-off.`)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!).pushed).toBe(true)
  expect(log).toEqual([`trouble-push: stale hand-off acme/shop#42: sent`])
})

Deno.test(`handoff-2: after pushing, advancing updated_at sends no second push`, async () => {
  const stale = handoff(STALE_HANDOFF_MS + MINUTE)
  const { deps, marks, pushes } = fake({ activeHandoffs: [stale] })
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)

  // Simulate replan() / syncExclusive moving updated_at forward.
  deps.activeHandoffs = () => Promise.resolve([handoff(0, { updatedAt: NOW })])
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!)).toEqual({
    fingerprint: `acme/shop#99@abc123`,
    since: stale.updatedAt.toISOString(),
    pushed: true,
  })
})

Deno.test(`handoff-3: a new PR or head resets the episode and alerts once again`, async () => {
  const older = handoff(3 * DAY, { merges: [{ pr: `acme/shop#99`, head: `aaa111` }] })
  const { deps, marks, pushes } = fake({ activeHandoffs: [older] })
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)

  // New head on the same PR with fresh updated_at starts a new 2-day episode.
  const newHead = handoff(0, { merges: [{ pr: `acme/shop#99`, head: `bbb222` }], updatedAt: NOW })
  deps.activeHandoffs = () => Promise.resolve([newHead])
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!)).toEqual({
    fingerprint: `acme/shop#99@bbb222`,
    since: NOW.toISOString(),
    pushed: false,
  })

  deps.now = () => new Date(NOW.getTime() + STALE_HANDOFF_MS)
  await troublePushes([], deps)
  expect(pushes).toHaveLength(2)

  // A different PR already 2 days old alerts immediately.
  const newPrTime = new Date(NOW.getTime() + STALE_HANDOFF_MS - 2 * DAY)
  const newPr = handoff(0, {
    merges: [{ pr: `acme/shop#101`, head: `ccc333` }],
    updatedAt: newPrTime,
  })
  deps.activeHandoffs = () => Promise.resolve([newPr])
  await troublePushes([], deps)
  expect(pushes).toHaveLength(3)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!).pushed).toBe(true)
})

Deno.test(`handoff-4: an already-stale hand-off alerts immediately on first sight`, async () => {
  const stale = handoff(3 * DAY)
  const { deps, marks, pushes } = fake({ activeHandoffs: [stale] })
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(`3 days`)
  expect(pushes[0].body).toContain(stale.updatedAt.toISOString())
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!).pushed).toBe(true)
})

Deno.test(`handoff-5: a hand-off younger than 2 days records its episode and waits`, async () => {
  const young = handoff(STALE_HANDOFF_MS - 1)
  const { deps, marks, pushes } = fake({ activeHandoffs: [young] })
  await troublePushes([], deps)
  expect(pushes).toEqual([])
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!)).toEqual({
    fingerprint: `acme/shop#99@abc123`,
    since: young.updatedAt.toISOString(),
    pushed: false,
  })
})

Deno.test(`handoff-6: shadow project sends nothing; empty live skips activeHandoffs`, async () => {
  const shadow = handoff(3 * DAY, { project: `oko`, issue: `acme/oko#7` })
  const { deps, pushes } = fake({ activeHandoffs: [shadow] })
  await troublePushes([], deps)
  expect(pushes).toEqual([])

  let called = false
  const empty = fake({ live: [] })
  empty.deps.activeHandoffs = () => {
    called = true
    return Promise.resolve([handoff(3 * DAY)])
  }
  await troublePushes([], empty.deps)
  expect(called).toBe(false)
  expect(empty.pushes).toEqual([])
})

Deno.test(`handoff-7: a hand-off with empty merges sends nothing`, async () => {
  const { deps, pushes } = fake({ activeHandoffs: [handoff(3 * DAY, { merges: [] })] })
  await troublePushes([], deps)
  expect(pushes).toEqual([])
})

Deno.test(`handoff-8: a failed push preserves since across replans and retries`, async () => {
  const stale = handoff(3 * DAY)
  const { deps, marks, pushes } = fake({ sent: false, activeHandoffs: [stale] })
  await troublePushes([], deps)
  expect(pushes).toHaveLength(1)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!)).toEqual({
    fingerprint: `acme/shop#99@abc123`,
    since: stale.updatedAt.toISOString(),
    pushed: false,
  })

  // Simulate replan() resetting updated_at before the retry pass.
  deps.activeHandoffs = () => Promise.resolve([handoff(0, { updatedAt: NOW })])
  await troublePushes([], deps)
  expect(pushes).toHaveLength(2)
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#42`))!).pushed).toBe(false)
})

Deno.test(`handoff-9: two stale hand-offs push independently; throwing fails open`, async () => {
  const first = handoff(3 * DAY, {
    issue: `acme/shop#1`,
    merges: [{ pr: `acme/shop#11`, head: `h1` }],
  })
  const second = handoff(4 * DAY, {
    issue: `acme/shop#2`,
    merges: [{ pr: `acme/shop#22`, head: `h2` }],
  })
  const { deps, marks, pushes } = fake({ activeHandoffs: [first, second] })
  await troublePushes([], deps)
  expect(pushes.map((p) => p.title)).toEqual([
    `Engine: merge hand-off stuck on acme/shop#1`,
    `Engine: merge hand-off stuck on acme/shop#2`,
  ])
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#1`))!).since).toBe(
    first.updatedAt.toISOString(),
  )
  expect(JSON.parse(marks.get(handoffKey(`acme/shop#2`))!).since).toBe(
    second.updatedAt.toISOString(),
  )

  const failing = fake()
  failing.deps.activeHandoffs = () => Promise.reject(new Error(`db away`))
  await troublePushes([ghFailed()[0], ...allHeld()], failing.deps)
  expect(failing.pushes).toHaveLength(2)
  expect(failing.log.at(-1)).toBe(`trouble-push: the stale hand-off push failed: db away`)
})

Deno.test(`dry: a pass whose every start failed keeps the mark and sends nothing`, async () => {
  for (const marked of [true, false]) {
    const { deps, marks, pushes } = fake()
    if (marked) marks.set(DRY_KEY, NOW.toISOString())
    const start = decision(DecisionKind.Start, `start`)
    await troublePushes([start, ...allHeld()], deps, undefined, new Map([[start, `no unit`]]))
    expect(marks.has(DRY_KEY)).toBe(marked)
    expect(pushes).toEqual([])
  }
})

Deno.test(`dry: a pass with one started and one failed start clears the mark`, async () => {
  const { deps, marks, pushes } = fake()
  marks.set(DRY_KEY, NOW.toISOString())
  const failed = decision(DecisionKind.Start, `start`)
  const good = decision(DecisionKind.Continue, `continue`)
  await troublePushes([failed, good], deps, undefined, new Map([[failed, `no unit`]]))
  expect(marks.has(DRY_KEY)).toBe(false)
  expect(pushes).toEqual([])
})
