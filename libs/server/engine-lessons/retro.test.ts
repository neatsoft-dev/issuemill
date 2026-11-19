/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { retroBrief } from "./brief.ts"
import type { LessonGroup } from "./lessons.ts"
import {
  briefsDir,
  FAILURE_PAUSE,
  main,
  RETRO_TEMPLATE,
  type RetroDeps,
  retroStop,
  SHADOW_COMMANDS,
  SHADOW_DATABASE,
  SHADOW_LINE,
} from "./retro.ts"
import { KINDS, TEMPLATE } from "./testing/facts.ts"

const STATE = `/home/owner/.local/state/ringmaster-next/runs`

interface Calls {
  read: string[]
  expired: number
  kinds: number
}

/** The retro over fakes: `paused` and the template file are set per test. */
function deps(
  paused: string | null,
  files: Record<string, string>,
  env: Record<string, string> = { ENGINE_BRIEFS_DIR: `/old/src` },
): { deps: RetroDeps; calls: Calls } {
  const calls: Calls = { read: [], expired: 0, kinds: 0 }
  return {
    calls,
    deps: {
      env: { get: (name) => env[name] },
      expire: () => {
        calls.expired++
        return Promise.resolve(3)
      },
      paused: () => Promise.resolve(paused),
      kinds: (): Promise<LessonGroup[]> => {
        calls.kinds++
        return Promise.resolve(KINDS)
      },
      readText: (path) => {
        calls.read.push(path)
        return Promise.resolve(files[path] ?? null)
      },
      state: STATE,
    },
  }
}

const TEMPLATE_FILE = { [`/old/src/${RETRO_TEMPLATE}`]: TEMPLATE }

Deno.test(`the retro's commands line names the new engine's agent-run and lesson tasks`, () => {
  expect(SHADOW_COMMANDS).toContain(`deno task engine:agent-run`)
  expect(SHADOW_COMMANDS).toContain(`deno task engine:lesson`)
  expect(SHADOW_COMMANDS).not.toContain(`not wired`)
})

Deno.test(`the shadow retro expires lessons, then prints its brief with every kind`, async () => {
  const { deps: d, calls } = deps(null, TEMPLATE_FILE)
  const outcome = await main([], d)
  const brief = retroBrief(
    TEMPLATE,
    { database: SHADOW_DATABASE, state: STATE, commands: SHADOW_COMMANDS },
    KINDS,
  )
  expect(outcome).toEqual({ code: 0, text: `Expired 3 lessons.\n${SHADOW_LINE}\n\n${brief}` })
  expect(outcome.text).toContain(`- sixth:`)
  expect(outcome.text).toContain(`State: ${STATE}`)
  expect(calls).toEqual({ read: [`/old/src/${RETRO_TEMPLATE}`], expired: 1, kinds: 1 })
})

Deno.test(`a pause stops the retro after the expiry, before any brief`, async () => {
  const { deps: d, calls } = deps(`paused by hand`, TEMPLATE_FILE)
  expect(await main([], d)).toEqual({
    code: 0,
    text: `Expired 3 lessons.\nretro: paused: paused by hand`,
  })
  expect(calls).toEqual({ read: [], expired: 1, kinds: 0 })
})

Deno.test(`a pause set by two failed tick runs does not stop the retro`, async () => {
  const { deps: d } = deps(`${FAILURE_PAUSE} (runs a, b)`, TEMPLATE_FILE)
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(SHADOW_LINE)
})

Deno.test(`only a pause that starts with the failure text lets the retro run`, () => {
  expect(retroStop(null)).toBeNull()
  expect(retroStop(``)).toBeNull()
  expect(retroStop(FAILURE_PAUSE)).toBeNull()
  expect(retroStop(`note: ${FAILURE_PAUSE}`)).toBe(`paused: note: ${FAILURE_PAUSE}`)
})

Deno.test(`a missing or relative ENGINE_BRIEFS_DIR fails the retro, paused or not, before any expiry`, async () => {
  const envs: Record<string, string>[] = [{}, { ENGINE_BRIEFS_DIR: `  ` }, {
    ENGINE_BRIEFS_DIR: `src`,
  }]
  for (const env of envs) {
    for (const paused of [null, `paused by hand`]) {
      const { deps: d, calls } = deps(paused, TEMPLATE_FILE, env)
      const outcome = await main([], d)
      expect(outcome.code).toBe(1)
      expect(outcome.text).toContain(`ENGINE_BRIEFS_DIR`)
      expect(calls).toEqual({ read: [], expired: 0, kinds: 0 })
    }
  }
  expect(() => briefsDir({ get: () => undefined })).toThrow(
    `Missing environment variable: ENGINE_BRIEFS_DIR`,
  )
  expect(briefsDir({ get: () => `/old/src//` })).toBe(`/old/src`)
})

Deno.test(`a missing template or a failed query fails the retro with exit 1`, async () => {
  const missing = await main([], deps(null, {}).deps)
  expect(missing).toEqual({
    code: 1,
    text: `the retro could not run: no retro template at /old/src/${RETRO_TEMPLATE}`,
  })
  const { deps: d } = deps(null, TEMPLATE_FILE)
  const failed = await main([], { ...d, expire: () => Promise.reject(new Error(`db down`)) })
  expect(failed).toEqual({ code: 1, text: `the retro could not run: db down` })
})

Deno.test(`the retro takes no arguments and exits 2 on any`, async () => {
  const { deps: d, calls } = deps(null, TEMPLATE_FILE)
  expect((await main([`--now`], d)).code).toBe(2)
  expect(calls.expired).toBe(0)
})
