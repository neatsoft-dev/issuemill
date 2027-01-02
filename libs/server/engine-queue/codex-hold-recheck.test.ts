import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { RateLimitsRead } from "@server/engine-runs/+lib.ts"
import {
  type HeldAccount,
  HOLD_RECHECK_EVERY_MS,
  holdRecheck,
  type HoldStore,
  recheckedPoll,
} from "./codex-hold-recheck.ts"
import { DiagnosticError } from "./failure.ts"
import { dispatch, POLL_MS } from "./dispatcher.ts"
import { usagePoll } from "./usage-reader.ts"

const NOW = new Date(`2026-11-20T09:00:00.000Z`)
const UNTIL = new Date(NOW.getTime() + 24 * 3_600_000)
const LATER = new Date(NOW.getTime() + 6 * 24 * 3_600_000)

const held = (account: string): HeldAccount => ({
  account,
  subscription: account,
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
    due: async () => [],
    save: async () => true,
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
  return { recheck, clock, reads, lifted, logged, store }
}

Deno.test(`overlapping Codex polls select accounts and read the plan once`, async () => {
  const run = setup([], async () => refilled)
  let selections = 0
  run.store.due = async () => {
    selections++
    return [{ account: `codex`, subscription: `codex`, previous: null }]
  }
  await Promise.all([run.recheck(), run.recheck()])
  expect(selections).toBe(1)
  expect(run.reads).toEqual([`codex`])
})

Deno.test(`live Codex polls discard missing and expired weeks, then save a valid week alone`, async () => {
  const answer = structuredClone(refilled)
  const run = setup([], async () => answer)
  const saved: { at: number; limits: unknown }[] = []
  run.store.due = async () => [{ account: `codex`, subscription: `codex`, previous: null }]
  run.store.save = async (_target, _source, _reading, _at, limits) => {
    saved.push({ at: run.clock.at, limits })
    return true
  }
  const weekly = answer.output.reading.weekly
  answer.output.reading.weekly = null
  await run.recheck()
  run.clock.at += 60_000
  answer.output.reading.weekly = { percent: 2, resetsAt: NOW }
  await run.recheck()
  run.clock.at += 60_000
  answer.output.reading.weekly = weekly
  await run.recheck()
  expect(run.reads).toEqual([`codex`, `codex`, `codex`])
  expect(saved).toEqual([{ at: NOW.getTime() + 120_000, limits: refilled.output.limits }])
})

// https://github.com/spy4x/issuemill/issues/2483
for (
  const [scenario, expected] of [
    [`a free slot`, [1, 2]],
    [`a rested slot`, [1, 3]],
    [`a failed signal read`, [1, 3]],
    [`a failed usage poll`, [1, 2]],
    [`a pause or full queue`, [1]],
    [`an unchanged allowance`, [1]],
    [`a lost hold update`, [1]],
    [`a failed recheck`, [1]],
  ] as const
) {
  Deno.test(`Codex refill ranking with ${scenario}`, async () => {
    const controller = new AbortController()
    const accounts: string[] = []
    const run = setup(accounts, () => Promise.resolve(refilled))
    if (scenario === `an unchanged allowance`) {
      run.store.candidates = async () => accounts.map((name) => ({ ...held(name), until: LATER }))
    }
    if (scenario === `a lost hold update`) run.store.lift = () => Promise.resolve(false)
    if (scenario === `a failed recheck`) run.store.lift = () => Promise.reject(new Error())
    const rested = scenario === `a rested slot`
    let poll = 1
    const starts: number[] = []
    await dispatch({
      refreshUsage: recheckedPoll(
        async () => {
          if (poll === 2) {
            accounts.push(`codex-a`)
            if (scenario === `a failed usage poll`) throw new DiagnosticError(`usage failed`)
          }
        },
        run.recheck,
        (line) => run.logged.push(line),
      ),
      read: async () => {
        if (poll === 2 && scenario === `a failed signal read`) throw new Error()
        return {
          leads: rested && poll === 1 ? [`lead`] : [],
          free: poll === 1 || scenario !== `a pause or full queue`,
          settings: `same`,
        }
      },
      pass: async () => {
        starts.push(poll)
      },
      now: () => poll * POLL_MS,
      sleep: async () => {
        if (++poll > 4) controller.abort()
      },
      log: (line) => run.logged.push(line),
    }, controller.signal)
    expect(starts).toEqual(expected)
    expect(run.reads).toEqual([`codex-a`])
    if (scenario === `a failed usage poll`) {
      expect(run.logged).toContain(`dispatcher: usage not refreshed: usage failed`)
    }
  })
}

Deno.test(`refills during a pass queue one fresh pass`, async () => {
  const controller = new AbortController()
  const accounts: string[] = []
  const run = setup(accounts, () => Promise.resolve(refilled))
  const finish = Promise.withResolvers<void>()
  const seen: string[] = []
  let poll = 1
  await dispatch({
    refreshUsage: recheckedPoll(
      async () => {
        if (poll === 2 || poll === 3) accounts.push(`codex-${poll}`)
      },
      run.recheck,
      (line) => seen.push(line),
    ),
    read: async () => ({ leads: [], free: true, settings: `same` }),
    pass: async () => {
      seen.push(`pass`)
      if (poll === 1) {
        await finish.promise
        seen.push(`finished`)
      }
    },
    now: () => poll * POLL_MS,
    sleep: async () => {
      if (poll++ < 3) return
      finish.resolve()
      // Let the queued pass start without another poll to request it.
      await new Promise((resolve) => setTimeout(resolve, 0))
      controller.abort()
    },
    log: (line) => seen.push(line),
  }, controller.signal)
  expect(seen).toEqual([`pass`, `finished`, `pass`])
})

describe(`The recheck of held Codex accounts`, () => {
  it(`dates the plan read after candidate selection and before the reply`, async () => {
    const run = setup([`codex-a`], async () => {
      run.clock.at += 1000
      return refilled
    })
    run.store.candidates = async () => {
      run.clock.at += 1000
      return [held(`codex-a`)]
    }
    const starts: Date[] = []
    run.store.lift = async (_hold, _reading, startedAt) => {
      starts.push(startedAt)
      return true
    }
    await run.recheck()
    expect(starts).toEqual([new Date(NOW.getTime() + 1000)])
  })

  it(`keeps the hold if the returned window expired during the read`, async () => {
    const run = setup([`codex-a`], async () => {
      run.clock.at = LATER.getTime()
      return refilled
    })
    expect(await run.recheck()).toBe(false)
    expect(run.lifted).toEqual([])
  })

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
        return Promise.resolve(false)
      },
      () => {},
    )
    await expect(poll(() => {})).rejects.toThrow(`usage failed`)
    expect(calls).toEqual([`recheck`])
  })

  it(`logs its failure in one line and lets the poll go on`, async () => {
    const logged: string[] = []
    const poll = recheckedPoll(
      () => Promise.resolve(),
      () => Promise.reject(new DiagnosticError(`codex-a: no sign-in`)),
      (line) => logged.push(line),
    )
    await poll(() => {})
    expect(logged).toEqual([`dispatcher: Codex hold not rechecked: codex-a: no sign-in`])
  })
})
