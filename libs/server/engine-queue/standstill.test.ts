/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import type { ProjectGroup } from "@server/engine-settings/+lib.ts"
import { type Decision, DecisionKind, type QueueItem, QueueStatus } from "./queue.ts"
import {
  causeKey,
  type SlotRun,
  standstill,
  STANDSTILL_PUSH_MS,
  type StandstillDeps,
  type Stretch,
} from "./standstill.ts"

/** 12:00 in the engine's zone (UTC+7). */
const NOW = new Date(`2026-11-20T05:00:00.000Z`)
const HOUR = 3600_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const NEAT = { id: `g-neat`, name: `NeatSoft` }
const PERSONAL = { id: `g-personal`, name: `Personal` }
const X = `3 of 3 lead runs are active overall`
const Y = `held: host CPU pressure 23% over 20%`

const item = (
  ref: string,
  status = QueueStatus.Queued,
  reason: string | null = null,
): QueueItem => ({
  id: ref,
  issue: ref,
  project: ref.slice(ref.indexOf(`/`) + 1, ref.indexOf(`#`)),
  title: ref,
  source: `focus`,
  rank: 1,
  status,
  reason,
  waitsOn: [],
  exclusive: false,
  updatedAt: null,
  handoff: null,
  attempts: 0,
  merges: null,
  runId: null,
})

const skipped = (ref: string, reason: string): Decision => ({
  kind: DecisionKind.Skipped,
  reason,
  project: ref.slice(ref.indexOf(`/`) + 1, ref.indexOf(`#`)),
  issue: ref,
  rank: 1,
  waitsOn: [],
})

/** A pass of `shop` (NeatSoft) whose queued items are all skipped for `reason`. */
const heldPass = (reason = X, stop: string | null = null) => ({
  decisions: [skipped(`acme/shop#1`, reason), skipped(`acme/shop#2`, reason)],
  room: { stop, items: [item(`acme/shop#1`), item(`acme/shop#2`)] },
})

interface FakeOptions {
  live?: string[]
  groups?: Record<string, typeof NEAT>
  holds?: Record<string, string>
  runs?: SlotRun[]
  open?: Stretch[]
  reds?: { repo: string; issue: string | null }[]
  sent?: boolean
  throws?: boolean
}

/** An in-memory store and pusher; `stretches` is what the store holds, open and ended. */
function fake(options: FakeOptions = {}) {
  const stretches: (Stretch & { endedAt: Date | null })[] = (options.open ?? []).map((s) => ({
    ...s,
    causes: s.causes.map((c) => ({ ...c })),
    endedAt: null,
  }))
  const pushes: Push[] = []
  const log: string[] = []
  const reads: string[] = []
  const writes: string[] = []
  let ids = 0
  const read = <T>(name: string, value: T) => {
    reads.push(name)
    return options.throws ? Promise.reject(new Error(`db down`)) : Promise.resolve(value)
  }
  const groups = options.groups ?? { shop: NEAT }
  const deps: StandstillDeps = {
    store: {
      live: () => read(`live`, new Set(options.live ?? [`shop`])),
      groups: () =>
        read(
          `groups`,
          new Map<string, ProjectGroup>(
            Object.entries(groups).map(([project, group]) => [project, { account: `a`, group }]),
          ),
        ),
      holds: () => read(`holds`, new Map(Object.entries(options.holds ?? {}))),
      open: () => read(`open`, stretches.filter((s) => s.endedAt === null)),
      slotRuns: (since) =>
        read(
          `slotRuns`,
          (options.runs ?? []).filter((run) => run.running || run.startedAt > since),
        ),
      redMains: () => read(`redMains`, options.reds ?? []),
      start: (groupId, at, cause) => {
        writes.push(`start`)
        stretches.push({
          id: `s${++ids}`,
          groupId,
          startedAt: at,
          endedAt: null,
          causes: [{ id: `c${++ids}`, ...cause, beganAt: at, pushedAt: null }],
        })
        return Promise.resolve()
      },
      addCause: (stretchId, cause, at) => {
        writes.push(`addCause`)
        const id = `c${++ids}`
        stretches.find((s) => s.id === stretchId)!.causes.push({
          id,
          ...cause,
          beganAt: at,
          pushedAt: null,
        })
        return Promise.resolve(id)
      },
      markPushed: (causeId, at) => {
        writes.push(`markPushed`)
        for (const s of stretches) {
          for (const c of s.causes) if (c.id === causeId) c.pushedAt = at
        }
        return Promise.resolve()
      },
      end: (stretchId, at) => {
        writes.push(`end`)
        stretches.find((s) => s.id === stretchId)!.endedAt = at
        return Promise.resolve()
      },
    },
    push: (push): Promise<PushOutcome> => {
      pushes.push(push)
      const sent = options.sent ?? true
      return Promise.resolve({ sent, detail: sent ? `sent` : `ntfy refused` })
    },
    now: () => NOW,
    log: (text) => log.push(text),
  }
  return { deps, stretches, pushes, log, reads, writes }
}

/** An open stretch of NeatSoft that started `age` ago with `causes` (text, pushed), oldest first. */
const openStretch = (age: number, ...causes: [string, boolean][]): Stretch => ({
  id: `open`,
  groupId: NEAT.id,
  startedAt: ago(age),
  causes: causes.map(([text, pushed], i) => ({
    id: `open-c${i}`,
    key: causeKey(text),
    text,
    beganAt: ago(age - i * 60_000),
    pushedAt: pushed ? ago(60_000) : null,
  })),
})

const run = (over: Partial<SlotRun> = {}): SlotRun => ({
  project: `shop`,
  issue: `acme/shop#9`,
  running: false,
  startedAt: ago(HOUR),
  ...over,
})

const OLD = 4 * HOUR

Deno.test(`standstill-1: a group with no queued work opens nothing and pushes nothing`, async () => {
  const { deps, stretches, pushes } = fake()
  await standstill([], { stop: null, items: [item(`acme/shop#1`, QueueStatus.Waiting)] }, deps)
  expect(stretches).toEqual([])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-2: an open stretch ends once the group has no queued work`, async () => {
  const { deps, stretches, pushes } = fake({ open: [openStretch(OLD, [X, false])] })
  await standstill([], { stop: null, items: [] }, deps)
  expect(stretches[0].endedAt).toEqual(NOW)
  expect(pushes).toEqual([])
})

Deno.test(`standstill-3: a group at its daily limit opens nothing and pushes nothing`, async () => {
  const { deps, stretches, pushes } = fake({ holds: { shop: `NeatSoft reached $10 today` } })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches).toEqual([])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-4: an open stretch ends once its group reaches its daily limit`, async () => {
  const { deps, stretches, pushes } = fake({
    holds: { shop: `NeatSoft reached $10 today` },
    open: [openStretch(OLD, [X, false])],
  })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches[0].endedAt).toEqual(NOW)
  expect(pushes).toEqual([])
})

Deno.test(`standstill-5: a running lead run of the group ends its stretch without a push`, async () => {
  const { deps, stretches, pushes } = fake({
    runs: [run({ running: true, startedAt: ago(10 * HOUR) })],
    open: [openStretch(OLD, [X, false])],
  })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches[0].endedAt).toEqual(NOW)
  expect(pushes).toEqual([])
})

Deno.test(`standstill-6: a lead run that started and finished since the stretch began ends it`, async () => {
  const { deps, stretches, pushes } = fake({
    runs: [run({ startedAt: ago(HOUR) })],
    open: [openStretch(OLD, [X, false])],
  })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches[0].endedAt).toEqual(NOW)
  expect(pushes).toEqual([])
})

Deno.test(`standstill-6b: a pass that starts a lead run of the group opens nothing and ends its stretch`, async () => {
  const start: Decision = { ...skipped(`acme/shop#3`, `start`), kind: DecisionKind.Start }
  const { decisions, room } = heldPass()
  const fresh = fake()
  await standstill([...decisions, start], room, fresh.deps)
  expect(fresh.stretches).toEqual([])
  const open = fake({ open: [openStretch(OLD, [X, false])] })
  await standstill([...decisions, start], room, open.deps)
  expect(open.stretches[0].endedAt).toEqual(NOW)
  expect(open.pushes).toEqual([])
})

Deno.test(`standstill-7:queued work with room and no lead run opens a stretch with its cause`, async () => {
  const { deps, stretches, pushes } = fake()
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches).toHaveLength(1)
  expect(stretches[0]).toMatchObject({ groupId: NEAT.id, startedAt: NOW, endedAt: null })
  expect(stretches[0].causes.map((c) => c.text)).toEqual([X])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-7b: the cause counts only the reasons of the group's own queued items`, async () => {
  const { deps, stretches } = fake()
  const { decisions, room } = heldPass()
  // Three holds of another project's issues, none in the queue, outnumber shop's two.
  const others = [1, 2, 3].map((n) => skipped(`acme/blog#${n}`, Y))
  await standstill([...decisions, ...others], room, deps)
  expect(stretches[0].causes.map((c) => c.text)).toEqual([X])
})

Deno.test(`standstill-8: a stretch under three hours old sends no push`, async () => {
  const { deps, stretches, pushes } = fake({
    open: [openStretch(STANDSTILL_PUSH_MS - 60_000, [X, false])],
  })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(pushes).toEqual([])
  expect(stretches[0].endedAt).toBe(null)
})

Deno.test(`standstill-9: a stretch three hours old sends one push naming its cause and records it`, async () => {
  const { deps, stretches, pushes } = fake({ open: [openStretch(STANDSTILL_PUSH_MS, [X, false])] })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(pushes).toHaveLength(1)
  expect(pushes[0].kind).toBe(PushKind.Ask)
  expect(pushes[0].title).toBe(`NeatSoft: nothing started for 3 h`)
  expect(pushes[0].body).toContain(X)
  // Started 09:00 in the engine's zone, three hours before noon.
  expect(pushes[0].body).toContain(`since 09:00`)
  expect(stretches[0].causes[0].pushedAt).toEqual(NOW)
})

Deno.test(`standstill-10: a cause already pushed in this stretch sends no second push`, async () => {
  const { deps, pushes, writes } = fake({ open: [openStretch(OLD, [X, true])] })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(pushes).toEqual([])
  expect(writes).toEqual([])
})

Deno.test(`standstill-11: a new cause appends a cause row and sends one push for it`, async () => {
  const { deps, stretches, pushes } = fake({ open: [openStretch(OLD, [X, true])] })
  const { decisions, room } = heldPass(Y)
  await standstill(decisions, room, deps)
  expect(stretches[0].causes.map((c) => c.text)).toEqual([X, Y])
  expect(pushes).toHaveLength(1)
  expect(pushes[0].body).toContain(Y)
  expect(stretches[0].causes[1].pushedAt).toEqual(NOW)
})

Deno.test(`standstill-12: a cause that comes back after another appends a row but sends no push`, async () => {
  const { deps, stretches, pushes } = fake({ open: [openStretch(OLD, [X, true], [Y, true])] })
  const { decisions, room } = heldPass(X)
  await standstill(decisions, room, deps)
  expect(stretches[0].causes.map((c) => c.text)).toEqual([X, Y, X])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-13: a cause that differs only in its numbers is the same cause`, async () => {
  const two = `2 of 3 lead runs are active overall`
  const { deps, stretches, pushes, writes } = fake({ open: [openStretch(OLD, [two, true])] })
  const { decisions, room } = heldPass(X)
  await standstill(decisions, room, deps)
  expect(stretches[0].causes.map((c) => c.text)).toEqual([two])
  expect(pushes).toEqual([])
  expect(writes).toEqual([])
})

Deno.test(`standstill-14: a push that fails is not recorded and goes out on the next pass`, async () => {
  const failing = fake({ open: [openStretch(OLD, [X, false])], sent: false })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, failing.deps)
  expect(failing.pushes).toHaveLength(1)
  expect(failing.stretches[0].causes[0].pushedAt).toBe(null)
  const next = fake({ open: failing.stretches })
  await standstill(decisions, room, next.deps)
  expect(next.pushes).toHaveLength(1)
  expect(next.stretches[0].causes[0].pushedAt).toEqual(NOW)
})

Deno.test(`standstill-15: a pass-wide stop is the cause, whatever the items say`, async () => {
  for (const stop of [`the engine is paused: owner`, `3 of 3 lead runs`, `held: ci-pending 40`]) {
    const { deps, stretches, pushes } = fake({ open: [openStretch(OLD, [`old cause`, true])] })
    const { decisions, room } = heldPass(X, stop)
    await standstill(decisions, room, deps)
    expect(stretches[0].causes.at(-1)!.text).toBe(stop)
    expect(pushes[0].body).toContain(stop)
  }
})

/** The push of a three-hour stretch while main of acme/shop is red with fix issue `fix`. */
async function redPush(fix: string | null, options: FakeOptions = {}, extra: QueueItem[] = []) {
  const { deps, pushes } = fake({
    open: [openStretch(OLD, [X, false])],
    reds: [{ repo: `acme/shop`, issue: fix }],
    ...options,
  })
  const { decisions, room } = heldPass()
  await standstill(decisions, { ...room, items: [...room.items, ...extra] }, deps)
  expect(pushes).toHaveLength(1)
  return pushes[0].body
}

Deno.test(`standstill-16a: a red main whose fix runs says the fix is running`, async () => {
  const body = await redPush(`acme/shop#5`, {
    runs: [run({ project: `other`, issue: `acme/shop#5`, running: true })],
  })
  expect(body).toContain(`main of acme/shop is red; its fix acme/shop#5 is running`)
})

Deno.test(`standstill-16b: a red main whose fix is queued says the fix is queued`, async () => {
  const body = await redPush(`acme/shop#5`, {}, [item(`acme/shop#5`)])
  expect(body).toContain(`main of acme/shop is red; its fix acme/shop#5 is queued`)
})

Deno.test(`standstill-16c: a red main whose fix is held names the queue's reason`, async () => {
  const body = await redPush(`acme/shop#1`)
  expect(body).toContain(`main of acme/shop is red; its fix acme/shop#1 is held: ${X}`)
})

Deno.test(`standstill-16d: a red main without a fix issue says it has none yet`, async () => {
  const body = await redPush(null)
  expect(body).toContain(`main of acme/shop is red and has no fix issue yet`)
})

Deno.test(`standstill-16e: a red main whose fix the starter claimed says the fix is running`, async () => {
  const body = await redPush(`acme/shop#5`, {}, [item(`acme/shop#5`, QueueStatus.Claimed)])
  expect(body).toContain(`main of acme/shop is red; its fix acme/shop#5 is running`)
})

Deno.test(`standstill-17: a group with no live project is ignored`, async () => {
  const { deps, stretches, pushes } = fake({ live: [`blog`], groups: { shop: NEAT } })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(stretches).toEqual([])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-18: a pass without room state reads and writes nothing`, async () => {
  const { deps, reads, writes, pushes } = fake()
  await standstill(heldPass().decisions, null, deps)
  expect(reads).toEqual([])
  expect(writes).toEqual([])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-19: a store that throws is one log line and the step resolves`, async () => {
  const { deps, log, pushes } = fake({ throws: true })
  const { decisions, room } = heldPass()
  await standstill(decisions, room, deps)
  expect(log).toEqual([`standstill: failed: db down`])
  expect(pushes).toEqual([])
})

Deno.test(`standstill-20: of two groups only the one that stands still opens and pushes`, async () => {
  const personalOld: Stretch = { ...openStretch(OLD, [X, false]), id: `p`, groupId: PERSONAL.id }
  const neatOld = openStretch(OLD, [X, false])
  const { deps, stretches, pushes } = fake({
    live: [`shop`, `seed`],
    groups: { shop: NEAT, seed: PERSONAL },
    runs: [run({ project: `seed`, issue: `acme/seed#1`, running: true })],
    open: [neatOld, personalOld],
  })
  const { decisions, room } = heldPass()
  await standstill(
    [...decisions, skipped(`acme/seed#2`, X)],
    { ...room, items: [...room.items, item(`acme/seed#2`)] },
    deps,
  )
  expect(stretches.find((s) => s.groupId === PERSONAL.id)!.endedAt).toEqual(NOW)
  expect(stretches.find((s) => s.groupId === NEAT.id)!.endedAt).toBe(null)
  expect(pushes.map((p) => p.title)).toEqual([`NeatSoft: nothing started for 4 h`])
})

/** {@link heldPass} with one decided start per ref, of `kind`. */
const startPass = (refs: string[], kind = DecisionKind.Start, stop: string | null = null) => {
  const starts: Decision[] = refs.map((ref) => ({ ...skipped(ref, `next in the queue`), kind }))
  const { room } = heldPass()
  return { starts, decisions: [...starts, skipped(`acme/shop#3`, X)], room: { ...room, stop } }
}

const failing = (starts: Decision[], why: string) => new Map(starts.map((d) => [d, why]))

Deno.test(`failed starts: every start failing opens a stretch whose cause is the failure`, async () => {
  const { deps, stretches } = fake()
  const { starts, decisions, room } = startPass([`acme/shop#1`], DecisionKind.Start, `a stop`)
  await standstill(decisions, room, deps, failing(starts, `no unit`))
  expect(stretches.map((s) => s.causes.map((c) => c.text))).toEqual([[`no unit`]])
})

Deno.test(`failed starts: every start failing for hours pushes the failure as the cause`, async () => {
  const { deps, pushes, stretches } = fake({ open: [openStretch(OLD, [X, false])] })
  const { starts, decisions, room } = startPass([`acme/shop#1`, `acme/shop#2`])
  await standstill(decisions, room, deps, failing(starts, `no unit`))
  expect(stretches[0].endedAt).toBe(null)
  expect(pushes.map((p) => p.body.split(`\n`)[1].split(`: `)[1])).toEqual([`no unit`])
})

Deno.test(`failed starts: errors differing in a run id are one cause and one push`, async () => {
  const { deps, pushes, stretches } = fake({ open: [openStretch(OLD, [X, false])] })
  for (const id of [`0190f0a0-aaaa-7000-8000-00000000000a`, `0190f0a0-bbbb-7abc-9def-0b`]) {
    const { starts, decisions, room } = startPass([`acme/shop#1`])
    await standstill(decisions, room, deps, failing(starts, `unit run-${id} failed`))
  }
  expect(pushes.length).toBe(1)
  expect(stretches[0].causes.length).toBe(2)
})

Deno.test(`failed starts: a started run ends the stretch, alone or next to a failed one`, async () => {
  for (const failed of [0, 1]) {
    const { deps, pushes, stretches } = fake({ open: [openStretch(OLD, [X, false])] })
    const { starts, decisions, room } = startPass([`acme/shop#1`, `acme/shop#2`])
    await standstill(decisions, room, deps, failing(starts.slice(0, failed), `no unit`))
    expect(stretches[0].endedAt).toEqual(NOW)
    expect(pushes).toEqual([])
  }
})

Deno.test(`failed starts: a shadow would-start still ends the stretch`, async () => {
  const { deps, stretches } = fake({ open: [openStretch(OLD, [X, false])] })
  const { decisions, room } = startPass([`acme/shop#1`], DecisionKind.WouldStart)
  await standstill(decisions, room, deps, new Map())
  expect(stretches[0].endedAt).toEqual(NOW)
})

Deno.test(`a group with no queued items opens no standstill stretch`, async () => {
  const { deps, pushes, stretches } = fake()
  await standstill([], { stop: null, items: [] }, deps, new Map())
  expect(stretches).toEqual([])
  expect(pushes).toEqual([])
})
