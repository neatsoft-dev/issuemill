import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import {
  CI_TIMEOUT_MS,
  ciTokenOf,
  heldBy,
  type HeldPass,
  heldStop,
  type LoadLimits,
  machineSignals,
  PRESSURE_FILE,
  pressureLimitOf,
  pressureOf,
  readOnce,
  type SignalHost,
} from "./load-hold.ts"
import { HELD_DAYS } from "./testing/held-passes.ts"

const LIMITS: LoadLimits = { pressure: 40 }
const TOKEN = `sample-ci-token`
const ACCOUNTS = `/opt/ringmaster/infra/envs/.env.accounts`
/** Woodpecker's queue on the test installation's server (`TEST_INSTALL.woodpeckerUrl`). */
const CI_QUEUE_URL = `https://ci.example.com/api/queue/info`

Deno.test(`the pressure limit is 40 unset or invalid, 0 is off, and it stops at 100`, () => {
  expect(pressureLimitOf(undefined)).toBe(40)
  expect(pressureLimitOf(`0`)).toBe(0)
  expect(pressureLimitOf(`100`)).toBe(100)
  for (const bad of [`101`, `-1`, `05`, `12.5`, ``, ` 7`, `1e1`]) {
    expect(pressureLimitOf(bad)).toBe(40)
  }
})

Deno.test(`one pass reads each signal once, however often it is asked`, async () => {
  const reads = { pressure: 0, ci: 0 }
  const once = readOnce({
    pressure: () => Promise.resolve(++reads.pressure),
    ciPending: () => Promise.resolve(++reads.ci),
  })
  expect([await once.pressure(), await once.pressure()]).toEqual([1, 1])
  expect([await once.ciPending(), await once.ciPending()]).toEqual([1, 1])
  expect(reads).toEqual({ pressure: 1, ci: 1 })
})

/** A source whose backlog read is counted, answering `pending` and `byRepo`. */
const countedBacklog = (pending: number | null, byRepo: Record<string, number> | null) => {
  const reads = { ciPending: 0, ciBacklog: 0 }
  const source = {
    pressure: () => Promise.resolve(null),
    ciPending: () => (reads.ciPending++, Promise.resolve(pending)),
    ciBacklog:
      () => (reads.ciBacklog++, Promise.resolve(pending === null ? null : { pending, byRepo })),
  }
  return { source, reads }
}

Deno.test(`one pass makes one backlog read for both the count and the split`, async () => {
  const { source, reads } = countedBacklog(5, { "acme/seed": 5 })
  const once = readOnce(source)
  expect(await once.ciPending()).toBe(5)
  expect(await once.ciBacklog?.()).toEqual({ pending: 5, byRepo: { "acme/seed": 5 } })
  expect(await once.ciPending()).toBe(5)
  expect(reads).toEqual({ ciPending: 0, ciBacklog: 1 })
})

Deno.test(`a source with only a count gives no split`, async () => {
  const once = readOnce({
    pressure: () => Promise.resolve(null),
    ciPending: () => Promise.resolve(3),
  })
  expect(await once.ciPending()).toBe(3)
  expect(await once.ciBacklog()).toEqual({ pending: 3, byRepo: null })
})

Deno.test(`a failed or unreadable backlog read is null for both`, async () => {
  const failing = readOnce({
    pressure: () => Promise.resolve(null),
    ciPending: () => Promise.reject(new Error(`down`)),
  })
  expect([await failing.ciPending(), await failing.ciBacklog()]).toEqual([null, null])
  const unread = readOnce(countedBacklog(null, null).source)
  expect([await unread.ciPending(), await unread.ciBacklog()]).toEqual([null, null])
})

Deno.test(`the pressure is the some line's avg60, whatever the full line says`, () => {
  const text = `some avg10=1.00 avg60=41.25 avg300=3.00 total=9\nfull avg10=0 avg60=99.00 total=1\n`
  expect(pressureOf(text)).toBe(41.25)
  expect(pressureOf(`some avg60=100`)).toBe(100)
  expect(pressureOf(`some avg60=0.00 total=0`)).toBe(0)
})

Deno.test(`a malformed pressure file reads as unreadable`, () => {
  for (
    const bad of [
      ``,
      `busy`,
      `full avg60=50.00`,
      `some avg10=50.00`,
      `some avg60=100.01`,
      `some avg60=999`,
      `some avg60=1000`,
      `some avg60=-5.00`,
      `some avg60=5.123`,
      `some avg60=1e2`,
      `some xavg60=50.00`,
    ]
  ) {
    expect(pressureOf(bad)).toBe(null)
  }
})

/** A pressure signal with this reading that counts how often it is asked. */
function counted(pressure: number | null) {
  const asked = { pressure: 0 }
  return { asked, signals: { pressure: () => (asked.pressure++, Promise.resolve(pressure)) } }
}

Deno.test(`pressure above its limit holds, and one equal to it does not`, async () => {
  expect(await heldBy(LIMITS, counted(40).signals)).toBe(null)
  expect(await heldBy(LIMITS, counted(40.01).signals)).toEqual({
    signal: `cpu-pressure`,
    value: 40.01,
    limit: 40,
    why: `host CPU pressure 40.01% over 40%`,
  })
})

Deno.test(`a pressure file at 62.65% holds at a limit of 60, not at 95`, async () => {
  const { fake } = host(json({ stats: { pending_count: 0, running_count: 0 } }), {
    [PRESSURE_FILE]: `some avg10=62.10 avg60=62.65 avg300=44.00 total=2\n` +
      `full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`,
  })
  const at = (pressure: number) => heldBy({ pressure }, machineSignals(fake))
  expect((await at(60))?.why).toBe(`host CPU pressure 62.65% over 60%`)
  expect(await at(95)).toBe(null)
})

Deno.test(`every pass the CPU held from 20 to 26 December still holds, for the same reason`, async () => {
  let passes = 0
  for (const { signal, limit, readings } of HELD_DAYS) {
    if (signal !== `cpu-pressure`) continue
    for (const value of readings) {
      const hold = await heldBy({ pressure: limit }, counted(value).signals)
      expect(hold).toMatchObject({ signal, value, limit })
      passes++
    }
  }
  expect(passes).toBe(375)
})

Deno.test(`an unreadable pressure never holds`, async () => {
  expect(await heldBy(LIMITS, counted(null).signals)).toBe(null)
})

Deno.test(`a limit of 0 reads no pressure and holds nothing`, async () => {
  const { asked, signals } = counted(99)
  expect(await heldBy({ pressure: 0 }, signals)).toBe(null)
  expect(asked).toEqual({ pressure: 0 })
})

/** A host with these files and this Woodpecker answer, recording each request. */
function host(
  answer: () => Promise<Response>,
  files: Record<string, string> = { [ACCOUNTS]: `NTFY_TOKEN=x\nWOODPECKER_CI_TOKEN=${TOKEN}\n` },
  accountsFile: string | null = ACCOUNTS,
) {
  const requests: { url: string; init?: RequestInit }[] = []
  const fake: SignalHost = {
    readPressure: () => Promise.resolve(PRESSURE_FILE in files ? files[PRESSURE_FILE] : null),
    readText: (path) => Promise.resolve(path in files ? files[path] : null),
    fetch: (url, init) => {
      requests.push({ url: String(url), init })
      return answer()
    },
    accountsFile: accountsFile ?? undefined,
  }
  return { fake, requests }
}

const json = (body: unknown, status = 200) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status }))

Deno.test(`the backlog is asked of Woodpecker with the token and a deadline`, async () => {
  const { fake, requests } = host(json({ stats: { pending_count: 7, running_count: 1 } }))
  expect(await machineSignals(fake).ciPending()).toBe(7)
  expect(requests.length).toBe(1)
  expect(requests[0].url).toBe(CI_QUEUE_URL)
  expect(requests[0].init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` })
  expect(requests[0].init?.signal).toBeInstanceOf(AbortSignal)
  expect(CI_TIMEOUT_MS).toBe(5_000)
})

Deno.test(`no token, no accounts file or an unreadable tokens file asks Woodpecker nothing`, async () => {
  const answer = json({ stats: { pending_count: 7, running_count: 1 } })
  for (
    const { fake, requests } of [
      host(answer, {}),
      host(answer, { [ACCOUNTS]: `NTFY_TOKEN=x\n` }),
      host(answer, { [ACCOUNTS]: `WOODPECKER_CI_TOKEN=   \n` }),
      host(answer, undefined, null),
    ]
  ) {
    expect(await machineSignals(fake).ciPending()).toBe(null)
    expect(requests).toEqual([])
  }
})

Deno.test(`without a Woodpecker the backlog is unread and only the CPU pressure holds a pass`, async () => {
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    const { fake, requests } = host(json({ stats: { pending_count: 99, running_count: 0 } }), {
      [ACCOUNTS]: `WOODPECKER_CI_TOKEN=${TOKEN}\n`,
      [PRESSURE_FILE]: `some avg10=0.00 avg60=12.50 avg300=0.00 total=1\n`,
    })
    expect(await machineSignals(fake).ciPending()).toBe(null)
    expect(await heldBy(LIMITS, machineSignals(fake))).toBe(null)
    expect(requests).toEqual([])
    const pressed = host(json({}), {
      [PRESSURE_FILE]: `some avg10=0.00 avg60=55.00 avg300=0.00 total=1\n`,
    })
    expect((await heldBy(LIMITS, machineSignals(pressed.fake)))?.signal).toBe(`cpu-pressure`)
    expect(pressed.requests).toEqual([])
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`the token is the whole value of its own line`, () => {
  expect(ciTokenOf(`A=1\nWOODPECKER_CI_TOKEN= abc \nB=2`)).toBe(`abc`)
  expect(ciTokenOf(`# WOODPECKER_CI_TOKEN=abc`)).toBe(null)
})

Deno.test(`a failed or malformed Woodpecker answer is unreadable`, async () => {
  const answers = [
    () => Promise.reject(new TypeError(`network down`)),
    () => Promise.reject(new DOMException(`timed out`, `TimeoutError`)),
    json({ stats: { pending_count: 7, running_count: 1 } }, 401),
    json({ stats: { pending_count: 7, running_count: 1 } }, 500),
    () => Promise.resolve(new Response(`<html>`)),
    json(null),
    json([]),
    json({}),
    json({ stats: {} }),
    json({ stats: { pending_count: `7`, running_count: 1 } }),
    json({ stats: { pending_count: -1, running_count: 1 } }),
    json({ stats: { pending_count: 1.5, running_count: 1 } }),
    () => Promise.resolve(new Response(`{"stats":{"pending_count":1e999,"running_count":1}}`)),
  ]
  for (const answer of answers) {
    expect(await machineSignals(host(answer).fake).ciPending()).toBe(null)
  }
})

Deno.test(`a Woodpecker answer without a valid running count is unreadable`, async () => {
  for (const running of [undefined, `1`, -1, 1.5]) {
    const answer = json({ stats: { pending_count: 7, running_count: running } })
    expect(await machineSignals(host(answer).fake).ciPending()).toBe(null)
  }
})

Deno.test(`the pressure signal reads its file, and a missing file is unreadable`, async () => {
  const none = json({})
  const present = host(none, { [PRESSURE_FILE]: `some avg10=0 avg60=12.50 avg300=0 total=1\n` })
  expect(await machineSignals(present.fake).pressure()).toBe(12.5)
  expect(await machineSignals(host(none, {}).fake).pressure()).toBe(null)
})

Deno.test(`without an accounts file nothing is read for the token`, async () => {
  const { fake, requests } = host(
    json({ stats: { pending_count: 7, running_count: 1 } }),
    undefined,
    null,
  )
  const reads: string[] = []
  const counting = {
    ...fake,
    readText: (path: string) => (reads.push(path), fake.readText(path)),
  }
  expect(await machineSignals(counting).ciPending()).toBe(null)
  expect(reads).toEqual([])
  expect(requests).toEqual([])
})

Deno.test(`a file the tick may not read makes its signal unreadable`, async () => {
  const { fake, requests } = host(json({ stats: { pending_count: 7, running_count: 1 } }))
  const refused = () => Promise.reject(new Error(`permission denied`))
  const denied = { ...fake, readPressure: refused, readText: refused }
  expect(await machineSignals(denied).pressure()).toBe(null)
  expect(await machineSignals(denied).ciPending()).toBe(null)
  expect(requests).toEqual([])
})

/** A pending workflow of repository `repo`. */
const taskOf = (repo: string) => ({ labels: { repo } })

/** The signals of a machine whose Woodpecker queue holds `tasks`. */
const queued = (tasks: unknown[]) =>
  machineSignals(
    host(json({ stats: { pending_count: tasks.length, running_count: 0 }, pending: tasks })).fake,
  )

Deno.test(`the backlog splits the pending workflows by repository`, async () => {
  const signals = queued([taskOf(`acme/seed`), taskOf(`acme/shop`), taskOf(`acme/shop`)])
  expect(await signals.ciBacklog?.()).toEqual({
    pending: 3,
    byRepo: { "acme/seed": 1, "acme/shop": 2 },
  })
})

Deno.test(`an answer without a pending list has a count and no split`, async () => {
  const { fake } = host(json({ stats: { pending_count: 7, running_count: 1 } }))
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({ pending: 7, byRepo: null })
  const nulled = host(json({ stats: { pending_count: 7, running_count: 1 }, pending: null }))
  expect(await machineSignals(nulled.fake).ciBacklog?.()).toEqual({ pending: 7, byRepo: null })
})

Deno.test(`an empty pending list is an empty split`, async () => {
  expect(await queued([]).ciBacklog?.()).toEqual({ pending: 0, byRepo: {} })
})

Deno.test(`a list shorter than the count leaves the split below the total`, async () => {
  const { fake } = host(json({
    stats: { pending_count: 9, running_count: 0 },
    pending: [taskOf(`acme/shop`)],
  }))
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 9,
    byRepo: { "acme/shop": 1 },
  })
})

Deno.test(`a workflow failing the task or repository check counts in the total but no split`, async () => {
  const signals = queued([taskOf(`acme/seed") { x } #`), { labels: {} }, taskOf(`acme/shop`)])
  expect(await signals.ciBacklog?.()).toEqual({
    pending: 3,
    byRepo: { "acme/shop": 1 },
  })
})

Deno.test(`the backlog is null without a Woodpecker, a token or a valid answer`, async () => {
  const answer = json({ stats: { pending_count: 7, running_count: 1 } })
  expect(await machineSignals(host(answer, {}).fake).ciBacklog?.()).toBe(null)
  expect(await machineSignals(host(json({}, 500)).fake).ciBacklog?.()).toBe(null)
  expect(await machineSignals(host(json({ stats: 1 })).fake).ciBacklog?.()).toBe(null)
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    expect(await machineSignals(host(answer).fake).ciBacklog?.()).toBe(null)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

const held = (over: Partial<HeldPass> = {}): HeldPass => ({
  hold: { signal: `cpu-pressure`, value: 50, limit: 40, why: `host CPU pressure 50% over 40%` },
  letThrough: [],
  ...over,
})

Deno.test(`a held pass's last row counts what it let through only when it let some through`, () => {
  expect(heldStop(held())).toBe(`host CPU pressure 50% over 40%`)
  expect(heldStop(held({ letThrough: [`continue a`, `acme/shop#1`] }))).toBe(
    `host CPU pressure 50% over 40%; new work held, 2 repair or finishing run(s) let through`,
  )
})
