import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import type postgres from "postgres"
import {
  afterChain,
  type AfterPass,
  chainRoom,
  decide,
  dispatch,
  IDLE_PASS_MS,
  LAUNCH_DEADLINE_MS,
  type Memo,
  PASS_BEAT_EVERY_MS,
  PASS_BEAT_LIMIT_MS,
  POLL_MS,
  REST_MS,
  type SignalRows,
  type Signals,
  signalsOf,
  START,
  startRoom,
  WAITING_EVERY_MS,
} from "./dispatcher.ts"
import type { RoomState } from "./merge-green.ts"
import type { StarterDeps } from "./starter.ts"
import type { TickOutage } from "./tick-outage.ts"
import { anotherRunWorks } from "./queue.ts"
import { ceilingReached } from "./room.ts"
import { inputs, running as runningRun } from "./testing/inputs.ts"
import { RunMode } from "@domain/engine"

const signals = (leads: string[], free = true, settings = `s`): Signals => ({
  leads,
  settings,
  free,
})

const PRIVATE = `private-value-1801`
let thrown = 0
/**
 * A new error with {@link PRIVATE} in its message, name, code and cause, its message unlike any
 * before; `code` replaces the private one, so the error has a category.
 */
const secret = (code = PRIVATE) =>
  Object.assign(new Error(`${PRIVATE} ${thrown++}`, { cause: new Error(PRIVATE) }), {
    name: PRIVATE,
    code,
  })

/** Feed `polls` (time in ms, signals) to `decide` from the start; returns when passes started. */
function passes(polls: [number, Signals][]): number[] {
  let memo: Memo = START
  const at: number[] = []
  for (const [now, s] of polls) {
    const next = decide(memo, s, now)
    memo = next.memo
    if (next.pass) at.push(now)
  }
  return at
}

Deno.test(`the first poll with a free slot starts a pass`, () => {
  expect(passes([[1_000, signals([])], [4_000, signals([])]])).toEqual([1_000])
})

Deno.test(`a lead's end starts a pass after the rest, not before`, () => {
  const t = IDLE_PASS_MS
  expect(
    passes([
      [t, signals([`a`], false)],
      [t + 3_000, signals([])],
      [t + 3_000 + REST_MS - 1, signals([])],
      [t + 3_000 + REST_MS, signals([])],
      [t + 3_000 + REST_MS + 3_000, signals([])],
    ]),
  ).toEqual([t + 3_000 + REST_MS])
})

Deno.test(`a settings change starts a pass at once, but only with a free slot`, () => {
  expect(
    passes([
      [0, signals([`a`], false, `limit 1`)],
      [3_000, signals([`a`], false, `limit 0`)],
      [6_000, signals([`a`], true, `limit 2`)],
    ]),
  ).toEqual([6_000])
})

Deno.test(`a lead that starts starts no pass; a free slot gets one every idle period`, () => {
  expect(
    passes([
      [0, signals([])],
      [3_000, signals([`a`])],
      [IDLE_PASS_MS - 1, signals([`a`])],
      [IDLE_PASS_MS, signals([`a`])],
    ]),
  ).toEqual([0, IDLE_PASS_MS])
})

Deno.test(`no free slot means no pass, whatever ended or changed`, () => {
  expect(
    passes([
      [0, signals([`a`, `b`], false)],
      [3_000, signals([`b`], false, `paused`)],
      [3_000 + REST_MS, signals([`b`], false, `paused`)],
      [IDLE_PASS_MS, signals([`b`], false, `paused`)],
    ]),
  ).toEqual([])
})

Deno.test(`with no free slot, a pass still runs every 10 minutes to refresh Waiting on you`, () => {
  const t = WAITING_EVERY_MS
  expect(
    passes([
      [t, signals([`a`], false, `paused`)],
      [t + 3_000, signals([`a`], false, `paused`)],
      [2 * t - 1, signals([`a`], false, `paused`)],
      [2 * t, signals([`a`], false, `paused`)],
    ]),
  ).toEqual([t, 2 * t])
})

/** Two registered projects with a limit of 1 each, nothing running, no meta. */
function rows(): SignalRows {
  return {
    meta: [],
    projects: [{ name: `shop`, leads: 1 }, { name: `ringmaster`, leads: 1 }],
    limits: [{ project: `shop`, max_leads: 1 }, { project: `ringmaster`, max_leads: 1 }],
    runs: [],
    groupLimits: [],
  }
}

Deno.test(`a changed group daily limit starts a pass at once, and an unchanged one does not`, () => {
  const r = rows()
  r.groupLimits = [{ group: `g1`, usd: 10 }]
  const before = signalsOf(r)
  r.groupLimits = [{ group: `g1`, usd: 20 }]
  const raised = signalsOf(r)
  r.groupLimits = [{ group: `g1`, usd: 10 }, { group: `g2`, usd: 5 }]
  const added = signalsOf(r)
  for (const after of [raised, added]) {
    expect(after.settings).not.toBe(before.settings)
    expect(after.free).toBe(before.free)
  }
  const memo: Memo = { seen: before, restUntil: null, lastPass: 1_000 }
  // Postgres returns the rows in no fixed order: the same limits in another order are no change.
  expect(signalsOf({ ...r, groupLimits: [...r.groupLimits].reverse() }).settings)
    .toBe(added.settings)
  expect(before.free).toBe(true)
  expect(decide(memo, raised, 2_000).pass).toBe(true)
  expect(decide(memo, added, 2_000).pass).toBe(true)
  expect(decide(memo, signalsOf({ ...r, groupLimits: [{ group: `g1`, usd: 10 }] }), 2_000).pass)
    .toBe(false)
})

const run = (id: string, mode: RunMode, project: string | null, issue: string | null = null) => ({
  id,
  project,
  issue,
  cwd: `/home/u/sync/code`,
  mode,
})

Deno.test(`a slot is free while a registered project runs fewer leads than its limit`, () => {
  const r = rows()
  expect(signalsOf(r).free).toBe(true)
  r.runs.push(run(`a`, RunMode.Lead, `shop`), run(`r`, RunMode.Read, `ringmaster`))
  expect(signalsOf(r)).toEqual({ leads: [`a`], settings: signalsOf(rows()).settings, free: true })
  r.runs.push(run(`b`, RunMode.Lead, `ringmaster`))
  expect(signalsOf(r).free).toBe(false)
})

Deno.test(`a planning run takes a lead slot, of the project its issue names`, () => {
  const r = rows()
  r.runs.push(
    run(`a`, RunMode.Lead, `shop`),
    run(`p`, RunMode.Plan, null, `acme/ringmaster#7`),
  )
  expect(signalsOf(r)).toEqual({
    leads: [`a`, `p`],
    settings: signalsOf(rows()).settings,
    free: false,
  })
})

Deno.test(`a limit no registered project has, or a project with no limit, frees no slot`, () => {
  const r = rows()
  r.projects = [{ name: `shop`, leads: 0 }]
  r.limits = [{ project: `oko`, max_leads: 3 }]
  expect(signalsOf(r).free).toBe(false)
})

Deno.test(`pause and the overall ceiling leave no free slot, and change the settings`, () => {
  const r = rows()
  r.runs.push(run(`a`, RunMode.Lead, `shop`))
  const before = signalsOf(r).settings
  r.meta = [{ key: `max_leads`, value: `1` }]
  expect(signalsOf(r).free).toBe(false)
  expect(signalsOf(r).settings).not.toBe(before)
  r.meta = [{ key: `max_leads`, value: `2` }]
  expect(signalsOf(r).free).toBe(true)
  r.meta = [{ key: `paused`, value: `owner away` }]
  expect(signalsOf(r).free).toBe(false)
  expect(signalsOf(r).settings).not.toBe(before)
  // An empty pause is no pause, as the tick reads it.
  r.meta = [{ key: `paused`, value: `` }]
  expect(signalsOf(r).free).toBe(true)
  r.meta = []
  expect(signalsOf(r).settings).toBe(before)
  r.limits[1].max_leads = 0
  r.projects[1].leads = 0
  expect(signalsOf(r).free).toBe(false)
  expect(signalsOf(r).settings).not.toBe(before)
})

Deno.test(`with a live project, the own pause leaves no free slot and changes the settings`, () => {
  const live = { ...rows(), ownPause: null }
  expect(signalsOf(live).free).toBe(true)
  const paused = { ...live, ownPause: `owner away` }
  expect(signalsOf(paused).free).toBe(false)
  expect(signalsOf(paused).settings).not.toBe(signalsOf(live).settings)
})

Deno.test(`with a live project, a frozen mirrored pause neither takes the slot nor counts`, () => {
  const live = { ...rows(), ownPause: null }
  const frozen = { ...live, meta: [{ key: `paused`, value: `old engine stopped` }] }
  expect(signalsOf(frozen).free).toBe(true)
  expect(signalsOf(frozen).settings).toBe(signalsOf(live).settings)
})

Deno.test(`with a live project, only the own ceiling counts, and null is none`, () => {
  const r = { ...rows(), ownPause: null, meta: [{ key: `max_leads`, value: `1` }] }
  r.runs.push(run(`a`, RunMode.Lead, `shop`))
  expect(signalsOf(r).free).toBe(true)
  const none = { ...r, ownCeiling: null }
  expect(signalsOf(none).free).toBe(true)
  const one = { ...r, ownCeiling: 1 }
  expect(signalsOf(one).free).toBe(false)
  expect(signalsOf(one).settings).not.toBe(signalsOf(none).settings)
  // A frozen mirrored ceiling under an own one does not change the settings.
  expect(signalsOf({ ...one, meta: [] }).settings).toBe(signalsOf(one).settings)
})

Deno.test(`with no live project, the mirrored pause still leaves no free slot`, () => {
  const shadow = { ...rows(), meta: [{ key: `paused`, value: `owner away` }] }
  expect(signalsOf(shadow).free).toBe(false)
  expect(signalsOf(rows()).free).toBe(true)
})

Deno.test(`the settings change with the registered projects and ignore the rows' order`, () => {
  const r = rows()
  r.meta = [{ key: `paused`, value: `x` }, { key: `max_leads`, value: `2` }]
  const reversed = { ...r, meta: [...r.meta].reverse(), projects: [...r.projects].reverse() }
  reversed.limits = [...r.limits].reverse()
  expect(signalsOf(reversed).settings).toBe(signalsOf(r).settings)
  const renamed = { ...r, projects: [r.projects[0], { name: `oko`, leads: 1 }] }
  expect(signalsOf(renamed).settings).not.toBe(signalsOf(r).settings)
})

for (
  const [scenario, expected] of [
    [`a reset already past and a later reset`, [1, 2, 4]],
    [`a failed signal read`, [1, 3]],
    [`a full queue`, [1, 3]],
    [`a lead ending`, [1, 3]],
    [`a stop during the read`, [1]],
  ] as const
) {
  for (const limit of [`graphqlReset`, `restReset`]) {
    Deno.test(`${limit} with ${scenario}`, async () => {
      const controller = new AbortController()
      let poll = 1
      const starts: number[] = []
      await dispatch({
        [limit]: () =>
          scenario === `a reset already past and a later reset`
            ? (poll >= 3 ? 4 * POLL_MS : 2 * POLL_MS - 1)
            : 2 * POLL_MS,
        refreshUsage: async () => {},
        read: async () => {
          if (poll === 2 && scenario === `a failed signal read`) throw secret()
          if (poll === 2 && scenario === `a stop during the read`) controller.abort()
          const leads = scenario === `a lead ending` && poll === 1 ? [`a`] : []
          return signals(leads, poll !== 2 || scenario !== `a full queue`)
        },
        pass: async () => {
          starts.push(poll)
        },
        now: () => poll * POLL_MS,
        sleep: async () => {
          if (++poll > 5) controller.abort()
        },
        log: () => {},
      }, controller.signal)
      expect(starts).toEqual(expected)
    })
  }
}

for (
  const [scenario, expected] of [
    [`room`, [0, 80_000]],
    [`an intervening pass`, [0, 79_999]],
    [`no room until later`, [0, 90_000]],
    [`a lead ending`, [0, 90_000]],
  ] as const
) {
  Deno.test(`#3011 a capped batch waits a minute after launches with ${scenario}`, async () => {
    const controller = new AbortController()
    const polls = [79_999, 80_000, 90_000, 150_000]
    let now = 0
    const starts: number[] = []
    const launched = Promise.withResolvers<void>()
    await dispatch({
      refreshUsage: async () => {},
      graphqlReset: () => scenario === `an intervening pass` ? 79_999 : 0,
      read: async () =>
        signals(
          scenario === `a lead ending` && now < 80_000 ? [`a`] : [],
          scenario !== `no room until later` || now !== 80_000,
        ),
      pass: async () => {
        starts.push(now)
        if (starts.length > 1) return
        now = 20_000
        return Object.assign(async () => launched.resolve(), { recheck: true })
      },
      now: () => now,
      sleep: async () => {
        await launched.promise
        if (!polls.length) controller.abort()
        else now = polls.shift()!
      },
      log: () => {},
    }, controller.signal)
    expect(starts).toEqual(expected)
  })
}

Deno.test(`dispatcher wakes when cleanupRetryAt passes after restart with no other signal change`, async () => {
  const controller = new AbortController()
  const polls = [10_000, 60_000]
  let now = 0
  const starts: number[] = []
  await dispatch({
    refreshUsage: async () => {},
    cleanupRetryAt: () => 50_000,
    read: async () => signals([]),
    pass: async () => {
      starts.push(now)
    },
    now: () => now,
    sleep: async () => {
      if (!polls.length) controller.abort()
      else now = polls.shift()!
    },
    log: () => {},
  }, controller.signal)
  expect(starts).toEqual([0, 60_000])
})

Deno.test(`the loop runs one pass at a time and goes on after a failure`, async () => {
  const controller = new AbortController()
  let now = 0
  let polls = 0
  let running = 0
  const log: string[] = []
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => {
      polls++
      if (polls === 2) return Promise.reject(secret())
      return Promise.resolve(signals(polls === 1 ? [`a`] : []))
    },
    pass: async () => {
      running++
      expect(running).toBe(1)
      await Promise.resolve()
      running--
      log.push(`pass at ${now}`)
      if (now === 0) throw secret()
    },
    now: () => now,
    sleep: async (ms) => {
      await settle()
      now += ms
      if (now >= 4 * POLL_MS) controller.abort()
    },
    log: (text) => log.push(text),
  }, controller.signal)
  // Poll 3 sees the lead gone; its rest runs out before poll 4, which passes.
  expect(log).toEqual([
    `pass at 0`,
    `dispatcher: pass failed: unexpected error`,
    `dispatcher: signals not read: unexpected error`,
    `dispatcher: signals readable again`,
    `pass at ${3 * POLL_MS}`,
  ])
})

Deno.test(`an abort during a pass ends the loop after that pass, with no further poll`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => {
      seen.push(`read`)
      return Promise.resolve(signals([]))
    },
    pass: async () => {
      seen.push(`pass starts`)
      controller.abort()
      await Promise.resolve()
      seen.push(`pass ends`)
    },
    now: () => 0,
    sleep: () => {
      seen.push(`sleep`)
      return Promise.resolve()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([`read`, `pass starts`, `pass ends`])
})

Deno.test(`the first poll refreshes usage before it reads the signals and passes`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  await dispatch({
    refreshUsage: () => {
      seen.push(`refresh`)
      return Promise.resolve()
    },
    read: () => {
      seen.push(`read`)
      return Promise.resolve(signals([]))
    },
    pass: () => {
      seen.push(`pass`)
      return Promise.resolve()
    },
    now: () => 0,
    sleep: () => {
      controller.abort()
      return Promise.resolve()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([`refresh`, `read`, `pass`])
})

Deno.test(`a failed refresh is logged and that poll still reads and passes`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  await dispatch({
    refreshUsage: () => Promise.reject(secret()),
    read: () => {
      seen.push(`read`)
      return Promise.resolve(signals([]))
    },
    pass: () => {
      seen.push(`pass`)
      return Promise.resolve()
    },
    now: () => 0,
    sleep: () => {
      controller.abort()
      return Promise.resolve()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([`dispatcher: usage not refreshed: unexpected error`, `read`, `pass`])
})

Deno.test(`an abort during the refresh starts no further work in that poll`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  await dispatch({
    refreshUsage: () => {
      seen.push(`refresh`)
      controller.abort()
      return Promise.resolve()
    },
    read: () => {
      seen.push(`read`)
      return Promise.resolve(signals([]))
    },
    pass: () => {
      seen.push(`pass`)
      return Promise.resolve()
    },
    now: () => 0,
    sleep: () => {
      seen.push(`sleep`)
      return Promise.resolve()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([`refresh`])
})

Deno.test(`every poll beats the watchdog first, and a failed beat stops nothing`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  let beats = 0
  let sleeps = 0
  await dispatch({
    beat: () => {
      seen.push(`beat`)
      return ++beats === 1 ? Promise.reject(secret()) : Promise.resolve()
    },
    refreshUsage: () => {
      seen.push(`refresh`)
      return Promise.resolve()
    },
    read: () => Promise.resolve(signals([])),
    pass: () => {
      seen.push(`pass`)
      return Promise.resolve()
    },
    now: () => 0,
    sleep: async () => {
      await settle()
      if (++sleeps === 2) controller.abort()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([
    `beat`,
    `dispatcher: watchdog not told: unexpected error`,
    `refresh`,
    `pass`,
    `beat`,
    `refresh`,
  ])
})

Deno.test(`each poll does its push work, even one with no pass, and a failure is logged`, async () => {
  const controller = new AbortController()
  const seen: string[] = []
  let polls = 0
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    pushes: () => {
      seen.push(`pushes`)
      return polls === 1 ? Promise.reject(secret()) : Promise.resolve()
    },
    read: () => {
      seen.push(`read`)
      // No free slot after the first poll: those polls start no pass.
      return Promise.resolve(signals([], polls === 0))
    },
    pass: () => {
      seen.push(`pass`)
      return Promise.resolve()
    },
    now: () => polls * POLL_MS,
    sleep: () => {
      if (++polls === 3) controller.abort()
      return Promise.resolve()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(seen).toEqual([
    `pushes`,
    `read`,
    `pass`,
    `pushes`,
    `dispatcher: push work failed: unexpected error`,
    `read`,
    `pushes`,
    `read`,
  ])
})

/**
 * Runs one poll per entry of `reads`: a code makes that read fail with a {@link secret} of that
 * code, `null` reads free signals. Returns the log; a pass that throws `passError` logs it too.
 * `outage` is told of the failures.
 */
async function readLog(
  reads: (string | null)[],
  passError?: string,
  outage?: TickOutage,
): Promise<string[]> {
  const controller = new AbortController()
  const log: string[] = []
  let now = 0
  let polls = 0
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => {
      const failure = reads[polls++]
      if (polls === reads.length) controller.abort()
      return failure === null ? Promise.resolve(signals([])) : Promise.reject(secret(failure))
    },
    pass: () => passError ? Promise.reject(secret(passError)) : Promise.resolve(),
    now: () => now,
    sleep: (ms) => {
      now += ms
      return Promise.resolve()
    },
    log: (text) => log.push(text),
    outage,
  }, controller.signal)
  return log
}

const NOT_FOUND = `dispatcher: signals not read: not found`
const NO_CONNECTION = `dispatcher: signals not read: connection failed`

Deno.test(`a read that fails on the first poll is logged`, async () => {
  expect(await readLog([`ENOENT`])).toEqual([NOT_FOUND])
})

Deno.test(`a read that fails twice in the same category is logged once`, async () => {
  expect(await readLog([`ENOENT`, `ENOENT`])).toEqual([NOT_FOUND])
})

Deno.test(`a read failure in a new category is logged again`, async () => {
  expect(await readLog([`ENOENT`, `ECONNRESET`])).toEqual([NOT_FOUND, NO_CONNECTION])
})

Deno.test(`the first good read after a failure logs the recovery`, async () => {
  expect(await readLog([`ENOENT`, null])).toEqual([
    NOT_FOUND,
    `dispatcher: signals readable again`,
  ])
})

Deno.test(`good reads log nothing`, async () => {
  expect(await readLog([null, null])).toEqual([])
})

Deno.test(`a second outage in the same category is logged again`, async () => {
  expect(await readLog([`ENOENT`, null, `ENOENT`])).toEqual([
    NOT_FOUND,
    `dispatcher: signals readable again`,
    NOT_FOUND,
  ])
})

Deno.test(`a failed pass is logged and does not hide a read failure of its category`, async () => {
  expect(await readLog([null, `ENOENT`], `ENOENT`)).toEqual([
    `dispatcher: pass failed: not found`,
    NOT_FOUND,
  ])
})

/** An outage that notes the causes it is told; a good tick is no part of the loop. */
function outageLog() {
  const causes: string[] = []
  const outage: TickOutage = {
    good: () => {
      throw new Error(`the loop reports no good tick`)
    },
    failed: (cause) => {
      causes.push(cause)
      return Promise.resolve()
    },
  }
  return { causes, outage }
}

Deno.test(`every failed read counts towards an outage, also one the log leaves out`, async () => {
  const { causes, outage } = outageLog()
  const log = await readLog([`ENOENT`, `ENOENT`, `ECONNRESET`, null], undefined, outage)
  expect(log).toEqual([NOT_FOUND, NO_CONNECTION, `dispatcher: signals readable again`])
  expect(causes).toEqual([`not found`, `not found`, `connection failed`])
})

Deno.test(`a pass that throws counts towards an outage`, async () => {
  const { causes, outage } = outageLog()
  await readLog([null, null, null], `ENOENT`, outage)
  expect(causes).toEqual([`not found`])
})

Deno.test(`a read and a pass that fail once the loop is stopped count towards no outage`, async () => {
  const { causes, outage } = outageLog()
  expect(await readLog([`ENOENT`], undefined, outage)).toEqual([NOT_FOUND])
  const controller = new AbortController()
  const log: string[] = []
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([])),
    pass: () => {
      controller.abort()
      return Promise.reject(secret(`ENOENT`))
    },
    now: () => 0,
    sleep: () => Promise.resolve(),
    log: (text) => log.push(text),
    outage,
  }, controller.signal)
  expect(log).toEqual([`dispatcher: pass failed: not found`])
  expect(causes).toEqual([])
})

const MINUTE = 60_000

/** How {@link passLog} runs its loop; each field left out takes the default it names. */
interface PassRun {
  /** The beat, or `null` for no beat dep; by default one that logs `beat at <minutes>min`. */
  beat?: (() => Promise<void>) | null
  /** Whether the signals have a free slot, so the first poll passes; true by default. */
  free?: boolean
  /** A message the pass throws after its time, if any. */
  passError?: string
  /** How many polls run before the loop stops; 1 by default. */
  polls?: number
}

/**
 * Runs the loop on a fake clock and timer, with a first pass that takes `passMs`, and answers
 * what happened in order, and how many timers still run after the loop stopped.
 */
async function passLog(
  passMs: number,
  options: PassRun = {},
): Promise<{ seen: string[]; running: number }> {
  const controller = new AbortController()
  const seen: string[] = []
  let now = 0
  let sleeps = 0
  const timers: { ms: number; fn: () => void; next: number; stopped: boolean }[] = []
  /** Moves the clock `ms` on, firing each due timer at its own time. */
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = timers.filter((timer) => !timer.stopped && timer.next <= end)
        .sort((a, b) => a.next - b.next)[0]
      if (!due) break
      now = due.next
      due.next += due.ms
      due.fn()
    }
    now = end
  }
  const beat = options.beat === null ? undefined : options.beat ?? (() => {
    seen.push(`beat at ${now / MINUTE}min`)
    return Promise.resolve()
  })
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], options.free ?? true)),
    pass: async () => {
      seen.push(`pass starts`)
      advance(passMs)
      await Promise.resolve()
      if (options.passError) throw secret(options.passError)
      seen.push(`pass ends`)
    },
    now: () => now,
    sleep: async (ms) => {
      await settle()
      if (++sleeps === (options.polls ?? 1)) controller.abort()
      now += ms
    },
    log: (text) => seen.push(text),
    beat,
    every: (ms, fn) => {
      seen.push(`timer every ${ms / MINUTE}min`)
      const timer = { ms, fn, next: now + ms, stopped: false }
      timers.push(timer)
      return () => {
        if (!timer.stopped) seen.push(`timer stopped`)
        timer.stopped = true
      }
    },
  }, controller.signal)
  return { seen, running: timers.filter((timer) => !timer.stopped).length }
}

Deno.test(`a short pass beats only at its start and stops its timer`, async () => {
  expect(await passLog(PASS_BEAT_EVERY_MS - 1)).toEqual({
    seen: [
      `beat at 0min`,
      `beat at 0min`,
      `timer every 10min`,
      `pass starts`,
      `pass ends`,
      `timer stopped`,
    ],
    running: 0,
  })
})

Deno.test(`short passes run back to back each beat at their start`, async () => {
  const controller = new AbortController()
  const beats: number[] = []
  let now = 0
  let passes = 0
  let sleeps = 0
  let release = () => {}
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], true)),
    pass: async () => {
      passes++
      const { promise, resolve } = Promise.withResolvers<void>()
      release = resolve
      await promise
    },
    now: () => now,
    // Every other poll, the pass in flight ends; the poll in between asks for a follow-up pass
    // (a free slot, 20 minutes after the last), so a pass always starts right after one ends.
    sleep: async () => {
      await settle()
      now += 10 * MINUTE
      if (++sleeps % 2 === 0) release()
      if (passes === 3 && sleeps % 2 === 0) controller.abort()
    },
    log: () => {},
    beat: () => {
      beats.push(now / MINUTE)
      return Promise.resolve()
    },
    every: () => () => {},
  }, controller.signal)
  expect(passes).toBe(3)
  // The poll's beat at 0, then one at each pass start, 20 minutes apart.
  expect(beats).toEqual([0, 0, 20, 40])
})

Deno.test(`a pass running past one beat interval beats the watchdog once while it runs`, async () => {
  expect(await passLog(PASS_BEAT_EVERY_MS + 5 * MINUTE)).toEqual({
    seen: [
      `beat at 0min`,
      `beat at 0min`,
      `timer every 10min`,
      `pass starts`,
      `beat at 10min`,
      `pass ends`,
      `timer stopped`,
    ],
    running: 0,
  })
})

Deno.test(`a pass running past the beat limit stops beating at the limit, so the watchdog can kill it`, async () => {
  const { seen, running } = await passLog(PASS_BEAT_LIMIT_MS + 30 * MINUTE)
  const beats = seen.filter((line) => line.startsWith(`beat at`))
  // The poll's beat and the start's, then one every 10 minutes up to, not at, the 2-hour limit.
  expect(beats).toEqual([
    `beat at 0min`,
    ...Array.from({ length: 12 }, (_, index) => `beat at ${index * 10}min`),
  ])
  expect(seen.at(-1)).toBe(`pass ends`)
  expect(running).toBe(0)
})

Deno.test(`a pass that throws stops its timer, is logged, and the loop goes on`, async () => {
  expect(await passLog(MINUTE, { passError: `EPERM`, polls: 2 })).toEqual({
    seen: [
      `beat at 0min`,
      `beat at 0min`,
      `timer every 10min`,
      `pass starts`,
      `timer stopped`,
      `dispatcher: pass failed: permission denied`,
      `beat at 1.25min`,
    ],
    running: 0,
  })
})

Deno.test(`a failed start beat is logged and the pass goes on`, async () => {
  let beats = 0
  const beat = () => ++beats === 1 ? Promise.resolve() : Promise.reject(secret())
  expect(await passLog(PASS_BEAT_EVERY_MS - MINUTE, { beat })).toEqual({
    seen: [
      `timer every 10min`,
      `pass starts`,
      `dispatcher: watchdog not told: unexpected error`,
      `pass ends`,
      `timer stopped`,
    ],
    running: 0,
  })
})

Deno.test(`a failed timer beat is logged and the pass goes on`, async () => {
  let beats = 0
  const beat = () => ++beats < 3 ? Promise.resolve() : Promise.reject(secret())
  const { seen, running } = await passLog(PASS_BEAT_EVERY_MS + MINUTE, { beat })
  expect(seen).toEqual([
    `timer every 10min`,
    `pass starts`,
    `dispatcher: watchdog not told: unexpected error`,
    `pass ends`,
    `timer stopped`,
  ])
  expect(running).toBe(0)
})

Deno.test(`without a beat a pass starts no timer`, async () => {
  expect(await passLog(PASS_BEAT_EVERY_MS + MINUTE, { beat: null })).toEqual({
    seen: [`pass starts`, `pass ends`],
    running: 0,
  })
})

Deno.test(`a poll that starts no pass starts no timer`, async () => {
  expect(await passLog(PASS_BEAT_EVERY_MS + MINUTE, { free: false })).toEqual({
    seen: [`beat at 0min`],
    running: 0,
  })
})

/** An after part named `name` that logs its start and end and blocks until `release` is called. */
function blocked(name: string, seen: string[]): { after: AfterPass; release: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>()
  const after = async () => {
    seen.push(`${name} starts`)
    await promise
    seen.push(`${name} ends`)
  }
  return { after, release: () => resolve() }
}

/** An after part that only logs that it ran. */
const ran = (name: string, seen: string[]): AfterPass => () => {
  seen.push(`${name} runs`)
  return Promise.resolve()
}

/** Lets every pending promise settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

Deno.test(`an idle merge chain runs an after part at once and due returns before it ends`, async () => {
  const seen: string[] = []
  const merges = blocked(`merges 1`, seen)
  const chain = afterChain((text) => seen.push(text), new AbortController().signal, () => 0)
  chain.due(merges.after)
  seen.push(`due returned`)
  merges.release()
  await chain.settled()
  expect(seen).toEqual([`merges 1 starts`, `due returned`, `merges 1 ends`])
})

Deno.test(`an after part due while the chain runs waits and runs after it`, async () => {
  const seen: string[] = []
  const merges = blocked(`merges 1`, seen)
  const chain = afterChain((text) => seen.push(text), new AbortController().signal, () => 0)
  chain.due(merges.after)
  chain.due(ran(`merges 2`, seen))
  await settle()
  expect(seen).toEqual([`merges 1 starts`])
  merges.release()
  await chain.settled()
  expect(seen).toEqual([`merges 1 starts`, `merges 1 ends`, `merges 2 runs`])
})

Deno.test(`a newer after part replaces the waiting one, which never runs, with one log line`, async () => {
  const seen: string[] = []
  const merges = blocked(`merges 1`, seen)
  const chain = afterChain((text) => seen.push(text), new AbortController().signal, () => 0)
  chain.due(merges.after)
  chain.due(ran(`merges 2`, seen))
  chain.due(ran(`merges 3`, seen))
  merges.release()
  await chain.settled()
  expect(seen).toEqual([
    `merges 1 starts`,
    `dispatcher: a waiting merge chain is dropped for a newer pass's`,
    `merges 1 ends`,
    `merges 3 runs`,
  ])
})

/** An after part like {@link ran} whose `dropped` logs, then answers `drop`. */
const droppable = (name: string, seen: string[], drop = () => Promise.resolve()): AfterPass =>
  Object.assign(ran(name, seen), {
    dropped: () => {
      seen.push(`${name} dropped`)
      return drop()
    },
  })

const DROP_LINE = `dispatcher: a waiting merge chain is dropped for a newer pass's`

Deno.test(`each replaced after part's dropped runs once, and none of a part that runs`, async () => {
  const { seen, chain } = steppedChain()
  const merges = blocked(`merges 1`, seen)
  const dropped = () => Promise.resolve(void seen.push(`merges 1 dropped`))
  chain.due(Object.assign(merges.after, { dropped }))
  chain.due(droppable(`merges 2`, seen))
  chain.due(droppable(`merges 3`, seen))
  chain.due(droppable(`merges 4`, seen))
  merges.release()
  await chain.settled()
  expect(seen).toEqual([
    `merges 1 starts`,
    DROP_LINE,
    `merges 2 dropped`,
    DROP_LINE,
    `merges 3 dropped`,
    `merges 1 ends`,
    `merges 4 runs`,
  ])
})

Deno.test(`a replaced part whose dropped rejects is one line, and the newer part still runs`, async () => {
  const { seen, chain } = steppedChain()
  const merges = blocked(`merges 1`, seen)
  chain.due(merges.after)
  chain.due(droppable(`merges 2`, seen, () => Promise.reject(secret())))
  chain.due(ran(`merges 3`, seen))
  await settle()
  merges.release()
  await chain.settled()
  expect(seen).toEqual([
    `merges 1 starts`,
    DROP_LINE,
    `merges 2 dropped`,
    `dispatcher: a dropped merge chain was not cleaned up: unexpected error`,
    `merges 1 ends`,
    `merges 3 runs`,
  ])
})

Deno.test(`settled waits for a replaced part's dropped`, async () => {
  const { seen, chain } = steppedChain()
  const drop = Promise.withResolvers<void>()
  chain.due(ran(`merges 1`, seen))
  chain.due(droppable(`merges 2`, seen, () => drop.promise))
  chain.due(ran(`merges 3`, seen))
  let settled = false
  const done = chain.settled().then(() => settled = true)
  await settle()
  expect(seen).toContain(`merges 3 runs`)
  expect(settled).toBe(false)
  drop.resolve()
  await done
})

Deno.test(`a repository's step drops no after part`, async () => {
  const { seen, chain } = steppedChain()
  const merges = blocked(`merges`, seen)
  chain.due(merges.after)
  chain.due(droppable(`pass`, seen))
  chain.step(`acme/a`, droppable(`old step`, seen))
  chain.step(`acme/a`, droppable(`new step`, seen))
  merges.release()
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([
    `merges starts`,
    `merges ends`,
    `new step runs`,
    `pass runs`,
  ])
})

/**
 * Runs the loop over `passes`, one per poll, every poll with new settings so each starts a pass;
 * a pass gets the loop's abort. The loop aborts once every pass ran.
 */
function chainLoop(
  passes: ((stop: () => void) => Promise<AfterPass | void>)[],
  seen: string[],
): Promise<void> {
  const controller = new AbortController()
  let polls = 0
  let passed = 0
  return dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], true, `settings ${++polls}`)),
    pass: () => passes[passed++](() => controller.abort()),
    now: () => polls * POLL_MS,
    sleep: async () => {
      if (passed >= passes.length) {
        await settle()
        controller.abort()
      }
    },
    log: (text) => seen.push(text),
  }, controller.signal)
}

Deno.test(`a pass ends after its starts, so the next pass's tick starts while the last pass's merges run`, async () => {
  const seen: string[] = []
  const merges = blocked(`merges 1`, seen)
  await chainLoop([
    () => {
      seen.push(`tick 1`)
      return Promise.resolve(merges.after)
    },
    () => {
      seen.push(`tick 2`)
      merges.release()
      return Promise.resolve()
    },
  ], seen)
  expect(seen).toEqual([`tick 1`, `merges 1 starts`, `tick 2`, `merges 1 ends`])
})

Deno.test(`an after part that throws is logged, and the loop and the next after part go on`, async () => {
  const seen: string[] = []
  await chainLoop([
    () => Promise.resolve(() => Promise.reject(secret())),
    () => Promise.resolve(ran(`merges 2`, seen)),
  ], seen)
  expect(seen).toEqual([`dispatcher: merge chain failed: unexpected error`, `merges 2 runs`])
})

Deno.test(`after an abort no chain starts, the waiting one is dropped, and dispatch waits for the running one`, async () => {
  const seen: string[] = []
  const merges = blocked(`merges 1`, seen)
  let returned = false
  const loop = chainLoop([
    () => Promise.resolve(merges.after),
    () => Promise.resolve(ran(`merges 2`, seen)),
    (stop) => {
      stop()
      return Promise.resolve(ran(`merges 3`, seen))
    },
  ], seen).then(() => returned = true)
  await settle()
  expect(returned).toBe(false)
  expect(seen).toEqual([`merges 1 starts`, `dispatcher: stopping, no merge chain starts`])
  merges.release()
  await loop
  expect(seen).toEqual([
    `merges 1 starts`,
    `dispatcher: stopping, no merge chain starts`,
    `merges 1 ends`,
    `dispatcher: stopping, the waiting merge chain never runs`,
  ])
})

/** One poll of {@link chainBeats}: what its pass does and what happens after the poll. */
interface BeatPoll {
  /** The after part the pass hands to the merge chain. */
  after?: AfterPass
  /** How long the pass runs, firing the pass timer every beat interval. */
  during?: number
  /** How far the clock moves after the poll. */
  wait?: number
  /** Runs after the poll, at the clock's new time. */
  then?: () => void
}

/** Runs the loop over `polls`, one pass each; answers the beats and log lines in order. */
async function chainBeats(polls: BeatPoll[], withBeat = true): Promise<string[]> {
  const controller = new AbortController()
  const seen: string[] = []
  let now = 0
  let polled = 0
  let timer: (() => void) | undefined
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], true, `settings ${++polled}`)),
    pass: () => {
      const poll = polls[polled - 1]
      for (let left = poll.during ?? 0; left > 0; left -= PASS_BEAT_EVERY_MS) {
        now += Math.min(PASS_BEAT_EVERY_MS, left)
        timer?.()
      }
      return Promise.resolve(poll.after)
    },
    now: () => now,
    sleep: async () => {
      const poll = polls[polled - 1]
      // Let the pass hand off its after part before advancing the clock.
      await settle()
      now += poll.wait ?? 0
      poll.then?.()
      await settle()
      if (polled >= polls.length) controller.abort()
    },
    log: (text) => seen.push(text),
    beat: withBeat
      ? () => {
        seen.push(`beat at ${now / MINUTE}min`)
        return Promise.resolve()
      }
      : undefined,
    every: (_ms, fn) => {
      timer = fn
      return () => timer = undefined
    },
  }, controller.signal)
  return seen
}

const HUNG_LINE = `dispatcher: merge chain running past 2 hours, the watchdog is no longer told`

Deno.test(`a merge chain running under 2 hours leaves the poll and the pass timer beating`, async () => {
  const merges = blocked(`merges`, [])
  expect(
    await chainBeats([
      { after: merges.after, wait: 60 * MINUTE },
      { during: 20 * MINUTE, then: merges.release },
    ]),
  ).toEqual([
    `beat at 0min`,
    `beat at 0min`,
    `beat at 60min`,
    `beat at 60min`,
    `beat at 70min`,
    `beat at 80min`,
  ])
})

Deno.test(`a merge chain running 2 hours stops the poll and pass timer beats, with one log line`, async () => {
  const merges = blocked(`merges`, [])
  expect(
    await chainBeats([
      { after: merges.after, wait: PASS_BEAT_LIMIT_MS },
      { during: 20 * MINUTE, wait: 10 * MINUTE },
      { then: merges.release },
    ]),
  ).toEqual([`beat at 0min`, `beat at 0min`, HUNG_LINE])
})

Deno.test(`the poll beats again once the hung merge chain finishes`, async () => {
  const merges = blocked(`merges`, [])
  expect(
    await chainBeats([
      { after: merges.after, wait: PASS_BEAT_LIMIT_MS },
      { wait: 10 * MINUTE, then: merges.release },
      {},
    ]),
  ).toEqual([`beat at 0min`, `beat at 0min`, HUNG_LINE, `beat at 130min`, `beat at 130min`])
})

Deno.test(`a waiting after part that starts after a long one has its own 2 hour clock`, async () => {
  const first = blocked(`first`, [])
  const second = blocked(`second`, [])
  expect(
    await chainBeats([
      { after: first.after, wait: 90 * MINUTE },
      { after: second.after, wait: 40 * MINUTE, then: first.release },
      { wait: 100 * MINUTE },
      { then: second.release },
    ]),
  ).toEqual([
    `beat at 0min`,
    `beat at 0min`,
    `beat at 90min`,
    `beat at 90min`,
    `beat at 130min`,
    `beat at 130min`,
    `beat at 230min`,
    `beat at 230min`,
  ])
})

Deno.test(`without a beat dep a long merge chain logs nothing`, async () => {
  const merges = blocked(`merges`, [])
  expect(
    await chainBeats([
      { after: merges.after, wait: 3 * 60 * MINUTE },
      { during: 20 * MINUTE, then: merges.release },
    ], false),
  ).toEqual([])
})

/** A tick's room with a ceiling of 2, a shop limit of 9 and no running run. */
const tickRoom = (over: Partial<RoomState> = {}): RoomState => ({
  stop: null,
  items: [],
  inputs: inputs({ ceiling: 2, limits: new Map([[`shop`, 9]]) }),
  started: [],
  overlap: () => Promise.resolve(null),
  ...over,
})

const leadOn = (issue: string) => runningRun({ issue })

Deno.test(`a merge chain's room refuses when runs started after the tick fill the ceiling or the limit`, async () => {
  const fresh = [leadOn(`acme/shop#1`), leadOn(`acme/shop#2`)]
  const room = chainRoom(tickRoom(), () => Promise.resolve(fresh))
  expect(await room.why(`acme/shop#5`)).toBe(ceilingReached(2, 2))
  const limited = tickRoom({ inputs: inputs({ ceiling: null, limits: new Map([[`shop`, 1]]) }) })
  const oneRuns = chainRoom(limited, () => Promise.resolve([leadOn(`acme/shop#1`)]))
  expect(await oneRuns.why(`acme/shop#5`)).toBe(`shop has 1 of 1 lead runs`)
})

Deno.test(`a merge chain's room is free when the runs the tick saw ended`, async () => {
  const seenByTick = inputs({
    ceiling: 2,
    limits: new Map([[`shop`, 9]]),
    running: [leadOn(`acme/shop#1`), leadOn(`acme/shop#2`)],
  })
  const room = chainRoom(tickRoom({ inputs: seenByTick }), () => Promise.resolve([]))
  expect(await room.why(`acme/shop#5`)).toBeNull()
})

Deno.test(`a merge chain's room refuses an item a run started after the tick works on`, async () => {
  const room = chainRoom(tickRoom(), () => Promise.resolve([leadOn(`acme/shop#5`)]))
  expect(await room.why(`acme/shop#5`)).toBe(anotherRunWorks(`acme/shop#5`))
  expect(await room.why(`acme/shop#6`)).toBeNull()
})

Deno.test(`a merge chain's room refuses when the running runs cannot be read`, async () => {
  const room = chainRoom(tickRoom(), () => Promise.reject(secret()))
  expect(await room.why(`acme/shop#5`)).toBe(`the running runs could not be read: unexpected error`)
})

Deno.test(`a merge chain's room counts a run the pass started or took once, not again as running`, async () => {
  const started = [{ project: `shop`, issue: `acme/shop#1`, exclusive: false, source: `backlog` }]
  let fresh = [leadOn(`acme/shop#1`)]
  const room = chainRoom(tickRoom({ started }), () => Promise.resolve(fresh))
  expect(await room.why(`acme/shop#5`)).toBeNull()
  room.take(`acme/shop#5`)
  fresh = [leadOn(`acme/shop#1`), leadOn(`acme/shop#5`)]
  expect(await room.why(`acme/shop#6`)).toBe(ceilingReached(2, 2))
})

/** A room that is always free, so only the launch chain is under test. */
const freeRoom = (log: string[]) =>
  startRoom(
    { begin: () => Promise.resolve(true) } as unknown as postgres.Sql,
    { log: (line: string) => void log.push(line), now: () => new Date(0) } as StarterDeps,
  )
const LAUNCH = { project: `shop`, mergeRun: false }

Deno.test(`a launch that settles fast lets the next start run at once and logs nothing later`, async () => {
  using time = new FakeTime()
  const log: string[] = []
  const room = freeRoom(log)
  const seen: string[] = []
  await room({ ...LAUNCH, issue: `acme/shop#1` }, () => Promise.resolve(void seen.push(`one`)))
  await room({ ...LAUNCH, issue: `acme/shop#2` }, () => Promise.resolve(void seen.push(`two`)))
  expect(seen).toEqual([`one`, `two`])
  await time.tickAsync(LAUNCH_DEADLINE_MS * 2)
  expect(log).toEqual([])
})

Deno.test(`a launch that hangs past its deadline lets the next start run, with one log line`, async () => {
  using time = new FakeTime()
  const log: string[] = []
  const room = freeRoom(log)
  const hung = Promise.withResolvers<void>()
  const seen: string[] = []
  const first = room({ ...LAUNCH, issue: `acme/shop#1` }, () => hung.promise)
  const second = room(
    { ...LAUNCH, issue: `acme/shop#2` },
    () => Promise.resolve(void seen.push(`two`)),
  )
  await time.tickAsync(LAUNCH_DEADLINE_MS - 1)
  expect(seen).toEqual([])
  await time.tickAsync(1)
  await second
  expect(seen).toEqual([`two`])
  expect(log).toEqual([
    `starter: the launch of acme/shop#1 ran past 5 minutes, so the next start goes on`,
  ])
  hung.resolve()
  await first
  await time.tickAsync(LAUNCH_DEADLINE_MS * 2)
  expect(log.length).toBe(1)
})

/** A chain whose log goes to `seen`, with its abort. */
function steppedChain() {
  const seen: string[] = []
  const controller = new AbortController()
  let now = 0
  const chain = afterChain((text) => seen.push(text), controller.signal, () => ++now)
  return { seen, controller, chain }
}

const withoutTiming = (seen: string[]) =>
  seen.filter((line) => !/^dispatcher: merge chain .+ (started|finished) /.test(line))

Deno.test(`an idle merge chain runs a repository's step at once, and counts it as busy`, async () => {
  const { seen, chain } = steppedChain()
  const step = blocked(`step a`, seen)
  chain.step(`acme/a`, step.after)
  seen.push(`step returned`)
  expect(chain.busySince()).toBe(1)
  step.release()
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([`step a starts`, `step returned`, `step a ends`])
  expect(chain.busySince()).toBe(null)
})

Deno.test(`a waiting step and a waiting full pass never replace each other, and steps run first`, async () => {
  for (const passFirst of [true, false]) {
    const { seen, chain } = steppedChain()
    const merges = blocked(`merges`, seen)
    chain.due(merges.after)
    if (passFirst) chain.due(ran(`pass`, seen))
    chain.step(`acme/a`, ran(`step a`, seen))
    if (!passFirst) chain.due(ran(`pass`, seen))
    chain.step(`acme/b`, ran(`step b`, seen))
    await settle()
    expect(withoutTiming(seen)).toEqual([`merges starts`])
    merges.release()
    await chain.settled()
    expect(withoutTiming(seen)).toEqual([
      `merges starts`,
      `merges ends`,
      `step a runs`,
      `step b runs`,
      `pass runs`,
    ])
  }
})

Deno.test(`a repository's second waiting step takes the first one's place`, async () => {
  const { seen, chain } = steppedChain()
  const merges = blocked(`merges`, seen)
  chain.due(merges.after)
  chain.step(`acme/a`, ran(`old step`, seen))
  chain.step(`acme/a`, ran(`new step`, seen))
  merges.release()
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([`merges starts`, `merges ends`, `new step runs`])
})

Deno.test(`a step that fails is logged and the next part runs`, async () => {
  const { seen, chain } = steppedChain()
  chain.step(`acme/a`, () => Promise.reject(secret()))
  chain.due(ran(`pass`, seen))
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([
    `dispatcher: merge chain failed: unexpected error`,
    `pass runs`,
  ])
})

Deno.test(`after an abort no step starts, and waiting ones are dropped with one line`, async () => {
  const { seen, controller, chain } = steppedChain()
  const merges = blocked(`merges`, seen)
  chain.due(merges.after)
  chain.step(`acme/a`, ran(`step a`, seen))
  chain.step(`acme/b`, ran(`step b`, seen))
  controller.abort()
  chain.step(`acme/c`, ran(`step c`, seen))
  merges.release()
  await chain.settled()
  expect(seen).toEqual([
    `merges starts`,
    `dispatcher: stopping, no merge chain starts`,
    `merges ends`,
    `dispatcher: stopping, the waiting merge chain never runs`,
  ])
})

Deno.test(`the loop watches main each poll, steps a passed repository, and waits for the read at the end`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const last = Promise.withResolvers<null>()
  let reads = 0
  let returned = false
  let now = 0
  const loop = dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], false)),
    pass: () => Promise.resolve(),
    mains: {
      repos: () => Promise.resolve([`acme/a`]),
      read: () => ++reads < 3 ? Promise.resolve({ number: 4, status: `success` }) : last.promise,
      step: (repo) => {
        seen.push(`step ${repo}`)
        return Promise.resolve()
      },
    },
    now: () => now,
    sleep: async () => {
      await settle()
      now += POLL_MS
      if (now >= 4 * POLL_MS) controller.abort()
    },
    log: (text) => seen.push(text),
  }, controller.signal).then(() => returned = true)
  await settle()
  await settle()
  await settle()
  await settle()
  await settle()
  expect(withoutTiming(seen)).toEqual([`step acme/a`])
  expect(reads).toBe(3)
  expect(returned).toBe(false)
  last.resolve(null)
  await loop
})

Deno.test(`a merge step that rejects is logged by the chain and stepped again`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  let now = 0
  let steps = 0
  await dispatch({
    refreshUsage: () => Promise.resolve(),
    read: () => Promise.resolve(signals([], false)),
    pass: () => Promise.resolve(),
    mains: {
      repos: () => Promise.resolve([`acme/a`]),
      read: () => Promise.resolve({ number: 4, status: `success` }),
      step: () => {
        seen.push(`step`)
        return ++steps === 1 ? Promise.reject(secret()) : Promise.resolve()
      },
    },
    now: () => now,
    sleep: async () => {
      await settle()
      now += POLL_MS
      if (now >= 6 * POLL_MS) controller.abort()
    },
    log: (text) => seen.push(text),
  }, controller.signal)
  expect(withoutTiming(seen)).toEqual([
    `step`,
    `dispatcher: merge chain failed: unexpected error`,
    `step`,
  ])
})

/** An after pass carrying per-repository jobs and an optional shared job. */
function repoAfter(
  repos: NonNullable<AfterPass[`repos`]>,
  shared?: AfterPass[`shared`],
): AfterPass {
  const after: AfterPass = () => Promise.resolve()
  after.repos = repos
  after.shared = shared
  return after
}

Deno.test(`a held repository merge does not delay another repository running two jobs`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const now = 0
  const chain = afterChain((text) => seen.push(text), controller.signal, () => now)
  const heldA = blocked(`acme/a merge`, seen)
  chain.due(repoAfter([{ repo: `acme/a`, run: heldA.after }]))
  chain.due(repoAfter([{ repo: `acme/b`, run: ran(`acme/b job 1`, seen) }]))
  await settle()
  expect(seen).toContain(`acme/a merge starts`)
  expect(seen).toContain(`acme/b job 1 runs`)
  expect(seen).not.toContain(`acme/a merge ends`)
  chain.due(repoAfter([{ repo: `acme/b`, run: ran(`acme/b job 2`, seen) }]))
  await settle()
  expect(seen).toContain(`acme/b job 2 runs`)
  expect(seen).not.toContain(`acme/a merge ends`)
  heldA.release()
  await chain.settled()
  expect(seen).toContain(`acme/a merge ends`)
})

Deno.test(`a repository's pass job and merge step run sequentially without overlapping`, async () => {
  const seen: string[] = []
  let active = 0
  let maxActive = 0
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  const first = blocked(`acme/a pass`, seen)
  chain.due(repoAfter([{
    repo: `acme/a`,
    run: async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await first.after()
      active--
    },
  }]))
  chain.step(`acme/a`, async () => {
    active++
    maxActive = Math.max(maxActive, active)
    seen.push(`acme/a step runs`)
    await settle()
    active--
  })
  await settle()
  expect(seen).not.toContain(`acme/a step runs`)
  first.release()
  await chain.settled()
  expect(maxActive).toBe(1)
  expect(seen).toContain(`acme/a step runs`)
})

Deno.test(`at most eight repository jobs run at once and the ninth starts as soon as one finishes`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  let running = 0
  let peak = 0
  const gates = Array.from({ length: 9 }, (_, i) => blocked(`repo ${i + 1}`, seen))
  chain.due(repoAfter(gates.map((gate, i) => ({
    repo: `acme/r${i + 1}`,
    run: async () => {
      running++
      peak = Math.max(peak, running)
      await gate.after()
      running--
    },
  }))))
  await settle()
  expect(running).toBe(8)
  expect(peak).toBe(8)
  expect(seen).not.toContain(`repo 9 starts`)
  gates[0].release()
  await settle()
  expect(seen).toContain(`repo 9 starts`)
  expect(peak).toBe(8)
  for (const gate of gates.slice(1)) gate.release()
  await chain.settled()
  expect(peak).toBe(8)
})

Deno.test(`a multi-repo pass runs recovery and pushes once without waiting for repository merges`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  const gateA = blocked(`acme/a`, seen)
  const gateB = blocked(`acme/b`, seen)
  let sharedRuns = 0
  chain.due(repoAfter(
    [
      { repo: `acme/a`, run: gateA.after },
      { repo: `acme/b`, run: gateB.after },
    ],
    async () => {
      sharedRuns++
      seen.push(`shared runs`)
      await Promise.resolve()
    },
  ))
  await settle()
  expect(sharedRuns).toBe(1)
  expect(seen).toContain(`shared runs`)
  expect(seen).not.toContain(`acme/a ends`)
  expect(seen).not.toContain(`acme/b ends`)
  gateA.release()
  gateB.release()
  await chain.settled()
  expect(sharedRuns).toBe(1)
})

Deno.test(`one hung repository job stops watchdog beats after two hours while another keeps merging`, async () => {
  const seen: string[] = []
  const hungA = blocked(`acme/a hung`, seen)
  const activeB = blocked(`acme/b active`, seen)
  const beats = await chainBeats([
    { after: repoAfter([{ repo: `acme/a`, run: hungA.after }]), wait: 60 * MINUTE },
    { after: repoAfter([{ repo: `acme/b`, run: activeB.after }]), wait: 60 * MINUTE },
    { wait: 10 * MINUTE, then: activeB.release },
    { then: hungA.release },
    {},
  ])
  expect(seen).toContain(`acme/b active starts`)
  expect(seen).toContain(`acme/b active ends`)
  expect(beats).not.toContain(`beat at 120min`)
  expect(beats).toContain(HUNG_LINE)
  expect(beats.filter((line) => line === HUNG_LINE).length).toBe(1)
  expect(beats.at(-1)).toBe(`beat at 130min`)
})

Deno.test(`a newer pass replaces only the waiting job for the same repository and calls its dropped`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  const a1 = blocked(`acme/a 1`, seen)
  const b1 = blocked(`acme/b 1`, seen)
  chain.due(repoAfter([
    { repo: `acme/a`, run: a1.after },
    { repo: `acme/b`, run: b1.after },
  ]))
  chain.due(repoAfter([
    {
      repo: `acme/a`,
      run: ran(`acme/a 2`, seen),
      dropped: () => Promise.resolve(void seen.push(`acme/a 2 dropped`)),
    },
    {
      repo: `acme/b`,
      run: ran(`acme/b 2`, seen),
      dropped: () => Promise.resolve(void seen.push(`acme/b 2 dropped`)),
    },
  ]))
  chain.due(repoAfter([
    { repo: `acme/a`, run: ran(`acme/a 3`, seen) },
  ]))
  a1.release()
  b1.release()
  await chain.settled()
  expect(seen).toContain(
    `dispatcher: a waiting merge chain for acme/a is dropped for a newer pass's`,
  )
  expect(seen).toContain(`acme/a 2 dropped`)
  expect(seen).not.toContain(`acme/a 2 runs`)
  expect(seen).toContain(`acme/a 3 runs`)
  expect(seen).not.toContain(`acme/b 2 dropped`)
  expect(seen).toContain(`acme/b 2 runs`)
})

Deno.test(`a queued merge step runs before a waiting pass job for the same repository without dropping it`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  const first = blocked(`acme/a 1`, seen)
  let dropped = false
  chain.due(repoAfter([{ repo: `acme/a`, run: first.after }]))
  chain.due(repoAfter([{
    repo: `acme/a`,
    run: ran(`acme/a pass`, seen),
    dropped: () => {
      dropped = true
      return Promise.resolve()
    },
  }]))
  chain.step(`acme/a`, ran(`acme/a step`, seen))
  first.release()
  await chain.settled()
  expect(dropped).toBe(false)
  expect(seen.indexOf(`acme/a step runs`)).toBeGreaterThan(-1)
  expect(seen.indexOf(`acme/a pass runs`)).toBeGreaterThan(seen.indexOf(`acme/a step runs`))
})

Deno.test(`#3355 a job that answers its continuation runs it after the waiting step and a newer pass's job`, async () => {
  const { seen, chain } = steppedChain()
  const first = blocked(`first`, seen)
  const next = async () => {
    seen.push(`continuation runs`)
    return await Promise.resolve(ran(`last`, seen))
  }
  chain.due(repoAfter([{ repo: `acme/a`, run: () => first.after().then(() => next) }]))
  await settle()
  chain.due(repoAfter([{ repo: `acme/a`, run: ran(`newer pass`, seen) }]))
  chain.step(`acme/a`, ran(`step`, seen))
  first.release()
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([
    `first starts`,
    `first ends`,
    `step runs`,
    `newer pass runs`,
    `continuation runs`,
    `last runs`,
  ])
})

Deno.test(`#3355 a continuation waits behind the other ready repositories and never starts after an abort`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0, 1)
  const stopping = () => {
    controller.abort()
    return Promise.resolve(ran(`never`, seen))
  }
  chain.due(repoAfter([
    { repo: `acme/a`, run: () => Promise.resolve(stopping) },
    { repo: `acme/b`, run: ran(`other repository`, seen) },
  ]))
  await chain.settled()
  expect(withoutTiming(seen)).toEqual([
    `other repository runs`,
    `dispatcher: stopping, the waiting merge chain never runs`,
  ])
})

Deno.test(`an abort clears waiting repository and shared jobs and settled waits for all running ones`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  const chain = afterChain((text) => seen.push(text), controller.signal, () => 0)
  const runningA = blocked(`acme/a running`, seen)
  const runningShared = blocked(`shared running`, seen)
  chain.due(repoAfter([{ repo: `acme/a`, run: runningA.after }], runningShared.after))
  chain.due(repoAfter(
    [{ repo: `acme/a`, run: ran(`acme/a waiting`, seen) }],
    ran(`shared waiting`, seen),
  ))
  await settle()
  controller.abort()
  let settled = false
  const done = chain.settled().then(() => settled = true)
  await settle()
  expect(settled).toBe(false)
  runningA.release()
  await settle()
  expect(settled).toBe(false)
  runningShared.release()
  await done
  expect(seen).not.toContain(`acme/a waiting runs`)
  expect(seen).not.toContain(`shared waiting runs`)
  expect(seen).toContain(`dispatcher: stopping, the waiting merge chain never runs`)
})

Deno.test(`repository jobs log active count, limit, wait time, wait reason, and duration`, async () => {
  const seen: string[] = []
  const controller = new AbortController()
  let now = 1000
  const chain = afterChain((text) => seen.push(text), controller.signal, () => now)
  const first = blocked(`acme/a 1`, seen)
  chain.due(repoAfter([{ repo: `acme/a`, run: first.after }]))
  now = 1250
  chain.due(repoAfter([{ repo: `acme/a`, run: ran(`acme/a 2`, seen) }]))
  await settle()
  now = 2500
  first.release()
  await chain.settled()
  expect(seen).toContain(
    `dispatcher: merge chain acme/a started (active 1/8, waited 0ms, wait none)`,
  )
  expect(seen).toContain(`dispatcher: merge chain acme/a finished in 1.5s (active 0/8)`)
  expect(seen).toContain(
    `dispatcher: merge chain acme/a started (active 1/8, waited 1250ms, wait same-repo)`,
  )
})

Deno.test(`jobs queued past the eight-job limit in one pass log wait limit, real wait, busySince, and run duration`, async () => {
  const seen: string[] = []
  let now = 1000
  const chain = afterChain((text) => seen.push(text), new AbortController().signal, () => now)
  const jobs = Array.from({ length: 9 }, (_, i) => blocked(`acme/r${i + 1}`, seen))
  chain.due(repoAfter(jobs.map((job, i) => ({ repo: `acme/r${i + 1}`, run: job.after }))))
  await settle()
  now = 5000
  for (let i = 0; i < 8; i++) jobs[i].release()
  await settle()
  // Only r9 is running now; busySince must reflect when r9 actually started (5000), not queuedAt (1000).
  expect(chain.busySince()).toBe(5000)
  now = 6500
  jobs[8].release()
  await chain.settled()
  expect(seen).toContain(
    `dispatcher: merge chain acme/r9 started (active 8/8, waited 4000ms, wait limit)`,
  )
  expect(seen).toContain(`dispatcher: merge chain acme/r9 finished in 1.5s (active 0/8)`)
})

Deno.test(`queuing two repositories in one pass while seven run stamps the ninth with wait limit`, async () => {
  const seen: string[] = []
  let now = 1000
  const chain = afterChain((text) => seen.push(text), new AbortController().signal, () => now)
  const firstSeven = Array.from({ length: 7 }, (_, i) => blocked(`acme/s${i + 1}`, seen))
  chain.due(repoAfter(firstSeven.map((job, i) => ({ repo: `acme/s${i + 1}`, run: job.after }))))
  await settle()
  now = 2000
  const eighth = blocked(`acme/s8`, seen)
  const ninth = blocked(`acme/s9`, seen)
  chain.due(repoAfter([
    { repo: `acme/s8`, run: eighth.after },
    { repo: `acme/s9`, run: ninth.after },
  ]))
  await settle()
  now = 4500
  firstSeven[0].release()
  await settle()
  now = 5500
  for (let i = 1; i < 7; i++) firstSeven[i].release()
  eighth.release()
  ninth.release()
  await chain.settled()
  expect(seen).toContain(
    `dispatcher: merge chain acme/s8 started (active 8/8, waited 0ms, wait none)`,
  )
  expect(seen).toContain(
    `dispatcher: merge chain acme/s9 started (active 8/8, waited 2500ms, wait limit)`,
  )
  expect(seen).toContain(`dispatcher: merge chain acme/s9 finished in 1.0s (active 0/8)`)
})
