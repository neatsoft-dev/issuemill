import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { type OfferedAccount, Provider } from "@domain/engine"
import { dispatch } from "./dispatcher.ts"
import type { Exec } from "./github.ts"
import {
  accountsRecorder,
  parseWeekly,
  readWeekly,
  TOKEN_USAGE_OUTPUT,
  USAGE_READ_EVERY_MS,
  USAGE_READ_TIMEOUT_MS,
  USAGE_RETRIES,
  USAGE_RETRY_MS,
  usagePoll,
  usageRefresher,
} from "./usage-reader.ts"

const OUTPUT = `You are currently using your subscription to power your Claude Code usage

Current session: 19% used · resets Nov 19, 12:50pm (Asia/Ho_Chi_Minh)
Current week (all models): 61% used · resets Nov 25, 2am (Asia/Ho_Chi_Minh)
Current week (Fable): 6% used · resets Nov 25, 2am (Asia/Ho_Chi_Minh)

What's contributing to your usage?
`
/** Real output of 2026-11-26, with no 5-hour window open and a warning line first. */
const OUTPUT_WITHOUT_SESSION =
  `Warning: Code Mode (experimental) isn't available: for now it only works in the terminal, with claude -p, and in Agent SDK apps, and not in cloud, remote, or prewarmed sessions. Starting with the ordinary tools.
You are currently using your subscription to power your Claude Code usage

Current week (all models): 2% used · resets Dec 2, 2am (Asia/Ho_Chi_Minh)
Current week (Fable): 0% used · resets Dec 2, 2am (Asia/Ho_Chi_Minh)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 5094 requests · 23 sessions
  40%  Start fresh when you switch tasks · run /clear
`
const SESSION = `Current session: 19% used · resets Nov 19, 12:50pm (Asia/Ho_Chi_Minh)`
const WEEKLY = `Current week (all models): 61% used · resets Nov 25, 2am (Asia/Ho_Chi_Minh)`
const FABLE = `Current week (Fable): 6% used · resets Nov 25, 2am (Asia/Ho_Chi_Minh)`

const NOW = new Date(`2026-11-19T05:00:00.000Z`)
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const OLD = ago(60 * 60_000)
const NOT_READ = `dispatcher: usage not refreshed:`
const at = (ms: number) => new Date(NOW.getTime() + ms)

const ran = (stdout: string, code = 0, stderr = ``): RunCommandResult => ({
  success: code === 0,
  code,
  stdout,
  stderr,
})

/**
 * A read killed by its timeout: `AbortSignal.timeout` is stubbed to fire at once, and the run
 * waits for that signal and resolves as `runCommand` does after an abort.
 */
const timedOut: Exec = (_argv, { signal }) =>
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

interface World {
  /** The accounts of the live projects; `personal` alone by default, none for no live project. */
  accounts?: string[]
  /** `personal`'s stored weekly reading. */
  row?: { weekly: number; readAt: Date } | null
  run?: Exec
  failSave?: boolean
  failLive?: boolean
}

/** A refresher on an in-memory store of `personal`'s one row, with a clock the test moves. */
function world({ accounts = [`personal`], row = null, run, failSave, failLive }: World = {}) {
  const state = {
    now: NOW,
    accounts,
    row,
    calls: [] as string[][],
    /** The option names of each call: a token would be an `env` among them. */
    options: [] as string[][],
    saves: 0,
  }
  const refresh = usageRefresher({
    run: (argv, options) => {
      state.calls.push(argv)
      state.options.push(Object.keys(options))
      return run ? run(argv, options) : Promise.resolve(ran(OUTPUT))
    },
    store: {
      accounts: () =>
        failLive ? Promise.reject(new Error(`database is away`)) : Promise.resolve(state.accounts),
      readAt: () => Promise.resolve(state.row?.readAt ?? null),
      save: (weekly, readAt) => {
        if (failSave) return Promise.reject(new Error(`database is away`))
        state.saves++
        state.row = { weekly, readAt }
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

Deno.test(`the real output parses to its all-models weekly usage`, () => {
  expect(parseWeekly(OUTPUT)).toBe(61)
})

Deno.test(`the Fable line is never taken as the weekly usage`, () => {
  expect(parseWeekly(`${FABLE}\n${SESSION}\n${WEEKLY}`)).toBe(61)
  expect(parseWeekly(`${SESSION}\n${FABLE}`)).toBeNull()
})

Deno.test(`real output without a session line, after a warning line, reads its week`, () => {
  expect(parseWeekly(OUTPUT_WITHOUT_SESSION)).toBe(2)
})

Deno.test(`the real output of a setup token, a cost summary without limits, is no reading`, () => {
  expect(parseWeekly(TOKEN_USAGE_OUTPUT)).toBeNull()
})

Deno.test(`a percent of four digits, or the phrase mid-line, is no reading`, () => {
  expect(parseWeekly(`Current week (all models): 1000% used`)).toBeNull()
  expect(parseWeekly(`See Current week (all models): 7% used`)).toBeNull()
})

Deno.test(`a line without the resets tail still parses`, () => {
  expect(parseWeekly(`Current week (all models): 7% used`)).toBe(7)
})

Deno.test(`a live project of a token-only account spawns no read, ever`, async () => {
  const { state, refresh } = world({ accounts: [`neatsoft`] })
  await refresh()
  state.now = new Date(NOW.getTime() + 10 * USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.calls).toEqual([])
  expect(state.saves).toBe(0)
})

Deno.test(`only personal is read when live projects run on it and on other accounts`, async () => {
  const { state, refresh } = world({ accounts: [`client`, `neatsoft`, `personal`] })
  await refresh()
  expect(state.calls).toHaveLength(1)
  // The signal is its one option: no `env`, so no account's token replaces the default login.
  expect(state.options).toEqual([[`signal`]])
  expect(state.row).toEqual({ weekly: 61, readAt: NOW })
})

Deno.test(`a read runs exactly the usage command under a 60-second timeout, with no token`, async () => {
  const timeouts: number[] = []
  const signal = new AbortController().signal
  const timeout = stub(AbortSignal, `timeout`, (ms: number) => {
    timeouts.push(ms)
    return signal
  })
  try {
    const seen: { argv: string[]; options: object }[] = []
    const weekly = await readWeekly((argv, options) => {
      seen.push({ argv, options })
      return Promise.resolve(ran(OUTPUT))
    })
    expect(weekly).toEqual({ success: true, output: 61 })
    // The signal is the only option: no `env`, so the default login reads the usage.
    expect(seen).toEqual([{
      argv: [`claude`, `-p`, `/usage`, `--no-session-persistence`],
      options: { signal },
    }])
    expect(timeouts).toEqual([USAGE_READ_TIMEOUT_MS])
    expect(USAGE_READ_TIMEOUT_MS).toBe(60_000)
  } finally {
    timeout.restore()
  }
})

Deno.test(`a failed exit is no reading, whatever the command printed`, async () => {
  expect(await readWeekly(() => Promise.resolve(ran(OUTPUT, 1)))).toEqual({
    success: false,
    error: `claude -p /usage failed with exit code 1`,
  })
})

Deno.test(`a failed exit names only its last non-empty stderr line, cut to 200 characters`, async () => {
  const long = `x`.repeat(250)
  const read = await readWeekly(() => Promise.resolve(ran(``, 2, `first\n  ${long}  \n\n`)))
  expect(read).toEqual({
    success: false,
    error: `claude -p /usage failed with exit code 2: ${`x`.repeat(200)}`,
  })
})

Deno.test(`usage is read every 6 minutes, and a failed read is retried after 1 minute, 3 times`, () => {
  expect(USAGE_READ_EVERY_MS).toBe(6 * 60_000)
  expect(USAGE_RETRY_MS).toBe(60_000)
  expect(USAGE_RETRIES).toBe(3)
})

Deno.test(`with no live project nothing is read or written`, async () => {
  const { state, refresh } = world({ accounts: [] })
  await refresh()
  expect(state.calls).toEqual([])
  expect(state.saves).toBe(0)
})

Deno.test(`a second refresh under 6 minutes after a read makes no call`, async () => {
  const { state, refresh } = world()
  await refresh()
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS - 1)
  // The stored row is made old, so only the remembered attempt can hold this call back.
  state.row = { weekly: 2, readAt: OLD }
  await refresh()
  expect(state.calls.length).toBe(1)
})

Deno.test(`a refresh 59 seconds after a failed attempt makes no call`, async () => {
  const { state, refresh } = world({
    row: { weekly: 2, readAt: OLD },
    run: () => Promise.resolve(ran(``, 1)),
  })
  await poll(refresh)
  state.now = at(59_000)
  const { log } = await poll(refresh)
  expect(state.calls.length).toBe(1)
  expect(log).toEqual([])
})

Deno.test(`a reading younger than 6 minutes, such as a run's, spares the call`, async () => {
  const { state, refresh } = world({ row: { weekly: 2, readAt: ago(USAGE_READ_EVERY_MS - 1) } })
  await refresh()
  expect(state.calls).toEqual([])
  expect(state.saves).toBe(0)
})

Deno.test(`a first read with no row stores the reading, dated after the read ends`, async () => {
  const later = new Date(NOW.getTime() + 5_000)
  const { state, refresh } = world({
    run: () => {
      state.now = later
      return Promise.resolve(ran(OUTPUT))
    },
  })
  await refresh()
  expect(state.calls.length).toBe(1)
  expect(state.row).toEqual({ weekly: 61, readAt: later })
})

Deno.test(`exactly 6 minutes after the last attempt, a 6-minute-old row is read again`, async () => {
  const { state, refresh } = world()
  await refresh()
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.calls.length).toBe(2)
  expect(state.saves).toBe(2)
  expect(state.row).toEqual({ weekly: 61, readAt: state.now })
})

Deno.test(`a row dated in the future is read again and overwritten`, async () => {
  const { state, refresh } = world({ row: { weekly: 2, readAt: new Date(NOW.getTime() + 60_000) } })
  await refresh()
  expect(state.calls.length).toBe(1)
  expect(state.row).toEqual({ weekly: 61, readAt: NOW })
})

const FAILED_READS: [string, Exec, string][] = [
  [
    `the cost summary alone, as a signed-out default login prints it`,
    () => Promise.resolve(ran(TOKEN_USAGE_OUTPUT)),
    `claude -p /usage printed only the cost summary: the host's default login has ended, ` +
    `so sign in again with \`claude /login\``,
  ],
  [
    `output with neither a weekly line nor the cost summary`,
    () => Promise.resolve(ran(`You are currently using your subscription\n`)),
    `claude -p /usage printed no weekly line`,
  ],
  [
    `exit 1 with stderr`,
    () => Promise.resolve(ran(OUTPUT, 1, `Error: one\n  Error: not logged in  \n`)),
    `claude -p /usage failed with exit code 1: Error: not logged in`,
  ],
  [
    `a non-zero exit with empty stderr`,
    () => Promise.resolve(ran(``, 3)),
    `claude -p /usage failed with exit code 3`,
  ],
  [`a timeout`, timedOut, `claude -p /usage timed out after 60 s`],
  [`a read that throws`, () => Promise.reject(new Error(`spawn failed`)), `spawn failed`],
]

for (const [name, run, reason] of FAILED_READS) {
  Deno.test(`${name} keeps the old row, is logged with its reason and retries 1 minute later`, async () => {
    await withInstantTimeout(async () => {
      const old = { weekly: 2, readAt: OLD }
      const { state, refresh } = world({ row: old, run })
      const { log, polled } = await poll(refresh)
      expect(log).toEqual([`${NOT_READ} ${reason}`])
      expect(polled).toBe(true)
      expect(state.row).toEqual(old)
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
  const { state, refresh } = world({
    row: { weekly: 2, readAt: OLD },
    run: () => Promise.resolve(ran(``, 1)),
  })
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
  const results = [ran(``, 1), ran(``, 1), ran(OUTPUT), ran(``, 1)]
  const { state, refresh } = world({
    row: { weekly: 2, readAt: OLD },
    run: () => Promise.resolve(results.shift() ?? ran(OUTPUT)),
  })
  for (const ms of [0, USAGE_RETRY_MS, 2 * USAGE_RETRY_MS]) {
    state.now = at(ms)
    await poll(refresh)
  }
  expect(state.row).toEqual({ weekly: 61, readAt: at(2 * USAGE_RETRY_MS) })
  const last = 2 * USAGE_RETRY_MS + USAGE_READ_EVERY_MS
  state.now = at(last)
  const { log } = await poll(refresh)
  expect(log).toEqual([`${NOT_READ} claude -p /usage failed with exit code 1`])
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
  expect(log).toEqual([`dispatcher: usage not refreshed: database is away`])
  expect(polled).toBe(true)
  expect(state.calls).toEqual([])
})

Deno.test(`Postgres failing on the write is logged and the read is retried 1 minute later`, async () => {
  const { state, refresh } = world({ failSave: true })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`dispatcher: usage not refreshed: database is away`])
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
    record: () => Promise.reject(new Error(`database is away`)),
    refresh: () => {
      refreshed++
      return Promise.resolve()
    },
    log: (line) => log.push(line),
  })
  await poll()
  expect(log).toEqual([`dispatcher: accounts not recorded: database is away`])
  expect(refreshed).toBe(1)
})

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
