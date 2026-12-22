import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import {
  CI_TIMEOUT_MS,
  ciLimitOf,
  ciOtherLimitOf,
  ciPacingReason,
  ciTokenOf,
  finishCapOf,
  finishCapped,
  headroomHold,
  heldBy,
  type HeldPass,
  heldStop,
  type LoadLimits,
  machineSignals,
  PRESSURE_FILE,
  pressureLimitOf,
  pressureOf,
  pressureOtherLimitOf,
  readOnce,
  type SignalHost,
} from "./load-hold.ts"

const LIMITS: LoadLimits = { pressure: 40, ci: 4, pressureOther: 20, ciOther: 2, finishCap: 2 }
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

Deno.test(`the CI limit is 4 unset or invalid, 0 is off, and it stops at 99`, () => {
  expect(ciLimitOf(undefined)).toBe(4)
  expect(ciLimitOf(`0`)).toBe(0)
  expect(ciLimitOf(`99`)).toBe(99)
  for (const bad of [`100`, `-1`, `05`, `1.5`, ``, `four`]) expect(ciLimitOf(bad)).toBe(4)
})

Deno.test(`a lower limit unset or invalid is half its upper limit, rounded up`, () => {
  for (const [upper, half] of [[40, 20], [4, 2], [5, 3], [1, 1], [0, 0]]) {
    expect(pressureOtherLimitOf(undefined, upper)).toBe(half)
    expect(ciOtherLimitOf(undefined, upper)).toBe(half)
  }
  for (const bad of [`101`, `-1`, `05`, `12.5`, ``, ` 7`]) {
    expect(pressureOtherLimitOf(bad, 40)).toBe(20)
  }
  for (const bad of [`100`, `-1`, `05`, `1.5`, ``, `four`]) expect(ciOtherLimitOf(bad, 4)).toBe(2)
})

Deno.test(`a stored lower limit wins over the half, and 0 is off`, () => {
  expect(pressureOtherLimitOf(`30`, 40)).toBe(30)
  expect(pressureOtherLimitOf(`100`, 40)).toBe(100)
  expect(pressureOtherLimitOf(`0`, 40)).toBe(0)
  expect(ciOtherLimitOf(`3`, 4)).toBe(3)
  expect(ciOtherLimitOf(`99`, 4)).toBe(99)
  expect(ciOtherLimitOf(`0`, 4)).toBe(0)
})

Deno.test(`CI recovery paces starts above half the upper limit through the release tick`, () => {
  expect(ciPacingReason(70, 70)).toBe(`CI backlog 70 pending over 35`)
  expect(ciPacingReason(70, 36)).toBe(`CI backlog 36 pending over 35`)
  expect(ciPacingReason(5, 3)).toBe(`CI backlog 3 pending over 2.5`)
  expect(ciPacingReason(70, 35)).toBeNull()
  expect(ciPacingReason(70, 71)).toBeNull()
  expect(ciPacingReason(70, null)).toBeNull()
  expect(ciPacingReason(0, 10)).toBeNull()
})

Deno.test(`the headroom hold reads the lower limits and a value at its limit does not hold`, async () => {
  const read = (pressure: number | null, ci: number | null) =>
    headroomHold(LIMITS, {
      pressure: () => Promise.resolve(pressure),
      ciPending: () => Promise.resolve(ci),
    })
  expect(await read(21, 0)).toBe(`host CPU pressure 21% over 20%`)
  expect(await read(20, 3)).toBe(`CI backlog 3 pending over 2`)
  expect(await read(20, 2)).toBeNull()
  expect(await read(null, null)).toBeNull()
})

Deno.test(`the headroom hold asks Woodpecker nothing once the pressure holds or its limit is off`, async () => {
  let asked = 0
  const signals = {
    pressure: () => Promise.resolve(21),
    ciPending: () => {
      asked++
      return Promise.resolve(9)
    },
  }
  expect(await headroomHold(LIMITS, signals)).toBe(`host CPU pressure 21% over 20%`)
  expect(await headroomHold({ ...LIMITS, pressureOther: 30, ciOther: 0 }, signals)).toBeNull()
  expect(asked).toBe(0)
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

Deno.test(`what the pass read makes no backlog read when nothing asked for it`, async () => {
  const { source, reads } = countedBacklog(5, { "acme/seed": 5 })
  expect(await readOnce(source).readBacklog()).toEqual({ pending: null, byRepo: null })
  expect(reads).toEqual({ ciPending: 0, ciBacklog: 0 })
})

Deno.test(`what the pass read is the backlog once its count was asked`, async () => {
  const { source, reads } = countedBacklog(5, { "acme/seed": 5 })
  const once = readOnce(source)
  await once.ciPending()
  expect(await once.readBacklog()).toEqual({ pending: 5, byRepo: { "acme/seed": 5 } })
  expect(reads).toEqual({ ciPending: 0, ciBacklog: 1 })
})

Deno.test(`a source with only a count gives no split`, async () => {
  const once = readOnce({
    pressure: () => Promise.resolve(null),
    ciPending: () => Promise.resolve(3),
  })
  expect(await once.ciPending()).toBe(3)
  expect(await once.readBacklog()).toEqual({ pending: 3, byRepo: null })
})

Deno.test(`a failed or unreadable backlog read is null for both`, async () => {
  const failing = readOnce({
    pressure: () => Promise.resolve(null),
    ciPending: () => Promise.reject(new Error(`down`)),
  })
  await failing.ciPending().catch(() => {})
  expect(await failing.readBacklog()).toEqual({ pending: null, byRepo: null })
  const unread = readOnce(countedBacklog(null, null).source)
  await unread.ciPending()
  expect(await unread.readBacklog()).toEqual({ pending: null, byRepo: null })
})

Deno.test(`the finishing cap is 2 unset or invalid, 0 lets none through, and has no maximum`, () => {
  expect(finishCapOf(undefined)).toBe(2)
  expect(finishCapOf(`0`)).toBe(0)
  expect(finishCapOf(`250`)).toBe(250)
  for (const bad of [`-1`, `07`, `1.5`, ``, `two`]) expect(finishCapOf(bad)).toBe(2)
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

/** Signals with these readings that count how often each is asked. */
function counted(pressure: number | null, pending: number | null) {
  const asked = { pressure: 0, ci: 0 }
  return {
    asked,
    signals: {
      pressure: () => (asked.pressure++, Promise.resolve(pressure)),
      ciPending: () => (asked.ci++, Promise.resolve(pending)),
    },
  }
}

Deno.test(`pressure above its limit holds, and one equal to it does not`, async () => {
  expect(await heldBy(LIMITS, counted(40, 0).signals)).toBe(null)
  expect(await heldBy(LIMITS, counted(40.01, 0).signals)).toEqual({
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
  const at = (pressure: number) =>
    heldBy({ ...LIMITS, pressure, pressureOther: pressure }, machineSignals(fake))
  expect((await at(60))?.why).toBe(`host CPU pressure 62.65% over 60%`)
  expect(await at(95)).toBe(null)
})

Deno.test(`a CI backlog above its limit holds, and one equal to it does not`, async () => {
  expect(await heldBy(LIMITS, counted(0, 4).signals)).toBe(null)
  expect(await heldBy(LIMITS, counted(0, 5).signals)).toEqual({
    signal: `ci-pending`,
    value: 5,
    limit: 4,
    why: `CI backlog 5 pending over 4`,
  })
})

Deno.test(`an unreadable signal never holds`, async () => {
  expect(await heldBy(LIMITS, counted(null, null).signals)).toBe(null)
  expect((await heldBy(LIMITS, counted(null, 5).signals))?.signal).toBe(`ci-pending`)
  expect((await heldBy(LIMITS, counted(41, null).signals))?.signal).toBe(`cpu-pressure`)
})

Deno.test(`CI is not asked when pressure held`, async () => {
  const { asked, signals } = counted(41, 5)
  expect((await heldBy(LIMITS, signals))?.signal).toBe(`cpu-pressure`)
  expect(asked).toEqual({ pressure: 1, ci: 0 })
})

Deno.test(`a limit of 0 reads no signal and holds nothing`, async () => {
  const noCi = counted(0, 99)
  expect(await heldBy({ ...LIMITS, ci: 0 }, noCi.signals)).toBe(null)
  expect(noCi.asked).toEqual({ pressure: 1, ci: 0 })
  const noPressure = counted(99, 0)
  expect(await heldBy({ ...LIMITS, pressure: 0 }, noPressure.signals)).toBe(null)
  expect(noPressure.asked).toEqual({ pressure: 0, ci: 1 })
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
    gh: null,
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

const OLD = `a`.repeat(40)
const HEAD = `b`.repeat(40)
const MAIN = `c`.repeat(40)

/** A queued workflow of pipeline `number` in repository 3, `acme/seed`. */
const task = (number: number) => ({
  id: `${number}`,
  repo_id: 3,
  pipeline_number: number,
  labels: { repo: `acme/seed` },
})

/** GitHub's answer for `acme/seed`: main at {@link MAIN}, pull request 7 open at {@link HEAD}. */
const SEED_HEADS = {
  data: {
    r0: {
      defaultBranchRef: { name: `main`, target: { oid: MAIN } },
      pullRequests: { totalCount: 1, nodes: [{ number: 7, headRefOid: HEAD }] },
    },
  },
}

/**
 * A host whose queue holds `tasks` and whose repository 3 lists `pipelines`, with GitHub answering
 * `heads`; `list` answers the pipeline list instead when given. Records each URL and `gh` call.
 */
function backlog(
  tasks: unknown[],
  pipelines: unknown[],
  heads: () => Promise<string> = () => Promise.resolve(JSON.stringify(SEED_HEADS)),
  list?: () => Promise<Response>,
) {
  const urls: string[] = []
  const queries: string[][] = []
  const fake: SignalHost = {
    ...host(json({})).fake,
    fetch: (url) => {
      urls.push(String(url))
      if (String(url) === CI_QUEUE_URL) {
        const stats = { pending_count: tasks.length, running_count: 0 }
        return json({ stats, pending: tasks })()
      }
      return list ? list() : json(pipelines)()
    },
    gh: (args) => (queries.push(args), heads()),
  }
  return { fake, urls, queries }
}

const pipelines = [
  { number: 10, ref: `refs/pull/7/head`, commit: OLD },
  { number: 11, ref: `refs/pull/7/merge`, commit: HEAD },
  { number: 12, ref: `refs/pull/6/merge`, commit: OLD },
  { number: 13, ref: `refs/heads/main`, commit: OLD },
  { number: 14, ref: `refs/heads/main`, commit: MAIN },
  { number: 15, ref: `refs/tags/v1.0.0`, commit: OLD },
]

Deno.test(`a pipeline whose pull request head moved on does not count toward the backlog`, async () => {
  const { fake } = backlog([task(10), task(11)], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(1)
})

Deno.test(`a pipeline of a closed pull request does not count toward the backlog`, async () => {
  const { fake } = backlog([task(12), task(11)], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(1)
})

Deno.test(`a default branch pipeline counts only on the branch's head`, async () => {
  const { fake } = backlog([task(13), task(14)], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(1)
})

Deno.test(`head pipelines, tags and pipelines not in the list all count`, async () => {
  const { fake } = backlog([task(11), task(11), task(14), task(15), task(99)], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(5)
})

Deno.test(`the backlog asks Woodpecker once per repository and GitHub once in all`, async () => {
  const { fake, urls, queries } = backlog([task(10), task(11), task(13)], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(1)
  expect(urls).toEqual([
    CI_QUEUE_URL,
    `https://ci.example.com/api/repos/3/pipelines?per_page=50`,
  ])
  expect(queries).toHaveLength(1)
  expect(queries[0].slice(0, 3)).toEqual([`api`, `graphql`, `-f`])
  expect(queries[0][3]).toContain(`repository(owner: "acme", name: "seed")`)
})

Deno.test(`a failed heads or pipelines read counts the whole backlog, as before`, async () => {
  const reads = [
    backlog([task(10), task(12)], pipelines, () => Promise.reject(new Error(`rate limited`))),
    backlog([task(10), task(12)], pipelines, () => Promise.resolve(``)),
    backlog([task(10), task(12)], pipelines, () => Promise.resolve(`{"data":{"r0":null}}`)),
    backlog([task(10), task(12)], pipelines, undefined, json({}, 500)),
    backlog(
      [task(10), task(12)],
      pipelines,
      undefined,
      () => Promise.reject(new TypeError(`down`)),
    ),
  ]
  for (const { fake } of reads) expect(await machineSignals(fake).ciPending()).toBe(2)
  const noGh = backlog([task(10), task(12)], pipelines)
  expect(await machineSignals({ ...noGh.fake, gh: null }).ciPending()).toBe(2)
  expect(noGh.urls).toEqual([CI_QUEUE_URL])
})

Deno.test(`a pull request list GitHub cut short counts every pull request pipeline`, async () => {
  const cut = structuredClone(SEED_HEADS)
  cut.data.r0.pullRequests.totalCount = 101
  const { fake } = backlog(
    [task(10), task(12), task(13)],
    pipelines,
    () => Promise.resolve(JSON.stringify(cut)),
  )
  expect(await machineSignals(fake).ciPending()).toBe(2)
})

Deno.test(`a queued workflow with an odd repository name is never put in the query`, async () => {
  const odd = { ...task(10), labels: { repo: `acme/seed") { x } #` } }
  const { fake, queries } = backlog([odd], pipelines)
  expect(await machineSignals(fake).ciPending()).toBe(1)
  expect(queries).toEqual([])
})

/** A task of repository `repo` that no pipeline list covers, so it is never superseded. */
const taskOf = (repo: string, number: number) => ({ ...task(number), repo_id: 4, labels: { repo } })

Deno.test(`the backlog splits the pending workflows by repository`, async () => {
  const { fake } = backlog([task(11), taskOf(`acme/shop`, 1), taskOf(`acme/shop`, 2)], pipelines)
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 3,
    byRepo: { "acme/seed": 1, "acme/shop": 2 },
  })
})

Deno.test(`a superseded workflow leaves the total and its repository's count`, async () => {
  const { fake } = backlog([task(10), task(11), taskOf(`acme/shop`, 1)], pipelines)
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 2,
    byRepo: { "acme/seed": 1, "acme/shop": 1 },
  })
  const all = backlog([task(10), task(12)], pipelines)
  expect(await machineSignals(all.fake).ciBacklog?.()).toEqual({ pending: 0, byRepo: {} })
})

Deno.test(`an answer without a pending list has a count and no split`, async () => {
  const { fake } = host(json({ stats: { pending_count: 7, running_count: 1 } }))
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({ pending: 7, byRepo: null })
  const nulled = host(json({ stats: { pending_count: 7, running_count: 1 }, pending: null }))
  expect(await machineSignals(nulled.fake).ciBacklog?.()).toEqual({ pending: 7, byRepo: null })
})

Deno.test(`an empty pending list is an empty split`, async () => {
  const { fake } = backlog([], pipelines)
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({ pending: 0, byRepo: {} })
})

Deno.test(`a list shorter than the count leaves the split below the total`, async () => {
  const { fake } = host(json({
    stats: { pending_count: 9, running_count: 0 },
    pending: [taskOf(`acme/shop`, 1)],
  }))
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 9,
    byRepo: { "acme/shop": 1 },
  })
})

Deno.test(`a workflow failing the task or repository check counts in the total but no split`, async () => {
  const odd = { ...task(10), labels: { repo: `acme/seed") { x } #` } }
  const noId = { ...taskOf(`acme/shop`, 1), repo_id: `x` }
  const { fake } = backlog([odd, noId, taskOf(`acme/shop`, 2)], pipelines)
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 3,
    byRepo: { "acme/shop": 1 },
  })
})

Deno.test(`a failed superseded read counts every listed workflow in both`, async () => {
  const { fake } = backlog([task(10), task(12)], pipelines, () => Promise.reject(new Error(`x`)))
  expect(await machineSignals(fake).ciBacklog?.()).toEqual({
    pending: 2,
    byRepo: { "acme/seed": 2 },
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
  cap: 2,
  finishing: 0,
  letThrough: [],
  ...over,
})

Deno.test(`finishing runs pass under the cap, counting those this pass would start`, () => {
  expect(finishCapped(held({ finishing: 1 }))).toBe(null)
  const why =
    `held: host CPU pressure 50% over 40%; 2 finishing run(s) active, the cap while held is 2`
  expect(finishCapped(held({ finishing: 2 }))).toBe(why)
  expect(finishCapped(held({ finishing: 1, letThrough: [`acme/shop#1`] }))).toBe(why)
})

Deno.test(`a cap of 0 lets no finishing run through`, () => {
  expect(finishCapped(held({ cap: 0 }))).toBe(
    `held: host CPU pressure 50% over 40%; 0 finishing run(s) active, the cap while held is 0`,
  )
})

Deno.test(`a held pass's last row counts what it let through only when it let some through`, () => {
  expect(heldStop(held())).toBe(`host CPU pressure 50% over 40%`)
  expect(heldStop(held({ letThrough: [`continue a`, `acme/shop#1`] }))).toBe(
    `host CPU pressure 50% over 40%; new work held, 2 finishing run(s) let through`,
  )
})
