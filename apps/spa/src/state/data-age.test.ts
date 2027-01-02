import { expect } from "@std/expect"
import { afterEach, describe, it } from "@std/testing/bdd"
import { signal } from "@preact/signals"
import {
  clearHiddenSkipped,
  clearSocketClosed,
  createDataAge,
  DATA_AGE_ALLOWANCE_MS,
  recheckDataAge,
  recordHiddenSkipped,
  recordSocketClosed,
  resetDataAgeLosses,
} from "./data-age.ts"

interface FakeClock {
  now: number
  timers: { id: number; at: number; fn: () => void }[]
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer: (id: ReturnType<typeof setTimeout>) => void
  advance: (ms: number) => void
}

function makeClock(start = 1_700_000_000_000): FakeClock {
  let nextId = 1
  const timers: { id: number; at: number; fn: () => void }[] = []
  const clock: FakeClock = {
    now: start,
    timers,
    setTimer: (fn, ms) => {
      const id = nextId++
      timers.push({ id, at: clock.now + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: (id) => {
      const idx = timers.findIndex((t) => t.id === (id as unknown as number))
      if (idx !== -1) timers.splice(idx, 1)
    },
    advance: (ms) => {
      clock.now += ms
      while (true) {
        const due = timers.filter((t) => t.at <= clock.now).sort((a, b) => a.at - b.at)
        if (due.length === 0) break
        const next = due[0]
        const idx = timers.indexOf(next)
        timers.splice(idx, 1)
        next.fn()
      }
    },
  }
  return clock
}

afterEach(() => {
  resetDataAgeLosses()
})

describe(`createDataAge`, () => {
  it(`stays null for 59 s after a live page loses the server, then sets readAt at 60 s`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      expect(age.readAt.value).toBeNull()
      age.fresh()
      expect(age.readAt.value).toBeNull()

      const lostAt = clock.now + 1_000
      clock.now = lostAt
      recordSocketClosed(lostAt)
      expect(age.readAt.value).toBeNull()

      clock.advance(59_000)
      expect(age.readAt.value).toBeNull()

      clock.advance(1_000)
      expect(age.readAt.value).toBe(new Date(lostAt).toISOString())
    } finally {
      age.dispose()
    }
  })

  it(`uses the earliest of socket close, hidden skip, and failed read`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      age.fresh()
      const base = clock.now

      // Failed read starts at +5s, socket closes at +2s, hidden skip at +8s.
      recordSocketClosed(base + 2_000)
      recordHiddenSkipped(base + 8_000)
      age.failed(base + 5_000)

      clock.now = base + 2_000 + DATA_AGE_ALLOWANCE_MS
      recheckDataAge()
      expect(age.readAt.value).toBe(new Date(base + 2_000).toISOString())

      // Next cycle: hidden skip is earliest (+1s), failed read at +5s, socket close at +8s.
      clearSocketClosed()
      clock.now = base + 100_000
      age.fresh()
      const base2 = clock.now
      recordHiddenSkipped(base2 + 1_000)
      age.failed(base2 + 5_000)
      recordSocketClosed(base2 + 8_000)
      clock.now = base2 + 1_000 + DATA_AGE_ALLOWANCE_MS
      recheckDataAge()
      expect(age.readAt.value).toBe(new Date(base2 + 1_000).toISOString())

      // Next cycle: failed read is earliest (+1s), hidden skip at +4s, socket close at +9s.
      clearSocketClosed()
      clock.now = base2 + 100_000
      age.fresh()
      const base3 = clock.now
      age.failed(base3 + 1_000)
      recordHiddenSkipped(base3 + 4_000)
      recordSocketClosed(base3 + 9_000)
      clock.now = base3 + 1_000 + DATA_AGE_ALLOWANCE_MS
      recheckDataAge()
      expect(age.readAt.value).toBe(new Date(base3 + 1_000).toISOString())
    } finally {
      age.dispose()
    }
  })

  it(`tracks a second hidden-tab skip after a fresh read without losing an earlier skip on a failing store`, () => {
    const clock = makeClock()
    const online = signal(true)
    const opts = {
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    }
    const recovered = createDataAge(opts)
    const stillFailing = createDataAge(opts)
    try {
      recovered.fresh()
      stillFailing.fresh()
      const firstSkip = clock.now + 10_000
      recordHiddenSkipped(firstSkip)
      // A second skip while still hidden keeps the earliest timestamp of that cycle.
      recordHiddenSkipped(firstSkip + 5_000)

      // Tab returns: one store gets a fresh read, the other fails.
      clock.now = firstSkip + 20_000
      recovered.fresh()
      stillFailing.failed(clock.now)

      // Tab hides again and misses another update.
      const secondSkip = firstSkip + 40_000
      clock.now = secondSkip
      recordHiddenSkipped(secondSkip)

      // Tab returns >60 s after the second skip: recovered uses secondSkip, stillFailing keeps firstSkip.
      clock.now = secondSkip + DATA_AGE_ALLOWANCE_MS + 5_000
      recheckDataAge()
      expect(recovered.readAt.value).toBe(new Date(secondSkip).toISOString())
      expect(stillFailing.readAt.value).toBe(new Date(firstSkip).toISOString())
    } finally {
      recovered.dispose()
      stillFailing.dispose()
    }
  })

  it(`sets readAt immediately when a hidden tab returns past 60 s since skipped update`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      age.fresh()
      const skippedAt = clock.now + 1_000
      clock.now = skippedAt
      recordHiddenSkipped(skippedAt)

      // Suppose the browser throttled timers while hidden; clock jumps past 60 s before recheck.
      clock.now = skippedAt + DATA_AGE_ALLOWANCE_MS + 5_000
      expect(age.readAt.value).toBeNull()
      recheckDataAge()
      expect(age.readAt.value).toBe(new Date(skippedAt).toISOString())
    } finally {
      age.dispose()
    }
  })

  it(`sets readAt immediately when opened over a saved copy`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      const savedAt = clock.now - 5_000
      age.copied(savedAt)
      expect(age.readAt.value).toBe(new Date(savedAt).toISOString())
    } finally {
      age.dispose()
    }
  })

  it(`sets readAt immediately when device goes offline over a live page`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      const freshAt = clock.now
      age.fresh()
      expect(age.readAt.value).toBeNull()

      clock.now += 1_000
      online.value = false
      expect(age.readAt.value).toBe(new Date(freshAt).toISOString())

      // Back online with no loss clears readAt immediately.
      online.value = true
      expect(age.readAt.value).toBeNull()
    } finally {
      age.dispose()
    }
  })

  it(`clears readAt and ignores older losses after a fresh read succeeds`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      age.fresh()
      const lostAt = clock.now
      recordSocketClosed(lostAt)
      clock.advance(DATA_AGE_ALLOWANCE_MS)
      expect(age.readAt.value).toBe(new Date(lostAt).toISOString())

      // Fresh read succeeds while the older socket close timestamp is still recorded.
      clock.now += 5_000
      age.fresh()
      expect(age.readAt.value).toBeNull()
      expect(clock.timers).toHaveLength(0)

      // Even after rechecking, the older loss (< freshAt) is ignored.
      clearSocketClosed()
      clearHiddenSkipped()
      recheckDataAge()
      expect(age.readAt.value).toBeNull()
    } finally {
      age.dispose()
    }
  })

  it(`cancels pending timer and clears state on reset`, () => {
    const clock = makeClock()
    const online = signal(true)
    const age = createDataAge({
      now: () => clock.now,
      online,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    })
    try {
      age.fresh()
      age.failed(clock.now)
      expect(clock.timers).toHaveLength(1)
      age.reset()
      expect(clock.timers).toHaveLength(0)
      expect(age.readAt.value).toBeNull()
    } finally {
      age.dispose()
    }
  })
})
