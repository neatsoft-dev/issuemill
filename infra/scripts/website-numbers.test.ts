/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { REPO } from "../../libs/domain/engine/machine-names.ts"
import {
  buildNumbers,
  countOutcomes,
  countProjects,
  type LinkRow,
  main,
  NUMBERS_PATH,
  numbersText,
  percentile,
  PERMISSIONS,
  prKey,
  readOnlyOptions,
  type Rows,
  tallyPrs,
  toCents,
} from "./website-numbers.ts"

const before = new Date(`2026-11-20T00:00:00Z`)
const after = new Date(`2026-11-29T00:00:00Z`)

/** A link of `runId` to `url` with `rounds` review rounds over `prs` PRs in its session. */
function link(runId: string, url: string, rounds = 1, prs = 1, at = after): LinkRow {
  return { runId, url, at, reviewRounds: rounds, sessionPrs: prs }
}

const rows: Rows = {
  firstDay: `2026-11-06`,
  lastDay: `2026-12-01`,
  statuses: [
    { status: `done`, runs: 3 },
    { status: `parked`, runs: 2 },
    { status: 3, runs: 1 },
    { status: `timeout`, runs: 1 },
    { status: 11, runs: 1 },
    { status: `running`, runs: 4 },
    { status: 1, runs: 1 },
  ],
  issues: [`spy4x/seed#1`, `spy4x/ringmaster-next#2`, `spy4x/ringmaster#3`, `spy4x/Seed#4`],
  links: [
    link(`a`, `https://github.com/spy4x/seed/pull/1`),
    link(`b`, `https://github.com/spy4x/seed/pull/2`, 3, 1),
  ],
  costs: [{ runId: `a`, costMicros: 4_000_000 }, { runId: `b`, costMicros: 10_000_000 }],
}

Deno.test(`the website:numbers task reaches only Postgres and reads and writes only the numbers file`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`website:numbers`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `)
  const flags = words.filter((word) => word.startsWith(`-`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R=${NUMBERS_PATH}`,
    `-W=${NUMBERS_PATH}`,
  ])
})

Deno.test(`the connection is read only in every session`, () => {
  const options = readOnlyOptions({
    DB_HOST: `127.0.0.1`,
    DB_PORT: `5442`,
    DB_USER: `app`,
    DB_PASS: `test-only`,
    DB_NAME: `app`,
  })
  expect(options?.connection?.default_transaction_read_only).toBe(true)
  expect(options?.host).toBe(`127.0.0.1`)
  expect(readOnlyOptions({})).toBeUndefined()
})

Deno.test(`counts ended lead runs by outcome, leaving running ones out`, () => {
  expect(countOutcomes(rows.statuses)).toEqual({
    done: 3,
    parked: 3,
    waiting: 0,
    blocked: 0,
    failed: 2,
    total: 8,
  })
})

Deno.test(`refuses a run status it does not know`, () => {
  expect(() => countOutcomes([{ status: `vanished`, runs: 1 }])).toThrow(`unknown run status`)
  expect(() => countOutcomes([{ status: 12, runs: 1 }])).toThrow(`unknown run status`)
})

Deno.test(`counts repositories once across case and the ringmaster rename`, () => {
  expect(countProjects(rows.issues)).toBe(2)
})

Deno.test(`keys spy4x/ringmaster before the rename as the prototype, after it and ringmaster-next as today's`, () => {
  expect(prKey(`https://github.com/spy4x/ringmaster/pull/5`, before)).toBe(
    `https://github.com/spy4x/ringmaster-prototype/pull/5`,
  )
  expect(prKey(`https://github.com/spy4x/ringmaster/pull/5`, after)).toBe(
    `https://github.com/spy4x/issuemill/pull/5`,
  )
  expect(prKey(`https://github.com/spy4x/RingMaster-Next/pull/5`, before)).toBe(
    `https://github.com/spy4x/issuemill/pull/5`,
  )
})

Deno.test(`keys and counts spy4x/issuemill as one repository with its old names`, () => {
  for (const at of [before, after]) {
    expect(prKey(`https://github.com/spy4x/IssueMill/pull/5`, at)).toBe(
      `https://github.com/spy4x/issuemill/pull/5`,
    )
  }
  const lookAlike = `https://github.com/${REPO}2/pull/5`
  expect(prKey(lookAlike, after)).toBe(lookAlike)
  expect(countProjects([`spy4x/issuemill#1`, `spy4x/ringmaster#2`, `${REPO}2#3`])).toBe(2)
})

Deno.test(`percentiles interpolate between ranks as percentile_cont does`, () => {
  expect(percentile([], 0.5)).toBeUndefined()
  expect(percentile([10], 0.9)).toBe(10)
  expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5)
  expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 0.9)).toBe(10)
  expect(percentile([0, 10], 0.9)).toBe(9)
})

Deno.test(`rounds micro-dollars to whole cents, half up`, () => {
  expect(toCents(5_004_999)).toBe(500)
  expect(toCents(5_005_000)).toBe(501)
  expect(Number.isInteger(toCents(1_234_567))).toBe(true)
})

Deno.test(`splits a run's cost evenly over the merged PRs it names, and sums runs per PR`, () => {
  const tally = tallyPrs(
    [
      link(`a`, `https://github.com/spy4x/seed/pull/1`, 1, 2),
      link(`a`, `https://github.com/spy4x/seed/pull/2`, 1, 2),
      link(`b`, `https://github.com/spy4x/seed/pull/2`, 1, 1),
    ],
    [{ runId: `a`, costMicros: 6_000_000 }, { runId: `b`, costMicros: 1_000_000 }],
  )
  expect(tally.get(`https://github.com/spy4x/seed/pull/1`)?.costMicros).toBe(3_000_000)
  expect(tally.get(`https://github.com/spy4x/seed/pull/2`)?.costMicros).toBe(4_000_000)
})

Deno.test(`a PR passes the first review round only when no session naming it had more rounds than PRs`, () => {
  const tally = tallyPrs(
    [
      link(`a`, `https://github.com/spy4x/seed/pull/1`, 2, 2),
      link(`b`, `https://github.com/spy4x/seed/pull/2`, 2, 1),
      link(`c`, `https://github.com/spy4x/seed/pull/3`, 0, 1),
      link(`d`, `https://github.com/spy4x/seed/pull/3`, 1, 1),
      link(`e`, `https://github.com/spy4x/seed/pull/4`, 0, 1),
    ],
    [],
  )
  const pr = (n: number) => tally.get(`https://github.com/spy4x/seed/pull/${n}`)
  expect(pr(1)).toMatchObject({ reviewed: true, firstRound: true })
  expect(pr(2)).toMatchObject({ reviewed: true, firstRound: false })
  expect(pr(3)).toMatchObject({ reviewed: true, firstRound: true })
  expect(pr(4)?.reviewed).toBe(false)
})

Deno.test(`builds the numbers with their period, in integer cents`, () => {
  expect(buildNumbers(rows)).toEqual({
    period: { from: `2026-11-06`, to: `2026-12-01`, days: 26 },
    runs: { done: 3, parked: 3, waiting: 0, blocked: 0, failed: 2, total: 8 },
    projects: 2,
    mergedPrs: { total: 2, reviewed: 2, firstRoundPasses: 1 },
    costPerMergedPr: { medianCents: 700, p90Cents: 940 },
  })
})

Deno.test(`leaves out the period and the cost when there is nothing to count`, () => {
  const numbers = buildNumbers({ ...rows, firstDay: null, lastDay: null, links: [] })
  expect(numbers.period).toBeUndefined()
  expect(numbers.costPerMergedPr).toBeUndefined()
})

Deno.test(`prints the same text for the same numbers, whatever order their keys came in`, () => {
  const text = numbersText(buildNumbers(rows))
  expect(numbersText(buildNumbers({ ...rows, statuses: [...rows.statuses].reverse() }))).toBe(text)
  expect(text.endsWith(`}\n`)).toBe(true)
  const keys = Object.keys(JSON.parse(text))
  expect(keys).toEqual([...keys].sort())
})

Deno.test(`writes the file only when its text changes`, async () => {
  const files = new Map<string, string>()
  const writes: string[] = []
  const deps = {
    read: () => Promise.resolve(rows),
    readText: (path: string) => Promise.resolve(files.get(path) ?? null),
    writeText: (path: string, text: string) => {
      writes.push(path)
      files.set(path, text)
      return Promise.resolve()
    },
  }
  expect((await main(deps)).output?.changed).toBe(true)
  expect((await main(deps)).output?.changed).toBe(false)
  expect(writes).toEqual([NUMBERS_PATH])
})

Deno.test(`answers a failed result when a read fails`, async () => {
  const result = await main({
    read: () => Promise.reject(new Error(`connection refused`)),
    readText: () => Promise.resolve(null),
    writeText: () => Promise.resolve(),
  })
  expect(result).toEqual({ success: false, error: `connection refused` })
})
