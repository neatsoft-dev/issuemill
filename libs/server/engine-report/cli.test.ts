import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { renamer } from "@server/engine-queue/+lib.ts"
import { main, notStored, type ReportCliDeps } from "./cli.ts"
import type { StoredDigest } from "./store.ts"
import { summaryInput } from "./summary.ts"
import { FULL, NOW, QUIET, RUNS } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

interface World {
  deps: ReportCliDeps
  reads: { since: Date; now: Date }[]
  stored: StoredDigest[]
}

/** The command's ports over `facts`, with no digest stored before. */
function world(facts = FULL): World {
  const reads: World[`reads`] = []
  const stored: StoredDigest[] = []
  const { obstacles, ...rest } = facts
  return {
    reads,
    stored,
    deps: {
      now: () => NOW,
      read: (since, now) => {
        reads.push({ since, now })
        return Promise.resolve({ ...rest, since })
      },
      obstacles: () => Promise.resolve(obstacles),
      store: (digest) => {
        stored.push(digest)
        return Promise.resolve(`digest-${stored.length}`)
      },
      lastStored: () => Promise.resolve(null),
    },
  }
}

const scan = {
  week: `2026-46`,
  updated: `2026-11-11T03:00:00.000000+00:00`,
  retry: [],
  projects: {},
}
const row = { scanned: 1, filed: 2, findings: 9, proposals: 5, retry: [] }
const snapshot = { ...scan, projects: { "acme/app": row } }

for (
  const [scenario, status, result] of [
    [`missing`, null, `no scan`],
    [`empty`, scan, `no scan`],
    [`stale`, { ...snapshot, updated: `2026-11-11T02:59:59Z` }, `no scan`],
    [`at the window end`, { ...snapshot, updated: NOW }, `no scan`],
    [`invalid JSON`, `{`, `unavailable`],
    [`invalid slug`, { ...scan, projects: { "acme/app\nprivate": row } }, `unavailable`],
    [`missing count`, {
      ...scan,
      projects: { "acme/app": { scanned: 1, retry: [] } },
    }, `unavailable`],
    [`zero filings`, {
      ...scan,
      projects: { "acme/app": { ...row, filed: 0 } },
    }, `acme/app: succeeded · 0 filed`],
    [`invalid count`, { ...scan, projects: { "acme/app": { ...row, filed: -1 } } }, `unavailable`],
    [`unreadable`, new Error(`private`), `unavailable`],
    [`settings retry`, { ...scan, retry: [`settings`] }, `failed or incomplete`],
    [`partial checkout`, { ...snapshot, retry: [`checkout`] }, `failed or incomplete`],
    [
      `partial filing`,
      { ...scan, projects: { "acme/app": { ...row, retry: [`file`] } } },
      `acme/app: failed or incomplete · 2 filed`,
    ],
    [`ledger failure`, {
      ...scan,
      projects: { "acme/app": { scanned: 0, retry: [`settings-or-ledger`] } },
    }, `acme/app: failed or incomplete · count unknown`],
  ] as const
) {
  Deno.test(`weekly scan ${scenario} reports ${result}`, async () => {
    const w = world(QUIET)
    w.deps.scanStatus = () => {
      if (status instanceof Error) throw status
      return Promise.resolve(
        typeof status === `string` || status === null ? status : JSON.stringify(status),
      )
    }
    const { text } = await main([`--store`], w.deps)
    expect(text).toContain(result.startsWith(`acme/`) ? result : `Weekly scan: ${result}`)
    expect(JSON.stringify(w.stored)).not.toContain(`private`)
  })
}

Deno.test(`weekly scan retries keep the same confirmed count even without new changes`, async () => {
  const w = world(QUIET)
  for (const scanned of [1, 0, 0]) {
    w.deps.scanStatus = () =>
      Promise.resolve(JSON.stringify({ ...scan, projects: { "acme/app": { ...row, scanned } } }))
    const { text } = await main([`--store`], w.deps)
    expect(text).toContain(`acme/app: ${scanned ? `succeeded` : `no changes`} · 2 filed`)
  }
  expect(w.stored.map(({ facts }) => facts.scan)).toEqual([true, false, false].map((scanned) => ({
    week: scan.week,
    failed: false,
    projects: [{ repo: `acme/app`, scanned, failed: false, filed: 2 }],
  })))
})

const HOUR_MS = 3_600_000
/** `hours` before {@link NOW}. */
const before = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS)

Deno.test(`a stored report without --since starts where the last stored one ended`, async () => {
  const w = world()
  const asked: Date[] = []
  w.deps.lastStored = (now) => {
    asked.push(now)
    return Promise.resolve(before(50))
  }
  expect((await main([`--store`], w.deps)).code).toBe(0)
  expect(asked).toEqual([NOW])
  expect(w.reads).toEqual([{ since: before(50), now: NOW }])
  expect(w.stored.map(({ since, at }) => [since, at])).toEqual([[before(50), NOW]])
})

Deno.test(`the first stored report covers the last 24 hours`, async () => {
  const w = world()
  await main([`--store`], w.deps)
  expect(w.reads).toEqual([{ since: before(24), now: NOW }])
})

Deno.test(`--since, or a report that is not stored, does not ask for the last stored one`, async () => {
  const w = world()
  w.deps.lastStored = () => Promise.reject(new Error(`asked`))
  expect((await main([`--store`, `--since`, `6h`], w.deps)).code).toBe(0)
  expect((await main([], w.deps)).code).toBe(0)
  expect(w.reads.map(({ since }) => since)).toEqual([before(6), before(24)])
})

Deno.test(`a last stored report that cannot be read exits with 1 and stores nothing`, async () => {
  for (
    const fail of [() => Promise.reject(new Error(`no digests`)), () => {
      throw new Error(`no digests`)
    }]
  ) {
    const w = world()
    w.deps.lastStored = fail
    expect(await main([`--store`], w.deps)).toEqual({
      code: 1,
      text: `the report could not be read: no digests`,
    })
    expect(w.reads).toEqual([])
    expect(w.stored).toEqual([])
  }
})

Deno.test(`the report of the last 24 hours is printed by default`, async () => {
  const w = world(QUIET)
  const outcome = await main([], w.deps)
  expect(w.reads).toEqual([{ since: new Date(NOW.getTime() - 86_400_000), now: NOW }])
  expect(outcome).toEqual({
    code: 0,
    text: QUIET_TEXT.replace(`2026-11-11 21:00`, `2026-11-11 03:00`),
  })
})

Deno.test(`without --store the report is printed and nothing is stored`, async () => {
  const w = world()
  expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
  expect(w.stored).toEqual([])
})

/** The row `--since 6h --store` stores for the full facts. */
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

Deno.test(`--store stores the whole report with no AI summary and pushes nothing`, async () => {
  const w = world()
  const calls: string[] = []
  const storedDays: string[] = []
  // Dependencies the command no longer has: a run that still reached for them would call them.
  Object.assign(w.deps, {
    env: { get: () => `true` },
    push: () => calls.push(`push`),
    summarise: () => calls.push(`summarise`),
  })
  w.deps.lastDayDate = () => Promise.resolve(`2026-12-16`)
  w.deps.storeDay = (date) => {
    storedDays.push(date)
    return Promise.resolve()
  }
  const outcome = await main([`--store`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: FULL_TEXT })
  expect(calls).toEqual([])
  expect(w.stored).toEqual([{ ...fullStored(), summary: null }])
  expect(storedDays.length).toBeGreaterThan(0)
})

Deno.test(`--store never calls a push, whatever the push settings say`, async () => {
  const w = world()
  const calls: unknown[] = []
  // A dependency the command no longer has: a run that still reached for it would call it.
  Object.assign(w.deps, {
    env: { get: () => `true` },
    push: (push: unknown) => calls.push(push),
  })
  await main([`--store`, `--since`, `6h`], w.deps)
  expect(calls).toEqual([])
  expect(w.stored).toEqual([fullStored()])
})

Deno.test(`--date with --store regenerates only the named engine date`, async () => {
  const w = world()
  const storedDays: string[] = []
  w.deps.storeDay = (date) => {
    storedDays.push(date)
    return Promise.resolve()
  }
  const outcome = await main([`--date`, `2026-12-15`, `--store`], w.deps)
  expect(outcome.code).toBe(0)
  expect(storedDays).toEqual([`2026-12-15`])
  expect(w.stored).toEqual([])
  expect(w.reads).toEqual([])
})

Deno.test(`--date rejects malformed or impossible calendar dates with exit 2`, async () => {
  for (
    const args of [[`--date`], [`--date`, `2026-02-30`], [`--date`, `not-a-date`], [
      `--date`,
      `2026-12-15`,
      `--date`,
      `2026-12-16`,
    ]]
  ) {
    const w = world()
    const outcome = await main(args, w.deps)
    expect(outcome.code, args.join(` `)).toBe(2)
    expect(w.reads).toEqual([])
    expect(w.stored).toEqual([])
  }
})

Deno.test(`--date with --store returns exit 1 when storeDay fails`, async () => {
  const w = world()
  w.deps.storeDay = () => Promise.reject(new Error(`db offline`))
  const outcome = await main([`--date`, `2026-12-15`, `--store`], w.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`Digest not stored: db offline.`)
})

Deno.test(`--since sets the window`, async () => {
  const w = world()
  expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
  expect(w.reads[0].since).toEqual(new Date(NOW.getTime() - 6 * 3_600_000))
})

Deno.test(`--store stores the whole report, however long`, async () => {
  const long = world({
    ...FULL,
    runs: Array.from({ length: 40 }, (_, n) => ({ ...RUNS[1], id: `run-${n}` })),
  })
  await main([`--store`, `--since`, `2h`], long.deps)
  expect(long.stored[0].text).not.toContain(`items left out`)
})

/** A store that fails with a message longer than the output keeps. */
const failingStore = () =>
  Promise.reject(new Error(`relation "digests" does not exist ${`x`.repeat(300)}`))

Deno.test(`a failed store exits with 1 and says so under the report`, async () => {
  const w = world()
  w.deps.store = failingStore
  const outcome = await main([`--since`, `6h`, `--store`], w.deps)
  const line = notStored(new Error(`relation "digests" does not exist ${`x`.repeat(300)}`))
  expect(line.length).toBe(`Digest not stored: .`.length + 200)
  expect(outcome).toEqual({ code: 1, text: `${FULL_TEXT}\n\n${line}` })
})

Deno.test(`a bad argument exits with 2 and reads nothing`, async () => {
  const cases: [string[], string][] = [
    [[`--since`, `soon`], `not a duration: soon`],
    [[`--since`, `0`], `a duration is 1 second to 7 days`],
    [[`--since`, `8d`], `a duration is 1 second to 7 days`],
    [[`--since`], `--since needs a duration`],
    [[`--since`, `1h`, `--since`, `2h`], `--since is given twice`],
    [[`--store`, `--store`], `--store is given twice`],
    [[`--ntfy`], `unknown argument --ntfy`],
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

Deno.test(`a failed read exits with 1 and stores nothing`, async () => {
  const w = world()
  w.deps.read = () => Promise.reject(new Error(`engine_runs rows are unreadable`))
  expect(await main([`--store`], w.deps)).toEqual({
    code: 1,
    text: `the report could not be read: engine_runs rows are unreadable`,
  })
  expect(w.stored).toEqual([])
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
  const outcome = await main([`--since`, `6h`, `--store`], w.deps)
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

Deno.test(`the stored report includes the manual hold but the summary input omits it`, async () => {
  const w = world(QUIET)
  const deploys = { manual: `investigating rollback` }
  w.deps.deploys = () => Promise.resolve(deploys)
  const result = await main([`--store`], w.deps)
  expect(result.text.split(`\n`)[0]).toBe(`Updates paused manually: "investigating rollback"`)
  expect(w.stored[0].text).toBe(result.text)
  expect(w.stored[0].facts.deploys).toEqual(deploys)
  expect(JSON.stringify(summaryInput(w.stored[0].facts))).not.toContain(deploys.manual)
})

Deno.test(`stopped deploys open the report, and a reader that fails leaves them out`, async () => {
  const w = world(QUIET)
  const since = new Date(Date.UTC(2026, 10, 30, 13, 37))
  w.deps.deploys = () => Promise.resolve({ since, why: `the checkout is dirty` })
  const outcome = await main([], w.deps)
  expect(outcome.text.split(`\n`)[0]).toBe(
    `Deploys stopped since 2026-11-30 13:37 UTC: the checkout is dirty`,
  )
  w.deps.deploys = () => Promise.reject(new Error(`unreadable`))
  expect((await main([], w.deps)).text).not.toContain(`Deploys stopped`)
})

Deno.test(`missed retro days open the report, and a reader that fails leaves them out`, async () => {
  const w = world(QUIET)
  const seen: Date[][] = []
  w.deps.missedRetros = (since, now) => {
    seen.push([since, now])
    return Promise.resolve([`2026-12-21`])
  }
  const outcome = await main([], w.deps)
  expect(seen).toEqual([[new Date(NOW.getTime() - 86_400_000), NOW]])
  expect(outcome.text.split(`\n`)[0]).toBe(`No retro ran on 2026-12-21.`)
  w.deps.missedRetros = () => Promise.resolve([])
  const none = await main([`--store`], w.deps)
  expect(none.text).not.toContain(`No retro ran`)
  expect(`missedRetros` in w.stored[0].facts).toBe(false)
  w.deps.missedRetros = () => Promise.reject(new Error(`unreadable`))
  expect((await main([`--since`, `6h`], w.deps)).text).toBe(QUIET_TEXT)
})

Deno.test(`failed docs nights open the report, and a reader that fails leaves them out`, async () => {
  const w = world(QUIET)
  const trouble = { repo: `acme/a`, failed: 1, detail: `no space`, behindSince: null }
  w.deps.docsTroubles = () => Promise.resolve([trouble])
  expect((await main([], w.deps)).text.split(`\n`)[0]).toBe(
    `Nightly docs check of acme/a: 1 failed, the last with "no space".`,
  )
  w.deps.docsTroubles = () => Promise.resolve([])
  await main([`--store`], w.deps)
  expect(`docsTroubles` in w.stored[0].facts).toBe(false)
  w.deps.docsTroubles = () => Promise.reject(new Error(`unreadable`))
  expect((await main([`--since`, `6h`], w.deps)).text).toBe(QUIET_TEXT)
})

Deno.test(`long red mains open the report, and a reader that fails leaves them out`, async () => {
  const w = world(QUIET)
  const since = new Date(Date.UTC(2026, 10, 30, 2, 5))
  const seen: Date[] = []
  w.deps.redMains = (now) => {
    seen.push(now)
    return Promise.resolve([{ since, line: `main of acme/a is red.` }])
  }
  const outcome = await main([], w.deps)
  expect(seen).toEqual([NOW])
  expect(outcome.text.split(`\n`)[0]).toBe(
    `Main red since 2026-11-30 02:05 UTC: main of acme/a is red.`,
  )
  w.deps.redMains = () => Promise.resolve([])
  const none = await main([`--store`], w.deps)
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

Deno.test(`the window's stretches reach the report, and a reader that fails leaves them out`, async () => {
  const w = world(QUIET)
  const startedAt = new Date(Date.UTC(2026, 10, 11, 1, 0))
  const seen: Date[][] = []
  w.deps.standstills = (since, now) => {
    seen.push([since, now])
    return Promise.resolve([{ group: `Acme`, startedAt, endedAt: null, causes: [`paused`] }])
  }
  const outcome = await main([`--since`, `6h`], w.deps)
  expect(seen).toEqual([[new Date(NOW.getTime() - 6 * 3_600_000), NOW]])
  expect(outcome.text).toContain(
    `\nStood still\n- Group Acme, since 2026-11-11 01:00 UTC, still going: "paused"\n`,
  )
  w.deps.standstills = () => Promise.resolve([])
  const none = await main([`--store`], w.deps)
  expect(none.text).not.toContain(`Stood still`)
  expect(`standstills` in w.stored[0].facts).toBe(false)
  for (
    const fail of [() => Promise.reject(new Error(`unreadable`)), () => {
      throw new Error(`no`)
    }]
  ) {
    w.deps.standstills = fail
    expect((await main([`--since`, `6h`], w.deps)).text).toBe(QUIET_TEXT)
  }
})

/** A reader of names on which `acme/shop` is now `acme/store`. */
const toStore = () => Promise.resolve(renamer(new Map([[`acme/shop`, `acme/store`]])))

Deno.test(`the report shows current names; stored facts and groups do not`, async () => {
  const w = world()
  const grouped: unknown[] = []
  w.deps.names = toStore
  w.deps.groups = (_since, _now, done) => {
    grouped.push(done)
    return Promise.resolve([])
  }
  const outcome = await main([`--store`, `--since`, `6h`], w.deps)
  expect(outcome.text).toContain(`acme/store#`)
  expect(outcome.text).toContain(`\nstore:\n`)
  expect(outcome.text).not.toContain(`\nshop:\n`)
  const facts = { ...fullStored().facts, groups: [] }
  expect(w.stored).toEqual([{ ...fullStored(), text: outcome.text, facts }])
  expect(grouped).toEqual([FULL.done])
})

Deno.test(`a reader of names that fails leaves the registered names and the report goes out`, async () => {
  for (
    const fail of [() => Promise.reject(new Error(`unreadable`)), () => {
      throw new Error(`no`)
    }]
  ) {
    const w = world()
    w.deps.names = fail
    expect(await main([`--since`, `6h`, `--store`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
    expect(w.stored).toEqual([fullStored()])
  }
})

Deno.test(`the memory checkout's state reaches the report's obstacles`, async () => {
  const w = world(QUIET)
  w.deps.memory = () => Promise.resolve({ dirty: 2, behind: 0 })
  const outcome = await main([], w.deps)
  expect(outcome.text).toContain(
    `- the memory checkout has 2 uncommitted changes`,
  )
})

Deno.test(`each app's Seed lag is stored, and a reader that fails or finds none leaves it out`, async () => {
  const w = world(QUIET)
  w.deps.seedLags = () => Promise.resolve([{ repo: `acme/shop`, behind: 299 }])
  expect((await main([`--store`], w.deps)).text).toContain(`Behind Seed\n- acme/shop: 299 commits`)
  expect(w.stored[0].facts.seedLags).toEqual([{ repo: `acme/shop`, behind: 299 }])
  w.deps.seedLags = () => Promise.resolve([])
  await main([`--store`], w.deps)
  expect(`seedLags` in w.stored[1].facts).toBe(false)
  w.deps.seedLags = () => Promise.reject(new Error(`unreadable`))
  expect((await main([`--since`, `6h`], w.deps)).text).toBe(QUIET_TEXT)
})

Deno.test(`the window's merge waits are printed and stored, and none leaves them out`, async () => {
  const w = world(QUIET)
  const asked: Date[][] = []
  const waits = [{ repo: `acme/shop`, merged: 2, gated: 0, medianMs: null, p90Ms: null }]
  w.deps.mergeWaits = (since, now) => {
    asked.push([since, now])
    return Promise.resolve(waits)
  }
  expect((await main([`--store`], w.deps)).text)
    .toContain(`- acme/shop: 2 merged, none with a passed gate`)
  expect(asked).toEqual([[new Date(NOW.getTime() - 86_400_000), NOW]])
  expect(w.stored[0].facts.mergeWaits).toEqual(waits)
  expect((await main([`--since`, `6h`], w.deps)).text)
    .toContain(`- acme/shop: 2 merged, none with a passed gate`)
  expect(asked[1]).toEqual([new Date(NOW.getTime() - 6 * 3_600_000), NOW])
  w.deps.mergeWaits = () => Promise.resolve([])
  await main([`--store`], w.deps)
  expect(`mergeWaits` in w.stored[1].facts).toBe(false)
})

Deno.test(`merge waits that fail to read print and store that they could not be read`, async () => {
  for (
    const fail of [() => Promise.resolve(null), () => Promise.reject(new Error(`gone`)), () => {
      throw new Error(`no`)
    }]
  ) {
    const w = world(QUIET)
    w.deps.mergeWaits = fail
    const outcome = await main([`--store`], w.deps)
    expect(outcome.text).toContain(`- the merged pull requests could not be read`)
    expect(w.stored[0].facts.mergeWaits).toBeNull()
  }
})
