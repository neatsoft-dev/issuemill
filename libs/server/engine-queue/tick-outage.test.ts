import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Push, PushKind } from "@server/engine-pushes/+lib.ts"
import { tickOutage } from "./tick-outage.ts"

const START = Date.parse(`2026-11-12T05:00:00.000Z`)
const PRIVATE = `private-value-2279`
const CAUSE = `GitHub: not signed in`
/** The dispatcher's poll, the usual gap between two failures. */
const POLL_SEC = 15

/** `n` minutes after the process started; a negative one is before it. */
const minute = (n: number) => new Date(START + n * 60_000)

/**
 * An outage on a fake clock that starts at {@link START}: `lastTick` is the newest tick the
 * database holds, `mark` the stored mark, `sends` whether each push goes out (the last one counts
 * for every later push) and `down` makes every database call throw a private text.
 */
function setup(
  { lastTick = null, mark = null, sends = [true] }: {
    lastTick?: Date | null
    mark?: Date | null
    sends?: boolean[]
  } = {},
) {
  let now = START
  const pushes: Push[] = []
  const at: number[] = []
  const log: string[] = []
  const state = {
    down: false,
    reads: 0,
    mark: mark?.toISOString() ?? null,
    /** What a push waits for before it answers. */
    slow: Promise.resolve(),
  }
  const db = <T>(answer: () => T): Promise<T> =>
    state.down ? Promise.reject(new Error(PRIVATE)) : Promise.resolve(answer())
  const outage = tickOutage({
    lastTick: () => {
      state.reads++
      return db(() => lastTick)
    },
    marks: {
      get: () => db(() => state.mark),
      set: (_, value) =>
        db(() => {
          state.mark = value
        }),
    },
    push: async (push) => {
      const sent = sends[Math.min(pushes.length, sends.length - 1)]
      pushes.push(push)
      at.push((now - START) / 60_000)
      await state.slow
      return { sent, detail: sent ? `sent to the live topic` : `ntfy answered 502` }
    },
    now: () => new Date(now),
    log: (text) => log.push(text),
  })
  const jump = (min: number) => now = minute(min).getTime()
  return {
    outage,
    pushes,
    /** The minute each push was tried at. */
    at,
    log,
    state,
    jump,
    /** Fails every `everySec` seconds from minute `from` to minute `to`, both included. */
    async failing(from: number, to: number, everySec = POLL_SEC) {
      for (let sec = from * 60; sec <= to * 60; sec += everySec) {
        jump(sec / 60)
        await outage.failed(CAUSE)
      }
    },
  }
}

Deno.test(`ticks failing for 59 minutes since the last good one push nothing and read no database`, async () => {
  const { outage, failing, pushes, state } = setup()
  outage.good()
  await failing(0, 59)
  expect(pushes).toEqual([])
  expect(state.reads).toBe(0)
})

Deno.test(`ticks failing for an hour since the last good one send one urgent push`, async () => {
  const { outage, failing, pushes, at, log, state } = setup()
  outage.good()
  await failing(0, 300)
  expect(at).toEqual([60])
  expect(pushes[0].kind).toBe(PushKind.Urgent)
  expect(pushes[0].body).toContain(CAUSE)
  expect(state.mark).toBe(minute(60).toISOString())
  expect(log).toEqual([`tick-outage: push: sent to the live topic`])
})

Deno.test(`after a restart the push waits until ticks failed for 10 minutes, then goes out once`, async () => {
  const { failing, at } = setup({ lastTick: minute(-120) })
  await failing(0, 9.75)
  expect(at).toEqual([])
  await failing(10, 90)
  expect(at).toEqual([10])
})

Deno.test(`a restart in an outage already pushed sends no second push`, async () => {
  const { failing, pushes } = setup({ lastTick: minute(-120), mark: minute(-30) })
  await failing(0, 180)
  expect(pushes).toEqual([])
})

Deno.test(`a mark older than the last good tick does not hold back a new outage's push`, async () => {
  const { failing, at } = setup({ lastTick: minute(-120), mark: minute(-600) })
  await failing(0, 90)
  expect(at).toEqual([10])
})

Deno.test(`a push that did not go out is tried again after 5 minutes, and no more once sent`, async () => {
  const { failing, at, state } = setup({ lastTick: minute(-120), sends: [false, true] })
  await failing(10, 14)
  expect(at).toEqual([])
  await failing(14.25, 24.75)
  expect(at).toEqual([20])
  expect(state.mark).toBe(null)
  await failing(25, 120)
  expect(at).toEqual([20, 25])
  expect(state.mark).toBe(minute(25).toISOString())
})

Deno.test(`a second outage after a good tick sends a second push`, async () => {
  const { outage, failing, at, jump } = setup({ lastTick: minute(-120) })
  await failing(0, 20)
  jump(21)
  outage.good()
  await failing(22, 200)
  expect(at).toEqual([10, 81])
})

Deno.test(`a good tick another process committed ends the outage, so the next one pushes again`, async () => {
  const last = minute(-120)
  const { failing, at } = setup({ lastTick: last })
  await failing(0, 20)
  last.setTime(minute(21).getTime())
  await failing(22, 80)
  expect(at).toEqual([10])
  await failing(80.25, 90)
  expect(at).toEqual([10, 81])
})

Deno.test(`failures over 30 minutes apart are separate, so none pushes`, async () => {
  const { failing, pushes } = setup({ lastTick: minute(-120) })
  await failing(0, 310, 31 * 60)
  expect(pushes).toEqual([])
})

Deno.test(`failures 30 minutes apart are one outage`, async () => {
  const { failing, at } = setup({ lastTick: minute(-120) })
  await failing(0, 90, 30 * 60)
  expect(at).toEqual([30])
})

Deno.test(`with the database down, one push goes out an hour after the start and its mark is stored later`, async () => {
  const { failing, at, log, state } = setup()
  state.down = true
  await failing(0, 180)
  expect(at).toEqual([60])
  expect(log.join(`\n`)).not.toContain(PRIVATE)
  expect(new Set(log)).toEqual(
    new Set([
      `tick-outage: last good tick not read: unexpected error`,
      `tick-outage: mark not read: unexpected error`,
      `tick-outage: push: sent to the live topic`,
      `tick-outage: mark not stored: unexpected error`,
    ]),
  )
  expect(state.mark).toBe(null)
  state.down = false
  await failing(181, 200)
  expect(at).toEqual([60])
  expect(state.mark).toBe(minute(60).toISOString())
})

Deno.test(`an engine that never had a good tick pushes an hour after its start`, async () => {
  const { failing, at } = setup()
  await failing(0, 90)
  expect(at).toEqual([60])
})

Deno.test(`an unreadable mark does not hold back the push`, async () => {
  const { failing, at, state } = setup({ lastTick: minute(-120) })
  state.mark = PRIVATE
  await failing(0, 20)
  expect(at).toEqual([10])
})

Deno.test(`two failures at the same time send one push`, async () => {
  const { outage, failing, jump, pushes, state } = setup({ lastTick: minute(-120) })
  await failing(0, 9)
  const { promise, resolve } = Promise.withResolvers<void>()
  state.slow = promise
  jump(10)
  const first = outage.failed(CAUSE)
  // Past the retry's 5 minutes, so only the push in hand holds the second one back.
  jump(16)
  const second = outage.failed(CAUSE)
  resolve()
  await Promise.all([first, second])
  expect(pushes.length).toBe(1)
})

Deno.test(`a tick that commits while the database is asked stops the push`, async () => {
  const { outage, failing, jump, pushes } = setup({ lastTick: minute(-120) })
  await failing(0, 9)
  jump(10)
  const failed = outage.failed(CAUSE)
  outage.good()
  await failed
  expect(pushes).toEqual([])
})
