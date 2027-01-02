import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { FakeTime } from "@std/testing/time"
import { type Push, PushKind } from "@server/engine-pushes/+lib.ts"
import { githubOutage } from "./github-outage.ts"
import { ghCli } from "./github.ts"
import { GITHUB_REST_KEY, restAllowance, type RestShortage } from "./github-rest.ts"
import { localTime } from "./standstill.ts"

const START = Date.parse(`2027-01-02T05:00:00.000Z`)
const RESET = START + 60 * 60_000

/** The dispatcher's polls on a fake clock, over marks that a second `setup` can go on with. */
function setup({ sends = true, marks = new Map<string, string>() } = {}) {
  const pushes: Push[] = []
  const log: string[] = []
  const state = { sends, now: START, shortage: null as RestShortage | null, told: 0, down: false }
  const run = githubOutage({
    shortage: () => state.shortage,
    marks: {
      get: (key) =>
        state.down
          ? Promise.reject(new Error(`private-value`))
          : Promise.resolve(marks.get(key) ?? null),
      set: (key, value) => Promise.resolve(void marks.set(key, value)),
      clear: (key) => Promise.resolve(void marks.delete(key)),
    },
    announce: () => Promise.resolve(void state.told++),
    push: (push) => {
      pushes.push(push)
      return Promise.resolve({ sent: state.sends, detail: state.sends ? `sent` : `ntfy is down` })
    },
    now: () => new Date(state.now),
    log: (text) => log.push(text),
  })
  const poll = async (minute: number, shortage: RestShortage | null) => {
    state.now = START + minute * 60_000
    state.shortage = shortage
    await run()
  }
  const kept = () => JSON.parse(marks.get(GITHUB_REST_KEY) ?? `null`)
  return { poll, kept, marks, pushes, log, state }
}

const low = { reset: RESET, usedUp: false }
const usedUp = { reset: RESET, usedUp: true }

Deno.test(`a low allowance is kept for the import and pushes nothing`, async () => {
  const { poll, kept, pushes, state } = setup()
  await poll(0, null)
  expect(kept()).toBeNull()
  await poll(1, low)
  await poll(2, low)
  expect(kept()).toEqual({ ...low, pushed: false })
  expect(pushes).toEqual([])
  expect(state.told).toBe(1)
})

Deno.test(`a used-up allowance pushes once, also across a restart, and a new outage pushes again`, async () => {
  const { poll, kept, marks, pushes } = setup()
  await poll(0, low)
  await poll(1, usedUp)
  await poll(2, usedUp)
  // GitHub's reset can move by a second between two answers.
  await poll(3, { reset: RESET + 1000, usedUp: true })
  expect(pushes.map(({ kind }) => kind)).toEqual([PushKind.Notice])
  const until = localTime(new Date(RESET), new Date(START))
  expect(pushes[0].title).toBe(`Engine: GitHub requests used up until ${until}`)
  expect(kept()).toEqual({ reset: RESET + 1000, usedUp: true, pushed: true })

  const restarted = setup({ marks })
  await restarted.poll(4, null)
  await restarted.poll(5, usedUp)
  expect(restarted.pushes).toEqual([])
  expect(restarted.kept()).toEqual({ reset: RESET + 1000, usedUp: true, pushed: true })
  await restarted.poll(70, { reset: RESET + 3_600_000, usedUp: true })
  expect(restarted.pushes).toHaveLength(1)
})

Deno.test(`used-up requests take their own reset over a later low mark's`, async () => {
  const { poll, kept } = setup()
  await poll(0, { reset: RESET + 60_000, usedUp: false })
  await poll(1, usedUp)
  expect(kept()).toEqual({ ...usedUp, pushed: true })
})

Deno.test(`the reset clears what is kept and tells open pages`, async () => {
  const { poll, marks, state } = setup()
  await poll(0, usedUp)
  expect(state.told).toBe(1)
  await poll(59, null)
  expect(state.told).toBe(1)
  await poll(60, null)
  expect(marks.size).toBe(0)
  expect(state.told).toBe(2)
})

Deno.test(`a push that did not go out is tried again after 5 minutes`, async () => {
  const { poll, kept, pushes, state } = setup({ sends: false })
  await poll(0, usedUp)
  await poll(4, usedUp)
  expect(pushes).toHaveLength(1)
  expect(kept().pushed).toBe(false)
  state.sends = true
  await poll(5, usedUp)
  await poll(11, usedUp)
  expect(pushes).toHaveLength(2)
  expect(kept().pushed).toBe(true)
})

Deno.test(`a database failure is one line without its text, and the next poll goes on`, async () => {
  const { poll, kept, log, state } = setup()
  state.down = true
  await poll(0, usedUp)
  expect(log).toEqual([`github-outage: failed: unexpected error`])
  state.down = false
  await poll(1, usedUp)
  expect(kept().pushed).toBe(true)
})

/**
 * The dispatcher's own parts, once a minute: one REST read through `gh`, which shows no headers,
 * refused while `refused` says so, then the outage poll.
 */
function wired() {
  const marks = new Map<string, string>()
  const pushes: Push[] = []
  const allowance = restAllowance()
  let down = true
  const github = ghCli(
    () =>
      Promise.resolve(
        down
          ? { success: false, code: 1, stdout: ``, stderr: `gh: API rate limit exceeded` }
          : { success: true, code: 0, stdout: `[]`, stderr: `` },
      ),
    undefined,
    undefined,
    allowance,
  )
  const poll = githubOutage({
    shortage: () => allowance.shortage(),
    marks: {
      get: (key) => Promise.resolve(marks.get(key) ?? null),
      set: (key, value) => Promise.resolve(void marks.set(key, value)),
      clear: (key) => Promise.resolve(void marks.delete(key)),
    },
    announce: () => Promise.resolve(),
    push: (push) => {
      pushes.push(push)
      return Promise.resolve({ sent: true, detail: `sent` })
    },
    now: () => new Date(),
    log: () => {},
  })
  const minutes = async (time: FakeTime, count: number, refused: boolean) => {
    down = refused
    for (let i = 0; i < count; i++) {
      await github.listMilestones(`acme/shop`).catch(() => {})
      await poll()
      time.tick(60_000)
    }
  }
  return { allowance, pushes, poll, minutes }
}

Deno.test(`a long outage without headers tells the owner once and names no time`, async () => {
  using time = new FakeTime(START)
  const { pushes, minutes } = wired()
  await minutes(time, 40, true)
  await minutes(time, 20, false)
  expect(pushes.map(({ title }) => title)).toEqual([`Engine: GitHub requests used up`])
  expect(pushes[0].body).not.toMatch(/\d:\d\d/)
})

Deno.test(`refusals without headers that stop within five minutes push nothing`, async () => {
  using time = new FakeTime(START)
  const { pushes, minutes } = wired()
  await minutes(time, 3, true)
  await minutes(time, 20, false)
  expect(pushes).toEqual([])
})

Deno.test(`headers after guessed pauses give the one notice its time`, async () => {
  using time = new FakeTime(START)
  const { allowance, pushes, minutes } = wired()
  await minutes(time, 3, true)
  expect(pushes).toEqual([])
  allowance.saw(
    new Headers({ "x-ratelimit-remaining": `0`, "x-ratelimit-reset": `${RESET / 1000}` }),
  )
  await minutes(time, 57, true)
  await minutes(time, 20, false)
  const until = localTime(new Date(RESET), new Date(START))
  expect(pushes.map(({ title }) => title)).toEqual([
    `Engine: GitHub requests used up until ${until}`,
  ])
})

Deno.test(`a reset from headers sooner than the guessed row's end still gets the notice`, async () => {
  using time = new FakeTime(START)
  const { allowance, pushes, minutes } = wired()
  await minutes(time, 2, true)
  const reset = Date.now() + 3 * 60_000
  allowance.saw(
    new Headers({ "x-ratelimit-remaining": `0`, "x-ratelimit-reset": `${reset / 1000}` }),
  )
  await minutes(time, 1, true)
  const until = localTime(new Date(reset), new Date(START))
  expect(pushes.map(({ title }) => title)).toEqual([
    `Engine: GitHub requests used up until ${until}`,
  ])
})

Deno.test(`a low allowance before refusals without headers does not delay the notice`, async () => {
  using time = new FakeTime(START)
  const { allowance, pushes, poll, minutes } = wired()
  allowance.saw(
    new Headers({ "x-ratelimit-remaining": `500`, "x-ratelimit-reset": `${RESET / 1000}` }),
  )
  for (let minute = 0; minute < 8; minute++) {
    await minutes(time, 1, true)
    // A pause can be over at a poll that comes before the next refusal.
    await poll()
  }
  expect(pushes.map(({ title }) => title)).toEqual([`Engine: GitHub requests used up`])
})
