import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { ViewReport } from "@server/engine-mirror/compare.ts"
import { DecisionKind, RELEASING } from "@server/engine-queue/queue.ts"
import { projectFull } from "@server/engine-queue/room.ts"
import type { DecisionRow, OldRun, ReportInputs } from "@server/engine-queue/shadow-report.ts"
import { buildParity, type ParityInputs, type ParityReport, SAMPLE_ROWS } from "./parity.ts"
import { CELL_CHARS, parityMarkdown } from "./markdown.ts"
import { main } from "./cli.ts"
import type { LoadHolds, ParityRelease } from "./classify.ts"
import type { PushInputs } from "./pushes.ts"
import type { RedMainInputs } from "./red-main.ts"
import type { DigestInputs } from "./report.ts"
import { DIGEST_TITLE } from "@server/engine-report/cli.ts"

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

/** A day neither engine was held for load. */
const NO_HOLDS: LoadHolds = { newTicks: new Set(), old: [] }

/** The day's old digest, which the new engine no longer pushes, and one run's push explained as its own. */
const PUSHES: PushInputs = {
  day: DAY,
  old: [
    { at: at(`02:00`), kind: `digest`, title: DIGEST_TITLE, runId: null, runName: null },
    { at: at(`09:00`), kind: `good`, title: `Decided: ship`, runId: `r1`, runName: `tick` },
  ],
  runs: [],
  over: [],
  asks: [],
}

/** {@link PUSHES} with one push only the old engine sent, from a rule the new engine lacks. */
const STUCK: PushInputs = {
  ...PUSHES,
  old: [...PUSHES.old, {
    at: at(`10:00`),
    kind: `urgent`,
    title: `seed: milestone "v1" stuck on spy4x/seed#4`,
    runId: null,
    runName: null,
  }],
}

/** One old daily report the new engine writes alike. */
const REPORT: DigestInputs = {
  day: DAY,
  table: true,
  digests: [{
    at: at(`02:00`),
    since: new Date(`2026-11-11T02:00:00.000Z`),
    old: `Since x\n\nAchievements\n- none`,
    new: `Since x\n\nAchievements\n- none`,
    changed: [],
  }],
}

/** A day the new engine held nothing. */
const NO_RED_MAIN: RedMainInputs = { day: DAY, held: [], releases: [], merges: [] }

/** The new engine held spy4x/seed#5 and the old engine merged it on the still red main. */
const MERGED_WHILE_HELD: RedMainInputs = {
  day: DAY,
  held: [{ pr: `spy4x/seed#5`, holds: [at(`04:00`), at(`04:50`)] }],
  releases: [],
  merges: [{ pr: `spy4x/seed#5`, at: at(`04:55`) }],
}

const inputs = (over: Partial<ParityInputs> = {}): ParityInputs => ({
  day: DAY,
  takenAt: TAKEN,
  views: [view(`v_sessions`), SPEND],
  shadow: SHADOW,
  holds: NO_HOLDS,
  releases: [],
  pushes: PUSHES,
  redMain: NO_RED_MAIN,
  report: REPORT,
  ...over,
})

Deno.test(`no view differs and every queue and push difference is explained: the report is clean`, () => {
  const report = buildParity(inputs())
  expect([
    report.clean,
    report.data.clean,
    report.costs.clean,
    report.queue.clean,
    report.pushes.clean,
    report.report.clean,
  ]).toEqual([true, true, true, true, true, true])
  expect([report.pushes.matched, report.pushes.explained]).toEqual([0, 2])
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
  expect(md).toContain(
    `**Verdict: differs.** Data differs, costs clean, queue differs, pushes clean, red main clean, ` +
      `report clean.`,
  )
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

Deno.test(`a merge while the new engine held the PR makes the whole report differ`, () => {
  const report = buildParity(inputs({ redMain: MERGED_WHILE_HELD }))
  expect([report.redMain.clean, report.redMain.unexplained, report.clean])
    .toEqual([false, 1, false])
  expect([report.data.clean, report.costs.clean, report.queue.clean, report.pushes.clean])
    .toEqual([true, true, true, true])
})

Deno.test(`the Markdown gives the red-main verdict, its counts and each listed merge`, () => {
  const md = parityMarkdown(buildParity(inputs({ redMain: MERGED_WHILE_HELD })))
  expect(md).toContain(`pushes clean, red main differs, report clean.`)
  expect(md).toContain(`## Red main: differs`)
  expect(md).toContain(
    `PRs the new engine held that day: 1. Merges of held PRs: 0 agreed, 0 explained, 1 not.`,
  )
  expect(md).toContain(
    `| \`spy4x/seed#5\` | ${at(`04:55`).toISOString()} | ${at(`04:00`).toISOString()} | ` +
      `${at(`04:50`).toISOString()} | no | merged while the new engine held it |`,
  )
  expect(md.indexOf(`## Red main`)).toBeGreaterThan(md.indexOf(`## Pushes`))
  expect(md.indexOf(`## Report`)).toBeGreaterThan(md.indexOf(`## Red main`))
})

Deno.test(`a day with no holds shows a clean red-main section with no table`, () => {
  const md = parityMarkdown(buildParity(inputs()))
  expect(md).toContain(`## Red main: clean`)
  expect(md).toContain(`PRs the new engine held that day: 0.`)
  expect(md).not.toContain(`| First hold |`)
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
  const md = parityMarkdown(buildParity(inputs({ shadow, pushes: STUCK })))
  expect(md).toContain(`| \`spy4x/seed#3\` |`)
  expect(md).toContain(`stuck on \`spy4x/seed#4\` |`)
  expect(md.replaceAll(/`[^`\n]*`/g, ``)).not.toMatch(/[\w.-]+\/[\w.-]+#\d+/)
})

Deno.test(`a mention in a Markdown cell is a code span, so posting the report pings nobody`, () => {
  const shadow = {
    ...SHADOW,
    runs: [...SHADOW.runs, run(`06:00`, `cc @someone and @org/team on @spy4x/seed#3`)],
  }
  const md = parityMarkdown(buildParity(inputs({ shadow })))
  expect(md).toContain(`| cc \`@someone\` and \`@org/team\` on \`@spy4x/seed#3\` |`)
  expect(md.replaceAll(/`[^`\n]*`/g, ``)).not.toMatch(/@\w/)
})

Deno.test(`a backtick next to an issue reference in a Markdown cell leaves it one code span`, () => {
  const shadow = { ...SHADOW, runs: [...SHADOW.runs, run(`06:00`, "`spy4x/seed#3` and \\`")] }
  const md = parityMarkdown(buildParity(inputs({ shadow })))
  expect(md).toContain("| \\``spy4x/seed#3`\\` and \\\\\\` |")
})

Deno.test(`the Markdown report of a day without tick decisions says so in the queue section`, () => {
  const md = parityMarkdown(buildParity(inputs({ shadow: { ...SHADOW, decisions: [] } })))
  const queue = md.slice(md.indexOf(`## Queue: differs`), md.indexOf(`## Pushes: clean`))
  expect(queue.trimEnd().endsWith(`no tick decisions on ${DAY} (UTC)`)).toBe(true)
})

Deno.test(`one unexplained push makes the pushes and the report differ, with its row in Markdown`, () => {
  const report = buildParity(inputs({ pushes: STUCK }))
  expect([report.clean, report.queue.clean, report.pushes.clean]).toEqual([false, true, false])
  expect([report.pushes.explained, report.pushes.unexplained]).toEqual([2, 1])
  const md = parityMarkdown(report)
  expect(md).toContain(`queue clean, pushes differs, red main clean, report clean.`)
  expect(md).toContain(`## Pushes: differs`)
  expect(md).toContain(`| urgent | 1 | 0 |`)
  expect(md).toContain(`| digest | 1 | 0 |`)
  expect(md).toContain(
    `| ${at(`10:00`).toISOString()} | old | urgent | seed: milestone "v1" stuck on ` +
      `\`spy4x/seed#4\` | no | the new engine has no milestone-stuck push |`,
  )
})

Deno.test(`a day without an old daily report makes the report section and the report differ`, () => {
  const report = buildParity(inputs({ report: { ...REPORT, digests: [] } }))
  expect([report.clean, report.pushes.clean, report.report.clean]).toEqual([false, true, false])
  const md = parityMarkdown(report)
  expect(md).toContain(`pushes clean, red main clean, report differs.`)
  expect(md).toContain(
    `## Report: differs\n\nEach daily report the old engine wrote that day against the new ` +
      `engine's text of its window.\n\nthe old engine wrote no daily report on ${DAY} (UTC)`,
  )
})

Deno.test(`the Markdown report section shows unexplained lines first, at most SAMPLE_ROWS of each`, () => {
  const many = Array.from({ length: SAMPLE_ROWS + 3 }, (_, i) => `- slow Bash ${i}s`)
  const lessons = Array.from({ length: 2 }, (_, i) => `- kind${i} (1 open): "x"`)
  const old = [`Since x`, `Bottlenecks`, ...many, ...lessons].join(`\n`)
  const md = parityMarkdown(buildParity(inputs({
    report: { ...REPORT, digests: [{ ...REPORT.digests[0], old, new: `Since x` }] },
  })))
  const section = md.slice(md.indexOf(`## Report: differs`))
  expect(section).toContain(`### The report written at ${at(`02:00`).toISOString()}`)
  expect(section).toContain(`Lines both engines wrote: 1; 2 differences explained, 13 not.`)
  expect(section).toContain(`#### Unexplained (${SAMPLE_ROWS + 3})\n\nThe first ${SAMPLE_ROWS}:`)
  expect(section).toContain(`| bottlenecks | old | - slow Bash ${SAMPLE_ROWS - 1}s |`)
  expect(section).not.toContain(`- slow Bash ${SAMPLE_ROWS}s`)
  const explained = section.indexOf(`<details><summary>Explained (2)</summary>`)
  expect(explained).toBeGreaterThan(section.indexOf(`#### Unexplained`))
  expect(section.slice(explained)).toContain(`open lessons are read as they are now`)
})

const deps = (read: string[]) => ({
  now: () => TAKEN,
  views: (day: string) => (read.push(`views ${day}`), Promise.resolve([view(`v_sessions`), SPEND])),
  shadow: (day: string) => (read.push(`shadow ${day}`), Promise.resolve(SHADOW)),
  holds: (day: string) => (read.push(`holds ${day}`), Promise.resolve(NO_HOLDS)),
  releases: () => (read.push(`releases`), Promise.resolve([])),
  pushes: (day: string) => (read.push(`pushes ${day}`), Promise.resolve(PUSHES)),
  redMain: (day: string) => (read.push(`red main ${day}`), Promise.resolve(NO_RED_MAIN)),
  report: (day: string) => (read.push(`report ${day}`), Promise.resolve(REPORT)),
})

Deno.test(`the command answers the report for --day with 0, as JSON or Markdown, whatever its verdict`, async () => {
  const read: string[] = []
  const json = await main([`--day`, DAY], deps(read))
  expect(json).toEqual({ code: 0, body: { success: true, output: buildParity(inputs()) } })
  const md = await main([`--markdown`, `--day`, DAY], deps(read))
  expect(md.code).toBe(0)
  expect(md.markdown).toBe(parityMarkdown(buildParity(inputs())))
  const each = [
    `views ${DAY}`,
    `shadow ${DAY}`,
    `holds ${DAY}`,
    `releases`,
    `pushes ${DAY}`,
    `red main ${DAY}`,
    `report ${DAY}`,
  ]
  expect(read).toEqual([...each, ...each])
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

Deno.test(`the holds the command reads reach the queue section`, async () => {
  const shadow: ReportInputs = {
    day: DAY,
    decisions: [
      // An unheld pass that only lacked a lead slot: the issue was startable but for the hold.
      decision(`07:50`, `spy4x/seed#7`),
      decision(`08:00`, `spy4x/seed#7`, { reason: `held: load` }),
      // A later pass, so the window reaches past the old start.
      decision(`09:00`, ``, {
        project: null,
        issue: null,
        kind: DecisionKind.Stopped,
        reason: `paused`,
        rank: null,
      }),
    ],
    runs: [run(`08:03`, `spy4x/seed#7`)],
    queue: [],
  }
  const read = (holds: LoadHolds) =>
    main([`--day`, DAY], {
      ...deps([]),
      shadow: () => Promise.resolve(shadow),
      holds: () => Promise.resolve(holds),
    })
  const queue = async (holds: LoadHolds) =>
    ((await read(holds)).body as { output: ParityReport }).output.queue
  expect((await queue(NO_HOLDS)).clean).toBe(false)
  expect((await queue({ newTicks: new Set([`tick-08:00`]), old: [] })).clean).toBe(true)
})

Deno.test(`the releases the command reads reach the queue section`, async () => {
  const shadow: ReportInputs = {
    day: DAY,
    decisions: [
      decision(`08:00`, `spy4x/seed#7`, { reason: RELEASING }),
      // A later pass, so the window reaches past the old start.
      decision(`09:00`, ``, {
        project: null,
        issue: null,
        kind: DecisionKind.Stopped,
        reason: `paused`,
        rank: null,
      }),
    ],
    runs: [run(`08:03`, `spy4x/seed#7`)],
    queue: [],
  }
  const queue = async (releases: ParityRelease[]) => {
    const out = await main([`--day`, DAY], {
      ...deps([]),
      shadow: () => Promise.resolve(shadow),
      releases: () => Promise.resolve(releases),
    })
    return (out.body as { output: ParityReport }).output.queue
  }
  expect((await queue([])).clean).toBe(false)
  const done = {
    issue: `spy4x/seed#7`,
    stage: `done`,
    createdAt: at(`07:00`),
    updatedAt: at(`08:02`),
    failedSeenAt: null,
    doneSeenAt: null,
    hasAfterSteps: false,
  }
  expect((await queue([done])).clean).toBe(true)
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
  const holds = await main([`--day`, DAY], {
    ...deps([]),
    holds: () => Promise.reject(new Error(`engine_load_holds rows are unreadable: bad`)),
  })
  expect(holds).toEqual({
    code: 1,
    body: { success: false, error: `engine_load_holds rows are unreadable: bad` },
  })
  const releases = await main([`--day`, DAY], {
    ...deps([]),
    releases: () => Promise.reject(new Error(`engine_releases rows are unreadable: bad`)),
  })
  expect(releases).toEqual({
    code: 1,
    body: { success: false, error: `engine_releases rows are unreadable: bad` },
  })
  const redMain = await main([`--day`, DAY], {
    ...deps([]),
    redMain: () => Promise.reject(new Error(`engine_pr_stats rows are unreadable: bad`)),
  })
  expect(redMain).toEqual({
    code: 1,
    body: { success: false, error: `engine_pr_stats rows are unreadable: bad` },
  })
  const report = await main([`--day`, DAY], {
    ...deps([]),
    report: () => Promise.reject(new Error(`digests rows are unreadable: at must be a date`)),
  })
  expect(report).toEqual({
    code: 1,
    body: { success: false, error: `digests rows are unreadable: at must be a date` },
  })
})
