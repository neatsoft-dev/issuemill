import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ProjectChecksBody, Provider } from "@domain/engine"
import { type } from "arktype"
import {
  type EngineSettings,
  main,
  NO_BUDGET,
  SETTINGS,
  settingsAction,
  type SettingsStore,
} from "./cli.ts"

const NOW = new Date(`2026-11-27T20:00:00Z`)
const PERSONAL = `019ac9a0-0000-7000-8000-000000000001`
const WORK = `019ac9a0-0000-7000-8000-000000000002`
const TWIN = `019ac9a0-0000-7000-8000-000000000003`
const TWIN_TOO = `019ac9a0-0000-7000-8000-000000000004`

const settings = (): EngineSettings => ({
  pause: { reason: null, until: null },
  ceiling: 3,
  loadLimits: { pressure: 80 },
  priorities: {
    order: [`ringmaster-next`, `seed`],
    weights: { "ringmaster-next": 3, seed: 1 },
    waitHours: 6,
  },
  signedIn: [`personal`, `work`],
  providers: { personal: Provider.Claude, work: Provider.Claude },
  commands: [{ account: `personal`, command: `claude-as personal` }],
  accountPauses: [],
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
      repo: `acme/ringmaster-next`,
      live: true,
      cloud: false,
      review: true,
      checks: { required: [`ci/woodpecker/pr/ci`], withoutCi: false, merging: true },
      stop: null,
      leadLimit: 2,
      group: { id: PERSONAL, name: `Personal` },
    },
    {
      name: `seed`,
      repo: `spy4x/seed`,
      live: false,
      cloud: false,
      review: false,
      checks: { required: [], withoutCi: true, merging: false },
      stop: null,
      leadLimit: 1,
      group: { id: WORK, name: `Work` },
    },
  ],
  groups: [
    {
      id: PERSONAL,
      name: `Personal`,
      accounts: [`personal`],
      projects: [`ringmaster-next`],
      limitUsd: 150,
      todayUsd: 12.5,
      pause: null,
    },
    {
      id: WORK,
      name: `Work`,
      accounts: [`work`],
      projects: [`seed`],
      limitUsd: 0,
      todayUsd: 0,
      pause: null,
    },
    { id: TWIN, name: `Twin`, accounts: [], projects: [], limitUsd: 0, todayUsd: 0, pause: null },
    {
      id: TWIN_TOO,
      name: `Twin`,
      accounts: [],
      projects: [],
      limitUsd: 0,
      todayUsd: 0,
      pause: null,
    },
  ],
  workstationCpu: {
    settings: { selection: `automatic`, focus: 100, normal: 100, away: 100 },
    configured: false,
    generation: 0,
    status: null,
  },
})

/**
 * A store over {@link settings} that records every set; `limitNow` is the group limit a set finds,
 * `liveByRepoId` the live project stored under each GitHub repository id.
 */
function fakeStore(
  options: {
    owner?: number | null
    limitNow?: number
    state?: EngineSettings
    liveByRepoId?: Record<number, string>
  } = {},
) {
  const calls: { name: string; args: unknown[] }[] = []
  const record = (name: string) => (...args: unknown[]) => {
    calls.push({ name, args })
    return Promise.resolve({ outcome: `set` as const, change: { set: name } })
  }
  const store = {
    owner: () => Promise.resolve(options.owner === undefined ? 1 : options.owner),
    read: () => Promise.resolve(options.state ?? settings()),
    liveProjectOfRepo: (id: number) => Promise.resolve(options.liveByRepoId?.[id] ?? null),
    setPause: record(`setPause`),
    setCeiling: record(`setCeiling`),
    setLoadLimits: record(`setLoadLimits`),
    setPriorities: record(`setPriorities`),
    setProjectLive: record(`setProjectLive`),
    setProjectCloud: record(`setProjectCloud`),
    setProjectReview: record(`setProjectReview`),
    setProjectChecks: record(`setProjectChecks`),
    setProjectStop: record(`setProjectStop`),
    setLeadLimit: record(`setLeadLimit`),
    setAccountCommand: (...args: unknown[]) => {
      calls.push({ name: `setAccountCommand`, args })
      return Promise.resolve({ set: `setAccountCommand` })
    },
    setAccountPause: record(`setAccountPause`),
    setGroupPause: record(`setGroupPause`),
    setGroupLimit: (group: string, value: number, expected: number, ...rest: unknown[]) => {
      calls.push({ name: `setGroupLimit`, args: [group, value, expected, ...rest] })
      const current = options.limitNow ?? expected
      if (current !== expected) return Promise.resolve({ outcome: `changed` as const, current })
      return Promise.resolve({
        outcome: `set` as const,
        change: { group, limitUsd: value, previous: current, todayMicros: 0 },
      })
    },
    createGroup: record(`createGroup`),
    moveAccount: (...args: unknown[]) => {
      calls.push({ name: `moveAccount`, args })
      const outcome = args[0] === `nobody` ? `not_found` : `set`
      return Promise.resolve({ outcome, change: { set: `moveAccount` } })
    },
    moveProject: (...args: unknown[]) => {
      calls.push({ name: `moveProject`, args })
      const outcome = args[0] === `ghost` ? `not_found` : `set`
      return Promise.resolve({ outcome, change: { set: `moveProject` } })
    },
  } as unknown as SettingsStore
  return { store, calls }
}

/** GitHub answering every repository with `id`, or rejecting with `failure`; records each read. */
function fakeGithub(id = 1, failure?: string) {
  const reads: string[] = []
  const github = {
    repoIdentity: (repo: string) => {
      reads.push(repo)
      if (failure) return Promise.reject(new Error(failure))
      return Promise.resolve({ id, name: repo })
    },
  }
  return { github, reads }
}

const run = (line: string, store: SettingsStore, github = fakeGithub().github) =>
  main(line ? line.split(` `) : [], { store, github, now: () => NOW })

Deno.test(`no arguments prints every setting the store reads and exits 0`, async () => {
  const { store, calls } = fakeStore()
  expect(await run(``, store)).toEqual({ code: 0, body: { success: true, output: settings() } })
  expect(calls).toEqual([])
})

Deno.test(`set budget is refused and points to group-limit, since only groups have dollar limits`, async () => {
  const { store, calls } = fakeStore()
  const outcome = await run(`set budget 100`, store)
  expect(outcome).toEqual({ code: 1, body: { success: false, error: NO_BUDGET } })
  expect(NO_BUDGET).toContain(`set group-limit <dollars> --group <name>`)
  expect(calls).toEqual([])
})

Deno.test(`a set calls the setter as the owner with the value just read as expected`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  const outcome = await run(`set group-limit 100 --group Personal`, store)
  expect(outcome).toEqual({
    code: 0,
    body: {
      success: true,
      output: { group: PERSONAL, limitUsd: 100, previous: 150, todayMicros: 0 },
    },
  })
  expect(calls.length).toBe(1)
  const [group, value, expected, actor, now] = calls[0].args as [
    string,
    number,
    number,
    { userId: number; requestId: string },
    Date,
  ]
  expect([group, value, expected, actor.userId, now]).toEqual([PERSONAL, 100, 150, 7, NOW])
  // A version 7 UUID, as every id here.
  expect(actor.requestId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
})

Deno.test(`a limit that changed since the read is refused with the limit now and exit 1`, async () => {
  const { store } = fakeStore({ limitNow: 80 })
  const outcome = await run(`set group-limit 100 --group Personal`, store)
  expect(outcome.code).toBe(1)
  expect(outcome.body).toMatchObject({ success: false, code: `GROUP_LIMIT_CHANGED` })
  expect((outcome.body as { error: string }).error).toContain(`80`)
})

Deno.test(`a value the API's body refuses exits 1 without calling a setter`, async () => {
  for (const value of [`abc`, `1.5`, `-1`, `2147483648`]) {
    const { store, calls } = fakeStore()
    const outcome = await run(`set group-limit ${value} --group Personal`, store)
    expect(outcome.code).toBe(1)
    expect(outcome.body).toMatchObject({ success: false, code: `GROUP_LIMIT_INVALID` })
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
    [`set ceiling 2 --project seed`, `ceiling takes no --project`],
    [`set lead-limit 2`, `lead-limit needs --project`],
    [`set lead-limit 2 --project nope`, `unknown project "nope"; one of: ringmaster-next, seed`],
    [
      `set ceiling 2 --until 2026-11-28T08:00:00Z`,
      `only pause, account-pause and group-pause take --until`,
    ],
    [`set ceiling 2 --force`, `unknown flag --force`],
    [`set lead-limit 2 --project --group x`, `--project takes a value`],
    [`set pause busy --until --project`, `--until takes a value`],
    [`set group-limit 2 --group --force`, `--group takes a value`],
    [`set account-pause busy --account --force`, `--account takes a value`],
    [`set ceiling`, `usage: engine:settings`],
    [`ceiling 2`, `usage: engine:settings`],
  ]
  for (const [line, error] of cases) {
    const { store, calls } = fakeStore()
    const outcome = await run(line, store)
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
})

Deno.test(`on and off are read in any letter case by every setting that takes them`, async () => {
  for (const off of [`off`, `Off`, `OFF`]) {
    const { store, calls } = fakeStore()
    const lines = [
      `set pause ${off}`,
      `set stop ${off} --project seed`,
      `set account-pause ${off} --account work`,
      `set command ${off} --account work`,
      `set checks ${off} --project seed`,
      `set live ${off} --project seed`,
      `set cloud ${off} --project seed`,
      `set review ${off} --project seed`,
      `set merge-on-green ${off} --project seed`,
      `set merge-without-ci ${off} --project seed`,
    ]
    for (const line of lines) {
      expect({ line, code: (await run(line, store)).code }).toEqual({ line, code: 0 })
    }
    expect(calls.map(({ name, args }) => [name, args[name === `setPause` ? 0 : 1]])).toEqual([
      [`setPause`, null],
      [`setProjectStop`, null],
      [`setAccountPause`, null],
      [`setAccountCommand`, null],
      [`setProjectChecks`, { required: [] }],
      [`setProjectLive`, false],
      [`setProjectCloud`, false],
      [`setProjectReview`, false],
      [`setProjectChecks`, { merging: false }],
      [`setProjectChecks`, { withoutCi: false }],
    ])
  }
  const { store, calls } = fakeStore()
  await run(`set review On --project seed`, store)
  await run(`set live ON --project seed`, store)
  await run(`set cloud ON --project seed`, store)
  expect(calls.map(({ args }) => args[1])).toEqual([true, true, true])
})

Deno.test(`a reason that only holds the word off, or starts with one dash, is still a reason`, async () => {
  for (const reason of [`Off for lunch`, `cut off`, `-off`]) {
    const { store, calls } = fakeStore()
    expect((await run(`set pause ${reason}`, store)).code).toBe(0)
    expect((await run(`set stop ${reason} --project seed`, store)).code).toBe(0)
    expect((await run(`set account-pause ${reason} --account work`, store)).code).toBe(0)
    expect(calls.map(({ name, args }) => args[name === `setPause` ? 0 : 1]))
      .toEqual([reason, reason, reason])
  }
})

Deno.test(`a flag's value and a group's name may start with one dash`, () => {
  expect(settingsAction([`set`, `lead-limit`, `2`, `--project`, `-x`]))
    .toMatchObject({ set: { project: `-x` } })
  expect(settingsAction([`group`, `create`, `-x`])).toEqual({ create: `-x` })
})

Deno.test(`a set with no live administrator to act as exits 1 unwritten`, async () => {
  const { store, calls } = fakeStore({ owner: null })
  const outcome = await run(`set ceiling 2`, store)
  expect(outcome.code).toBe(1)
  expect((outcome.body as { error: string }).error).toContain(`no live administrator`)
  expect(calls).toEqual([])
})

Deno.test(`a project setting finds the project by repo and sends its value now as expected`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set lead-limit 4 --project spy4x/seed`, store)).code).toBe(0)
  expect((await run(`set stop CI is red --project seed`, store)).code).toBe(0)
  expect(calls.map(({ name, args }) => [name, ...args.slice(0, 3)])).toEqual([
    [`setLeadLimit`, `seed`, 4, 1],
    [`setProjectStop`, `seed`, `CI is red`, null],
  ])
})

Deno.test(`set account is refused as an unknown setting`, async () => {
  const { store, calls } = fakeStore()
  const outcome = await run(`set account personal --project seed`, store)
  expect(outcome.code).toBe(1)
  expect((outcome.body as { error: string }).error).toContain(`unknown setting "account"`)
  expect(calls).toEqual([])
})

Deno.test(`checks sends only a project's required checks, comma-separated`, async () => {
  const { store, calls } = fakeStore()
  const line = `set checks ci/circleci: test-linux, ci --project acme/ringmaster-next`
  expect((await run(line, store)).code).toBe(0)
  expect((await run(`set checks off --project seed`, store)).code).toBe(0)
  expect(calls.map(({ name, args }) => [name, ...args.slice(0, 2)])).toEqual([
    [`setProjectChecks`, `ringmaster-next`, { required: [`ci/circleci: test-linux`, `ci`] }],
    [`setProjectChecks`, `seed`, { required: [] }],
  ])
})

Deno.test(`merge-without-ci sends only a project's CI switch`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set merge-without-ci on --project ringmaster-next`, store)).code).toBe(0)
  expect(calls[0].args.slice(0, 2)).toEqual([`ringmaster-next`, { withoutCi: true }])
})

Deno.test(`merge-on-green sends only a project's merging switch`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set merge-on-green on --project seed`, store)).code).toBe(0)
  expect((await run(`set merge-on-green off --project ringmaster-next`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { merging: true }],
    [`ringmaster-next`, { merging: false }],
  ])
})

Deno.test(`review switches a project's daily review as the owner`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`set review on --project spy4x/seed`, store)).code).toBe(0)
  expect((await run(`set review off --project seed`, store)).code).toBe(0)
  const actor = { userId: 7, requestId: expect.any(String) }
  expect(calls).toEqual([
    { name: `setProjectReview`, args: [`seed`, true, actor] },
    { name: `setProjectReview`, args: [`seed`, false, actor] },
  ])
})

Deno.test(`a review value that is not on or off exits 1 without calling a setter`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set review maybe --project seed`, store)).body).toMatchObject({
    success: false,
    code: `PROJECT_REVIEW_INVALID`,
  })
  expect(calls).toEqual([])
})

Deno.test(`a review set of a project its setter does not find exits 1`, async () => {
  const { store } = fakeStore()
  store.setProjectReview = () => Promise.resolve({ outcome: `not_found` })
  expect(await run(`set review on --project seed`, store)).toMatchObject({
    code: 1,
    body: { success: false, code: `PROJECT_NOT_FOUND` },
  })
})

Deno.test(`a check rule the API's body refuses exits 1 without calling a setter`, async () => {
  for (
    const line of [
      `set merge-without-ci maybe --project seed`,
      `set merge-on-green maybe --project seed`,
      `set checks ci,,browser --project seed`,
      `set checks ${`x`.repeat(201)} --project seed`,
      `set checks ${Array.from({ length: 21 }, (_, n) => `c${n}`).join(`,`)} --project seed`,
    ]
  ) {
    const { store, calls } = fakeStore()
    expect((await run(line, store)).body, line.slice(0, 40)).toMatchObject({
      success: false,
      code: `PROJECT_CHECKS_INVALID`,
    })
    expect(calls).toEqual([])
  }
})

Deno.test(`the CPU limit is set over the one in force, and a weight changes only its own key`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set load-pressure 70`, store)).code).toBe(0)
  expect((await run(`set weight 5 --project seed`, store)).code).toBe(0)
  const now = settings()
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [{ pressure: 70 }, now.loadLimits],
    [{ ...now.priorities, weights: { "ringmaster-next": 3, seed: 5 } }, now.priorities],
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

Deno.test(`group-limit sets the named group's limit with its limit now as expected`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`set group-limit 200 --group Personal`, store)).code).toBe(0)
  expect((await run(`set group-limit 0 --group ${WORK}`, store)).code).toBe(0)
  expect(
    calls.map(({ args }) => [args[0], args[1], args[2], (args[3] as { userId: number }).userId]),
  )
    .toEqual([[PERSONAL, 200, 150, 7], [WORK, 0, 0, 7]])
})

Deno.test(`group-limit has no business maximum: 3000 and the INT4 column's largest value are set`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`set group-limit 3000 --group Personal`, store)).code).toBe(0)
  expect((await run(`set group-limit 2147483647 --group Personal`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args[1])).toEqual([3000, 2147483647])
})

Deno.test(`group-limit without a group, of an unknown or ambiguous one, or a bad value exits 1 unwritten`, async () => {
  const cases: [string, string][] = [
    [`set group-limit 200`, `group-limit needs --group`],
    [`set ceiling 2 --group Personal`, `ceiling takes no --group`],
    [
      `set group-limit 200 --group Nope`,
      `unknown group "Nope"; one of: Personal, Work, Twin, Twin`,
    ],
    [`set group-limit 200 --group Twin`, `2 groups are called "Twin"`],
    [`set group-limit off --group Personal`, `Choose a group and a whole number`],
    [`set group-limit 2147483648 --group Personal`, `Choose a group and a whole number`],
  ]
  for (const [line, error] of cases) {
    const { store, calls } = fakeStore()
    const outcome = await run(line, store)
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
})

Deno.test(`group create makes the group the words name, owned by the owner`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`group create  Client work `, store)).code).toBe(0)
  const [name, owner, requestId] = calls[0].args as [string, number, string]
  expect([calls.length, name, owner]).toEqual([1, `Client work`, 7])
  expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/)
})

Deno.test(`group move-project moves the project into the named group with expected id`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`group move-project seed Personal`, store)).code).toBe(0)
  const [project, group, expected, actor] = calls[0].args as [
    string,
    string,
    string | null,
    { userId: number },
  ]
  expect([calls.length, project, group, expected, actor.userId]).toEqual([
    1,
    `seed`,
    PERSONAL,
    WORK,
    7,
  ])
})

Deno.test(`group move-project refuses an unknown project or group and alias`, async () => {
  const { store, calls } = fakeStore()
  const badProject = await run(`group move-project ghost Personal`, store)
  expect(badProject.code).toBe(1)
  expect((badProject.body as { error: string }).error).toContain(`unknown project "ghost"`)
  const badGroup = await run(`group move-project seed Nope`, store)
  expect(badGroup.code).toBe(1)
  expect((badGroup.body as { error: string }).error).toContain(`unknown group "Nope"`)
  expect(calls).toEqual([])
  const twin = fakeStore(TWINS)
  const alias = await run(
    `group move-project spy4x/seed Personal`,
    twin.store,
    fakeGithub(7).github,
  )
  expect(alias).toEqual({ code: 1, body: { success: false, error: ALIAS_REFUSAL } })
  expect(twin.calls).toEqual([])
})

Deno.test(`group move-account moves the account into the named group as the owner`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  expect((await run(`group move-account work Personal`, store)).code).toBe(0)
  const [account, group, actor] = calls[0].args as [string, string, { userId: number }]
  expect([calls.length, account, group, actor.userId]).toEqual([1, `work`, PERSONAL, 7])
})

Deno.test(`a group command with a missing word, no owner, or an unknown account or group exits 1`, async () => {
  const cases: [string, string, { owner?: null }][] = [
    [`group create`, `usage: engine:settings`, {}],
    [`group move-account work`, `usage: engine:settings`, {}],
    [`group move-project seed`, `usage: engine:settings`, {}],
    [`group rename Personal Home`, `usage: engine:settings`, {}],
    [`group create --help`, `unknown flag --help`, {}],
    [`group create Client --force`, `unknown flag --force`, {}],
    [`group move-account --force Personal`, `unknown flag --force`, {}],
    [`group move-account work --group Personal`, `unknown flag --group`, {}],
    [`group create Home`, `no live administrator`, { owner: null }],
    [`group move-account work Personal`, `no live administrator`, { owner: null }],
    [`group move-account work Nope`, `unknown group "Nope"`, {}],
  ]
  for (const [line, error, options] of cases) {
    const { store, calls } = fakeStore(options)
    const outcome = await run(line, store)
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
  const { store } = fakeStore()
  const unknown = await run(`group move-account nobody Personal`, store)
  expect(unknown.code).toBe(1)
  expect((unknown.body as { error: string }).error).toContain(`unknown account "nobody"`)
})

Deno.test(`command sets a signed-in account's command, its words joined by single spaces, as the owner`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  const outcome = await main([`set`, `command`, `claude-as`, `work`, `--account`, `work`], {
    store,
    github: fakeGithub().github,
    now: () => NOW,
  })
  expect(outcome).toEqual({
    code: 0,
    body: { success: true, output: { set: `setAccountCommand` } },
  })
  const [account, value, actor] = calls[0].args as [string, string, { userId: number }]
  expect([calls.length, account, value, actor.userId]).toEqual([1, `work`, `claude-as work`, 7])
})

Deno.test(`command of a non-Claude account exits 1 with nothing saved, whether it sets or clears`, async () => {
  for (const value of [`claude-as codex`, `off`]) {
    const { store, calls } = fakeStore({
      state: {
        ...settings(),
        signedIn: [`codex`, `work`],
        providers: { codex: Provider.Codex, work: Provider.Claude },
      },
    })
    const outcome = await main([`set`, `command`, ...value.split(` `), `--account`, `codex`], {
      store,
      github: fakeGithub().github,
      now: () => NOW,
    })
    expect(outcome.code).toBe(1)
    const { error } = outcome.body as { error: string }
    expect(error).toContain(`only for Claude Code accounts`)
    expect(error).toContain(`nothing was saved`)
    expect(calls).toEqual([])
  }
})

Deno.test(`command off clears an account's command, so the engine derives the named command`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set command off --account personal`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([[`personal`, null]])
})

Deno.test(`a command with a control character, of an account not signed in, or without --account exits 1 unwritten`, async () => {
  const cases: [string[], string][] = [
    [[`set`, `command`, `claude\u0000`, `--account`, `work`], `command: `],
    [[`set`, `command`, `claude-as\twork`, `--account`, `work`], `command: `],
    [[`set`, `command`, `claude`, `--account`, `work`], `command: `],
    [[`set`, `command`, `claude-as other`, `--account`, `work`], `command: `],
    [[`set`, `command`, `claude-as work --setup`, `--account`, `work`], `command: `],
    [[`set`, `command`, `  `, `--account`, `work`], `command: `],
    [[`set`, `command`, `x`.repeat(201), `--account`, `work`], `command: `],
    [[`set`, `command`, `claude-as`, `--account`, `nobody`], `no sign-in on this machine`],
    [[`set`, `command`, `claude-as`, `--account`, `Bad!`], `no sign-in on this machine`],
    [[`set`, `command`, `claude-as`], `command needs --account`],
    [
      [`set`, `command`, `claude-as`, `--account`, `work`, `--project`, `seed`],
      `takes no --project`,
    ],
    [[`set`, `ceiling`, `2`, `--account`, `work`], `ceiling takes no --account`],
  ]
  for (const [args, error] of cases) {
    const { store, calls } = fakeStore()
    const outcome = await main(args, { store, github: fakeGithub().github, now: () => NOW })
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
})

/** The settings with `personal` paused, which has also lost its sign-in. */
const pausedSettings = (): EngineSettings => ({
  ...settings(),
  signedIn: [`work`],
  accountPauses: [{ account: `personal`, reason: `saving quota`, until: null }],
})

// spy4x/issuemill#2125: the owner keeps an account's quota for manual work.
Deno.test(`account-pause pauses a signed-in account as the owner, with or without an end, and off resumes`, async () => {
  const { store, calls } = fakeStore({ owner: 7 })
  const until = `2026-11-28T08:00:00Z`
  expect((await run(`set account-pause saving quota --account work`, store)).code).toBe(0)
  expect(
    (await run(`set account-pause saving quota --account work --until ${until}`, store)).code,
  ).toBe(0)
  expect((await run(`set account-pause off --account work`, store)).code).toBe(0)
  const actor = { userId: 7, requestId: expect.any(String) }
  expect(calls).toEqual([
    { name: `setAccountPause`, args: [`work`, `saving quota`, null, actor, null, NOW] },
    { name: `setAccountPause`, args: [`work`, `saving quota`, null, actor, new Date(until), NOW] },
    { name: `setAccountPause`, args: [`work`, null, null, actor, null, NOW] },
  ])
})

Deno.test(`account-pause resumes a paused account that lost its sign-in, with its reason as expected`, async () => {
  const { store, calls } = fakeStore({ state: pausedSettings() })
  expect((await run(`set account-pause off --account personal`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args.slice(0, 3))).toEqual([
    [`personal`, null, { reason: `saving quota`, until: null }],
  ])
})

// spy4x/issuemill#2222: the server compares the end too, so the CLI sends the one it read.
Deno.test(`pause off over a timed pause expects the reason and the end it read`, async () => {
  const until = `2026-11-28T08:00:00.000Z`
  const state = { ...settings(), pause: { reason: `busy`, until } }
  const { store, calls } = fakeStore({ state })
  expect((await run(`set pause off`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args[1])).toEqual([{ reason: `busy`, until: new Date(until) }])
})

Deno.test(`account-pause off over a timed pause expects the reason and the end it read`, async () => {
  const until = `2026-11-28T08:00:00.000Z`
  const state = { ...settings(), accountPauses: [{ account: `work`, reason: `busy`, until }] }
  const { store, calls } = fakeStore({ state })
  expect((await run(`set account-pause off --account work`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args[2])).toEqual([{ reason: `busy`, until: new Date(until) }])
})

Deno.test(`account-pause with a bad reason or end, off with an end, or an unknown or missing account exits 1 unwritten`, async () => {
  const set = (value: string, ...flags: string[]) => [`set`, `account-pause`, value, ...flags]
  const work = [`--account`, `work`]
  const cases: [string[], string][] = [
    [set(`x`, ...work, `--until`, `2026-11-27T20:00:00Z`), `nothing was saved`],
    [set(`x`, ...work, `--until`, `2027-11-28T20:00:01Z`), `nothing was saved`],
    [set(`x`, ...work, `--until`, `2026-11-28`), `nothing was saved`],
    [set(`off`, ...work, `--until`, `2026-11-28T08:00:00Z`), `nothing was saved`],
    [set(`  `, ...work), `1 to 300 characters`],
    [set(`x`.repeat(301), ...work), `1 to 300 characters`],
    [set(`x`, `--account`, `nobody`), `no sign-in on this machine`],
    [set(`x`), `account-pause needs --account`],
  ]
  for (const [args, error] of cases) {
    const { store, calls } = fakeStore()
    const outcome = await main(args, { store, github: fakeGithub().github, now: () => NOW })
    expect(outcome.code).toBe(1)
    expect((outcome.body as { error: string }).error).toContain(error)
    expect(calls).toEqual([])
  }
  const { store, calls } = fakeStore()
  const longest = set(`x`, ...work, `--until`, `2027-11-28T20:00:00Z`)
  expect((await main(longest, { store, github: fakeGithub().github, now: () => NOW })).code).toBe(0)
  expect(calls.length).toBe(1)
})

Deno.test(`account-pause that changed since the read exits 1 with the account's state now`, async () => {
  const outcomeNow = async (current: string | null) => {
    const { store } = fakeStore()
    store.setAccountPause = () => Promise.resolve({ outcome: `changed`, current })
    const outcome = await run(`set account-pause x --account work`, store)
    expect(outcome.code).toBe(1)
    return (outcome.body as { error: string }).error
  }
  expect(await outcomeNow(`saving quota`)).toContain(`now paused: saving quota`)
  expect(await outcomeNow(null)).toContain(`now not paused`)
})

Deno.test(`account-pause that returns not_found exits 1 with a refusal`, async () => {
  const { store } = fakeStore()
  store.setAccountPause = () => Promise.resolve({ outcome: `not_found` })
  const outcome = await run(`set account-pause x --account work`, store)
  expect(outcome.code).toBe(1)
  expect((outcome.body as { error: string }).error).toContain(`work was not found`)
})

/** A value each per-project setting takes. */
const PROJECT_VALUES: Record<string, string> = {
  live: `on`,
  cloud: `on`,
  review: `on`,
  checks: `test`,
  "merge-without-ci": `on`,
  "merge-on-green": `on`,
  "merge-all": `on`,
  "manual-only": `on`,
  "restart-main": `on`,
  "reserve-files": `on`,
  "approval-checks": `test`,
  "trunk-check": `trunk:check`,
  stop: `broken`,
  "lead-limit": `1`,
  weight: `2`,
}

/** `seed` is shadow, and GitHub knows its repository by the id `ringmaster-next` is live under. */
const TWINS = { liveByRepoId: { 7: `ringmaster-next` } }

const ALIAS_REFUSAL = `spy4x/seed runs as "ringmaster-next"; use --project ringmaster-next; ` +
  `nothing was saved`

Deno.test(`every per-project setting through an alias of a live project is refused and writes nothing`, async () => {
  expect(Object.keys(PROJECT_VALUES).sort()).toEqual(
    Object.keys(SETTINGS).filter((name) => SETTINGS[name].perProject).sort(),
  )
  for (const [name, value] of Object.entries(PROJECT_VALUES)) {
    for (const project of [`seed`, `spy4x/seed`]) {
      const { store, calls } = fakeStore(TWINS)
      const { github, reads } = fakeGithub(7)
      const outcome = await run(`set ${name} ${value} --project ${project}`, store, github)
      expect(outcome).toEqual({ code: 1, body: { success: false, error: ALIAS_REFUSAL } })
      expect(reads).toEqual([`spy4x/seed`])
      expect(calls).toEqual([])
    }
  }
})

Deno.test(`a set on a shadow project is refused and writes nothing when GitHub cannot be asked`, async () => {
  const { store, calls } = fakeStore(TWINS)
  const { github } = fakeGithub(7, `gh: HTTP 502`)
  expect(await run(`set checks test --project seed`, store, github)).toEqual({
    code: 1,
    body: {
      success: false,
      error: `GitHub could not be asked whether spy4x/seed is another name of a live project: ` +
        `gh: HTTP 502; nothing was saved`,
    },
  })
  expect(calls).toEqual([])
})

Deno.test(`a shadow project with a repository of its own is set`, async () => {
  const { store, calls } = fakeStore(TWINS)
  const { github, reads } = fakeGithub(8)
  expect((await run(`set checks test --project seed`, store, github)).code).toBe(0)
  expect(reads).toEqual([`spy4x/seed`])
  expect(calls.map(({ name }) => name)).toEqual([`setProjectChecks`])
})

Deno.test(`GitHub is not asked for a live project, a project with no repository, or with no live twin possible`, async () => {
  const noRepo = settings()
  noRepo.projects[1].repo = null
  const allShadow = settings()
  allShadow.projects[0].live = false
  const cases: [string, EngineSettings][] = [
    [`set checks test --project ringmaster-next`, settings()],
    [`set checks test --project seed`, noRepo],
    [`set checks test --project seed`, allShadow],
    [`set ceiling 2`, settings()],
    [``, settings()],
  ]
  for (const [line, state] of cases) {
    const { store } = fakeStore({ ...TWINS, state })
    const { github, reads } = fakeGithub(7, `must not be asked`)
    expect((await run(line, store, github)).code).toBe(0)
    expect(reads).toEqual([])
  }
})

Deno.test(`manual-only accepts only on and off for the named project`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set manual-only on --project seed`, store)).code).toBe(0)
  expect((await run(`set manual-only off --project seed`, store)).code).toBe(0)
  expect((await run(`set manual-only maybe --project seed`, store)).code).toBe(1)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { manualOnly: true }],
    [`seed`, { manualOnly: false }],
  ])
})

Deno.test(`merge-all only changes the named project's merge pace`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set merge-all on --project seed`, store)).code).toBe(0)
  expect((await run(`set merge-all off --project seed`, store)).code).toBe(0)
  expect((await run(`set merge-all maybe --project seed`, store)).code).toBe(1)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { mergeAll: true }],
    [`seed`, { mergeAll: false }],
  ])
})

Deno.test(`restart-main accepts only on and off for the named project`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set restart-main on --project seed`, store)).code).toBe(0)
  expect((await run(`set restart-main off --project seed`, store)).code).toBe(0)
  expect((await run(`set restart-main maybe --project seed`, store)).code).toBe(1)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { restartMain: true }],
    [`seed`, { restartMain: false }],
  ])
})

Deno.test(`reserve-files accepts only on and off for the named project`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set reserve-files on --project seed`, store)).code).toBe(0)
  expect((await run(`set reserve-files off --project seed`, store)).code).toBe(0)
  expect((await run(`set reserve-files maybe --project seed`, store)).code).toBe(1)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { reserveFiles: true }],
    [`seed`, { reserveFiles: false }],
  ])
})

Deno.test(`group-pause pauses with or without --until, resumes with off, and refuses invalid or ambiguous input`, async () => {
  const until = `2026-11-28T09:00:00Z`
  const pausedState = settings()
  pausedState.groups[0].pause = { reason: `Evening break`, until }

  const { store, calls } = fakeStore()
  expect((await run(`set group-pause Evening break --group Personal`, store)).code).toBe(0)
  expect(
    (await run(`set group-pause Evening break --group Personal --until ${until}`, store)).code,
  ).toBe(0)
  expect(
    (await run(`set group-pause off --group Personal`, fakeStore({ state: pausedState }).store))
      .code,
  ).toBe(0)
  expect(calls.map(({ name, args }) => [name, args[0], args[1], args[2], args[4]])).toEqual([
    [`setGroupPause`, PERSONAL, `Evening break`, null, null],
    [`setGroupPause`, PERSONAL, `Evening break`, null, new Date(until)],
  ])

  expect(
    (await main([`set`, `group-pause`, `   `, `--group`, `Personal`], {
      store: fakeStore().store,
      github: { repoIdentity: () => Promise.reject(new Error(`unused`)) },
      now: () => NOW,
    })).code,
  ).toBe(1)

  for (
    const bad of [
      `set group-pause off --group Personal --until ${until}`,
      `set group-pause break --group Personal --until 2026-11-27T19:00:00Z`,
      `set group-pause break --group Missing`,
      `set group-pause break --group Twin`,
      `set group-pause break`,
    ]
  ) {
    const attempt = await run(bad, fakeStore().store)
    expect(attempt.code, bad).toBe(1)
  }

  const stale = fakeStore({ state: pausedState }).store
  stale.setGroupPause = () => Promise.resolve({ outcome: `changed`, current: `Other reason` })
  const conflict = await run(`set group-pause off --group Personal`, stale)
  expect(conflict.code).toBe(1)
  expect(conflict.body).toMatchObject({ success: false })
})

Deno.test(`cloud setting toggles on and off, reports unchanged, and refuses invalid values or unknown projects`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set cloud on --project seed`, store)).code).toBe(0)
  expect((await run(`set cloud off --project seed`, store)).code).toBe(0)
  expect(calls.map(({ name, args }) => [name, args[0], args[1]])).toEqual([
    [`setProjectCloud`, `seed`, true],
    [`setProjectCloud`, `seed`, false],
  ])

  const invalid = await run(`set cloud maybe --project seed`, fakeStore().store)
  expect(invalid).toEqual({
    code: 1,
    body: {
      success: false,
      error: `cloud: Turn Cloud on or off. Nothing was saved.`,
      code: `PROJECT_CLOUD_INVALID`,
    },
  })

  const missing = fakeStore().store
  missing.setProjectCloud = () => Promise.resolve({ outcome: `not_found` })
  expect(await run(`set cloud on --project seed`, missing)).toEqual({
    code: 1,
    body: {
      success: false,
      error: `cloud: Project not found`,
      code: `PROJECT_NOT_FOUND`,
    },
  })

  const unchanged = fakeStore().store
  unchanged.setProjectCloud = () =>
    Promise.resolve({ outcome: `unchanged`, change: { name: `seed`, cloud: true, previous: true } })
  expect(await run(`set cloud on --project seed`, unchanged)).toEqual({
    code: 0,
    body: {
      success: true,
      output: { name: `seed`, cloud: true, previous: true },
    },
  })
})

Deno.test(`#3271 approval-checks replaces the named project's list, and off clears it`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set approval-checks change-approval,legal --project seed`, store)).code).toBe(
    0,
  )
  expect((await run(`set approval-checks off --project seed`, store)).code).toBe(0)
  expect((await run(`set approval-checks a,, --project seed`, store)).code).toBe(1)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { approvals: [`change-approval`, `legal`] }],
    [`seed`, { approvals: [] }],
  ])
})

Deno.test(`trunk-check stores a valid task name, off or OFF clears it, and unknown project fails`, async () => {
  const { store, calls } = fakeStore()
  expect((await run(`set trunk-check trunk:check --project seed`, store)).code).toBe(0)
  expect((await run(`set trunk-check off --project seed`, store)).code).toBe(0)
  expect((await run(`set trunk-check OFF --project seed`, store)).code).toBe(0)
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { trunkCheck: `trunk:check` }],
    [`seed`, { trunkCheck: null }],
    [`seed`, { trunkCheck: null }],
  ])

  const missing = fakeStore()
  missing.store.setProjectChecks = () => Promise.resolve({ outcome: `not_found` })
  const notFound = await run(`set trunk-check trunk:check --project seed`, missing.store)
  expect(notFound).toEqual({
    code: 1,
    body: {
      success: false,
      error: `trunk-check: Project not found`,
      code: `PROJECT_NOT_FOUND`,
    },
  })
})

Deno.test(`trunk-check accepts boundary valid names and refuses invalid ones without writing`, async () => {
  const { store, calls } = fakeStore()
  const maxName = `a`.repeat(64)
  for (const valid of [`a`, maxName, `trunk:check_1.0-rc`]) {
    expect((await run(`set trunk-check ${valid} --project seed`, store)).code, valid).toBe(0)
  }
  expect(calls.map(({ args }) => args.slice(0, 2))).toEqual([
    [`seed`, { trunkCheck: `a` }],
    [`seed`, { trunkCheck: maxName }],
    [`seed`, { trunkCheck: `trunk:check_1.0-rc` }],
  ])

  const rejected = fakeStore()
  const now = () => NOW
  const { github } = fakeGithub(8)
  for (
    const bad of [
      ``,
      `-opt`,
      `a b`,
      `a/b`,
      `a`.repeat(65),
      `a\nb`,
      `a\x00b`,
    ]
  ) {
    const outcome = await main([`set`, `trunk-check`, bad, `--project`, `seed`], {
      store: rejected.store,
      github,
      now,
    })
    expect(outcome.code, JSON.stringify(bad)).toBe(1)
    expect(outcome.body, JSON.stringify(bad)).toMatchObject({
      success: false,
      code: `PROJECT_CHECKS_INVALID`,
    })
  }
  expect(rejected.calls).toEqual([])
})

Deno.test(`ProjectChecksBody rejects trunkCheck because it is CLI-only`, () => {
  const parsed = ProjectChecksBody({
    required: [],
    withoutCi: false,
    merging: false,
    trunkCheck: `trunk:check`,
  })
  expect(parsed).toBeInstanceOf(type.errors)
})
