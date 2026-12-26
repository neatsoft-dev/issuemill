import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { RateLimitsRead } from "@server/engine-runs/codex-rate-limits.ts"
import {
  type HeldAccount,
  HOLD_RECHECK_EVERY_MS,
  holdRecheck,
  type HoldStore,
  recheckedPoll,
} from "./codex-hold-recheck.ts"
import { DiagnosticError } from "./failure.ts"
import { usagePoll } from "./usage-reader.ts"

const NOW = new Date(`2026-11-20T09:00:00.000Z`)
const UNTIL = new Date(NOW.getTime() + 24 * 3_600_000)
const LATER = new Date(NOW.getTime() + 6 * 24 * 3_600_000)

const held = (account: string): HeldAccount => ({
  account,
  until: UNTIL,
  runId: `run`,
  createdAt: NOW,
})

const refilled: RateLimitsRead = {
  success: true,
  output: {
    limits: {
      ordinaryUsageAllowed: true,
      main: {
        windows: [{ percent: 0, durationMins: 10080, resetsAt: LATER }],
        limitReached: false,
        spendControlReached: false,
      },
      others: [],
    },
    reading: { session: null, weekly: { percent: 0, resetsAt: LATER } },
  },
}

function setup(accounts: string[], answer: () => Promise<RateLimitsRead>) {
  const clock = { at: NOW.getTime() }
  const reads: string[] = []
  const lifted: string[] = []
  const logged: string[] = []
  const store: HoldStore = {
    candidates: () => Promise.resolve(accounts.map(held)),
    lift: (hold) => {
      lifted.push(hold.account)
      return Promise.resolve(true)
    },
  }
  const recheck = holdRecheck({
    read: (account) => {
      reads.push(account)
      return answer()
    },
    store,
    now: () => new Date(clock.at),
    log: (line) => logged.push(line),
  })
  return { recheck, clock, reads, lifted, logged }
}

describe(`The recheck of held Codex accounts`, () => {
  it(`lifts a refilled account's hold and says so`, async () => {
    const run = setup([`codex-a`], () => Promise.resolve(refilled))
    await run.recheck()
    expect(run.lifted).toEqual([`codex-a`])
    expect(run.logged).toEqual([
      `dispatcher: codex-a: Codex refilled its allowance; its hold until ${UNTIL.toISOString()} ` +
      `is lifted`,
    ])
  })

  it(`reads an account once in 10 minutes, also after a failure`, async () => {
    const run = setup([`codex-a`], () => Promise.resolve({ success: false, error: `no answer` }))
    await expect(run.recheck()).rejects.toThrow(`codex-a: no answer`)
    run.clock.at += HOLD_RECHECK_EVERY_MS - 1
    await run.recheck()
    expect(run.reads).toEqual([`codex-a`])
    run.clock.at += 1
    await expect(run.recheck()).rejects.toThrow(`codex-a: no answer`)
    expect(run.reads).toEqual([`codex-a`, `codex-a`])
    expect(run.lifted).toEqual([])
  })

  it(`reads one account a poll, the longest waiting first`, async () => {
    const accounts = [`codex-a`, `codex-b`]
    const run = setup(accounts, () => Promise.resolve(refilled))
    for (let poll = 0; poll < 3; poll++) {
      await run.recheck()
      run.clock.at += 1000
    }
    expect(run.reads).toEqual([`codex-a`, `codex-b`])
    run.clock.at += HOLD_RECHECK_EVERY_MS
    await run.recheck()
    await run.recheck()
    expect(run.reads).toEqual([`codex-a`, `codex-b`, `codex-a`, `codex-b`])
    // One never read has waited longest, wherever it is listed.
    accounts.push(`codex-c`)
    run.clock.at += HOLD_RECHECK_EVERY_MS
    await run.recheck()
    expect(run.reads.at(-1)).toBe(`codex-c`)
  })

  it(`leaves the hold when the read throws, and never passes its text on`, async () => {
    const run = setup([`codex-a`], () => Promise.reject(new Error(`SECRET`)))
    await expect(run.recheck()).rejects.toThrow(`codex-a: unexpected error`)
    expect(run.lifted).toEqual([])
  })

  it(`runs after a failed usage refresh, whose failure it keeps`, async () => {
    const calls: string[] = []
    const poll = recheckedPoll(
      usagePoll({
        record: () => Promise.resolve(),
        refresh: () => Promise.reject(new DiagnosticError(`usage failed`)),
        log: () => {},
      }),
      () => {
        calls.push(`recheck`)
        return Promise.resolve()
      },
      () => {},
    )
    await expect(poll()).rejects.toThrow(`usage failed`)
    expect(calls).toEqual([`recheck`])
  })

  it(`logs its failure in one line and lets the poll go on`, async () => {
    const logged: string[] = []
    const poll = recheckedPoll(
      () => Promise.resolve(),
      () => Promise.reject(new DiagnosticError(`codex-a: no sign-in`)),
      (line) => logged.push(line),
    )
    await poll()
    expect(logged).toEqual([`dispatcher: Codex hold not rechecked: codex-a: no sign-in`])
  })
})
