/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { OLD_ENGINE_UNIT } from "@server/engine-queue/starter.ts"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"
import {
  briefsDir,
  FAILURE_PAUSE,
  main,
  RETRO_ALLOW,
  RETRO_COMMANDS,
  RETRO_DATABASE,
  RETRO_TEMPLATE,
  type RetroDeps,
  retroStop,
} from "./retro.ts"
import { KINDS, TEMPLATE } from "./testing/facts.ts"

const STATE = `/home/owner/.local/state/ringmaster-next/runs`
const CWD = `/home/owner/apps/ringmaster-next`
const NOW = new Date(`2026-11-20T17:05:00.000Z`)
const HOUR = 3_600_000
const TEMPLATE_FILE: Record<string, string> = { [`/old/src/${RETRO_TEMPLATE}`]: TEMPLATE }
const STARTED: Outcome = { code: 0, body: { success: true, output: { id: `r1`, unit: `u1` } } }

/** What a test sets; every other read answers a day that lets the retro start. */
interface Facts {
  oldState?: string | Error
  deploy?: string | null
  pause?: string | null
  spentMicros?: number
  budgetUsd?: number
  usage?: { session: number; weekly: number } | null
  lastRetro?: Date | null
  files?: Record<string, string>
  env?: Record<string, string>
  start?: Outcome
}

interface Calls {
  read: string[]
  expired: number
  kinds: number
  starts: StartInput[]
}

/** The retro over fakes. */
function deps(facts: Facts = {}): { deps: RetroDeps; calls: Calls } {
  const calls: Calls = { read: [], expired: 0, kinds: 0, starts: [] }
  const env = facts.env ?? { ENGINE_BRIEFS_DIR: `/old/src` }
  const files = facts.files ?? TEMPLATE_FILE
  const old = facts.oldState ?? `inactive\n`
  return {
    calls,
    deps: {
      env: { get: (name) => env[name] },
      expire: () => {
        calls.expired++
        return Promise.resolve(3)
      },
      oldEngineState: () => old instanceof Error ? Promise.reject(old) : Promise.resolve(old),
      deployRefusal: () => Promise.resolve(facts.deploy ?? null),
      ownPause: () => Promise.resolve(facts.pause ?? null),
      spentMicros: () => Promise.resolve(facts.spentMicros ?? 0),
      budgetUsd: () => Promise.resolve(facts.budgetUsd ?? 300),
      usage: () =>
        Promise.resolve(facts.usage === undefined ? { session: 10, weekly: 20 } : facts.usage),
      lastRetro: () => Promise.resolve(facts.lastRetro ?? null),
      kinds: (): Promise<LessonGroup[]> => {
        calls.kinds++
        return Promise.resolve(KINDS)
      },
      readText: (path) => {
        calls.read.push(path)
        return Promise.resolve(files[path] ?? null)
      },
      start: (input) => {
        calls.starts.push(input)
        return Promise.resolve(facts.start ?? STARTED)
      },
      now: () => NOW,
      state: STATE,
      cwd: CWD,
    },
  }
}

/** Runs the retro on `facts` and expects it to stop with `line`, exit 0 and no start. */
async function stopsWith(facts: Facts, line: string) {
  const { deps: d, calls } = deps(facts)
  expect(await main([], d)).toEqual({ code: 0, text: `Expired 3 lessons.\nretro: ${line}` })
  expect(calls.expired).toBe(1)
  expect(calls.starts).toEqual([])
}

/** Runs the retro on `facts` and expects one start and exit 0. */
async function starts(facts: Facts): Promise<StartInput> {
  const { deps: d, calls } = deps(facts)
  const outcome = await main([], d)
  expect(outcome).toEqual({
    code: 0,
    text: `Expired 3 lessons.\nretro: started {"id":"r1","unit":"u1"}`,
  })
  expect(calls.starts.length).toBe(1)
  return calls.starts[0]
}

Deno.test(`a started retro is one read-only opus run at effort high, an hour, $10 and 150 turns, in the deployed checkout`, async () => {
  const input = await starts({})
  const brief = retroBrief(
    TEMPLATE,
    { database: RETRO_DATABASE, state: STATE, commands: RETRO_COMMANDS },
    KINDS,
  )
  expect(input).toEqual({
    name: `retro`,
    mode: RunMode.Read,
    model: `opus`,
    effort: `high`,
    cwd: CWD,
    deadlineSec: 3_600,
    budgetMicros: 10_000_000,
    maxTurns: 150,
    allow: [...RETRO_ALLOW],
    brief,
  })
  expect(input.brief).toContain(`Database: ${RETRO_DATABASE}.`)
  expect(RETRO_DATABASE).toContain(`-c default_transaction_read_only=on`)
  expect(input.brief).toContain(`- sixth:`)
})

Deno.test(`the retro run may run its brief's database query, but no bare docker exec`, () => {
  expect(RETRO_ALLOW).toContain(
    `Bash(docker exec -e PGOPTIONS='-c default_transaction_read_only=on' ringmaster-db psql:*)`,
  )
  expect(RETRO_ALLOW.filter((tool) => tool.startsWith(`Bash(docker exec`)).length).toBe(1)
})

Deno.test(`the old engine's unit, active or unreadable, stops the retro`, async () => {
  await stopsWith({ oldState: `active\n` }, `${OLD_ENGINE_UNIT} is "active"`)
  await stopsWith(
    { oldState: new Error(`no bus`) },
    `the state of ${OLD_ENGINE_UNIT} could not be read: no bus`,
  )
  await starts({ oldState: `failed\n` })
})

Deno.test(`a running deploy stops the retro`, async () => {
  await stopsWith({ deploy: `a deploy runs since 01:00` }, `a deploy runs since 01:00`)
})

Deno.test(`the engine's own pause stops the retro`, async () => {
  await stopsWith({ pause: `paused by hand` }, `paused: paused by hand`)
})

Deno.test(`a pause set by two failed tick runs does not stop the retro`, async () => {
  await starts({ pause: `${FAILURE_PAUSE} (runs a, b)` })
})

Deno.test(`only a pause that starts with the failure text lets the retro run`, () => {
  expect(retroStop(null)).toBeNull()
  expect(retroStop(``)).toBeNull()
  expect(retroStop(FAILURE_PAUSE)).toBeNull()
  expect(retroStop(`note: ${FAILURE_PAUSE}`)).toBe(`paused: note: ${FAILURE_PAUSE}`)
})

Deno.test(`today's spend at the daily budget stops the retro`, async () => {
  await stopsWith(
    { spentMicros: 300_000_000, budgetUsd: 300 },
    `today's $300.00 reached the $300 budget`,
  )
  await starts({ spentMicros: 299_990_000, budgetUsd: 300 })
})

Deno.test(`session usage at 90% or weekly usage at 95% stops the retro`, async () => {
  await stopsWith({ usage: { session: 90, weekly: 10 } }, `session usage at 90%`)
  await stopsWith({ usage: { session: 10, weekly: 95 } }, `weekly usage at 95%`)
  await starts({ usage: { session: 89, weekly: 94 } })
})

Deno.test(`unknown or stale usage does not stop the retro`, async () => {
  await starts({ usage: null })
})

Deno.test(`a retro started in the last 20 hours stops a second one`, async () => {
  const last = new Date(NOW.getTime() - 19 * HOUR)
  await stopsWith({ lastRetro: last }, `one already ran at ${last.toISOString()}`)
  await starts({ lastRetro: new Date(NOW.getTime() - 21 * HOUR) })
})

Deno.test(`a missing or relative ENGINE_BRIEFS_DIR fails the retro before any expiry or start`, async () => {
  const envs: Record<string, string>[] = [{}, { ENGINE_BRIEFS_DIR: `  ` }, {
    ENGINE_BRIEFS_DIR: `src`,
  }]
  for (const env of envs) {
    for (const pause of [null, `paused by hand`]) {
      const { deps: d, calls } = deps({ env, pause })
      const outcome = await main([], d)
      expect(outcome.code).toBe(1)
      expect(outcome.text).toContain(`ENGINE_BRIEFS_DIR`)
      expect(calls).toEqual({ read: [], expired: 0, kinds: 0, starts: [] })
    }
  }
  expect(() => briefsDir({ get: () => undefined })).toThrow(
    `Missing environment variable: ENGINE_BRIEFS_DIR`,
  )
  expect(briefsDir({ get: () => `/old/src//` })).toBe(`/old/src`)
})

Deno.test(`a missing template or a failed query fails the retro with exit 1 and starts nothing`, async () => {
  const missing = deps({ files: {} })
  expect(await main([], missing.deps)).toEqual({
    code: 1,
    text: `the retro could not run: no retro template at /old/src/${RETRO_TEMPLATE}`,
  })
  expect(missing.calls.starts).toEqual([])
  const { deps: d, calls } = deps()
  const failed = await main([], { ...d, lastRetro: () => Promise.reject(new Error(`db down`)) })
  expect(failed).toEqual({ code: 1, text: `the retro could not run: db down` })
  expect(calls.starts).toEqual([])
})

Deno.test(`a start that answers a failure fails the retro with exit 1`, async () => {
  const { deps: d, calls } = deps({
    start: { code: 1, body: { success: false, error: `the run could not start: no bus` } },
  })
  expect(await main([], d)).toEqual({
    code: 1,
    text: `the retro could not run: the run could not start: no bus`,
  })
  expect(calls.starts.length).toBe(1)
})

Deno.test(`the retro takes no arguments and exits 2 on any`, async () => {
  const { deps: d, calls } = deps()
  expect((await main([`--now`], d)).code).toBe(2)
  expect(calls.expired).toBe(0)
  expect(calls.starts).toEqual([])
})
