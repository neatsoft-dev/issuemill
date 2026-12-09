import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { NTFY_MAX_BYTES, type Push, PushKind } from "@server/engine-pushes/push.ts"
import { envOf } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { DIGEST_TITLE, main, NOT_LIVE_SKIP, notStored, type ReportCliDeps } from "./cli.ts"
import type { StoredDigest } from "./store.ts"
import { FULL, NOW, QUIET, RUNS } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

interface World {
  deps: ReportCliDeps
  reads: { since: Date; now: Date }[]
  pushes: Push[]
  stored: StoredDigest[]
}

function world(env: Record<string, string | undefined> = {}, facts = FULL): World {
  const reads: World[`reads`] = []
  const pushes: Push[] = []
  const stored: StoredDigest[] = []
  const { obstacles, ...rest } = facts
  return {
    reads,
    pushes,
    stored,
    deps: {
      now: () => NOW,
      read: (since, now) => {
        reads.push({ since, now })
        return Promise.resolve({ ...rest, since })
      },
      obstacles: () => Promise.resolve(obstacles),
      env: envOf(env),
      push: (push) => {
        pushes.push(push)
        return Promise.resolve({ sent: true, detail: `sent to the live topic` })
      },
      store: (digest) => {
        stored.push(digest)
        return Promise.resolve(`digest-${stored.length}`)
      },
    },
  }
}

Deno.test(`the report of the last 24 hours is printed by default`, async () => {
  const w = world({}, QUIET)
  const outcome = await main([], w.deps)
  expect(w.reads).toEqual([{ since: new Date(NOW.getTime() - 86_400_000), now: NOW }])
  expect(outcome).toEqual({
    code: 0,
    text: QUIET_TEXT.replace(`2026-11-11 21:00`, `2026-11-11 03:00`),
  })
})

Deno.test(`without --ntfy the report is printed and nothing is stored or pushed`, async () => {
  for (const env of [{}, { ENGINE_PUSHES_LIVE: `true` }]) {
    const w = world(env)
    expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
    expect(w.stored).toEqual([])
    expect(w.pushes).toEqual([])
  }
})

/** The row `--since 6h --ntfy` stores for the full facts. */
function fullStored(): StoredDigest {
  const since = new Date(NOW.getTime() - 6 * 3_600_000)
  const { obstacles, ...rest } = FULL
  return {
    at: NOW,
    since,
    text: FULL_TEXT,
    facts: { ...rest, since, obstacles, memory: undefined },
    summary: null,
  }
}

const SUMMARY = `Merged 4 issues for $12.\nspy4x/shop#11 needs a chart library.`

Deno.test(`--ntfy stores the summary with the digest and the push begins with it`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  const asked: unknown[] = []
  w.deps.summarise = (facts) => {
    asked.push(facts)
    return Promise.resolve(SUMMARY)
  }
  const outcome = await main([`--ntfy`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\nPush: sent to the live topic.` })
  expect(asked).toEqual([fullStored().facts])
  expect(w.stored).toEqual([{ ...fullStored(), summary: SUMMARY }])
  expect(w.pushes).toEqual([{
    kind: PushKind.Digest,
    title: DIGEST_TITLE,
    body: `${SUMMARY}\n\n${FULL_TEXT}`,
  }])
})

Deno.test(`a summary call that fails leaves the digest stored and pushed without one`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.summarise = () => Promise.reject(new Error(`claude is gone`))
  const outcome = await main([`--ntfy`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\nPush: sent to the live topic.` })
  expect(w.stored).toEqual([fullStored()])
  expect(w.pushes).toEqual([{ kind: PushKind.Digest, title: DIGEST_TITLE, body: FULL_TEXT }])
})

Deno.test(`a summary call that throws at once leaves the digest stored and pushed without one`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.summarise = () => {
    throw new Error(`claude is gone`)
  }
  const outcome = await main([`--ntfy`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\nPush: sent to the live topic.` })
  expect(w.stored).toEqual([fullStored()])
  expect(w.pushes).toEqual([{ kind: PushKind.Digest, title: DIGEST_TITLE, body: FULL_TEXT }])
})

Deno.test(`without --ntfy no summary is asked for`, async () => {
  const w = world()
  let asked = 0
  w.deps.summarise = () => Promise.resolve(`${asked++}`)
  await main([`--since`, `6h`], w.deps)
  expect(asked).toBe(0)
})

Deno.test(`--since sets the window`, async () => {
  const w = world()
  expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
  expect(w.reads[0].since).toEqual(new Date(NOW.getTime() - 6 * 3_600_000))
})

Deno.test(`--ntfy while pushes are not live stores the digest, pushes nothing and says it was skipped`, async () => {
  for (const env of [{}, { ENGINE_PUSHES_LIVE: `false` }, { ENGINE_PUSHES_LIVE: `yes` }]) {
    const w = world(env)
    const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
    expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\n${NOT_LIVE_SKIP}` })
    expect(w.stored).toEqual([fullStored()])
    expect(w.pushes).toEqual([])
  }
})

Deno.test(`--ntfy when live stores the whole report and pushes it cut to a push's size`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  const outcome = await main([`--ntfy`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\nPush: sent to the live topic.` })
  expect(w.stored).toEqual([fullStored()])
  expect(w.pushes).toEqual([{ kind: PushKind.Digest, title: DIGEST_TITLE, body: FULL_TEXT }])

  const long = world({ ENGINE_PUSHES_LIVE: `true` }, {
    ...FULL,
    runs: Array.from({ length: 40 }, (_, n) => ({ ...RUNS[1], id: `run-${n}` })),
  })
  await main([`--ntfy`, `--since`, `2h`], long.deps)
  const body = long.pushes[0].body
  expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(NTFY_MAX_BYTES)
  expect(body).toMatch(/\d+ items left out\. All of them: deno task engine:report --since 2h$/)
  const whole = long.stored[0].text
  expect(new TextEncoder().encode(whole).length).toBeGreaterThan(NTFY_MAX_BYTES)
  expect(whole).not.toContain(`items left out`)
})

Deno.test(`a push that was not sent leaves the report's exit code 0 and says why`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.push = () => Promise.resolve({ sent: false, detail: `ENGINE_NTFY_TOPIC is not set` })
  const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
  expect(outcome).toEqual({
    code: 0,
    text: `${FULL_TEXT}\n\nPush not sent: ENGINE_NTFY_TOPIC is not set.`,
  })
  expect(w.stored).toEqual([fullStored()])
})

/** A store that fails with a message longer than the output keeps. */
const failingStore = () =>
  Promise.reject(new Error(`relation "digests" does not exist ${`x`.repeat(300)}`))

Deno.test(`a failed store while pushes are not live exits with 1 and says so above the skip line`, async () => {
  const w = world()
  w.deps.store = failingStore
  const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
  const line = notStored(new Error(`relation "digests" does not exist ${`x`.repeat(300)}`))
  expect(line.length).toBe(`Digest not stored: .`.length + 200)
  expect(outcome).toEqual({ code: 1, text: `${FULL_TEXT}\n\n${line}\n${NOT_LIVE_SKIP}` })
  expect(w.pushes).toEqual([])
})

Deno.test(`a failed store when live still pushes the digest and exits with 1`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.store = failingStore
  const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
  const line = notStored(new Error(`relation "digests" does not exist ${`x`.repeat(300)}`))
  expect(outcome).toEqual({
    code: 1,
    text: `${FULL_TEXT}\n\n${line}\nPush: sent to the live topic.`,
  })
  expect(w.pushes).toEqual([{ kind: PushKind.Digest, title: DIGEST_TITLE, body: FULL_TEXT }])
})

Deno.test(`a bad argument exits with 2 and reads nothing`, async () => {
  const cases: [string[], string][] = [
    [[`--since`, `soon`], `not a duration: soon`],
    [[`--since`, `0`], `a duration is 1 second to 7 days`],
    [[`--since`, `8d`], `a duration is 1 second to 7 days`],
    [[`--since`], `--since needs a duration`],
    [[`--since`, `1h`, `--since`, `2h`], `--since is given twice`],
    [[`--ntfy`, `--ntfy`], `--ntfy is given twice`],
    [[`--push`], `unknown argument --push`],
    [[`24h`], `unknown argument 24h`],
  ]
  for (const [args, error] of cases) {
    const w = world()
    const outcome = await main(args, w.deps)
    expect(outcome.code).toBe(2)
    expect(outcome.text).toContain(error)
    expect(outcome.text).toContain(`usage: engine:report`)
    expect(w.reads).toEqual([])
    expect(w.stored).toEqual([])
  }
})

Deno.test(`a failed read exits with 1 and stores and pushes nothing`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.read = () => Promise.reject(new Error(`engine_runs rows are unreadable`))
  expect(await main([`--ntfy`], w.deps)).toEqual({
    code: 1,
    text: `the report could not be read: engine_runs rows are unreadable`,
  })
  expect(w.stored).toEqual([])
  expect(w.pushes).toEqual([])
})

Deno.test(`the group sections reach the report and its stored facts, read with the merged issues`, async () => {
  const w = world()
  const asked: unknown[] = []
  const groups = [{
    name: `Main`,
    runs: 1,
    merged: 0,
    windowMicros: 0,
    todayMicros: 0,
    limitUsd: 40,
    held: false,
  }]
  w.deps.groups = (since, now, done) => {
    asked.push({ since, now, done })
    return Promise.resolve(groups)
  }
  const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
  expect(asked).toEqual([{ since: w.reads[0].since, now: NOW, done: FULL.done }])
  expect(outcome.text).toContain(`\n\nGroup Main\n- 1 run, 0 merged, $0.00 spent in the window\n`)
  expect(w.stored[0].facts.groups).toEqual(groups)
})

Deno.test(`a group reader that fails leaves the report whole, without group sections`, async () => {
  for (
    const fail of [() => Promise.reject(new Error(`no groups`)), () => {
      throw new Error(`no`)
    }]
  ) {
    const w = world()
    w.deps.groups = fail
    expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
  }
})

Deno.test(`stopped deploys open the report, and a reader that fails leaves them out`, async () => {
  const w = world({}, QUIET)
  const since = new Date(Date.UTC(2026, 10, 30, 13, 37))
  w.deps.deploys = () => Promise.resolve({ since, why: `the checkout is dirty` })
  const outcome = await main([], w.deps)
  expect(outcome.text.split(`\n`)[0]).toBe(
    `Deploys stopped since 2026-11-30 13:37 UTC: the checkout is dirty`,
  )
  w.deps.deploys = () => Promise.reject(new Error(`unreadable`))
  expect((await main([], w.deps)).text).not.toContain(`Deploys stopped`)
})

Deno.test(`long red mains open the report, and a reader that fails leaves them out`, async () => {
  const w = world({}, QUIET)
  const since = new Date(Date.UTC(2026, 10, 30, 2, 5))
  const seen: Date[] = []
  w.deps.redMains = (now) => {
    seen.push(now)
    return Promise.resolve([{ since, line: `main of acme/a is red.` }])
  }
  const outcome = await main([], w.deps)
  expect(seen).toEqual([NOW])
  expect(outcome.text.split(`\n`)[0]).toBe(
    `Red main holds merges since 2026-11-30 02:05 UTC: main of acme/a is red.`,
  )
  w.deps.redMains = () => Promise.resolve([])
  const none = await main([`--ntfy`], w.deps)
  expect(none.text).not.toContain(`Red main`)
  expect(`redMains` in w.stored[0].facts).toBe(false)
  for (
    const fail of [() => Promise.reject(new Error(`unreadable`)), () => {
      throw new Error(`no`)
    }]
  ) {
    w.deps.redMains = fail
    expect((await main([`--since`, `6h`], w.deps)).text).toBe(QUIET_TEXT)
  }
})

Deno.test(`the memory checkout's state reaches the report's obstacles`, async () => {
  const w = world({}, QUIET)
  w.deps.memory = () => Promise.resolve({ dirty: 2, behind: 0 })
  const outcome = await main([], w.deps)
  expect(outcome.text).toContain(
    `- the memory checkout has 2 uncommitted changes`,
  )
})
