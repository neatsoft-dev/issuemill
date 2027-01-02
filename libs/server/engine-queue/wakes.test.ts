import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import type { Rows } from "./build.ts"
import { judgeMain, mainWatch } from "./main-watch.ts"
const ACCOUNTS = `/opt/ringmaster/infra/envs/.env.accounts`
import { type QueueItem, QueueStatus } from "./queue.ts"
import { item } from "./testing/inputs.ts"
import {
  ANSWER_MAX_BYTES,
  applyWakes,
  bumpWakes,
  checkRequests,
  type ConditionHost,
  hostConditions,
  JSR_TIMEOUT_MS,
  keepPushPipelines,
  mainPipeline,
  MAX_WATCH_MS,
  mergeRunOf,
  PIPELINE_PAGES,
  pipelineAddress,
  pipelineUrl,
  settleWatches,
  tagPipeline,
  type Wake,
  WakeKind,
  type Wakes,
  watchLanding,
  wokenReason,
} from "./wakes.ts"

const REF = `jsr:@spy4x/platform@1.2.3`
const META = `https://jsr.io/@spy4x/platform/meta.json`
const PIPELINE = `https://ci.example.com/repos/7/pipeline/41`
const API = `https://ci.example.com/api/repos/7/pipelines/41`
const TOKEN = `test-token`
const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const NO_MERGE_RUNS = { mergeAfter: [], mergeStopped: [] }

interface Call {
  url: string
  init?: RequestInit
}

/** A host whose every fetch answers `answer` for its URL, recording the calls. */
function hostOf(
  answer: (url: string) => Response | Promise<Response>,
  over: Partial<ConditionHost> = {},
) {
  const calls: Call[] = []
  const host: ConditionHost = {
    readText: (path) =>
      Promise.resolve(
        path === ACCOUNTS ? `WOODPECKER_CI_TOKEN=${TOKEN}\n` : null,
      ),
    fetch: (input, init) => {
      calls.push({ url: String(input), init })
      return Promise.resolve(answer(String(input)))
    },
    accountsFile: ACCOUNTS,
    ...over,
  }
  return { calls, host, reads: hostConditions(host) }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

/** An answer of `size` bytes of spaces that records whether its reader cancelled it. */
function oversized(size: number) {
  const seen = { cancelled: false }
  let left = size
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left <= 0) return controller.close()
      const chunk = new Uint8Array(Math.min(left, 64 * 1024)).fill(32)
      left -= chunk.length
      controller.enqueue(chunk)
    },
    cancel() {
      seen.cancelled = true
    },
  })
  return { seen, response: new Response(body) }
}

Deno.test(`a JSR version in the package's meta is published`, async () => {
  const { calls, reads } = hostOf(() => json({ versions: { "1.2.3": {} } }))
  expect(await reads.jsrPublished(REF)).toBe(true)
  expect(calls.map((call) => call.url)).toEqual([META])
  expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
  expect(JSR_TIMEOUT_MS).toBe(10_000)
})

Deno.test(`a yanked JSR version is not published`, async () => {
  const { reads } = hostOf(() => json({ versions: { "1.2.3": { yanked: true } } }))
  expect(await reads.jsrPublished(REF)).toBe(false)
})

Deno.test(`a JSR version the meta does not list is not published`, async () => {
  const { reads } = hostOf(() => json({ versions: { "1.2.4": {} } }))
  expect(await reads.jsrPublished(REF)).toBe(false)
})

Deno.test(`a malformed JSR ref asks nothing and is not published`, async () => {
  const { calls, reads } = hostOf(() => json({ versions: {} }))
  expect(await reads.jsrPublished(`jsr:@spy4x/platform@^1.2.3`)).toBe(false)
  expect(calls).toEqual([])
})

Deno.test(`a JSR answer other than 200 is not published and its body is released`, async () => {
  const { seen, response } = oversized(10)
  const { reads } = hostOf(() => new Response(response.body, { status: 404 }))
  expect(await reads.jsrPublished(REF)).toBe(false)
  expect(seen.cancelled).toBe(true)
})

Deno.test(`a JSR answer of another shape, or no JSON, is not published`, async () => {
  const answers = [
    () => json({ versions: [`1.2.3`] }),
    () => json({ versions: { "1.2.3": { yanked: `no` } } }),
    () => json(null),
    () => new Response(`<html>`),
    () => new Response(null),
  ]
  for (const answer of answers) {
    expect(await hostOf(answer).reads.jsrPublished(REF)).toBe(false)
  }
})

Deno.test(`a JSR fetch that fails, or a body that breaks, is not published`, async () => {
  const refused = hostOf(() => Promise.reject(new TypeError(`refused`)))
  expect(await refused.reads.jsrPublished(REF)).toBe(false)
  const broken = new ReadableStream({ pull: (c) => c.error(new Error(`reset`)) })
  expect(await hostOf(() => new Response(broken)).reads.jsrPublished(REF)).toBe(false)
})

Deno.test(`a JSR answer past the size limit is cut off and is not published`, async () => {
  const { seen, response } = oversized(ANSWER_MAX_BYTES * 2)
  expect(await hostOf(() => response).reads.jsrPublished(REF)).toBe(false)
  expect(seen.cancelled).toBe(true)
})

Deno.test(`a JSR answer of exactly the size limit is read`, async () => {
  const body = JSON.stringify({ versions: { "1.2.3": {} } })
  const padded = body.padEnd(ANSWER_MAX_BYTES, ` `)
  expect(await hostOf(() => new Response(padded)).reads.jsrPublished(REF)).toBe(true)
})

/** The ref of version `version` of {@link REF}'s package. */
const at = (version: string) => `jsr:@spy4x/platform@${version}`

/** What {@link REF} (or `ref`) is met by, on a JSR whose meta lists `versions`. */
const metBy = (versions: Record<string, { yanked?: boolean }>, ref = REF) =>
  hostOf(() => json({ versions })).reads.jsrMet(ref)

Deno.test(`a wait is met by the awaited JSR version itself, even with newer ones`, async () => {
  const { calls, reads } = hostOf(() => json({ versions: { "1.2.3": {}, "1.2.4": {} } }))
  expect(await reads.jsrMet(REF)).toBe(REF)
  expect(calls.map((call) => call.url)).toEqual([META])
})

Deno.test(`a wait on a JSR version that is missing or yanked is met by a newer one`, async () => {
  expect(await metBy({ "1.2.4": {} })).toBe(at(`1.2.4`))
  expect(await metBy({ "1.2.3": { yanked: true }, "1.3.0": {} })).toBe(at(`1.3.0`))
})

Deno.test(`a wait is met by the lowest newer JSR version, compared number by number`, async () => {
  const versions = { "2.0.0": {}, "1.10.0": {}, "1.9.0": {}, "1.9.1": {}, "10.0.0": {} }
  expect(await metBy(versions)).toBe(at(`1.9.0`))
})

Deno.test(`a wait is not met by a pre-release, a yanked or a lower JSR version`, async () => {
  expect(await metBy({ "1.2.4-rc.1": {} })).toBeNull()
  expect(await metBy({ "1.2.4": { yanked: true } })).toBeNull()
  expect(await metBy({ "1.2.2": {}, "0.9.9": {}, "1.1.30": {} })).toBeNull()
})

Deno.test(`a wait on a pre-release is met by its stable version, not by a lower one`, async () => {
  const awaited = at(`1.3.0-rc.1`)
  expect(await metBy({ "1.2.9": {}, "1.3.0": {} }, awaited)).toBe(at(`1.3.0`))
  expect(await metBy({ "1.2.9": {} }, awaited)).toBeNull()
})

Deno.test(`a JSR version key that is no x.y.z meets no wait`, async () => {
  const versions = {
    "v2.0.0": {},
    "2.0": {},
    "2.0.0.1": {},
    " 2.0.0": {},
    "2.0.0\njsr:@evil/x@1.0.0": {},
    "2.0.0+build": {},
    "1234567890.0.0": {},
  }
  expect(await metBy(versions)).toBeNull()
})

Deno.test(`a malformed ref or a failed JSR read meets no wait`, async () => {
  const malformed = hostOf(() => json({ versions: { "1.2.3": {} } }))
  expect(await malformed.reads.jsrMet(at(`^1.2.3`))).toBeNull()
  expect(malformed.calls).toEqual([])
  const refused = hostOf(() => Promise.reject(new TypeError(`refused`)))
  expect(await refused.reads.jsrMet(REF)).toBeNull()
  const missing = hostOf(() => json({ versions: { "1.2.3": {} } }, 404))
  expect(await missing.reads.jsrMet(REF)).toBeNull()
})

Deno.test(`a pipeline's status is read with the token, from Woodpecker only`, async () => {
  const { calls, reads } = hostOf(() => json({ status: `success` }))
  expect(await reads.pipelineStatus(`${PIPELINE}/`)).toBe(`success`)
  expect(calls.map((call) => call.url)).toEqual([API])
  expect(calls[0].init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` })
  expect(calls[0].init?.redirect).toBe(`error`)
  expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal)
})

Deno.test(`a pipeline address on another host is unreadable and gets no token`, async () => {
  const { calls, reads } = hostOf(() => json({ status: `success` }))
  for (
    const url of [
      `https://ci.example.org/repos/7/pipeline/41`,
      `https://ciXexample.com/repos/7/pipeline/41`,
      `http://ci.example.com/repos/7/pipeline/41`,
      `https://ci.example.com.example.com/repos/7/pipeline/41`,
      `https://ci.example.com/repos/7/pipeline/41x`,
    ]
  ) {
    expect(await reads.pipelineStatus(url)).toBe(null)
  }
  expect(calls).toEqual([])
})

Deno.test(`without an accounts file or a token a pipeline is unreadable and nothing is asked`, async () => {
  const answer = () => json({ status: `success` })
  const homeless = hostOf(answer, { accountsFile: undefined })
  expect(await homeless.reads.pipelineStatus(PIPELINE)).toBe(null)
  const tokenless = hostOf(answer, { readText: () => Promise.resolve(`OTHER=1\n`) })
  expect(await tokenless.reads.pipelineStatus(PIPELINE)).toBe(null)
  const unreadable = hostOf(answer, { readText: () => Promise.reject(new Error(`denied`)) })
  expect(await unreadable.reads.pipelineStatus(PIPELINE)).toBe(null)
  expect([...homeless.calls, ...tokenless.calls, ...unreadable.calls]).toEqual([])
})

Deno.test(`a pipeline answer that fails or has another shape is unreadable`, async () => {
  const answers = [
    () => json({ status: `success` }, 500),
    () => json({ status: 7 }),
    () => json({ state: `success` }),
    () => json({ status: `SUCCESS` }),
    () => json({ status: `s`.repeat(33) }),
    () => new Response(`<html>`),
    () => Promise.reject(new TypeError(`refused`)),
  ]
  for (const answer of answers) {
    expect(await hostOf(answer).reads.pipelineStatus(PIPELINE)).toBe(null)
  }
})

Deno.test(`a pipeline answer past the size limit is cut off and is unreadable`, async () => {
  const { seen, response } = oversized(ANSWER_MAX_BYTES * 2)
  expect(await hostOf(() => response).reads.pipelineStatus(PIPELINE)).toBe(null)
  expect(seen.cancelled).toBe(true)
})

/** Page 1 of repository 7's pipeline list, newest first. */
const LIST = `https://ci.example.com/api/repos/7/pipelines?perPage=50&page=1`
const MAIN = `refs/heads/main`
/** A watched pipeline 41 of `event` on main ended `status`, beside the list answer `list`. */
const replaced =
  (status: string, list: () => Response | Promise<Response>, event = `push`) => (url: string) =>
    url === API ? json({ number: 41, event, ref: MAIN, status }) : list()

Deno.test(`a killed push pipeline a newer one on its branch passed reads as passed`, async () => {
  const listed = [
    { number: 43, event: `push`, ref: MAIN, status: `success` },
    { number: 42, event: `push`, ref: MAIN, status: `killed` },
  ]
  const { calls, reads } = hostOf(replaced(`killed`, () => json(listed)))
  expect(await reads.pipelineStatus(PIPELINE)).toBe(`success`)
  expect(calls.map((call) => call.url)).toEqual([API, LIST])
  expect(calls[1].init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` })
})

Deno.test(`a skipped push pipeline follows a newer one on its branch that still runs`, async () => {
  const listed = [{ number: 42, event: `push`, ref: MAIN, status: `running` }]
  const { reads } = hostOf(replaced(`skipped`, () => json(listed)))
  expect(await reads.pipelineStatus(PIPELINE)).toBe(`running`)
})

Deno.test(`a killed push pipeline takes the failure of the newer one on its branch`, async () => {
  const listed = [{ number: 42, event: `push`, ref: MAIN, status: `failure` }]
  const { reads } = hostOf(replaced(`killed`, () => json(listed)))
  expect(await reads.pipelineStatus(PIPELINE)).toBe(`failure`)
})

Deno.test(`a killed push pipeline stays killed without a newer one of its branch and event`, async () => {
  const lists = [
    [{ number: 42, event: `push`, ref: `refs/heads/feature`, status: `success` }],
    [{ number: 42, event: `cron`, ref: MAIN, status: `success` }],
    [{ number: 40, event: `push`, ref: MAIN, status: `success` }],
    [],
  ]
  for (const listed of lists) {
    expect(await hostOf(replaced(`killed`, () => json(listed))).reads.pipelineStatus(PIPELINE))
      .toBe(`killed`)
  }
})

Deno.test(`a skipped push pipeline stays skipped when the list cannot be read`, async () => {
  const answers = [
    () => json([{ number: 42, event: `push`, ref: MAIN, status: `success` }], 500),
    () => json({ number: 42 }),
    () => json([{ number: `42`, event: `push`, ref: MAIN, status: `success` }]),
    () => json([{ number: 42, event: `push`, ref: MAIN, status: `SUCCESS` }]),
    () => new Response(`<html>`),
    () => Promise.reject(new TypeError(`refused`)),
    () => oversized(ANSWER_MAX_BYTES * 2).response,
  ]
  for (const answer of answers) {
    expect(await hostOf(replaced(`skipped`, answer)).reads.pipelineStatus(PIPELINE))
      .toBe(`skipped`)
  }
})

Deno.test(`a full list page costs one read and its newest matching pipeline wins`, async () => {
  const listed = Array.from({ length: 50 }, (_, i) => ({
    number: 91 - i,
    event: `push`,
    ref: MAIN,
    status: i === 0 ? `pending` : `killed`,
  }))
  const { calls, reads } = hostOf(replaced(`killed`, () => json(listed.toReversed())))
  expect(await reads.pipelineStatus(PIPELINE)).toBe(`pending`)
  expect(calls.map((call) => call.url)).toEqual([API, LIST])
})

Deno.test(`a killed tag pipeline stays killed and reads no list`, async () => {
  const listed = [{ number: 42, event: `tag`, ref: MAIN, status: `success` }]
  const { calls, reads } = hostOf(replaced(`killed`, () => json(listed), `tag`))
  expect(await reads.pipelineStatus(PIPELINE)).toBe(`killed`)
  expect(calls.map((call) => call.url)).toEqual([API])
})

Deno.test(`a push pipeline that passed or failed keeps its status and reads no list`, async () => {
  const listed = [{ number: 42, event: `push`, ref: MAIN, status: `running` }]
  for (const status of [`success`, `failure`]) {
    const { calls, reads } = hostOf(replaced(status, () => json(listed)))
    expect(await reads.pipelineStatus(PIPELINE)).toBe(status)
    expect(calls.map((call) => call.url)).toEqual([API])
  }
})

/** Three green `pull_request_metadata` pipelines of acme/seed numbered above 100. */
const HOLD = `pipelines acme/seed pull_request_metadata 3 after 100`
const LOOKUP = `https://ci.example.com/api/repos/lookup/acme/seed`
const page = (n: number) => `https://ci.example.com/api/repos/15/pipelines?perPage=50&page=${n}`

interface Listed {
  number: number
  event?: string
  status?: string
}
/** A green `pull_request_metadata` pipeline numbered `number`, unless `over` says otherwise. */
const green = (number: number, over: Partial<Listed> = {}): Listed => ({
  number,
  event: `pull_request_metadata`,
  status: `success`,
  ...over,
})
/** 50 pipelines from `top` down, each made by `make`. */
const fullPage = (top: number, make: (n: number) => Listed = (n) => green(n, { event: `cron` })) =>
  Array.from({ length: 50 }, (_, i) => make(top - i))

/** A Woodpecker that knows acme/seed as repository 15 and answers `pages` in order. */
const woodpeckerOf = (pages: Listed[][]) => (url: string) => {
  if (url === LOOKUP) return json({ id: 15 })
  const at = /&page=(\d+)$/.exec(url)?.[1]
  return json(pages[Number(at) - 1] ?? [])
}

const SAMPLE = `sample acme/seed 600 after 8676`

Deno.test(`a sample counts distinct pipeline numbers above its baseline across events and statuses`, async () => {
  for (const count of [411, 599, 600, 601]) {
    const rows = Array.from(
      { length: count },
      (_, i) => green(8676 + 2 * (count - i), i % 2 ? { event: `push`, status: `failure` } : {}),
    )
    rows.splice(50, 0, rows[49])
    rows.push(green(8676))
    const pages = Array.from(
      { length: Math.ceil(rows.length / 50) },
      (_, i) => rows.slice(50 * i, 50 * (i + 1)),
    )
    expect(await hostOf(woodpeckerOf(pages)).reads.pipelinesMet(SAMPLE)).toBe(count >= 600)
  }
})

Deno.test(`a sample never wakes on an empty list or exhausted pages of duplicates`, async () => {
  const pages = Array.from({ length: 15 }, () => fullPage(10000))
  const { calls, reads } = hostOf(woodpeckerOf(pages))
  expect(await reads.pipelinesMet(SAMPLE)).toBe(false)
  expect(calls.at(-1)?.url).toBe(page(14))
  expect(await hostOf(woodpeckerOf([])).reads.pipelinesMet(SAMPLE)).toBe(false)
})

Deno.test(`a sample rejects invalid repository and pipeline numbers`, async () => {
  const entry = `sample acme/seed 1 after 0`
  for (const n of [0, -1, 2 ** 54]) {
    const badRepo = hostOf((url) => url === LOOKUP ? json({ id: n }) : json([green(1)]))
    expect(await badRepo.reads.pipelinesMet(entry)).toBe(null)
    expect(badRepo.calls).toHaveLength(1)
    const badPage = hostOf(woodpeckerOf([[green(1), green(n)]]))
    expect(await badPage.reads.pipelinesMet(entry)).toBe(null)
  }
})

Deno.test(`a sample retries missing credentials and unreadable or malformed pages`, async () => {
  const entry = `sample acme/seed 1 after 0`
  const ok = woodpeckerOf([[green(1)]])
  const missing = hostOf(ok, { readText: () => Promise.resolve(null) })
  expect(await missing.reads.pipelinesMet(entry)).toBe(null)
  expect(missing.calls).toEqual([])
  for (
    const fail of [
      () => Promise.reject(new Error(`offline`)),
      () => new Response(null, { status: 503 }),
      () => json([{ number: `1` }]),
      () => json([green(1.5)]),
    ]
  ) {
    let down = true
    const { reads } = hostOf((url) => down && url !== LOOKUP ? fail() : ok(url))
    expect(await reads.pipelinesMet(entry)).toBe(null)
    down = false
    expect(await reads.pipelinesMet(entry)).toBe(true)
  }
})

Deno.test(`exactly the count of green pipelines above the baseline meets a pipelines hold`, async () => {
  const { calls, reads } = hostOf(woodpeckerOf([[green(103), green(102), green(101)]]))
  expect(await reads.pipelinesMet(HOLD)).toBe(true)
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, page(1)])
  for (const call of calls) {
    expect(call.init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` })
    expect(call.init?.redirect).toBe(`error`)
    expect(call.init?.signal).toBeInstanceOf(AbortSignal)
  }
})

Deno.test(`a pipeline numbered at the baseline does not count, and its page ends the read`, async () => {
  const { calls, reads } = hostOf(woodpeckerOf([[green(102), green(101), green(100)], [green(99)]]))
  expect(await reads.pipelinesMet(HOLD)).toBe(false)
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, page(1)])
})

Deno.test(`a failed, pending or killed pipeline does not count for a pipelines hold`, async () => {
  const listed = [
    green(105, { status: `failure` }),
    green(104, { status: `pending` }),
    green(103, { status: `killed` }),
    green(102),
    green(101),
    green(99),
  ]
  expect(await hostOf(woodpeckerOf([listed])).reads.pipelinesMet(HOLD)).toBe(false)
})

Deno.test(`a pipeline of another event, or none, does not count for a pipelines hold`, async () => {
  const listed = [green(105, { event: `push` }), green(104, { event: undefined }), green(102)]
  const twoGreen = [...listed, green(101), green(99)]
  expect(await hostOf(woodpeckerOf([twoGreen])).reads.pipelinesMet(HOLD)).toBe(false)
})

Deno.test(`a pipelines hold reads no page past the one that reaches the baseline`, async () => {
  const hold = `pipelines acme/seed pull_request_metadata 3 after 220`
  const { calls, reads } = hostOf(woodpeckerOf([fullPage(300), fullPage(250), fullPage(200)]))
  expect(await reads.pipelinesMet(hold)).toBe(false)
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, page(1), page(2)])
})

Deno.test(`an empty page before the count leaves a pipelines hold unmet`, async () => {
  const { calls, reads } = hostOf(woodpeckerOf([fullPage(400), []]))
  expect(await reads.pipelinesMet(HOLD)).toBe(false)
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, page(1), page(2)])
})

Deno.test(`a pipeline a new one pushes onto the next page counts once`, async () => {
  const pages = [[green(104), green(103)], [green(103), green(100)]]
  expect(await hostOf(woodpeckerOf(pages)).reads.pipelinesMet(HOLD)).toBe(false)
})

Deno.test(`a count reached on a later page meets a pipelines hold`, async () => {
  const pages = [fullPage(1000), [green(950), green(949), green(948)]]
  expect(await hostOf(woodpeckerOf(pages)).reads.pipelinesMet(HOLD)).toBe(true)
})

Deno.test(`ten full pages with neither the count nor the baseline meet a pipelines hold`, async () => {
  const pages = Array.from({ length: 11 }, (_, i) => fullPage(10_000 - 50 * i))
  const { calls, reads } = hostOf(woodpeckerOf(pages))
  expect(await reads.pipelinesMet(HOLD)).toBe(true)
  expect(PIPELINE_PAGES).toBe(10)
  expect(calls.map((call) => call.url)).toEqual([
    LOOKUP,
    ...Array.from({ length: 10 }, (_, i) => page(i + 1)),
  ])
})

Deno.test(`a malformed pipelines hold is unreadable and asks nothing`, async () => {
  const { calls, reads } = hostOf(woodpeckerOf([[green(101)]]))
  for (
    const entry of [
      `pipelines ../x push 1 after 1`,
      `pipelines acme/seed Push 1 after 1`,
      `pipelines acme/seed push 0 after 1`,
      `pipelines acme/seed push 1 after 1 `,
    ]
  ) {
    expect(await reads.pipelinesMet(entry)).toBe(null)
  }
  expect(calls).toEqual([])
})

Deno.test(`without an accounts file or a token a pipelines hold is unreadable and nothing is asked`, async () => {
  const answer = woodpeckerOf([[green(103), green(102), green(101)]])
  const homeless = hostOf(answer, { accountsFile: undefined })
  const tokenless = hostOf(answer, { readText: () => Promise.resolve(`OTHER=1\n`) })
  const unreadable = hostOf(answer, { readText: () => Promise.reject(new Error(`denied`)) })
  for (const { reads } of [homeless, tokenless, unreadable]) {
    expect(await reads.pipelinesMet(HOLD)).toBe(null)
  }
  expect([...homeless.calls, ...tokenless.calls, ...unreadable.calls]).toEqual([])
})

Deno.test(`a failed or odd Woodpecker answer leaves a pipelines hold unreadable`, async () => {
  const pages = woodpeckerOf([fullPage(400), [green(101)]])
  const on = (url: string, answer: () => Response | Promise<Response>) => (at: string) =>
    at === url ? answer() : pages(at)
  const answers = [
    on(LOOKUP, () => json({ id: 15 }, 404)),
    on(LOOKUP, () => json({ id: `15` })),
    on(LOOKUP, () => new Response(`<html>`)),
    on(LOOKUP, () => Promise.reject(new TypeError(`redirect`))),
    on(page(1), () => json([], 500)),
    on(page(2), () => json([], 502)),
    on(page(2), () => json([{ number: `101` }])),
    on(page(2), () => json({ number: 101 })),
    on(page(2), () => Promise.reject(new TypeError(`refused`))),
  ]
  for (const answer of answers) {
    expect(await hostOf(answer).reads.pipelinesMet(HOLD)).toBe(null)
  }
})

Deno.test(`a Woodpecker answer past the size limit leaves a pipelines hold unreadable`, async () => {
  const { seen, response } = oversized(ANSWER_MAX_BYTES * 2)
  const pages = woodpeckerOf([])
  const reads = hostOf((url) => url === page(1) ? response : pages(url)).reads
  expect(await reads.pipelinesMet(HOLD)).toBe(null)
  expect(seen.cancelled).toBe(true)
})

const TAGS = `https://ci.example.com/api/repos/15/pipelines?perPage=50&event=tag`
/** A Woodpecker that knows acme/seed as repository 15 and lists `tags` as its tag pipelines. */
const tagsOf = (tags: unknown) => (url: string) =>
  url === LOOKUP ? json({ id: 15 }) : url === TAGS ? json(tags) : json([], 404)

const COMMIT = `a`.repeat(40)
const TAG_URL = `https://ci.example.com/repos/15/pipeline/51`
const DETAIL = `https://ci.example.com/api/repos/15/pipelines/51`
const BUILD = {
  number: 51,
  event: `tag`,
  ref: `refs/tags/v1.5.1`,
  commit: COMMIT,
  status: `success`,
}

for (
  const [name, changed] of Object.entries({
    revision: { commit: `b`.repeat(40) },
    event: { event: `push` },
    ref: { ref: `refs/tags/v1.5.10` },
    repository: { repo_id: 16 },
    missingCommit: { commit: undefined },
    missingEvent: { event: undefined },
    missingRef: { ref: undefined },
    missingNumber: { number: undefined },
  })
) {
  Deno.test(`a listed tag build with a different or absent ${name} cannot qualify`, async () => {
    const { host } = hostOf(tagsOf([{ ...BUILD, ...changed }]))
    // A row of another tag means this one has no pipeline; a row of this tag says nothing sure.
    expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, null))
      .toBe(name === `ref` ? false : null)
  })
  for (const saved of [null, TAG_URL]) {
    Deno.test(`${saved ? "saved" : "new"} tag build ignores success with inconsistent ${name}`, async () => {
      const { host } = hostOf((url) =>
        url === DETAIL ? json({ ...BUILD, ...changed }) : tagsOf([BUILD])(url)
      )
      expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, saved))
        .toEqual({ url: TAG_URL, status: null })
    })
  }
}

Deno.test(`a saved pipeline in another repository cannot qualify`, async () => {
  const { host, calls } = hostOf((url) => url === LOOKUP ? json({ id: 15 }) : json(BUILD))
  expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, PIPELINE)).toBe(null)
  expect(calls.map((call) => call.url)).toEqual([LOOKUP])
})

for (const saved of [null, TAG_URL]) {
  Deno.test(`a ${saved ? "saved" : "new"} tag build requires the requested pipeline number`, async () => {
    const { host } = hostOf((url) =>
      url === DETAIL ? json({ ...BUILD, number: 52 }) : tagsOf([BUILD])(url)
    )
    expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, saved))
      .toEqual({ url: TAG_URL, status: null })
  })
}

Deno.test(`a saved tag build reads its verified status without listing tags again`, async () => {
  const { host, calls } = hostOf((url) => url === DETAIL ? json(BUILD) : tagsOf([])(url))
  expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, TAG_URL))
    .toEqual({ url: TAG_URL, status: `success` })
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, DETAIL])
})

Deno.test(`a newer build of the same tag on another revision is skipped`, async () => {
  const listed = [{ ...BUILD, number: 52, commit: `b`.repeat(40) }, BUILD, { number: 50 }]
  const { calls, host } = hostOf((url) => url === DETAIL ? json(BUILD) : tagsOf(listed)(url))
  expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, null))
    .toEqual({ url: TAG_URL, status: `success` })
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, TAGS, DETAIL])
  for (const call of calls) {
    expect(call.init?.headers).toEqual({ Authorization: `Bearer ${TOKEN}` })
    expect(call.init?.redirect).toBe(`error`)
  }
})

Deno.test(`a repository name is URL-encoded segment by segment in the tag pipeline lookup`, async () => {
  const { calls, host } = hostOf(() => json([], 404))
  expect(await tagPipeline(host, `acme/a b?`, `v1.0.0`, COMMIT, null)).toBe(null)
  expect(calls[0].url).toBe(`https://ci.example.com/api/repos/lookup/acme/a%20b%3F`)
})

Deno.test(`a tag list with no row of the tag answers that Woodpecker has no pipeline`, async () => {
  for (const tags of [[], [{ number: 51, ref: `refs/tags/v1.5.0` }]]) {
    const { host } = hostOf(tagsOf(tags))
    expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, null)).toBe(false)
  }
})

Deno.test(`a tag row on another commit, an odd list or a failed answer is no answer`, async () => {
  const answers = [
    tagsOf([{ ...BUILD, commit: `b`.repeat(40) }]),
    tagsOf([{ number: 51, ref: `refs/tags/v1.5.0` }, { number: 52 }]),
    tagsOf([null]),
    tagsOf([{ number: `51`, ref: `refs/tags/v1.5.1` }]),
    tagsOf({ number: 51 }),
    (url: string) => url === LOOKUP ? json({ id: 15 }, 404) : tagsOf([])(url),
    (url: string) => url === LOOKUP ? json({ id: 15 }) : json([], 500),
    () => Promise.reject(new TypeError(`refused`)),
  ]
  for (const answer of answers) {
    expect(await tagPipeline(hostOf(answer).host, `acme/seed`, `v1.5.1`, COMMIT, null)).toBe(null)
  }
})

Deno.test(`without a Woodpecker no pipeline address is recognised and nothing is asked`, async () => {
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    const { calls, host, reads } = hostOf(() => json({ status: `success` }))
    expect(pipelineUrl().test(PIPELINE)).toBe(false)
    expect(pipelineAddress(PIPELINE)).toBe(null)
    expect(await reads.pipelineStatus(PIPELINE)).toBe(null)
    expect(await reads.pipelinesMet(HOLD)).toBe(null)
    expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, null)).toBe(null)
    expect(calls).toEqual([])
  } finally {
    setInstall(TEST_INSTALL)
  }
})

const repoAnswer = (list: unknown) => (url: string) =>
  json(url.includes(`lookup`) ? { id: 7 } : { cancel_previous_pipeline_events: list })

Deno.test(`a null cancellation list counts as empty and sends no update`, async () => {
  const { calls, host } = hostOf(repoAnswer(null))
  expect(await keepPushPipelines(host, `acme/seed`)).toBe(false)
  expect(calls.map((call) => call.init?.method)).toEqual([`GET`, `GET`])
})

Deno.test(`a cancellation list with push loses only push`, async () => {
  const { calls, host } = hostOf(repoAnswer([`push`, `pull_request`]))
  expect(await keepPushPipelines(host, `acme/seed`)).toBe(true)
  expect(calls[2].init?.method).toBe(`PATCH`)
  expect(calls[2].init?.body).toBe(`{"cancel_previous_pipeline_events":["pull_request"]}`)
})

Deno.test(`a repository answer without the cancellation list fails the read`, async () => {
  const { host } = hostOf(repoAnswer(undefined))
  await expect(keepPushPipelines(host, `acme/seed`)).rejects.toThrow(`repository read failed`)
})

Deno.test(`without a Woodpecker, an accounts file or a token the cancellation check asks nothing`, async () => {
  const answer = repoAnswer([`push`])
  const noUrl = hostOf(answer)
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    expect(await keepPushPipelines(noUrl.host, `acme/seed`)).toBe(false)
  } finally {
    setInstall(TEST_INSTALL)
  }
  const homeless = hostOf(answer, { accountsFile: undefined })
  expect(await keepPushPipelines(homeless.host, `acme/seed`)).toBe(false)
  const tokenless = hostOf(answer, { readText: () => Promise.resolve(`OTHER=1\n`) })
  expect(await keepPushPipelines(tokenless.host, `acme/seed`)).toBe(false)
  expect([...noUrl.calls, ...homeless.calls, ...tokenless.calls]).toEqual([])
})

Deno.test(`an unreadable accounts file fails the cancellation check`, async () => {
  const { host } = hostOf(repoAnswer([`push`]), {
    readText: () => Promise.reject(new Error(`denied`)),
  })
  await expect(keepPushPipelines(host, `acme/seed`)).rejects.toThrow(`denied`)
})

Deno.test(`without a token a tag's pipeline is not looked up`, async () => {
  const { calls, host } = hostOf(tagsOf([{ number: 51, ref: `refs/tags/v1.5.1` }]), {
    accountsFile: undefined,
  })
  expect(await tagPipeline(host, `acme/seed`, `v1.5.1`, COMMIT, null)).toBe(null)
  expect(calls).toEqual([])
})

const settle = (
  statuses: (string | null)[],
  over: { pendingSince?: string | null }[] = [],
) => {
  const urls = statuses.map((_, index) => `${PIPELINE}${index}`)
  return settleWatches(
    urls.map((pipeline, index) => ({ pipeline, after: `publish`, ...over[index] })),
    new Map(urls.map((url, index) => [url, statuses[index]])),
    NOW,
  )
}
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

Deno.test(`watches that all passed settle as passed`, () => {
  expect(settle([`success`, `success`])).toEqual({
    after: true,
    why: `${PIPELINE}0, ${PIPELINE}1 passed`,
  })
})

Deno.test(`an empty watch list counts as passed`, () => {
  expect(settleWatches([], new Map(), NOW)).toEqual({
    after: true,
    why: `it watches no pipeline any more`,
  })
})

Deno.test(`a blocked or declined pipeline stops the watch as the owner's action`, () => {
  for (const status of [`blocked`, `declined`]) {
    expect(settle([status])).toEqual({
      after: false,
      why: `${PIPELINE}0 is ${status} in Woodpecker, which only the owner can move on`,
    })
  }
})

Deno.test(`any other final status stops the watch`, () => {
  for (const status of [`failure`, `error`, `killed`]) {
    expect(settle([status])).toEqual({ after: false, why: `${PIPELINE}0 ended ${status}` })
  }
})

Deno.test(`a skipped pipeline no newer push replaced stops the watch as skipped, not ended`, () => {
  expect(settle([`skipped`])).toEqual({ after: false, why: `${PIPELINE}0 was skipped` })
})

Deno.test(`a watch may stay pending for exactly 3 hours`, () => {
  expect(MAX_WATCH_MS).toBe(3 * 60 * 60 * 1000)
})

Deno.test(`a created, pending, running or unreadable pipeline keeps the watch open`, () => {
  for (const status of [`created`, `pending`, `running`, null]) expect(settle([status])).toBe(null)
  expect(settle([`success`, `running`])).toBe(null)
})

Deno.test(`a failed pipeline stops the watch while another still runs`, () => {
  expect(settle([`running`, `failure`])).toEqual({
    after: false,
    why: `${PIPELINE}1 ended failure`,
  })
})

Deno.test(`a pipeline with no answer at all counts as unreadable`, () => {
  const watches = [{ pipeline: PIPELINE }]
  expect(settleWatches(watches, new Map(), NOW)).toBe(null)
})

Deno.test(`a watch pending just over 3 hours stops; one at exactly 3 hours does not`, () => {
  for (const status of [`created`, `pending`, `running`, null]) {
    expect(settle([status], [{ pendingSince: ago(MAX_WATCH_MS + 1) }])).toEqual({
      after: false,
      why: `${PIPELINE}0 is still running or unreadable after 3 hours`,
    })
    expect(settle([status], [{ pendingSince: ago(MAX_WATCH_MS) }])).toBe(null)
  }
})

Deno.test(`a watch with a missing or unreadable pendingSince never times out`, () => {
  for (const pendingSince of [undefined, null, `soon`]) {
    expect(settle([`running`], [{ pendingSince }])).toBe(null)
  }
})

const rowsOf = (...items: QueueItem[]): Rows => ({
  items: new Map(items.map((each) => [each.issue, each])),
  changed: new Set(),
  handoffGone: new Set(),
})
const ISSUE = `acme/seed#1`
const wake = (over: Partial<Wake> = {}): Wake => ({
  issue: ISSUE,
  title: `Old title`,
  source: `p1`,
  rank: 7,
  kind: WakeKind.Jsr,
  after: false,
  why: `${REF} is published`,
  ...over,
})
const wakesOf = (...woken: Wake[]): Wakes => ({
  published: new Map(),
  woken: new Map(woken.map((each) => [each.issue, each])),
  unsettled: new Set(),
  lines: [],
})

for (const status of [QueueStatus.Blocked, QueueStatus.Done]) {
  Deno.test(`a wake leaves a ${QueueStatus[status].toLowerCase()} item alone, with no line`, () => {
    const rows = rowsOf(item(ISSUE, { status, rank: 4, reason: `kept` }))
    expect(applyWakes(rows, wakesOf(wake()))).toEqual([])
    expect(rows.items.get(ISSUE)).toMatchObject({ status, rank: 4, reason: `kept` })
    expect([...rows.changed]).toEqual([])
  })
}

for (const kind of [WakeKind.Jsr, WakeKind.Watch]) {
  Deno.test(`a ${WakeKind[kind]} wake leaves a claimed item alone, with no line`, () => {
    const rows = rowsOf(item(ISSUE, { status: QueueStatus.Claimed, rank: 4, reason: `kept` }))
    expect(applyWakes(rows, wakesOf(wake({ kind })))).toEqual([])
    expect(rows.items.get(ISSUE)).toMatchObject({
      status: QueueStatus.Claimed,
      rank: 4,
      reason: `kept`,
    })
    expect([...rows.changed]).toEqual([])
  })
}

Deno.test(`a woken issue missing from the queue is made from the old row`, () => {
  const rows = rowsOf()
  expect(applyWakes(rows, wakesOf(wake()))).toEqual([`queued ${ISSUE} again: ${REF} is published`])
  expect(rows.items.get(ISSUE)).toMatchObject({
    title: `Old title`,
    source: `p1`,
    rank: 7,
    status: QueueStatus.Queued,
  })
  expect([...rows.changed]).toEqual([ISSUE])
})

Deno.test(`a woken issue dropped or waiting is queued, its reason and blockers cleared`, () => {
  for (const status of [QueueStatus.Dropped, QueueStatus.Waiting]) {
    const rows = rowsOf(item(ISSUE, { status, reason: `why`, waitsOn: [`a/b#1`], rank: 3 }))
    applyWakes(rows, wakesOf(wake()))
    expect(rows.items.get(ISSUE)).toMatchObject({
      status: QueueStatus.Queued,
      reason: null,
      waitsOn: [],
      rank: 7,
    })
    expect([...rows.changed]).toEqual([ISSUE])
  }
})

Deno.test(`a woken dropped item loses its handoff, a woken waiting item keeps it`, () => {
  const dropped = rowsOf(item(ISSUE, { status: QueueStatus.Dropped, handoff: `H` }))
  applyWakes(dropped, wakesOf(wake()))
  expect(dropped.items.get(ISSUE)?.handoff).toBe(null)
  expect([...dropped.handoffGone]).toEqual([ISSUE])

  const waiting = rowsOf(item(ISSUE, { status: QueueStatus.Waiting, handoff: `H` }))
  applyWakes(waiting, wakesOf(wake()))
  expect(waiting.items.get(ISSUE)?.handoff).toBe(`H`)
  expect([...waiting.handoffGone]).toEqual([])
})

Deno.test(`a watch wake takes rank 0, also on an item already queued`, () => {
  const watch = wake({ kind: WakeKind.Watch, after: true })
  const missing = rowsOf()
  applyWakes(missing, wakesOf(watch))
  expect(missing.items.get(ISSUE)?.rank).toBe(0)
  const queued = rowsOf(item(ISSUE, { rank: 4 }))
  expect(applyWakes(queued, wakesOf(watch))).toEqual([])
  expect(queued.items.get(ISSUE)?.rank).toBe(0)
  expect([...queued.changed]).toEqual([ISSUE])
})

Deno.test(`a watch wake on an item already first changes nothing`, () => {
  const rows = rowsOf(item(ISSUE, { rank: 0 }))
  applyWakes(rows, wakesOf(wake({ kind: WakeKind.Watch })))
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a JSR wake leaves an item already queued where it is`, () => {
  const rows = rowsOf(item(ISSUE, { rank: 4 }))
  expect(applyWakes(rows, wakesOf(wake()))).toEqual([])
  expect(rows.items.get(ISSUE)?.rank).toBe(4)
  expect([...rows.changed]).toEqual([])
})

Deno.test(`a start-date wake keeps the old row's rank and is no merge run`, () => {
  const dated = wake({ kind: WakeKind.StartDate, why: `its start date 2026-11-12 arrived` })
  const rows = rowsOf()
  applyWakes(rows, wakesOf(dated))
  expect(rows.items.get(ISSUE)?.rank).toBe(7)
  expect(mergeRunOf(ISSUE, wakesOf(dated), NO_MERGE_RUNS)).toBe(undefined)
})

Deno.test(`a merge run is a watch that settled now, else one the old engine queued`, () => {
  const stopped = { mergeAfter: [], mergeStopped: [ISSUE] }
  const watch = wakesOf(wake({ kind: WakeKind.Watch, after: true }))
  expect(mergeRunOf(ISSUE, watch, stopped)).toEqual({ after: true })
  expect(mergeRunOf(ISSUE, wakesOf(), stopped)).toEqual({ after: false })
  expect(mergeRunOf(ISSUE, wakesOf(), { mergeAfter: [ISSUE], mergeStopped: [] }))
    .toEqual({ after: true })
  // A JSR wake is no merge run.
  expect(mergeRunOf(ISSUE, wakesOf(wake()), NO_MERGE_RUNS)).toBe(undefined)
})

Deno.test(`a failed watch answers not after, whatever the mirrored merge_after says`, () => {
  const failed = wakesOf(wake({ kind: WakeKind.Watch, after: false }))
  expect(mergeRunOf(ISSUE, failed, { mergeAfter: [ISSUE], mergeStopped: [] }))
    .toEqual({ after: false })
})

Deno.test(`a woken item's reason starts with woken and names why`, () => {
  expect(wokenReason(wake())).toBe(`woken: ${REF} is published`)
  expect(wokenReason(undefined)).toBe(null)
})

Deno.test(`a passed watch's landing names its after steps for the next brief`, () => {
  const landing = watchLanding({ after: true, why: `P passed`, steps: [`deploy`, `close it`] })
  expect(landing).toEqual({
    reason: `P passed; now: deploy close it`,
    section: `## Pipeline passed\n\nThe tick saw P passed; now: deploy close it`,
  })
})

Deno.test(`a failed watch's landing gives its failure as the reason`, () => {
  expect(watchLanding({ after: false, why: `P ended failure`, steps: [`deploy`] })).toEqual({
    reason: `P ended failure`,
    section: `## Pipeline watch stopped\n\nP ended failure.`,
  })
})

const LATER = `jsr:@spy4x/server@2.0.0`

/** A pin bump that records what it was asked and answers `answer`. */
function bumpOf(answer: string) {
  const asked: [string, readonly string[]][] = []
  const bump = (issue: string, refs: readonly string[]) => {
    asked.push([issue, refs])
    return Promise.resolve(answer)
  }
  return { asked, bump }
}

Deno.test(`a live project's JSR wake bumps its pins and its requeued item's reason says so`, async () => {
  const { asked, bump } = bumpOf(`The tick bumped it.`)
  const wakes = wakesOf(wake({ bump: [REF], left: [LATER] }))
  expect(await bumpWakes(wakes, new Set([`seed`]), bump)).toEqual([
    `pin bump of ${ISSUE}: The tick bumped it.`,
  ])
  expect(asked).toEqual([[ISSUE, [REF]]])
  const rows = rowsOf(item(ISSUE, { status: QueueStatus.Waiting, reason: `why` }))
  applyWakes(rows, wakes)
  expect(rows.items.get(ISSUE)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${REF} is published. The tick bumped it. Still awaited and not moved: ${LATER}, ` +
      `not published yet or its release unfinished; wait for them or bump them yourself.`,
  })
})

Deno.test(`a stopped pin bump still wakes the item, its reason saying what stopped`, async () => {
  const { bump } = bumpOf(`The pin bump to ${REF} stopped: the lock did not settle.`)
  const wakes = wakesOf(wake({ bump: [REF] }))
  await bumpWakes(wakes, new Set([`seed`]), bump)
  const rows = rowsOf()
  expect(applyWakes(rows, wakes)).toEqual([`queued ${ISSUE} again: ${REF} is published`])
  expect(rows.items.get(ISSUE)).toMatchObject({
    status: QueueStatus.Queued,
    reason: `${REF} is published. The pin bump to ${REF} stopped: the lock did not settle.`,
  })
})

Deno.test(`a shadow project's JSR wake only records the bump it would make`, async () => {
  const { asked, bump } = bumpOf(`unused`)
  const wakes = wakesOf(wake({ bump: [REF] }))
  await bumpWakes(wakes, new Set([`shop`]), bump)
  expect(asked).toEqual([])
  expect(wakes.woken.get(ISSUE)?.note).toBe(
    `${REF} is published. Shadow mode: the tick would bump the pins of ${REF} on its open pull ` +
      `request's branch.`,
  )
})

Deno.test(`a tick without a pin bump says the lead must bump the pins`, async () => {
  const wakes = wakesOf(wake({ bump: [REF] }))
  await bumpWakes(wakes, new Set([`seed`]), undefined)
  expect(wakes.woken.get(ISSUE)?.note).toContain(`the lead must bump ${REF} itself`)
})

Deno.test(`only a JSR wake with a published version runs a pin bump`, async () => {
  const { asked, bump } = bumpOf(`unused`)
  const wakes = wakesOf(wake({ kind: WakeKind.StartDate }), wake({ issue: `acme/seed#2` }))
  expect(await bumpWakes(wakes, new Set([`seed`]), bump)).toEqual([])
  expect(asked).toEqual([])
})

Deno.test(`an item the queue's own requeue queued first takes the bump's note`, () => {
  const rows = rowsOf(item(ISSUE, { status: QueueStatus.Queued, reason: null, rank: 7 }))
  applyWakes(rows, wakesOf(wake({ note: `bumped` })))
  expect(rows.items.get(ISSUE)?.reason).toBe(`bumped`)
  expect([...rows.changed]).toEqual([ISSUE])
})

const MAIN_LIST = `https://ci.example.com/api/repos/15/pipelines?event=push&branch=main&perPage=10`
const mainOf = (rows: unknown) => (url: string) =>
  url === LOOKUP ? json({ id: 15 }) : url === MAIN_LIST ? json(rows) : json([], 404)
const onMain = (number: number, over = {}) => ({
  number,
  event: `push`,
  status: `success`,
  ref: `refs/heads/main`,
  ...over,
})

const tip = `a`.repeat(40)
const old = `b`.repeat(40)

/** Poll mixed pushes through the watch so the read count includes its retry decisions. */
function mixedWatch(
  rows: ReturnType<typeof onMain>[],
  lookup: Parameters<typeof mainPipeline>[2],
) {
  const { host, calls } = hostOf((url) => mainOf(rows)(url))
  const steps: (() => void)[] = []
  let reads = 0
  const readMain = (repo: string) => {
    reads++
    return lookup(repo)
  }
  const watch = mainWatch({
    repos: () => Promise.resolve([`acme/seed`]),
    read: (repo, donePage) => mainPipeline(host, repo, readMain, undefined, donePage),
    step: (_, failed) => steps.push(failed),
    log: () => {},
  })
  return {
    calls,
    steps,
    async poll() {
      watch.poll()
      await watch.settled()
      return [reads, steps.length]
    },
  }
}

Deno.test(`#2611 handled mixed pushes skip tip reads until a result changes`, async () => {
  const rows = [onMain(54, { commit: tip }), onMain(55, { commit: old })]
  const { poll } = mixedWatch(rows, () => Promise.resolve({ tip, cancel: false }))
  expect(await poll()).toEqual([1, 0])
  expect(await poll()).toEqual([2, 1])
  expect(await poll()).toEqual([2, 1])
  expect(await poll()).toEqual([2, 1])
  rows[1] = onMain(55, { commit: old, status: `failure` })
  expect(await poll()).toEqual([3, 1])
  rows[1] = onMain(55, { commit: `c`.repeat(40), status: `failure` })
  expect(await poll()).toEqual([4, 1])
  rows[0] = onMain(56, { commit: tip })
  expect(await poll()).toEqual([5, 1])
  expect(await poll()).toEqual([6, 2])
})

Deno.test(`#2611 a step failing during the read retries only after another tip check`, async () => {
  const rows = [onMain(54, { commit: tip }), onMain(55, { commit: old })]
  let live: string | undefined = tip
  const { poll, steps } = mixedWatch(
    rows,
    () => Promise.resolve(live ? { tip: live, cancel: false } : undefined),
  )
  await poll()
  expect(await poll()).toEqual([2, 1])
  const reading = poll()
  await Promise.resolve() // Let the repository list resolve and the pipeline read start.
  steps[0]()
  expect(await reading).toEqual([2, 1])
  live = undefined
  expect(await poll()).toEqual([3, 1])
  live = tip
  expect(await poll()).toEqual([4, 2])
  steps[1]()
  expect(await poll()).toEqual([5, 3])
  steps[2]()
  expect(await poll()).toEqual([5, 3])
})

Deno.test(`#2611 a possible cancellation needs a fresh tip even after the merge step`, async () => {
  const rows = [onMain(55, { commit: tip }), onMain(54, { commit: old, status: `running` })]
  let live: string | undefined = tip
  const { poll, calls } = mixedWatch(
    rows,
    () => Promise.resolve(live ? { tip: live, cancel: true } : undefined),
  )
  await poll()
  expect(await poll()).toEqual([2, 1])
  live = old
  expect(await poll()).toEqual([3, 1])
  live = undefined
  expect(await poll()).toEqual([4, 1])
  expect(calls.filter(({ url }) => url.endsWith(`/54`))).toHaveLength(2)
})

for (
  const [current, rerun, cancel] of [
    [`success`, `failure`, false],
    [`success`, `running`, true],
    [`failure`, `success`, true],
  ] as const
) {
  Deno.test(`#2608 two polls judge main's ${current} despite an old rerun's ${rerun}`, async () => {
    const { host, calls } = hostOf(mainOf([
      onMain(53, { commit: tip }),
      onMain(55, { commit: old, status: rerun }),
      onMain(54, { commit: tip, status: current }),
      onMain(52, { commit: old, status: `running` }),
    ]))
    const read = () => mainPipeline(host, `acme/seed`, () => Promise.resolve({ tip, cancel }))
    const first = judgeMain({ seen: null, done: null, tries: 0 }, await read())
    expect(first.step).toBe(false)
    const second = judgeMain(first.memory, await read())
    expect(second.step).toBe(current === `success`)
    expect(second.memory.done).toBe(current === `success` ? 54 : null)
    expect(calls.map((call) => call.url)).toEqual([LOOKUP, MAIN_LIST, LOOKUP, MAIN_LIST])
  })
}

for (
  const [reason, lookup] of [
    [`unknown`, () => Promise.resolve(undefined)],
    [`unreadable`, () => Promise.reject(new Error(`offline`))],
    [`absent from the page`, () => Promise.resolve({ tip: `c`.repeat(40), cancel: true })],
  ] as const
) {
  Deno.test(`mixed pushes give no result or cancellation when main is ${reason}`, async () => {
    const { host, calls } = hostOf(mainOf([
      onMain(55, { commit: old }),
      onMain(54, { commit: tip, status: `running` }),
    ]))
    expect(await mainPipeline(host, `acme/seed`, lookup)).toBe(null)
    expect(calls.map((call) => call.url)).toEqual([LOOKUP, MAIN_LIST])
  })
}

Deno.test(`same commit uses the highest numbered push to main without a tip lookup`, async () => {
  const { calls, host } = hostOf(mainOf([
    onMain(50, { commit: tip }),
    onMain(52, { status: `running`, commit: tip }),
    onMain(54, { event: `tag`, commit: old }),
    onMain(53, { ref: `refs/heads/other`, commit: old }),
  ]))
  let reads = 0
  const result = await mainPipeline(host, `acme/seed`, () => {
    reads++
    return Promise.resolve({ tip, cancel: true })
  })
  expect(reads).toBe(0)
  expect(result).toEqual({ number: 52, status: `running` })
  expect(calls.map((call) => call.url)).toEqual([LOOKUP, MAIN_LIST])
})

Deno.test(`main's pipeline is null when none is listed or the read fails`, async () => {
  const answers = [
    mainOf([]),
    mainOf({ number: 51 }),
    mainOf([onMain(51, { status: undefined, commit: tip })]),
    (url: string) => url === LOOKUP ? json({ id: 15 }, 404) : json([]),
    () => Promise.reject(new TypeError(`refused`)),
  ]
  for (const answer of answers) {
    expect(await mainPipeline(hostOf(answer).host, `acme/seed`, () => Promise.resolve(undefined)))
      .toBe(null)
  }
})

Deno.test(`#2571 the trial cancels superseded main CI but never a deploy or the current tip`, async () => {
  const root = MAIN_LIST.split(`?`)[0]
  const rows = [
    onMain(55, { status: `pending`, commit: tip }),
    onMain(54, { status: `running`, commit: tip }),
    onMain(53, { status: `running`, commit: old }),
    onMain(52, { status: `running`, commit: old }),
    onMain(51, { status: `pending`, commit: old }),
    onMain(50, { status: `running`, commit: old, event: `deployment` }),
    onMain(49, { status: `running`, commit: old }),
  ]
  const start = (live?: string, cancel = true) => {
    const { host, calls } = hostOf((url) => {
      const row = rows.find(({ number }) => url === `${root}/${number}`)
      if (!row) return url.endsWith(`/cancel`) ? json(true) : mainOf(rows)(url)
      const ci = { name: `ci`, children: [{ name: row.number === 52 ? `deploy` : `check` }] }
      return json({ ...row, workflows: row.number === 53 ? [ci, { name: `deploy` }] : [ci] })
    })
    return mainPipeline(
      host,
      `acme/seed`,
      () => Promise.resolve(live ? { tip: live, cancel } : undefined),
    ).then(() => calls.filter((c) => c.init?.method === `POST`).map((c) => c.url))
  }
  expect(await start()).toEqual([])
  expect(await start(old)).toEqual([])
  expect(await start(tip, false)).toEqual([])
  // 49 is the oldest build that can still give main a result, so only 51 goes.
  expect(await start(tip)).toEqual([`${root}/51/cancel`])
})

/** Poll main's pushes once, newest first, and return the numbers it cancelled. */
async function cancelledMains(...rows: ReturnType<typeof onMain>[]) {
  const root = MAIN_LIST.split(`?`)[0]
  const { host, calls } = hostOf((url) => {
    const row = rows.find(({ number }) => url === `${root}/${number}`)
    if (!row) return url.endsWith(`/cancel`) ? json(true) : mainOf(rows)(url)
    return json({ ...row, workflows: [{ name: `ci`, children: [{ name: `check` }] }] })
  })
  await mainPipeline(host, `acme/seed`, () => Promise.resolve({ tip, cancel: true }))
  return calls.filter((c) => c.init?.method === `POST`)
    .map((c) => Number(c.url.split(`/`).at(-2)))
}

Deno.test(`merges faster than CI never cancel main's oldest unfinished build`, async () => {
  const build = (number: number, status: string, commit = old) => onMain(number, { status, commit })
  // Main's builds were cancelled by the next merge for five hours on 2027-01-02.
  expect(await cancelledMains(build(51, `pending`, tip), build(50, `running`))).toEqual([])
  expect(await cancelledMains(build(51, `pending`, tip), build(50, `pending`))).toEqual([])
  expect(
    await cancelledMains(
      build(53, `pending`, tip),
      build(52, `pending`),
      build(51, `pending`),
      build(50, `running`),
    ),
  ).toEqual([51, 52])
})

Deno.test(`a green tip cancels every older main build`, async () => {
  const build = (number: number, status: string, commit = old) => onMain(number, { status, commit })
  expect(
    await cancelledMains(
      build(52, `success`, tip),
      build(51, `pending`),
      build(50, `running`),
    ),
  ).toEqual([50, 51])
})

Deno.test(`#2798 a tip read before the pipelines never cancels the current main pipeline`, async () => {
  const root = MAIN_LIST.split(`?`)[0]
  // Main moved to `tip` after the shared read, and someone ran the older commit again as 55.
  const rows = [
    onMain(55, { status: `success`, commit: old }),
    onMain(54, { status: `running`, commit: tip }),
  ]
  const cancelled = async (live: string | undefined) => {
    const { host, calls } = hostOf((url) => {
      const row = rows.find(({ number }) => url === `${root}/${number}`)
      if (!row) return url.endsWith(`/cancel`) ? json(true) : mainOf(rows)(url)
      return json({ ...row, workflows: [{ name: `ci`, children: [{ name: `check` }] }] })
    })
    const asked: boolean[] = []
    await mainPipeline(host, `acme/seed`, (_, fresh = false) => {
      asked.push(fresh)
      const oid = fresh ? live : old
      return Promise.resolve(oid ? { tip: oid, cancel: true } : undefined)
    })
    expect(asked).toEqual([false, true])
    return calls.filter((c) => c.init?.method === `POST`).map((c) => c.url)
  }
  expect(await cancelled(tip)).toEqual([])
  expect(await cancelled(undefined)).toEqual([])
  expect(await cancelled(old)).toEqual([`${root}/54/cancel`])
})

Deno.test(`#2572 a ready edit starts full CI from the WIP push only once, even across unrelated runs`, async () => {
  const ref = `refs/pull/17/merge`
  const commit = `a`.repeat(40)
  const root = MAIN_LIST.split(`?`)[0]
  const base = { ref, commit, refspec: `now/change:main`, author: `acme`, status: `success` }
  const push = { ...base, event: `pull_request`, number: 30, workflows: [{ name: `wip` }] }
  const request = {
    ...base,
    event: `pull_request_metadata`,
    number: 40,
    workflows: [{ name: `ready` }],
  }
  const run = async (
    over = {},
    changes = {},
    missing = false,
    broken = false,
    first?: { number: number; status: string },
  ) => {
    const source = { ...push, ...over }
    let pollIndex = 0
    const { calls, host } = hostOf((url) => {
      if (url === LOOKUP) return json({ id: 15, full_name: `acme/issuemill` })
      if (url === MAIN_LIST) return json([onMain(5)])
      if (url.startsWith(`${root}?event=pull_request_metadata`)) {
        return json(broken ? [{ ...request, number: 41 }, request] : [request])
      }
      if (url === `${root}/41`) return Promise.reject(new Error(`unreachable`))
      if (url.startsWith(`${root}?ref=`)) {
        return json([
          request,
          { ...push, number: 39, commit: `b`.repeat(40) },
          ...missing ? [] : [source],
        ])
      }
      if (first && pollIndex === 0 && url === `${root}/${first.number}`) {
        if (first.status === `unreadable`) return json(null, 503)
        return json({ ...(first.number === 30 ? source : request), status: first.status })
      }
      if (url === `${root}/40`) return json(request)
      if (url === `${root}/30`) return json(source)
      return json(null, 404)
    })
    const poll = checkRequests(host, {
      mergeView(pr) {
        expect(pr).toBe(`acme/seed#17`)
        return Promise.resolve({
          title: `Ready`,
          author: { login: `acme` },
          state: `OPEN`,
          isDraft: false,
          headRefOid: commit,
          headRefName: `now/change`,
          baseRefName: `main`,
          isCrossRepository: false,
          statusCheckRollup: [],
          mergeable: `MERGEABLE`,
          mergeStateStatus: `CLEAN`,
          comments: [],
          closingIssuesReferences: [],
          ...changes,
        })
      },
    })
    let posts: string[] = []
    for (; pollIndex < (first ? 3 : 2); pollIndex++) {
      const result = await mainPipeline(host, `acme/seed`, () => Promise.resolve(undefined), poll)
      expect(result).toEqual({
        number: 5,
        status: `success`,
      })
      posts = calls.filter(({ init }) => init?.method === `POST`).map(({ url }) => url)
      if (first && pollIndex === 0) expect(posts, first.status).toEqual([])
      if (first && pollIndex === 1) expect(posts, first.status).toEqual([`${root}/30`])
    }
    return posts
  }
  expect(await run()).toEqual([`${root}/30`])
  expect(await run({}, {}, true)).toEqual([`${root}/40`])
  expect(await run({}, {}, false, true)).toEqual([`${root}/30`])
  expect(await run({}, {}, false, false, { number: 40, status: `created` })).toEqual([`${root}/30`])
  for (const status of [`created`, `pending`, `running`, `unreadable`]) {
    expect(await run({}, {}, false, false, { number: 30, status })).toEqual([`${root}/30`])
  }
  for (const status of [`failure`, `canceled`]) {
    expect(await run({ status })).toEqual([`${root}/30`])
  }
  for (const status of [`success`, `pending`, `running`]) {
    expect(await run({ workflows: [{ name: `ci` }, { name: `ci-browser` }], status })).toEqual([])
  }
  expect(await run({}, { statusCheckRollup: [{ context: `ci/woodpecker/pr/ci-browser` }] }))
    .toEqual([`${root}/30`])
  expect(await run({ author: `other` })).toEqual([])
  expect(await run({ refspec: `now/change:other` })).toEqual([])
  for (
    const changes of [
      { author: { login: `other` } },
      { isDraft: true },
      { isCrossRepository: true },
      { headRefOid: `b`.repeat(40) },
      { title: `[WIP] Again` },
      { state: `CLOSED` },
      { baseRefName: `next` },
      { statusCheckRollup: [{ context: `ci/woodpecker/pr/ci` }] },
    ]
  ) expect(await run({}, changes)).toEqual([])
})

Deno.test(`Stage 2: wakes matches issuemillRepo on mainPipeline and ignores unrelated ci checks`, async () => {
  const seen: string[] = []
  const requests = (repo: string) => {
    seen.push(repo)
    return Promise.resolve()
  }
  const { host: lookupHost } = hostOf((url) => {
    if (url.includes(`/api/repos/lookup/neatsoft-dev/issuemill`)) {
      return json({ id: 7, full_name: `neatsoft-dev/issuemill` })
    }
    return json([])
  })
  const { setInstall } = await import(`@server/engine-settings/+lib.ts`)
  const { TEST_INSTALL } = await import(`@server/engine-settings/testing.ts`)
  setInstall({ ...TEST_INSTALL, issuemillRepo: `neatsoft-dev/issuemill` })
  try {
    await mainPipeline(
      lookupHost,
      `neatsoft-dev/issuemill`,
      () => Promise.resolve(undefined),
      requests,
    )
    expect(seen).toEqual([`neatsoft-dev/issuemill`])
  } finally {
    setInstall(TEST_INSTALL)
  }

  const commit = `a`.repeat(40)
  const root = `https://ci.example.com/api/repos/7/pipelines`
  const edit = {
    number: 40,
    event: `pull_request_metadata`,
    ref: `refs/pull/17/head`,
    commit,
    refspec: `now/change:main`,
    author: `acme`,
    status: `success`,
    workflows: [{ name: `ready` }],
  }
  const source = {
    number: 30,
    event: `pull_request`,
    ref: `refs/pull/17/head`,
    commit,
    refspec: `now/change:main`,
    author: `acme`,
    status: `success`,
    workflows: [{ name: `wip` }],
  }
  const view = () =>
    Promise.resolve({
      title: `Ready`,
      author: { login: `acme` },
      state: `OPEN` as const,
      isDraft: false,
      headRefOid: commit,
      headRefName: `now/change`,
      baseRefName: `main`,
      isCrossRepository: false,
      statusCheckRollup: [{ context: `ci`, name: `ci` }],
      mergeable: `MERGEABLE` as const,
      mergeStateStatus: `CLEAN` as const,
      comments: [],
      closingIssuesReferences: [],
    })
  const runCheck = async (required?: readonly string[]) => {
    const { calls, host } = hostOf((url) => {
      if (url.includes(`event=pull_request_metadata`)) return json([edit])
      if (url.includes(`ref=refs%2Fpull%2F17%2Fhead`)) return json([edit, source])
      if (url === `${root}/40`) return json(edit)
      if (url === `${root}/30`) return json(source)
      return json({})
    })
    await checkRequests(host, { mergeView: view }, required ? () => required : undefined)(
      `acme/seed`,
      7,
      `tok`,
    )
    return calls.filter((c) => c.init?.method === `POST`).map((c) => c.url)
  }
  // Default (Woodpecker required): unrelated `ci` check must NOT suppress restart.
  expect(await runCheck()).toEqual([`${root}/30`])
  // When `ci` (not Woodpecker) is required: `ci` check suppresses restart.
  expect(await runCheck([`ci`])).toEqual([])
})
