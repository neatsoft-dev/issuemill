/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { type EngineSettings, main, type SettingsStore } from "./cli.ts"

const NOW = new Date(`2026-11-27T20:00:00Z`)

const settings = (): EngineSettings => ({
  budget: { usd: 50, todayUsd: 12.5 },
  pause: { reason: null, until: null },
  ceiling: 3,
  loadLimits: { pressure: 80, ci: 6, pressureOther: 60, ciOther: 4, finishCap: 2 },
  priorities: {
    order: [`ringmaster-next`, `seed`],
    weights: { "ringmaster-next": 3, seed: 1 },
    focus: [],
    mode: `share`,
    waitHours: 6,
  },
  signedIn: [`personal`, `work`],
  usage: [{
    account: `personal`,
    session: 40,
    weekly: 20,
    readAt: `2026-11-27T19:55:00.000Z`,
    ageMinutes: 5,
    trusted: true,
  }],
  projects: [
    {
      name: `ringmaster-next`,
      repo: `spy4x/ringmaster-next`,
      live: true,
      stop: null,
      leadLimit: 2,
      account: `personal`,
    },
    { name: `seed`, repo: `spy4x/seed`, live: false, stop: null, leadLimit: 1, account: `work` },
  ],
})

/** A store over {@link settings} that records every set; `budgetNow` is the budget a set finds. */
function fakeStore(options: { owner?: number | null; budgetNow?: number } = {}) {
  const calls: { name: string; args: unknown[] }[] = []
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args })
    return Promise.resolve({ outcome: `set` as const, change: { set: name } })
  }
  const store = {
    owner: () => Promise.resolve(options.owner === undefined ? 1 : options.owner),
    read: () => Promise.resolve(settings()),
    setBudget: (value: number, expected: number, ...rest: unknown[]) => {
      calls.push({ name: `setBudget`, args: [value, expected, ...rest] })
      const current = options.budgetNow ?? 50
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      return Promise.resolve({
        outcome: `set` as const,
        change: { budget: value, previous: current, todayUsd: 12.5 },
      })
    },
    setPause: record(`setPause`),
    setCeiling: record(`setCeiling`),
    setLoadLimits: record(`setLoadLimits`),
    setPriorities: record(`setPriorities`),
    setProjectLive: record(`setProjectLive`),
    setProjectStop: record(`setProjectStop`),
    setLeadLimit: record(`setLeadLimit`),
    setProjectAccount: record(`setProjectAccount`),
  } as unknown as SettingsStore
  return { store, calls }
}

const run = (line: string, store: SettingsStore) =>
  main(line ? line.split(` `) : [], { store, now: () => NOW })

Deno.test(`no arguments prints every setting the store reads and exits 0`, async () => {
  const { store, calls } = fakeStore()
  expect(await run(``, store)).toEqual({ code: 0, body: { success: true, output: settings() } })
  expect(calls).toEqual([])
})

Deno.test(`set budget calls the setter as the owner with the budget just read as expected`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  const outcome = await run(`set budget 100`, store)
  expect(outcome).toEqual({
    code: 0,
    body: { success: true, output: { budget: 100, previous: 50, todayUsd: 12.5 } },
  })
  expect(calls.length).toBe(1)
  const [value, expected, actor, now] = calls[0].args as [
    number,
    number,
    { userId: number; requestId: string },
    Date,
  ]
  expect([value, expected, actor.userId, now]).toEqual([100, 50, 7, NOW])
  // A version 7 UUID, as every id here.
  expect(actor.requestId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
})

Deno.test(`a budget that changed since the read is refused with the budget now and exit 1`, async () => {
  const { store } = fakeStore({ budgetNow: 80 })
  const outcome = await run(`set budget 100`, store)
  expect(outcome.code).toBe(1)
  expect(outcome.body).toMatchObject({ success: false, code: `BUDGET_CHANGED` })
  expect((outcome.body as { error: string }).error).toContain(`80`)
})

Deno.test(`a value the API's body refuses exits 1 without calling a setter`, async () => {
  for (const line of [`set budget abc`, `set budget 1.5`, `set budget -1`, `set budget 99999999`]) {
    const { store, calls } = fakeStore()
    const outcome = await run(line, store)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toMatchObject({ success: false, code: `BUDGET_INVALID` })
    expect(calls).toEqual([])
  }
  const { store, calls } = fakeStore()
  expect((await run(`set live maybe --project seed`, store)).body).toMatchObject({
    code: `PROJECT_LIVE_INVALID`,
  })
  expect(calls).toEqual([])
})

Deno.test(`an unknown setting, a missing or unknown project and a stray flag exit 1 unwritten`, async () => {
  const cases: [string, string][] = [
    [`set budgets 100`, `unknown setting "budgets"`],
    [`set lead-limit 2`, `lead-limit needs --project`],
    [`set budget 100 --project seed`, `budget takes no --project`],
    [`set lead-limit 2 --project nope`, `unknown project "nope"; one of: ringmaster-next, seed`],
    [`set ceiling 2 --until 2026-11-28T08:00:00Z`, `only pause takes --until`],
    [`set budget 100 --force`, `unknown flag --force`],
    [`set budget`, `usage: engine:settings`],
    [`budget 100`, `usage: engine:settings`],
  ]
  for (const [line, error] of cases) {
    const { store, calls } = fakeStore()
    const outcome = await run(line, store)
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
})

Deno.test(`a set with no live administrator to act as exits 1 unwritten`, async () => {
  const { store, calls } = fakeStore({ owner: null })
  const outcome = await run(`set budget 100`, store)
  expect(outcome.code).toBe(1)
  expect((outcome.body as { error: string }).error).toContain(`no live administrator`)
  expect(calls).toEqual([])
})

Deno.test(`a project setting finds the project by repo and sends its value now as expected`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set lead-limit 4 --project spy4x/seed`, store)).code).toBe(0)
  expect((await run(`set account personal --project seed`, store)).code).toBe(0)
  expect((await run(`set stop CI is red --project seed`, store)).code).toBe(0)
  expect(calls.map(({ name, args }) => [name, ...args.slice(0, 3)])).toEqual([
    [`setLeadLimit`, `seed`, 4, 1],
    [`setProjectAccount`, `seed`, `personal`, `work`],
    [`setProjectStop`, `seed`, `CI is red`, null],
  ])
})

Deno.test(`a load limit or a weight changes only its own key of the values in force`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set finish-cap 3`, store)).code).toBe(0)
  expect((await run(`set weight 5 --project seed`, store)).code).toBe(0)
  expect((await run(`set focus on --project seed`, store)).code).toBe(0)
  const now = settings()
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [{ ...now.loadLimits, finishCap: 3 }, now.loadLimits],
    [{ ...now.priorities, weights: { "ringmaster-next": 3, seed: 5 } }, now.priorities],
    [{ ...now.priorities, focus: [`seed`] }, now.priorities],
  ])
})

Deno.test(`a pause takes its reason and an end ahead; off resumes, a past end is refused`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set pause host busy --until 2026-11-28T08:00:00Z`, store)).code).toBe(0)
  expect((await run(`set pause off`, store)).code).toBe(0)
  expect(calls.map(({ args }) => [args[0], args[1], args[3]])).toEqual([
    [`host busy`, null, new Date(`2026-11-28T08:00:00Z`)],
    [null, null, null],
  ])
  const past = await run(`set pause host busy --until 2026-11-27T08:00:00Z`, store)
  expect(past.body).toMatchObject({ success: false, code: `PAUSE_INVALID` })
  expect(calls.length).toBe(2)
})
