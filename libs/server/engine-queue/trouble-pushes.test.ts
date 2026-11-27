/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import { NO_QUEUED_ITEM, noneStarted } from "./stops.ts"
import { projectHeld } from "./holds.ts"
import { DRY_KEY, ghKey, type TroubleDeps, troublePushes, USAGE_KEY } from "./trouble-pushes.ts"

const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const TODAY = localDayBounds(NOW).start.toISOString()
const YESTERDAY = localDayBounds(new Date(NOW.getTime() - 86_400_000)).start.toISOString()
const SITE = `gh could not read it`
const NAMED = `gh could not read an issue`

const decision = (
  kind: DecisionKind,
  reason: string,
  project: string | null = `financy`,
  issue: string | null = `spy4x/${project}#1`,
): Decision => ({ kind, reason, project, issue, rank: null, waitsOn: [] })

const ghFailed = (project = `financy`) => [decision(DecisionKind.Dropped, SITE, project)]
const allHeld = (project = `financy`) => [
  decision(DecisionKind.Skipped, `financy has 0 of 1 lead runs`, project),
  decision(DecisionKind.Skipped, `financy has 0 of 1 lead runs`, project, `spy4x/${project}#2`),
  decision(DecisionKind.Waiting, `waits on spy4x/seed#9`, project, `spy4x/${project}#3`),
  decision(DecisionKind.Stopped, noneStarted(2), null, null),
]

/** Fake deps with marks in a map; `sent` says whether the fake pusher's push went out. */
function fake(
  options: { live?: string[]; lead?: boolean; sent?: boolean; unknown?: string[] } = {},
) {
  const marks = new Map<string, string>()
  const pushes: Push[] = []
  const log: string[] = []
  /** The live projects held by `personal`'s unknown usage; none while it is known. */
  const usage = { unknown: options.unknown ?? [] }
  const leadSets: string[][] = []
  const deps: TroubleDeps = {
    marks: {
      get: (key) => Promise.resolve(marks.get(key) ?? null),
      set: (key, value) => Promise.resolve(void marks.set(key, value)),
      clear: (key) => Promise.resolve(void marks.delete(key)),
    },
    live: () => Promise.resolve(new Set(options.live ?? [`financy`])),
    leadActive: (live) => {
      leadSets.push([...live])
      return Promise.resolve(options.lead ?? false)
    },
    usageUnknown: () => Promise.resolve(new Set(usage.unknown)),
    push: (push): Promise<PushOutcome> => {
      pushes.push(push)
      const sent = options.sent ?? true
      return Promise.resolve({ sent, detail: sent ? `sent` : `ntfy refused` })
    },
    now: () => NOW,
    log: (text) => log.push(text),
  }
  return { deps, marks, pushes, log, usage, leadSets }
}

Deno.test(`gh-1: a failed gh read of a live project sends one urgent push and marks today`, async () => {
  const { deps, marks, pushes } = fake()
  await troublePushes(ghFailed(), deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Urgent)
  expect(pushes[0].title).toBe(`Engine: ${NAMED}`)
  expect(pushes[0].body).toContain(`spy4x/financy#1`)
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
  const other = decision(DecisionKind.Dropped, SITE, `financy`, `spy4x/financy#2`)
  await troublePushes([...ghFailed(), other], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(`spy4x/financy#1, spy4x/financy#2`)
})

Deno.test(`gh: each failed read site gets its own push and mark, refs left out`, async () => {
  const { deps, marks, pushes } = fake({ live: [`financy`, `seed`] })
  const closes = decision(DecisionKind.Skipped, `gh could not read what spy4x/seed#4 closes`)
  const other = decision(DecisionKind.Skipped, `gh could not read what spy4x/seed#5 closes`)
  await troublePushes([...ghFailed(), closes, other, decision(DecisionKind.Start, `start`)], deps)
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
  expect(pushes[0].body).toContain(`- 2× financy has 0 of 1 lead runs\n- 1× waits on spy4x/seed#9`)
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
    decision(DecisionKind.Skipped, idle, `financy`, `spy4x/financy#2`),
    decision(DecisionKind.Stopped, noneStarted(2), null, null),
  ], deps)
  expect(pushes).toEqual([])
})

Deno.test(`dry: an idle hold next to other held items pushes only the other reasons`, async () => {
  const { deps, pushes } = fake()
  const idle = decision(DecisionKind.Skipped, projectHeld(`2026-11-20T11:00:00.000Z`))
  await troublePushes([idle, ...allHeld(`financy`)], deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(`- 2× financy has 0 of 1 lead runs\n- 1× waits on spy4x/seed#9`)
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

const quiet = [decision(DecisionKind.Stopped, NO_QUEUED_ITEM, null, null)]
const urgent = (pushes: Push[]) => pushes.filter((push) => push.kind === PushKind.Urgent)

Deno.test(`usage: personal's unknown usage sends one urgent push naming its projects, and marks it`, async () => {
  const { deps, marks, pushes } = fake({ unknown: [`financy`] })
  await troublePushes(quiet, deps)
  await troublePushes(quiet, deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Urgent)
  expect(pushes[0].title).toBe(`Engine: usage of personal unknown`)
  expect(pushes[0].body).toBe(
    `The usage reading of personal failed or is stale, so no run of its projects starts until ` +
      `it can be read again: financy.`,
  )
  expect(marks.get(USAGE_KEY)).toBe(NOW.toISOString())
})

Deno.test(`usage: an earlier nothing-to-start push does not silence the unknown-usage push`, async () => {
  const { deps, pushes, usage } = fake()
  await troublePushes(allHeld(), deps)
  usage.unknown = [`financy`]
  await troublePushes(quiet, deps)
  expect(pushes.map((push) => push.kind)).toEqual([PushKind.Ask, PushKind.Urgent])
})

Deno.test(`usage: a second outage after a known reading sends a second urgent push`, async () => {
  const { deps, marks, pushes, usage } = fake({ unknown: [`financy`] })
  await troublePushes(quiet, deps)
  usage.unknown = []
  await troublePushes(quiet, deps)
  expect(marks.has(USAGE_KEY)).toBe(false)
  usage.unknown = [`financy`]
  await troublePushes(quiet, deps)
  expect(urgent(pushes)).toHaveLength(2)
})

Deno.test(`usage: a pass that starts a run of personal's project sends no unknown-usage push`, async () => {
  const { deps, marks, pushes } = fake({ unknown: [`financy`] })
  marks.set(USAGE_KEY, NOW.toISOString())
  await troublePushes([decision(DecisionKind.WouldStart, `gate passed`)], deps)
  expect(marks.get(USAGE_KEY)).toBe(NOW.toISOString())
  marks.delete(USAGE_KEY)
  await troublePushes([decision(DecisionKind.WouldStart, `gate passed`)], deps)
  expect(pushes).toEqual([])
})

Deno.test(`usage: a run starting on another account does not silence personal's unknown-usage push`, async () => {
  const { deps, pushes, leadSets } = fake({ live: [`financy`, `seed`], unknown: [`seed`] })
  await troublePushes([decision(DecisionKind.Start, `next in the queue: p1`)], deps)
  expect(urgent(pushes)).toHaveLength(1)
  expect(urgent(pushes)[0].body).toContain(`: seed.`)
  // Only personal's projects are asked about for a running lead run.
  expect(leadSets).toEqual([[`seed`]])
})

Deno.test(`usage: an unknown-usage push that did not go out sets no mark`, async () => {
  const { deps, marks, pushes } = fake({ sent: false, unknown: [`financy`] })
  await troublePushes(quiet, deps)
  expect(pushes).toHaveLength(1)
  expect(marks.has(USAGE_KEY)).toBe(false)
})

Deno.test(`usage: a running lead run of personal's project sends no unknown-usage push`, async () => {
  const { deps, pushes } = fake({ lead: true, unknown: [`financy`] })
  await troublePushes(quiet, deps)
  expect(pushes).toEqual([])
})

Deno.test(`no live project reads no mark and sends nothing`, async () => {
  const { deps, pushes } = fake({ live: [] })
  deps.marks.get = () => Promise.reject(new Error(`read a mark`))
  await troublePushes([...ghFailed(), ...allHeld()], deps)
  expect(pushes).toEqual([])
})

Deno.test(`err: a pusher that throws logs a line and the other push still runs`, async () => {
  const { deps, log, marks } = fake()
  let calls = 0
  deps.push = () => {
    calls++
    return Promise.reject(new Error(`ntfy down`))
  }
  await troublePushes([...ghFailed(), ...allHeld()], deps)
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
  deps.live = () => Promise.resolve(new Set([`financy`]))
  await troublePushes([...ghFailed(), ...allHeld()], deps)
  expect(pushes).toEqual([])
  expect(log).toEqual([
    `trouble-push: the gh push failed: db away`,
    `trouble-push: the nothing-to-start push failed: db away`,
  ])
  deps.live = () => Promise.reject(new Error(`db gone`))
  await troublePushes(ghFailed(), deps)
  expect(log.at(-1)).toBe(`trouble-push: reading the live projects failed: db gone`)
})
