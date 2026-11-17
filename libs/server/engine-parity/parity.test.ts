/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import type { ViewReport } from "@server/engine-mirror/compare.ts"
import { DecisionKind } from "@server/engine-queue/queue.ts"
import { projectFull } from "@server/engine-queue/room.ts"
import type { DecisionRow, OldRun, ReportInputs } from "@server/engine-queue/shadow-report.ts"
import { buildParity, type ParityInputs, SAMPLE_ROWS } from "./parity.ts"
import { CELL_CHARS, parityMarkdown } from "./markdown.ts"
import { main } from "./cli.ts"

const DAY = `2026-11-12`
const at = (time: string) => new Date(`${DAY}T${time}:00.000Z`)
const TAKEN = new Date(`2026-11-13T01:00:00.000Z`)

const view = (name: string, over: Partial<ViewReport> = {}): ViewReport => ({
  view: name,
  sqlite: 2,
  postgres: 2,
  onlySqlite: [],
  onlyPostgres: [],
  ...over,
})

const spendRow = (kind: string, sessions: number, cost: number) => ({
  day: DAY,
  kind,
  sessions,
  cost_usd: cost,
})

const SPEND = view(`v_daily_spend`, {
  kept: { sqlite: [spendRow(`headless`, 3, 1.5)], postgres: [spendRow(`headless`, 3, 1.5)] },
})

const decision = (time: string, issue: string, over: Partial<DecisionRow> = {}): DecisionRow => ({
  tickId: `tick-${time}`,
  at: at(time),
  project: `seed`,
  issue,
  kind: DecisionKind.Skipped,
  reason: projectFull(`seed`, 1, 1),
  rank: 1,
  waitsOn: [],
  ...over,
})

const run = (time: string, issue: string): OldRun => ({
  issue,
  project: `seed`,
  startedAt: at(time),
  endedAt: null,
  status: `running`,
})

/** One explained difference: the old engine took the slot spy4x/seed#1 was first in line for. */
const SHADOW: ReportInputs = {
  day: DAY,
  decisions: [decision(`05:00`, `spy4x/seed#1`), decision(`08:00`, `spy4x/seed#7`)],
  runs: [run(`05:03`, `spy4x/seed#1`)],
  queue: [],
}

const inputs = (over: Partial<ParityInputs> = {}): ParityInputs => ({
  day: DAY,
  takenAt: TAKEN,
  views: [view(`v_sessions`), SPEND],
  shadow: SHADOW,
  ...over,
})

Deno.test(`no view differs and every queue difference is explained: the report is clean`, () => {
  const report = buildParity(inputs())
  expect([report.clean, report.data.clean, report.costs.clean, report.queue.clean])
    .toEqual([true, true, true, true])
  expect(report.data.takenAt).toBe(TAKEN.toISOString())
  expect(report.costs.lines).toEqual([{
    kind: `headless`,
    old: { sessions: 3, costUsd: 1.5 },
    new: { sessions: 3, costUsd: 1.5 },
    same: true,
  }])
  expect([report.queue.explained, report.queue.unexplained]).toEqual([1, 0])
})

Deno.test(`a view with rows only one side has makes the data and the report differ`, () => {
  const rows = Array.from({ length: SAMPLE_ROWS + 5 }, (_, i) => ({ id: i }))
  const report = buildParity(inputs({ views: [view(`v_sessions`, { onlySqlite: rows }), SPEND] }))
  expect([report.clean, report.data.clean, report.queue.clean]).toEqual([false, false, true])
  const [line] = report.data.views
  expect([line.onlySqlite, line.sample.onlySqlite.length]).toEqual([SAMPLE_ROWS + 5, SAMPLE_ROWS])
})

Deno.test(`a view whose columns differ makes the data differ`, () => {
  const columns = { sqlite: [`day`, `red_main`], postgres: [`day`] }
  const report = buildParity(inputs({ views: [view(`v_goal`, { columns }), SPEND] }))
  expect([report.clean, report.data.clean]).toEqual([false, false])
  expect(report.data.views[0].columns).toEqual(columns)
})

Deno.test(`the day's spend is side by side, and a kind one side lacks or a different sum differs`, () => {
  const spend = view(`v_daily_spend`, {
    kept: {
      sqlite: [spendRow(`headless`, 3, 1.5), spendRow(`interactive`, 1, 0.25)],
      postgres: [spendRow(`headless`, 3, 1.75)],
    },
  })
  const report = buildParity(inputs({ views: [spend] }))
  expect(report.costs.clean).toBe(false)
  expect(report.costs.lines).toEqual([
    {
      kind: `headless`,
      old: { sessions: 3, costUsd: 1.5 },
      new: { sessions: 3, costUsd: 1.75 },
      same: false,
    },
    { kind: `interactive`, old: { sessions: 1, costUsd: 0.25 }, new: null, same: false },
  ])
  const unread = buildParity(inputs({ views: [view(`v_daily_spend`)] }))
  expect([unread.costs.clean, unread.costs.note]).toEqual([
    false,
    `v_daily_spend was not compared row by row`,
  ])
  expect(unread.clean).toBe(false)
})

Deno.test(`one unexplained queue difference makes the queue and the report differ`, () => {
  const shadow = { ...SHADOW, runs: [...SHADOW.runs, run(`06:00`, `spy4x/seed#3`)] }
  const report = buildParity(inputs({ shadow }))
  expect([report.clean, report.data.clean, report.queue.clean]).toEqual([false, true, false])
  expect([report.queue.explained, report.queue.unexplained]).toEqual([1, 1])
})

Deno.test(`a day without tick decisions proves nothing: the queue differs`, () => {
  const report = buildParity(inputs({ shadow: { ...SHADOW, decisions: [], runs: [] } }))
  expect([report.queue.clean, report.queue.note]).toEqual([
    false,
    `no tick decisions on ${DAY} (UTC)`,
  ])
})

Deno.test(`the Markdown report has the verdicts, the views, the spend and both queue tables`, () => {
  const long = `x`.repeat(CELL_CHARS + 50)
  const shadow = { ...SHADOW, runs: [...SHADOW.runs, run(`06:00`, `spy4x/seed#3`)] }
  const md = parityMarkdown(buildParity(inputs({
    shadow,
    views: [
      view(`v_sessions`, { onlyPostgres: [{ note: `a|b <img>`, long }] }),
      view(`v_goal`, { columns: { sqlite: [`day`, `red_main`], postgres: [`day`] } }),
      SPEND,
    ],
  })))
  expect(md).toContain(`# Parity report for ${DAY} (UTC, 00:00 to 24:00)`)
  expect(md).toContain(`**Verdict: differs.** Data differs, costs clean, queue differs.`)
  expect(md).toContain(`snapshots taken at ${TAKEN.toISOString()}`)
  expect(md).toContain(`| v_goal | 2 | 2 | columns differ | columns differ |`)
  expect(md).toContain(`**v_goal:** SQLite has day, red_main; Postgres has day.`)
  expect(md).toContain(`a\\|b &lt;img>`)
  expect(md).not.toContain(`x`.repeat(CELL_CHARS + 1))
  expect(md).toContain(`| headless | 3 | 3 | $1.50 | $1.50 | yes |`)
  expect(md).toContain(`1 differences explained, 1 not`)
  const unexplained = md.indexOf(`### Unexplained (1)`)
  const explained = md.indexOf(`### Explained (1)`)
  expect(unexplained).toBeGreaterThan(-1)
  expect(explained).toBeGreaterThan(unexplained)
  expect(md.slice(unexplained, explained)).toContain(`spy4x/seed#3`)
  expect(md.slice(explained)).toContain(`first in line for its project's lead slot`)
})

Deno.test(`a backslash in a cell value cannot unescape the pipe after it and split the cell`, () => {
  const md = parityMarkdown(buildParity(inputs({
    views: [view(`v_sessions`, { onlyPostgres: [{ note: String.raw`a\|b` }] }), SPEND],
  })))
  // JSON writes the backslash as two; each is doubled again, and the pipe gets its own.
  expect(md).toContain(String.raw`| Postgres | {"note":"a\\\\\|b"} |`)
})

Deno.test(`issue references in the Markdown report are code spans, so posting it mentions no issue`, () => {
  const shadow = { ...SHADOW, runs: [...SHADOW.runs, run(`06:00`, `spy4x/seed#3`)] }
  const md = parityMarkdown(buildParity(inputs({ shadow })))
  expect(md).toContain(`| \`spy4x/seed#3\` |`)
  expect(md.replaceAll(/`[^`\n]*`/g, ``)).not.toMatch(/[\w.-]+\/[\w.-]+#\d+/)
})

Deno.test(`the Markdown report of a day without tick decisions says so in the queue section`, () => {
  const md = parityMarkdown(buildParity(inputs({ shadow: { ...SHADOW, decisions: [] } })))
  expect(md.trimEnd().endsWith(`no tick decisions on ${DAY} (UTC)`)).toBe(true)
})

const deps = (read: string[]) => ({
  now: () => TAKEN,
  views: (day: string) => (read.push(`views ${day}`), Promise.resolve([view(`v_sessions`), SPEND])),
  shadow: (day: string) => (read.push(`shadow ${day}`), Promise.resolve(SHADOW)),
})

Deno.test(`the command answers the report for --day with 0, as JSON or Markdown, whatever its verdict`, async () => {
  const read: string[] = []
  const json = await main([`--day`, DAY], deps(read))
  expect(json).toEqual({ code: 0, body: { success: true, output: buildParity(inputs()) } })
  const md = await main([`--markdown`, `--day`, DAY], deps(read))
  expect(md.code).toBe(0)
  expect(md.markdown).toBe(parityMarkdown(buildParity(inputs())))
  expect(read).toEqual([`views ${DAY}`, `shadow ${DAY}`, `views ${DAY}`, `shadow ${DAY}`])
  const differs = await main([`--day`, DAY], {
    ...deps([]),
    views: () => Promise.resolve([view(`v_goal`, { onlySqlite: [{ day: DAY }] })]),
  })
  expect([differs.code, (differs.body as { output: { clean: boolean } }).output.clean])
    .toEqual([0, false])
})

Deno.test(`a missing, impossible or extra argument answers 2 and reads nothing`, async () => {
  const read: string[] = []
  for (
    const args of [
      [],
      [`--day`],
      [`--day`, `2026-02-30`],
      [`--day`, `12-11-2026`],
      [`--day`, DAY, `--markdown`, `--markdown`],
      [`--day`, DAY, `extra`],
    ]
  ) {
    const out = await main(args, deps(read))
    expect([args, out.code, out.body.success]).toEqual([args, 2, false])
  }
  expect(read).toEqual([])
})

Deno.test(`a failed read answers 1 with its error`, async () => {
  const views = await main([`--day`, DAY], {
    ...deps([]),
    views: () => Promise.reject(new Error(`unable to open database file`)),
  })
  expect(views).toEqual({
    code: 1,
    body: { success: false, error: `unable to open database file` },
  })
  const shadow = await main([`--day`, DAY], {
    ...deps([]),
    shadow: () => Promise.reject(new Error(`connect ECONNREFUSED`)),
  })
  expect(shadow).toEqual({ code: 1, body: { success: false, error: `connect ECONNREFUSED` } })
})
