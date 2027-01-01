import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { type OfferedAccount, Provider } from "@domain/engine"
import type { UsageReading } from "@server/engine-runs/+lib.ts"
import { dispatch } from "./dispatcher.ts"
import { DiagnosticError } from "./failure.ts"
import {
  type AccountExec,
  accountsRecorder,
  PING_ARGS,
  readAccountUsage,
  USAGE_READ_EVERY_MS,
  USAGE_READ_TIMEOUT_MS,
  USAGE_RETRIES,
  USAGE_RETRY_MS,
  type UsageAccount,
  usagePoll,
  usageRefresher,
} from "./usage-reader.ts"

/** The `rate_limit_event` line `claude-as personal` printed on 2026-12-15 (Claude Code 2.1.346). */
const RATE_LIMIT_EVENT =
  `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1797361200,"rateLimitType":"seven_day","unifiedWindows":{"seven_day":{"utilization":0.21,"resetsAt":1797361200,"status":"allowed"}}}}`
/** The ping's stream around that event: its start, the answer and the result. */
const PING_OUTPUT = [
  `{"type":"system","subtype":"init","model":"claude-haiku-4-5"}`,
  RATE_LIMIT_EVENT,
  `{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"OK"}]}}`,
  `{"type":"result","subtype":"success","total_cost_usd":0.001}`,
  ``,
].join(`\n`)
const WEEKLY_RESETS_AT = new Date(1797361200 * 1000)
const WEEKLY: UsageReading = { session: null, weekly: { percent: 21, resetsAt: WEEKLY_RESETS_AT } }

const PERSONAL: UsageAccount = { account: `personal`, command: [`claude-as`, `personal`] }
const NEATSOFT: UsageAccount = { account: `neatsoft`, command: null }

const NOW = new Date(`2026-12-15T05:00:00.000Z`)
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const OLD = ago(60 * 60_000)
const NOT_READ = `dispatcher: usage not refreshed:`
const at = (ms: number) => new Date(NOW.getTime() + ms)
const PRIVATE = `private-value-1801`
/** A new error with {@link PRIVATE} in its message, name, code and cause. */
const secret = () =>
  Object.assign(new Error(PRIVATE, { cause: new Error(PRIVATE) }), {
    name: PRIVATE,
    code: PRIVATE,
  })

const ran = (stdout: string, code = 0, stderr = ``): RunCommandResult => ({
  success: code === 0,
  code,
  stdout,
  stderr,
})

/**
 * A ping killed by its timeout: `AbortSignal.timeout` is stubbed to fire at once, and the run
 * waits for that signal and resolves as `runCommand` does after an abort.
 */
const timedOut: AccountExec = (_account, _argv, { signal }) =>
  new Promise((resolve) =>
    signal.addEventListener(`abort`, () => resolve({ ...ran(``, 143), signal: `SIGTERM` }))
  )

/** Runs `body` with every `AbortSignal.timeout` firing on the next macrotask. */
async function withInstantTimeout(body: () => Promise<void>) {
  const timeout = stub(AbortSignal, `timeout`, () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 0)
    return controller.signal
  })
  try {
    await body()
  } finally {
    timeout.restore()
  }
}

type Row = { reading: UsageReading; readAt: Date }

interface World {
  /** The Claude accounts of the live projects; `personal` alone by default. */
  accounts?: UsageAccount[]
  /** The stored readings by account. */
  rows?: Record<string, Row>
  run?: AccountExec
  failSave?: boolean
  failLive?: boolean
  /** Whether the accounts are Antigravity logins, each due a read. */
  agy?: boolean
}

/** A refresher on an in-memory store of readings by account, with a clock the test moves. */
function world({ accounts = [PERSONAL], rows = {}, run, failSave, failLive, agy }: World = {}) {
  const state = {
    now: NOW,
    accounts,
    rows: { ...rows },
    calls: [] as { account: string; argv: string[] }[],
    saves: 0,
    previous: undefined as Date | null | undefined,
  }
  const refresh = usageRefresher({
    run: (account, argv, options) => {
      state.calls.push({ account: account.account, argv })
      return run ? run(account, argv, options) : Promise.resolve(ran(PING_OUTPUT))
    },
    store: {
      agyFresh: () => {
        if (agy) return Promise.resolve(false)
        throw new Error(`unexpected Antigravity read`)
      },
      saveAgy: () => {
        throw new Error(`unexpected Antigravity write`)
      },
      accounts: () => failLive ? Promise.reject(secret()) : Promise.resolve(state.accounts),
      readAt: (account) => Promise.resolve(state.rows[account]?.readAt ?? null),
      save: (account, reading, readAt, previous) => {
        if (failSave) return Promise.reject(secret())
        state.previous = previous
        state.saves++
        state.rows[account] = { reading, readAt }
        return Promise.resolve()
      },
    },
    now: () => state.now,
  })
  return { state, refresh }
}

/** One poll of the real loop around `refresh`: what it logged and whether it read the signals. */
async function poll(refresh: () => Promise<void>) {
  const controller = new AbortController()
  const log: string[] = []
  let polled = false
  await dispatch({
    refreshUsage: refresh,
    read: () => {
      polled = true
      return Promise.resolve({ leads: [], settings: `s`, free: false })
    },
    pass: () => Promise.resolve(),
    now: () => 0,
    sleep: () => {
      controller.abort()
      return Promise.resolve()
    },
    log: (text) => log.push(text),
  }, controller.signal)
  return { log, polled }
}

const read = (stdout: string, code = 0, stderr = ``) =>
  readAccountUsage(() => Promise.resolve(ran(stdout, code, stderr)), PERSONAL)

Deno.test(`a real ping's rate_limit_event reads as the weekly percent with its reset`, async () => {
  expect(await read(PING_OUTPUT)).toEqual({ success: true, output: WEEKLY })
})

Deno.test(`a ping that shows the five-hour window too reads the session as well`, async () => {
  const both =
    `{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.4,"resetsAt":1797300000},"seven_day":{"utilization":0.21,"resetsAt":1797361200}}}}`
  expect(await read(both)).toEqual({
    success: true,
    output: { ...WEEKLY, session: { percent: 40, resetsAt: new Date(1797300000 * 1000) } },
  })
})

Deno.test(`a ping runs the account's command with the one-turn haiku arguments, under a 60-second timeout`, async () => {
  const timeouts: number[] = []
  const signal = new AbortController().signal
  const timeout = stub(AbortSignal, `timeout`, (ms: number) => {
    timeouts.push(ms)
    return signal
  })
  try {
    const seen: { account: UsageAccount; argv: string[]; options: object }[] = []
    const run: AccountExec = (account, argv, options) => {
      seen.push({ account, argv, options })
      return Promise.resolve(ran(PING_OUTPUT))
    }
    await readAccountUsage(run, PERSONAL)
    await readAccountUsage(run, NEATSOFT)
    const ping = [
      `-p`,
      `Reply with OK.`,
      `--model`,
      `haiku`,
      `--output-format`,
      `stream-json`,
      `--verbose`,
      `--no-session-persistence`,
      `--max-turns`,
      `1`,
      `--safe-mode`,
      `--setting-sources`,
      ``,
    ]
    expect(PING_ARGS).toEqual(ping)
    expect(seen).toEqual([
      { account: PERSONAL, argv: [`claude-as`, `personal`, ...ping], options: { signal } },
      { account: NEATSOFT, argv: [`claude-as`, `neatsoft`, ...ping], options: { signal } },
    ])
    expect(timeouts).toEqual([USAGE_READ_TIMEOUT_MS, USAGE_READ_TIMEOUT_MS])
    expect(USAGE_READ_TIMEOUT_MS).toBe(60_000)
  } finally {
    timeout.restore()
  }
})

Deno.test(`a ping with no weekly window is no reading, even with a session window`, async () => {
  const sessionOnly =
    `{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.4,"resetsAt":1797300000}}}}`
  for (const stdout of [`{"type":"result","subtype":"success"}\n`, sessionOnly, `not json`]) {
    expect(await read(stdout)).toEqual({
      success: false,
      error: `claude-as personal printed no weekly usage`,
    })
  }
})

Deno.test(`a ping that timed out is no reading, even with a weekly window and any exit`, async () => {
  await withInstantTimeout(async () => {
    for (const code of [0, 1]) {
      const run: AccountExec = (_account, _argv, { signal }) =>
        new Promise((resolve) =>
          signal.addEventListener(`abort`, () => resolve(ran(PING_OUTPUT, code)))
        )
      expect(await readAccountUsage(run, PERSONAL)).toEqual({
        success: false,
        error: `claude-as personal timed out after 60 s`,
      })
    }
  })
})

Deno.test(`a ping that exits 0 with a weekly window is a reading`, async () => {
  expect(await read(PING_OUTPUT, 0)).toEqual({ success: true, output: WEEKLY })
})

Deno.test(`a ping that exits 0 with no weekly window is no reading`, async () => {
  expect(await read(`{"type":"result"}\n`, 0)).toEqual({
    success: false,
    error: `claude-as personal printed no weekly usage`,
  })
})

Deno.test(`a ping that exits non-zero but printed a weekly window is a reading`, async () => {
  expect(await read(PING_OUTPUT, 1, `Error: weekly limit reached`)).toEqual({
    success: true,
    output: WEEKLY,
  })
})

Deno.test(`a ping that exits non-zero with no weekly window fails with the exit code`, async () => {
  expect(await read(`{"type":"result"}\n`, 1)).toEqual({
    success: false,
    error: `claude-as personal failed with exit code 1`,
  })
})

Deno.test(`a failed exit never logs the launcher output`, async () => {
  const long = `x`.repeat(250)
  expect(await read(``, 2, `first\n  ${long}  \n\n`)).toEqual({
    success: false,
    error: `claude-as personal failed with exit code 2`,
  })
})

Deno.test(`usage is read every 6 minutes, and a failed read is retried after 1 minute, 3 times`, () => {
  expect(USAGE_READ_EVERY_MS).toBe(6 * 60_000)
  expect(USAGE_RETRY_MS).toBe(60_000)
  expect(USAGE_RETRIES).toBe(3)
})

Deno.test(`every Claude account of a live project is read through its own command and saved`, async () => {
  const { state, refresh } = world({ accounts: [NEATSOFT, PERSONAL] })
  await refresh()
  expect(state.calls.map(({ account, argv }) => [account, argv[0]])).toEqual([
    [`neatsoft`, `claude-as`],
    [`personal`, `claude-as`],
  ])
  expect(state.rows).toEqual({
    neatsoft: { reading: WEEKLY, readAt: NOW },
    personal: { reading: WEEKLY, readAt: NOW },
  })
})

Deno.test(`overlapping usage refreshes ping and save each account once, then check live accounts again`, async () => {
  const { state, refresh } = world({ accounts: [NEATSOFT, PERSONAL] })
  await Promise.all([refresh(), refresh()])
  expect(state.calls.map(({ account }) => account)).toEqual([`neatsoft`, `personal`])
  expect(state.saves).toBe(2)

  state.accounts = [PERSONAL]
  state.now = at(USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.calls.map(({ account }) => account)).toEqual([`neatsoft`, `personal`, `personal`])
})

Deno.test(`overlapping usage refreshes share a pending ping's failure and retry after one minute`, async () => {
  const started = Promise.withResolvers<void>()
  const ping = Promise.withResolvers<RunCommandResult>()
  const { state, refresh } = world({
    run: () => {
      started.resolve()
      return ping.promise
    },
  })
  const first = refresh()
  await started.promise
  const second = refresh()
  ping.resolve(ran(``, 1))
  const [a, b] = await Promise.allSettled([first, second])
  if (a.status !== `rejected` || b.status !== `rejected`) throw new Error(`Both polls must reject`)
  expect(b.reason).toBe(a.reason)
  expect(state.calls).toHaveLength(1)

  state.now = at(USAGE_RETRY_MS - 1)
  await refresh()
  expect(state.calls).toHaveLength(1)
  state.now = at(USAGE_RETRY_MS)
  await expect(refresh()).rejects.toThrow(`personal`)
  expect(state.calls).toHaveLength(2)
})

Deno.test(`with no live project nothing is read or written`, async () => {
  const { state, refresh } = world({ accounts: [] })
  await refresh()
  expect(state.calls).toEqual([])
  expect(state.saves).toBe(0)
})

Deno.test(`a reading younger than 6 minutes, such as a run's, spares that account alone`, async () => {
  const { state, refresh } = world({
    accounts: [NEATSOFT, PERSONAL],
    rows: { personal: { reading: WEEKLY, readAt: ago(USAGE_READ_EVERY_MS - 1) } },
  })
  await refresh()
  expect(state.calls.map(({ account }) => account)).toEqual([`neatsoft`])
  expect(state.saves).toBe(1)
})

Deno.test(`a second refresh under 6 minutes after a read makes no call`, async () => {
  const { state, refresh } = world()
  await refresh()
  state.now = at(USAGE_READ_EVERY_MS - 1)
  // The stored row is made old, so only the remembered attempt can hold this call back.
  state.rows.personal = { reading: WEEKLY, readAt: OLD }
  await refresh()
  expect(state.calls.length).toBe(1)
})

Deno.test(`a slow ping dates its reading at request start (#3164)`, async () => {
  const later = at(5_000)
  const { state, refresh } = world({
    run: () => {
      state.now = later
      return Promise.resolve(ran(PING_OUTPUT))
    },
  })
  await refresh()
  expect(state.rows).toEqual({ personal: { reading: WEEKLY, readAt: NOW } })
})

Deno.test(`exactly 6 minutes after the last attempt, a 6-minute-old row is read again`, async () => {
  const { state, refresh } = world()
  await refresh()
  state.now = at(USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.calls.length).toBe(2)
  expect(state.rows.personal.readAt).toEqual(state.now)
})

Deno.test(`a row dated in the future is read again and overwritten`, async () => {
  const { state, refresh } = world({ rows: { personal: { reading: WEEKLY, readAt: at(60_000) } } })
  await refresh()
  expect(state.calls.length).toBe(1)
  expect(state.previous).toEqual(at(60_000))
  expect(state.rows.personal.readAt).toEqual(NOW)
})

/** Fails the ping of `neatsoft`, the account that sorts first, and answers every other one. */
const neatsoftFails: AccountExec = (account) =>
  Promise.resolve(account.account === `neatsoft` ? ran(``, 1) : ran(PING_OUTPUT))

Deno.test(`one account's failed ping is logged by name and the other's reading is saved`, async () => {
  const { state, refresh } = world({ accounts: [NEATSOFT, PERSONAL], run: neatsoftFails })
  const { log } = await poll(refresh)
  expect(log).toEqual([`${NOT_READ} neatsoft: claude-as neatsoft failed with exit code 1`])
  expect(state.calls.map(({ account }) => account)).toEqual([`neatsoft`, `personal`])
  expect(Object.keys(state.rows)).toEqual([`personal`])
})

Deno.test(`a failed account alone is retried 1 minute later, while the other waits 6 minutes`, async () => {
  const { state, refresh } = world({
    accounts: [NEATSOFT, PERSONAL],
    rows: { neatsoft: { reading: WEEKLY, readAt: OLD } },
    run: neatsoftFails,
  })
  await poll(refresh)
  // Both rows are made old, so only each account's own attempt decides when it is read again.
  state.rows.personal = { reading: WEEKLY, readAt: OLD }
  state.now = at(USAGE_RETRY_MS)
  await poll(refresh)
  expect(state.calls.map(({ account }) => account)).toEqual([`neatsoft`, `personal`, `neatsoft`])
  state.now = at(USAGE_READ_EVERY_MS)
  await poll(refresh)
  expect(state.calls.slice(3).map(({ account }) => account)).toEqual([`neatsoft`, `personal`])
})

const OLD_ROW = { personal: { reading: WEEKLY, readAt: OLD } }

const FAILED_READS: [string, AccountExec, string][] = [
  [
    `a stream with no weekly window`,
    () => Promise.resolve(ran(`{"type":"result"}\n`)),
    `claude-as personal printed no weekly usage`,
  ],
  [
    `exit 1 with stderr`,
    () => Promise.resolve(ran(``, 1, `Error: one\n  Error: not logged in  \n`)),
    `claude-as personal failed with exit code 1`,
  ],
  [`a timeout`, timedOut, `claude-as personal timed out after 60 s`],
  [`a ping that throws`, () => Promise.reject(secret()), `unexpected error`],
  [
    `a ping that throws an authored reason`,
    () => Promise.reject(new DiagnosticError(`no sign-in: HOME is not set`)),
    `no sign-in: HOME is not set`,
  ],
]

for (const [name, run, reason] of FAILED_READS) {
  Deno.test(`${name} keeps the old row, is logged with the account and its reason, and retries 1 minute later`, async () => {
    await withInstantTimeout(async () => {
      const { state, refresh } = world({ rows: OLD_ROW, run })
      const { log, polled } = await poll(refresh)
      expect(log).toEqual([`${NOT_READ} personal: ${reason}`])
      expect(polled).toBe(true)
      expect(state.rows).toEqual(OLD_ROW)
      state.now = at(USAGE_RETRY_MS - 1)
      await poll(refresh)
      expect(state.calls.length).toBe(1)
      state.now = at(USAGE_RETRY_MS)
      await poll(refresh)
      expect(state.calls.length).toBe(2)
    })
  })
}

Deno.test(`after 3 retries fail the next read waits 6 minutes, then the retries start again`, async () => {
  const { state, refresh } = world({ rows: OLD_ROW, run: () => Promise.resolve(ran(``, 1)) })
  for (const minute of [0, 1, 2, 3]) {
    state.now = at(minute * USAGE_RETRY_MS)
    await poll(refresh)
  }
  expect(state.calls.length).toBe(4)
  const long = 3 * USAGE_RETRY_MS + USAGE_READ_EVERY_MS
  state.now = at(long - 1)
  await poll(refresh)
  expect(state.calls.length).toBe(4)
  state.now = at(long)
  await poll(refresh)
  expect(state.calls.length).toBe(5)
  state.now = at(long + USAGE_RETRY_MS - 1)
  await poll(refresh)
  expect(state.calls.length).toBe(5)
  state.now = at(long + USAGE_RETRY_MS)
  await poll(refresh)
  expect(state.calls.length).toBe(6)
})

Deno.test(`a success resets the failure count: failure, failure, success, failure retries 1 minute later`, async () => {
  const results = [ran(``, 1), ran(``, 1), ran(PING_OUTPUT), ran(``, 1)]
  const { state, refresh } = world({
    rows: OLD_ROW,
    run: () => Promise.resolve(results.shift() ?? ran(PING_OUTPUT)),
  })
  for (const ms of [0, USAGE_RETRY_MS, 2 * USAGE_RETRY_MS]) {
    state.now = at(ms)
    await poll(refresh)
  }
  expect(state.rows.personal).toEqual({ reading: WEEKLY, readAt: at(2 * USAGE_RETRY_MS) })
  const last = 2 * USAGE_RETRY_MS + USAGE_READ_EVERY_MS
  state.now = at(last)
  const { log } = await poll(refresh)
  expect(log).toEqual([`${NOT_READ} personal: claude-as personal failed with exit code 1`])
  state.now = at(last + USAGE_RETRY_MS - 1)
  await poll(refresh)
  expect(state.calls.length).toBe(4)
  state.now = at(last + USAGE_RETRY_MS)
  await poll(refresh)
  expect(state.calls.length).toBe(5)
})

Deno.test(`Postgres failing before the read is logged, costs no call and the poll goes on`, async () => {
  const { state, refresh } = world({ failLive: true })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`${NOT_READ} unexpected error`])
  expect(polled).toBe(true)
  expect(state.calls).toEqual([])
})

Deno.test(`Postgres failing on the write is logged and the read is retried 1 minute later`, async () => {
  const { state, refresh } = world({ failSave: true })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`${NOT_READ} personal: unexpected error`])
  expect(polled).toBe(true)
  state.now = at(USAGE_RETRY_MS - 1)
  await poll(refresh)
  expect(state.calls.length).toBe(1)
  state.now = at(USAGE_RETRY_MS)
  await poll(refresh)
  expect(state.calls.length).toBe(2)
})

Deno.test(`the accounts on offer are recorded when they change, and the same set twice writes once`, async () => {
  let signedIn = [claude(`neatsoft`), claude(`personal`)]
  const saved: OfferedAccount[][] = []
  const record = accountsRecorder({
    signedIn: () => Promise.resolve(signedIn),
    save: (accounts) => {
      saved.push(accounts)
      return Promise.resolve()
    },
    log: () => {},
    now: () => NOW,
  })
  await record()
  await record()
  signedIn = [claude(`personal`)]
  await record()
  expect(saved).toEqual([[claude(`neatsoft`), claude(`personal`)], [claude(`personal`)]])
})

Deno.test(`a name signed in under two agents is offered under neither, and logged once`, async () => {
  const codex = { account: `neatsoft`, provider: Provider.Codex }
  const saved: OfferedAccount[][] = []
  const log: string[] = []
  const record = accountsRecorder({
    signedIn: () => Promise.resolve([claude(`neatsoft`), claude(`personal`), codex]),
    save: (accounts) => {
      saved.push(accounts)
      return Promise.resolve()
    },
    log: (line) => log.push(line),
    now: () => NOW,
  })
  await record()
  await record()
  expect(saved).toEqual([[claude(`personal`)]])
  expect(log).toEqual([`dispatcher: not offered, signed in under two agents: neatsoft`])
})

Deno.test(`a failed save of the accounts is tried again on the next poll`, async () => {
  let fail = true
  const saved: OfferedAccount[][] = []
  const record = accountsRecorder({
    signedIn: () => Promise.resolve([claude(`personal`)]),
    save: (accounts) => {
      if (fail) return Promise.reject(new Error(`database is away`))
      saved.push(accounts)
      return Promise.resolve()
    },
    log: () => {},
    now: () => NOW,
  })
  await expect(record()).rejects.toThrow(`database is away`)
  fail = false
  await record()
  expect(saved).toEqual([[claude(`personal`)]])
})

Deno.test(`a failed account recording is logged and the usage refresh still runs`, async () => {
  const log: string[] = []
  let refreshed = 0
  const poll = usagePoll({
    record: () => Promise.reject(secret()),
    refresh: () => {
      refreshed++
      return Promise.resolve()
    },
    log: (line) => log.push(line),
  })
  await poll()
  expect(log).toEqual([`dispatcher: accounts not recorded: unexpected error`])
  expect(refreshed).toBe(1)
})

const AGY_FAILED_READS: [string, AccountExec, string][] = [
  [
    `could not start`,
    () => Promise.resolve({ ...ran(``, -1), error: PRIVATE }),
    `agy could not start`,
  ],
  [
    `exits non-zero`,
    () => Promise.resolve(ran(PRIVATE, 2, PRIVATE)),
    `agy failed with exit code 2`,
  ],
  [
    `has no sign-in`,
    () => Promise.reject(new DiagnosticError(`no sign-in: invalid Antigravity login`)),
    `no sign-in: invalid Antigravity login`,
  ],
  [`throws`, () => Promise.reject(secret()), `unexpected error`],
]

for (const [name, run, reason] of AGY_FAILED_READS) {
  Deno.test(`an Antigravity read that ${name} is logged with its own fixed reason`, async () => {
    const team: UsageAccount = { account: `team`, command: null, agyPrimary: `team` }
    const { refresh } = world({ accounts: [team], agy: true, run })
    expect((await poll(refresh)).log).toEqual([`${NOT_READ} team: ${reason}`])
  })
}

Deno.test(`a recorded poll records the accounts, then refreshes the usage, logging nothing`, async () => {
  const calls: string[] = []
  const log: string[] = []
  const poll = usagePoll({
    record: () => Promise.resolve(void calls.push(`record`)),
    refresh: () => Promise.resolve(void calls.push(`refresh`)),
    log: (line) => log.push(line),
  })
  await poll()
  expect(calls).toEqual([`record`, `refresh`])
  expect(log).toEqual([])
})

Deno.test(`a failed usage refresh rejects the poll, so the dispatcher logs it`, async () => {
  const poll = usagePoll({
    record: () => Promise.resolve(),
    refresh: () => Promise.reject(new Error(`claude timed out`)),
    log: () => {},
  })
  await expect(poll()).rejects.toThrow(`claude timed out`)
})

/** A Claude Code account on offer. */
function claude(account: string): OfferedAccount {
  return { account, provider: Provider.Claude }
}

Deno.test(`#1782 unsafe usage commands never start or reach diagnostics`, async () => {
  for (
    const command of [[`claude`], [`claude-as`, `other`], [`claude-as`, `team`, `--setup`], [
      `other`,
    ]]
  ) {
    const read = await readAccountUsage(() => {
      throw new Error(`unexpected launch`)
    }, { account: `team`, command })
    expect(read.success).toBe(false)
    expect(JSON.stringify(read)).not.toContain(`other`)
  }
})
