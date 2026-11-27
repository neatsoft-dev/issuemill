/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { dispatch } from "./dispatcher.ts"
import type { Exec } from "./github.ts"
import type { Usage } from "./mirror.ts"
import {
  accountsRecorder,
  NO_SESSION_LINE,
  parseUsage,
  readUsage,
  TOKEN_USAGE_OUTPUT,
  USAGE_READ_EVERY_MS,
  USAGE_READ_TIMEOUT_MS,
  usageNotRead,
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
const OLD_USAGE: Usage = { session: 1, weekly: 2 }
const READ: Usage = { session: 19, weekly: 61 }
const NOT_READ = `dispatcher: usage not refreshed: claude -p /usage failed or printed no usage`

const ran = (stdout: string, code = 0): RunCommandResult => ({
  success: code === 0,
  code,
  stdout,
  stderr: ``,
})

interface World {
  /** The accounts of the live projects; `personal` alone by default, none for no live project. */
  accounts?: string[]
  /** `personal`'s stored reading. */
  row?: { usage: Usage; readAt: Date } | null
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
    logged: [] as string[],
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
      save: (usage, readAt) => {
        if (failSave) return Promise.reject(new Error(`database is away`))
        state.saves++
        state.row = { usage, readAt }
        return Promise.resolve()
      },
    },
    now: () => state.now,
    log: (text) => state.logged.push(text),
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

Deno.test(`the real output parses to its session and all-models weekly usage`, () => {
  expect(parseUsage(OUTPUT)).toEqual({ session: 19, weekly: 61 })
})

Deno.test(`the Fable line is never taken as the weekly usage`, () => {
  expect(parseUsage(`${FABLE}\n${SESSION}\n${WEEKLY}`)).toEqual({ session: 19, weekly: 61 })
  expect(parseUsage(`${SESSION}\n${FABLE}`)).toBeNull()
})

Deno.test(`real output without a session line, after a warning line, reads session 0`, () => {
  expect(parseUsage(OUTPUT_WITHOUT_SESSION)).toEqual({ session: 0, weekly: 2 })
})

Deno.test(`output without the session line reads session 0`, () => {
  expect(parseUsage(`${WEEKLY}\n${FABLE}`)).toEqual({ session: 0, weekly: 61 })
})

Deno.test(`the real output of a setup token, a cost summary without limits, is unknown usage`, () => {
  expect(parseUsage(TOKEN_USAGE_OUTPUT)).toBe(null)
})

Deno.test(`another account's live project spawns no read and logs once that it starts unchecked`, async () => {
  const { state, refresh } = world({ accounts: [`neatsoft`] })
  await refresh()
  expect(state.logged).toEqual([usageNotRead(`neatsoft`)])
  expect(state.logged[0]).toContain(`so its projects start without a usage check`)
  state.now = new Date(NOW.getTime() + 10 * USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.logged).toEqual([usageNotRead(`neatsoft`)])
  expect(state.calls).toEqual([])
  expect(state.saves).toBe(0)
})

Deno.test(`only personal is read when live projects run on it and on other accounts`, async () => {
  const { state, refresh } = world({ accounts: [`client`, `neatsoft`, `personal`] })
  await refresh()
  expect(state.calls).toHaveLength(1)
  // The signal is its one option: no `env`, so no account's token replaces the default login.
  expect(state.options).toEqual([[`signal`]])
  expect(state.row).toEqual({ usage: READ, readAt: NOW })
  expect(state.logged).toEqual([usageNotRead(`client`), usageNotRead(`neatsoft`)])
})

Deno.test(`output with neither line is unknown usage`, () => {
  expect(parseUsage(`You are currently using your subscription\n${FABLE}`)).toBeNull()
})

Deno.test(`output without the weekly line is unknown usage`, () => {
  expect(parseUsage(SESSION)).toBeNull()
})

Deno.test(`a renamed session line is unknown usage, not session 0`, () => {
  expect(parseUsage(`Current session (5h): 40% used\n${WEEKLY}`)).toBeNull()
})

Deno.test(`a reading without a session line logs one warning and is stored`, async () => {
  const { state, refresh } = world({ run: () => Promise.resolve(ran(OUTPUT_WITHOUT_SESSION)) })
  await refresh()
  expect(state.logged).toEqual([NO_SESSION_LINE])
  expect(state.row?.usage).toEqual({ session: 0, weekly: 2 })
})

Deno.test(`a reading with a session line logs nothing`, async () => {
  const { state, refresh } = world()
  await refresh()
  expect(state.logged).toEqual([])
  expect(state.row?.usage).toEqual(READ)
})

Deno.test(`lines without the resets tail still parse`, () => {
  expect(parseUsage(`Current session: 5% used\nCurrent week (all models): 7% used`))
    .toEqual({ session: 5, weekly: 7 })
})

Deno.test(`a percent of four digits is unknown usage`, () => {
  expect(parseUsage(`Current session: 1000% used\n${WEEKLY}`)).toBeNull()
  expect(parseUsage(`${SESSION}\nCurrent week (all models): 1000% used`)).toBeNull()
})

Deno.test(`the phrases in the middle of a line are unknown usage`, () => {
  expect(parseUsage(`Note. Current session: 5% used\nSee Current week (all models): 7% used`))
    .toBeNull()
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
    const usage = await readUsage((argv, options) => {
      seen.push({ argv, options })
      return Promise.resolve(ran(OUTPUT))
    })
    expect(usage).toEqual(READ)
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
  expect(await readUsage(() => Promise.resolve(ran(OUTPUT, 1)))).toBeNull()
})

Deno.test(`usage is read every 6 minutes`, () => {
  expect(USAGE_READ_EVERY_MS).toBe(6 * 60_000)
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
  state.row = { usage: OLD_USAGE, readAt: OLD }
  await refresh()
  expect(state.calls.length).toBe(1)
})

Deno.test(`a refresh under 6 minutes after a failed attempt makes no call`, async () => {
  const { state, refresh } = world({
    row: { usage: OLD_USAGE, readAt: OLD },
    run: () => Promise.resolve(ran(``, 1)),
  })
  await poll(refresh)
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS - 1)
  const { log } = await poll(refresh)
  expect(state.calls.length).toBe(1)
  expect(log).toEqual([])
})

Deno.test(`a fresh process with a reading younger than 6 minutes makes no call`, async () => {
  const { state, refresh } = world({
    row: { usage: OLD_USAGE, readAt: ago(USAGE_READ_EVERY_MS - 1) },
  })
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
  expect(state.row).toEqual({ usage: READ, readAt: later })
})

Deno.test(`exactly 6 minutes after the last attempt, a 6-minute-old row is read again`, async () => {
  const { state, refresh } = world()
  await refresh()
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
  await refresh()
  expect(state.calls.length).toBe(2)
  expect(state.saves).toBe(2)
  expect(state.row).toEqual({ usage: READ, readAt: state.now })
})

Deno.test(`a row dated in the future is read again and overwritten`, async () => {
  const { state, refresh } = world({
    row: { usage: OLD_USAGE, readAt: new Date(NOW.getTime() + 60_000) },
  })
  await refresh()
  expect(state.calls.length).toBe(1)
  expect(state.row).toEqual({ usage: READ, readAt: NOW })
})

const FAILED_READS: [string, Exec][] = [
  [`a non-zero exit`, () => Promise.resolve(ran(OUTPUT, 1))],
  [`output with no usage lines`, () => Promise.resolve(ran(`Something else entirely`))],
  [`a timeout`, () => Promise.resolve({ ...ran(``, 143), signal: `SIGTERM` } as RunCommandResult)],
]

for (const [name, run] of FAILED_READS) {
  Deno.test(`${name} keeps the old row, is logged and retries 6 minutes later`, async () => {
    const old = { usage: OLD_USAGE, readAt: OLD }
    const { state, refresh } = world({ row: old, run })
    const { log, polled } = await poll(refresh)
    expect(log).toEqual([NOT_READ])
    expect(polled).toBe(true)
    expect(state.row).toEqual(old)
    state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS - 1)
    await poll(refresh)
    expect(state.calls.length).toBe(1)
    state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
    await poll(refresh)
    expect(state.calls.length).toBe(2)
  })
}

Deno.test(`a read that throws keeps the old row, is logged and retries 6 minutes later`, async () => {
  const old = { usage: OLD_USAGE, readAt: OLD }
  const { state, refresh } = world({
    row: old,
    run: () => Promise.reject(new Error(`spawn failed`)),
  })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`dispatcher: usage not refreshed: spawn failed`])
  expect(polled).toBe(true)
  expect(state.row).toEqual(old)
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS - 1)
  await poll(refresh)
  expect(state.calls.length).toBe(1)
  state.now = new Date(NOW.getTime() + USAGE_READ_EVERY_MS)
  await poll(refresh)
  expect(state.calls.length).toBe(2)
})

Deno.test(`Postgres failing before the read is logged, costs no call and the poll goes on`, async () => {
  const { state, refresh } = world({ failLive: true })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`dispatcher: usage not refreshed: database is away`])
  expect(polled).toBe(true)
  expect(state.calls).toEqual([])
})

Deno.test(`Postgres failing on the write is logged and the read is not repeated at once`, async () => {
  const { state, refresh } = world({ failSave: true })
  const { log, polled } = await poll(refresh)
  expect(log).toEqual([`dispatcher: usage not refreshed: database is away`])
  expect(polled).toBe(true)
  await poll(refresh)
  expect(state.calls.length).toBe(1)
})

Deno.test(`the accounts on offer are recorded when they change, and the same set twice writes once`, async () => {
  let signedIn = [`neatsoft`, `personal`]
  const saved: string[][] = []
  const record = accountsRecorder({
    signedIn: () => Promise.resolve(signedIn),
    save: (accounts) => {
      saved.push(accounts)
      return Promise.resolve()
    },
    now: () => NOW,
  })
  await record()
  await record()
  signedIn = [`personal`]
  await record()
  expect(saved).toEqual([[`neatsoft`, `personal`], [`personal`]])
})

Deno.test(`a failed save of the accounts is tried again on the next poll`, async () => {
  let fail = true
  const saved: string[][] = []
  const record = accountsRecorder({
    signedIn: () => Promise.resolve([`personal`]),
    save: (accounts) => {
      if (fail) return Promise.reject(new Error(`database is away`))
      saved.push(accounts)
      return Promise.resolve()
    },
    now: () => NOW,
  })
  await expect(record()).rejects.toThrow(`database is away`)
  fail = false
  await record()
  expect(saved).toEqual([[`personal`]])
})
