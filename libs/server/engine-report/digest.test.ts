import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import {
  type Digest,
  digestText,
  firstSentence,
  type GroupSection,
  groupSections,
  lastHoldText,
  memoryLine,
  NOTE_MAX,
  QUOTE_MAX,
  quoted,
  renameDigest,
  type ReportRun,
} from "./digest.ts"
import { renamer } from "@server/engine-queue/+lib.ts"
import { OBSTACLES_MAX } from "./obstacles.ts"
import { FULL, NOW, QUIET, RUNS } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

Deno.test(`weekly scan lists zero and positive counts under current names`, () => {
  const projects = [
    { repo: `acme/old`, scanned: true, failed: false, filed: 0 },
    { repo: `acme/app`, scanned: true, failed: false, filed: 3 },
  ]
  const facts = { ...QUIET, scan: { week: `2026-46`, failed: false, projects } }
  const text = digestText(renameDigest(facts, (s) => s.replace(`old`, `new`)))
  expect(text).toContain(`Weekly scan · issues filed in week 2026-46
- acme/new: succeeded · 0 filed
- acme/app: succeeded · 3 filed`)
  expect(projects[0].repo).toBe(`acme/old`)
})

Deno.test(`weekly idle hours show short waits under the current repository name`, () => {
  const facts = {
    ...QUIET,
    weeklyIdle: [{ repo: `acme/old`, reason: `Main`, hours: 0.001 }],
  }
  const text = digestText(renameDigest(facts, () => `acme/new`))
  expect(text).toContain(`Merge waits by repository\n- acme/new · Main: <0.01 h`)
  expect(text).not.toContain(`Start delays`)
})

Deno.test(`a day with every section gives the old engine's text`, () => {
  expect(digestText(FULL)).toBe(FULL_TEXT)
})

Deno.test(`the last load hold reads in the old engine's wording for each signal`, () => {
  const hold = { value: 7, limit: 4, letThrough: 0 }
  expect(lastHoldText({ ...hold, signal: `cpu-pressure` }))
    .toBe(`the last on CPU pressure 7% over 4%`)
  expect(lastHoldText({ ...hold, signal: `ci-pending` }))
    .toBe(`the last on CI backlog 7 pending over 4`)
  expect(lastHoldText({ ...hold, signal: `load`, value: 14.2, limit: null }))
    .toBe(`the last at load 14.2`)
})

for (
  const [manual, notice] of [
    [`rollback\ncheck again`, `Updates paused manually: "rollback check again"`],
    [``, `Updates paused manually. No reason was given.`],
    [null, `Could not read the manual update hold. Check whether updates are paused.`],
  ] as const
) {
  Deno.test(`the report opens with one undated line: ${notice}`, () => {
    expect(digestText({ ...QUIET, deploys: { manual } })).toBe(`${notice}\n${QUIET_TEXT}`)
  })
}

Deno.test(`while deploys are stopped the report opens with when and why`, () => {
  const deploys = { since: new Date(Date.UTC(2026, 10, 30, 13, 37)), why: `the checkout is dirty` }
  expect(digestText({ ...QUIET, deploys })).toBe(
    `Deploys stopped since 2026-11-30 13:37 UTC: the checkout is dirty\n${QUIET_TEXT}`,
  )
  expect(digestText({ ...QUIET, deploys: null })).toBe(QUIET_TEXT)
})

Deno.test(`each long red main gets a line after the deploys line and before the window`, () => {
  const deploys = { since: new Date(Date.UTC(2026, 10, 30, 13, 37)), why: `the checkout is dirty` }
  const redMains = [
    { since: new Date(Date.UTC(2026, 10, 30, 2, 5)), line: `main of acme/a is red.` },
    { since: new Date(Date.UTC(2026, 10, 30, 9, 0)), line: `main of acme/b is red.` },
  ]
  expect(digestText({ ...QUIET, deploys, redMains })).toBe(
    [
      `Deploys stopped since 2026-11-30 13:37 UTC: the checkout is dirty`,
      `Main red since 2026-11-30 02:05 UTC: main of acme/a is red.`,
      `Main red since 2026-11-30 09:00 UTC: main of acme/b is red.`,
      QUIET_TEXT,
    ].join(`\n`),
  )
  expect(digestText({ ...QUIET, redMains: [] })).toBe(QUIET_TEXT)
})

Deno.test(`each missed retro day gets a line after the red mains and before the window`, () => {
  const redMains = [{
    since: new Date(Date.UTC(2026, 10, 30, 2, 5)),
    line: `main of acme/a is red.`,
  }]
  expect(digestText({ ...QUIET, redMains, missedRetros: [`2026-12-20`, `2026-12-21`] })).toBe(
    [
      `Main red since 2026-11-30 02:05 UTC: main of acme/a is red.`,
      `No retro ran on 2026-12-20.`,
      `No retro ran on 2026-12-21.`,
      QUIET_TEXT,
    ].join(`\n`),
  )
  expect(digestText({ ...QUIET, missedRetros: [] })).toBe(QUIET_TEXT)
})

Deno.test(`failed and lagging docs nights get a line after the missed retros`, () => {
  const behindSince = new Date(Date.UTC(2026, 10, 28, 17, 0))
  const docsTroubles = [
    { repo: `acme/a`, failed: 2, detail: `no space`, behindSince: null },
    { repo: `acme/b`, failed: 0, detail: ``, behindSince },
    { repo: `acme/c`, failed: 1, detail: `HTTP 502`, behindSince },
  ]
  expect(digestText({ ...QUIET, missedRetros: [`2026-12-21`], docsTroubles })).toBe(
    [
      `No retro ran on 2026-12-21.`,
      `Nightly docs check of acme/a: 2 failed, the last with "no space".`,
      `Nightly docs check of acme/b: checked only up to 2026-11-28 17:00 UTC.`,
      `Nightly docs check of acme/c: 1 failed, the last with "HTTP 502"; checked only up to 2026-11-28 17:00 UTC.`,
      QUIET_TEXT,
    ].join(`\n`),
  )
  expect(digestText({ ...QUIET, docsTroubles: [] })).toBe(QUIET_TEXT)
})

Deno.test(`an empty day says none, the loop is running and gh could not be read`, () => {
  expect(digestText(QUIET)).toBe(QUIET_TEXT)
})

Deno.test(`with no group limit the spend line names no "of $0" budget`, () => {
  const text = digestText({ ...FULL, limitsUsd: 0 })
  expect(text).toContain(`\nSpend: $29.75 today, $37.09 in the window, at API prices.\n`)
  expect(text).not.toContain(`today of`)
})

Deno.test(`good news alone fills the achievements without a none line`, () => {
  const text = digestText({ ...FULL, done: [] })
  expect(text).toContain(`Achievements\n- run ${FULL.runs[1].id} wrote "Budgets ship today"\n`)
  expect(text).not.toContain(`- none`)
})

Deno.test(`an empty obstacle list leaves the section out`, () => {
  expect(digestText({ ...QUIET, obstacles: [] })).not.toContain(`Obstacles`)
  expect(digestText({ ...QUIET, obstacles: [], memory: { dirty: 0, behind: 0 } }))
    .not.toContain(`Obstacles`)
})

Deno.test(`a dirty, behind or unreadable memory checkout is an obstacle`, () => {
  const memory = `the memory checkout`
  const cases: [Digest[`memory`], string][] = [
    [{ dirty: 1, behind: 0 }, `${memory} has 1 uncommitted change`],
    [{ dirty: 0, behind: 1 }, `${memory} is 1 commit behind origin/main`],
    [
      { dirty: 2, behind: 3 },
      `${memory} has 2 uncommitted changes and is 3 commits behind origin/main`,
    ],
    [null, `${memory} could not be read`],
  ]
  for (const [state, line] of cases) {
    expect(digestText({ ...QUIET, obstacles: [], memory: state })).toContain(
      `\n\nObstacles\n- ${line}\n`,
    )
  }
  expect(digestText({ ...FULL, memory: null })).toContain(
    `- acme/ringmaster#9 "Slow CI"\n- ${memory} could not be read\n`,
  )
  expect(memoryLine(undefined)).toBeNull()
  expect(memoryLine({ dirty: 0, behind: 0 })).toBeNull()
})

Deno.test(`a memory checkout outside the default folder is named in its obstacle line`, () => {
  const custom = `/srv/notes/memory`
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })
  const base = {
    ENGINE_OWNER: `acme`,
    ENGINE_CODE_ROOT: `/home/u/sync/code`,
    ENGINE_WOODPECKER_URL: `https://ci.example.com`,
  }
  try {
    setInstall(readInstall(env({ ...base, ENGINE_MEMORY_DIR: custom })))
    const memory = `the memory checkout ${custom}`
    const cases: [Digest[`memory`], string][] = [
      [{ dirty: 1, behind: 0 }, `${memory} has 1 uncommitted change`],
      [{ dirty: 0, behind: 1 }, `${memory} is 1 commit behind origin/main`],
      [
        { dirty: 2, behind: 3 },
        `${memory} has 2 uncommitted changes and is 3 commits behind origin/main`,
      ],
      [null, `${memory} could not be read`],
    ]
    for (const [state, line] of cases) {
      expect(memoryLine(state)).toBe(line)
      expect(digestText({ ...QUIET, obstacles: [], memory: state })).toContain(
        `\n\nObstacles\n- ${line}\n`,
      )
    }
    expect(memoryLine(undefined)).toBeNull()
    expect(memoryLine({ dirty: 0, behind: 0 })).toBeNull()

    setInstall(readInstall(env(base)))
    expect(memoryLine({ dirty: 1, behind: 0 })).toBe(`the memory checkout has 1 uncommitted change`)
    expect(memoryLine(null)).toBe(`the memory checkout could not be read`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`a list past the limit shows the limit and says it was cut`, () => {
  const list = (length: number) =>
    Array.from({ length }, (_, n) => ({ issue: `acme/seed#${n + 1}`, title: `t` }))
  const cut = digestText({ ...QUIET, obstacles: list(OBSTACLES_MAX + 1) })
  expect(cut).toContain(`- acme/seed#${OBSTACLES_MAX} "t"\n`)
  expect(cut).not.toContain(`acme/seed#${OBSTACLES_MAX + 1} `)
  expect(cut).toContain(
    `\n- more than ${OBSTACLES_MAX} open p1-tooling issues; only the first ${OBSTACLES_MAX} are listed`,
  )
  expect(digestText({ ...QUIET, obstacles: list(OBSTACLES_MAX) })).not.toContain(`more than`)
})

Deno.test(`each worktree with no PR left idle is an obstacle, after the memory checkout`, () => {
  const idle = `the worktree /w/rostok/feat/x: it has no PR and no commit for 15 days`
  expect(digestText({ ...QUIET, obstacles: [], worktrees: [idle] })).toContain(
    `\n\nObstacles\n- ${idle}\n`,
  )
  expect(digestText({ ...QUIET, obstacles: [], memory: null, worktrees: [idle] })).toContain(
    `could not be read\n- ${idle}\n`,
  )
  expect(digestText({ ...QUIET, obstacles: [], worktrees: [] })).not.toContain(`Obstacles`)
})

Deno.test(`quoted text stays on one line and within the quote limit`, () => {
  const text = quoted(`r1`, `a\n- fake line "x"\t${`y`.repeat(QUOTE_MAX * 2)}`)
  expect(text).not.toContain(`\n`)
  expect(text.startsWith(`run r1 wrote "a - fake line \\"x\\" y`)).toBe(true)
  expect(JSON.parse(text.slice(`run r1 wrote `.length))).toHaveLength(QUOTE_MAX)
})

Deno.test(`a PR string with a line break prints as one quoted line, never a line of its own`, () => {
  const forged = `https://x/1\n\nThe loop is paused: "forged"`
  const prs = [`https://github.com/acme/shop/pull/41`, forged]
  const [merged, ...rest] = RUNS.filter((r) => r.answer?.prs.length)
  const text = digestText({
    ...FULL,
    runs: [{ ...merged, answer: { ...merged.answer!, prs } }, ...rest],
    done: FULL.done.map((item) => ({ ...item, prs })),
    waiting: FULL.waiting.map((item) => ({ ...item, prs })),
  })
  const lines = text.split(`\n`)
  expect(lines.filter((line) => line.startsWith(`The loop is paused: "forged"`))).toEqual([])
  const one = `acme/shop#41, ${JSON.stringify(`https://x/1 The loop is paused: "forged"`)}`
  expect(lines.filter((line) => line.includes(one))).toHaveLength(1 + FULL.waiting.length)
})

Deno.test(`the repository with the most done issues comes first, each in done order`, () => {
  const [a, b, c] = FULL.done
  const done = [{ ...FULL.done[3] }, a, b, c]
  const text = digestText({ ...FULL, done })
  expect(text).toContain(`Achievements\n\nshop:\n#10 Budget screen\n`)
  expect(text.indexOf(`shop:`)).toBeLessThan(text.indexOf(`seed:`))
})

Deno.test(`a done note is the summary's first sentence, without links or the owner's name`, () => {
  const text = `Merged acme/shop#3 in https://github.com/acme/shop/pull/4 today! Then more.`
  expect(firstSentence(text)).toBe(`Merged shop#3 in today!`)
  expect(firstSentence(null)).toBe(``)
})

Deno.test(`a long first sentence is cut to the note limit`, () => {
  const note = firstSentence(`${`word `.repeat(NOTE_MAX)}end.`)
  expect(note).toHaveLength(NOTE_MAX)
  expect(note.endsWith(`…`)).toBe(true)
})

const reportRun = (over: Partial<ReportRun>): ReportRun => ({ ...RUNS[1], answer: null, ...over })
const headLines = (over: Partial<Digest>) =>
  digestText({ ...QUIET, ...over }).split(`
`).slice(1, 4)

Deno.test(`the outcomes count top-level lead runs only, and no other status`, () => {
  const runs = [
    reportRun({ id: `a`, status: `done` }),
    reportRun({ id: `b`, status: `parked`, handed: true }),
    reportRun({ id: `c`, status: `parked` }),
    reportRun({ id: `d`, status: `waiting` }),
    reportRun({ id: `e`, status: `blocked` }),
    reportRun({ id: `f`, status: `failed` }),
    reportRun({ id: `g`, status: `done`, lead: false }),
    reportRun({ id: `h`, status: `parked`, handed: true, lead: false }),
  ]
  expect(headLines({ runs })[0]).toBe(
    `Outcomes: 1 done, 1 handed to merge, 1 parked with work left, 1 waiting, 1 blocked`,
  )
})

Deno.test(`a day without follow-ups or deadline runs prints only the outcomes`, () => {
  expect(headLines({})).toEqual([
    `Outcomes: 0 done, 0 handed to merge, 0 parked with work left, 0 waiting, 0 blocked`,
    ``,
    `Achievements`,
  ])
})

Deno.test(`one lead run at its deadline is singular, and its cost is the line's`, () => {
  const runs = [reportRun({ status: `timeout`, costMicros: 1_500_000 })]
  expect(headLines({ runs })[1]).toBe(`Deadline: 1 lead run ended at their deadline, $1.50`)
})

Deno.test(`the deadline line counts lead runs that timed out or parked on the request`, () => {
  const runs = [
    reportRun({ id: `timeout`, status: `timeout`, costMicros: 1_000_000 }),
    reportRun({ id: `asked`, status: `parked`, costMicros: 2_000_000 }),
    reportRun({ id: `unknown`, status: `timeout`, costMicros: null }),
    reportRun({ id: `plain`, status: `parked`, costMicros: 4_000_000 }),
    reportRun({ id: `child`, status: `timeout`, lead: false, costMicros: 8_000_000 }),
    reportRun({ id: `child2`, status: `parked`, lead: false, costMicros: 8_000_000 }),
  ]
  expect(headLines({ runs, parkedAtDeadline: [`asked`, `child2`] })[1])
    .toBe(`Deadline: 3 lead runs ended at their deadline, $3.00`)
})

Deno.test(`a handed run reads as handed to merge in the runs section, lead or not`, () => {
  const runs = [
    reportRun({ id: `a`, name: `lead`, status: `parked`, handed: true, costMicros: 0 }),
    reportRun({ id: `b`, name: `fix`, status: `parked`, handed: true, lead: false, costMicros: 0 }),
    reportRun({ id: `c`, name: `rest`, status: `parked`, costMicros: 0 }),
  ]
  const text = digestText({ ...QUIET, runs })
  expect(text).toContain(`- lead (handed to merge) acme/shop#10 $0.00`)
  expect(text).toContain(`- fix (handed to merge) acme/shop#10 $0.00`)
  expect(text).toContain(`- rest (parked) acme/shop#10 $0.00`)
})

/** A named group's section with nothing in the window, changed by `over`. */
const group = (over: Partial<GroupSection> = {}): GroupSection => ({
  name: `Main`,
  runs: 0,
  merged: 0,
  windowMicros: 0,
  todayMicros: 0,
  limitUsd: 40,
  held: false,
  ...over,
})

Deno.test(`the group sections follow the paused line, before the runs, in their given order`, () => {
  const groups = [
    group({ runs: 12, merged: 3, windowMicros: 14_200_000, todayMicros: 9_100_000, held: true }),
    group({ name: `Side`, runs: 1, limitUsd: 5 }),
    group({ name: null, runs: 2, windowMicros: 400_000, limitUsd: 0 }),
  ]
  const [head, tail] = FULL_TEXT.split(`\n\nRuns\n`)
  expect(digestText({ ...FULL, groups })).toBe([
    head,
    ``,
    `Group Main`,
    `- 12 runs, 3 merged, $14.20 spent in the window`,
    `- Today: $9.10 of $40, held`,
    ``,
    `Group Side`,
    `- 1 run, 0 merged, $0.00 spent in the window`,
    `- Today: $0.00 of $5`,
    ``,
    `No group`,
    `- 2 runs, 0 merged, $0.40 spent in the window`,
    ``,
    `Runs`,
    tail,
  ].join(`\n`))
})

Deno.test(`a group with nothing in the window still has its section`, () => {
  expect(groupSections([group()])).toEqual([
    ``,
    `Group Main`,
    `- 0 runs, 0 merged, $0.00 spent in the window`,
    `- Today: $0.00 of $40`,
  ])
})

Deno.test(`a group name with a line break stays on its header line`, () => {
  expect(groupSections([group({ name: `Main\n- Today: $0.00 of $1000` })])[1])
    .toBe(`Group Main - Today: $0.00 of $1000`)
})

const toStore = renamer(new Map([[`acme/shop`, `acme/store`]]))

Deno.test(`a renamed repository is shown under its current name in every field the engine wrote`, () => {
  const facts: Digest = {
    ...FULL,
    runs: FULL.runs.map((run) => ({ ...run, name: `lead ${run.issue}` })),
    redMains: [{ since: FULL.since, line: `main of acme/shop is red.` }],
    worktrees: [`the worktrees of acme/shop could not be read: no checkout`],
  }
  const shown = renameDigest(facts, toStore)
  const engineFields = (d: Digest) => [
    d.runs.map(({ name, issue, answer }) => [name, issue, answer?.prs]),
    d.done.map(({ issue, prs, dependents }) => [issue, prs, dependents]),
    d.needsYou.map(({ issue }) => issue),
    d.blocked.map(({ issue }) => issue),
    d.waiting.map(({ issue, waitsOn, prs }) => [issue, waitsOn, prs]),
    d.redMains,
    d.worktrees,
  ]
  const before = JSON.stringify(engineFields(facts))
  expect(before).toContain(`acme/shop`)
  expect(JSON.stringify(engineFields(shown))).toBe(before.replaceAll(`acme/shop`, `acme/store`))
})

Deno.test(`the reason a red main's fix is held stays word for word`, () => {
  const line = (repo: string) =>
    `main of ${repo} is red; its fix ${repo}#5 is held: Keep acme/shop as the name?.`
  const redMains = [{ since: FULL.since, line: line(`acme/shop`) }]
  expect(renameDigest({ ...FULL, redMains }, toStore).redMains?.[0].line).toBe(line(`acme/store`))
})

Deno.test(`text an agent or a person wrote is quoted word for word`, () => {
  const said = `see acme/shop#1`
  const facts: Digest = {
    ...QUIET,
    runs: [{
      ...RUNS[1],
      answer: {
        summary: said,
        prs: [],
        goodNews: said,
        needsOwner: said,
        injection: said,
      },
    }],
    notes: new Map([[RUNS[1].id, [said]]]),
    done: [{ ...FULL.done[0], title: said, summary: said }],
    needsYou: [{ kind: `question`, issue: `acme/seed#1`, title: said, reason: said }],
    blocked: [{ issue: `acme/seed#1`, reason: said, runId: null }],
    obstacles: [{ issue: `acme/seed#2`, title: said }],
    paused: said,
    standstills: [stretch(`Acme`, `21T13:04`, null, [said])],
  }
  const shown = renameDigest(facts, toStore)
  expect(shown.standstills).toEqual(facts.standstills)
  expect(shown.runs[0].answer).toEqual(facts.runs[0].answer)
  expect([shown.notes, shown.needsYou, shown.blocked, shown.obstacles, shown.paused])
    .toEqual([facts.notes, facts.needsYou, facts.blocked, facts.obstacles, facts.paused])
  expect([shown.done[0].title, shown.done[0].summary]).toEqual([said, said])
})

Deno.test(`two names of one repository share one heading`, () => {
  const done = [`acme/shop#1`, `acme/store#2`].map((issue) => ({ ...FULL.done[0], issue }))
  const text = digestText(renameDigest({ ...QUIET, done }, toStore))
  expect(text.match(/^(shop|store):$/gm)).toEqual([`store:`])
})

Deno.test(`a digest with no rename reads the same`, () => {
  expect(digestText(renameDigest(FULL, renamer(new Map())))).toBe(FULL_TEXT)
})

/** The stretch of `group` from `from` to `to` (still going when `null`), with `causes`. */
const stretch = (group: string, from: string, to: string | null, causes: string[]) => ({
  group,
  startedAt: new Date(`2026-12-${from}:00Z`),
  endedAt: to === null ? null : new Date(`2026-12-${to}:00Z`),
  causes,
})

Deno.test(`each stretch names its group, times and causes in order, after the bottlenecks`, () => {
  const standstills = [
    stretch(`NeatSoft`, `21T13:04`, `21T16:28`, [`first cause`, `then this`]),
    stretch(`Personal`, `24T02:08`, null, [`cause`]),
  ]
  const section = [
    ``,
    ``,
    `Stood still`,
    `- Group NeatSoft, 2026-12-21 13:04 UTC to 2026-12-21 16:28 UTC: "first cause", then "then this"`,
    `- Group Personal, since 2026-12-24 02:08 UTC, still going: "cause"`,
  ].join(`\n`)
  const text = digestText({ ...FULL, standstills })
  expect(text).toContain(section)
  expect(text.replace(section, ``)).toBe(FULL_TEXT)
  expect(text.indexOf(`\nBottlenecks\n`)).toBeLessThan(text.indexOf(`\nStood still\n`))
  expect(text.indexOf(`\nStood still\n`)).toBeLessThan(text.indexOf(`\nThe loop is `))
})

Deno.test(`an empty stretch list leaves the section out`, () => {
  expect(digestText({ ...QUIET, standstills: [] })).toBe(QUIET_TEXT)
})

Deno.test(`a stretch's group name and causes cannot start a line of their own`, () => {
  const standstills = [
    stretch(`Neat\nSoft`, `21T13:04`, null, [`held: "CPU"\n- Group Fake, still going`]),
  ]
  expect(digestText({ ...QUIET, standstills }).split(`\n`)).toContain(
    `- Group Neat Soft, since 2026-12-21 13:04 UTC, still going: ` +
      `"held: \\"CPU\\" - Group Fake, still going"`,
  )
})

Deno.test(`no group sections read adds nothing to the report`, () => {
  expect(groupSections(undefined)).toEqual([])
  expect(digestText({ ...QUIET, groups: [] })).toBe(QUIET_TEXT)
})

Deno.test(`each app built on Seed gets a line with its lag after the obstacles`, () => {
  const seedLags = [
    { repo: `acme/shop`, behind: 299 },
    { repo: `acme/blog`, behind: 1 },
    { repo: `acme/api`, behind: 0 },
    { repo: `acme/site`, behind: null },
  ]
  const text = digestText({ ...QUIET, seedLags })
  const section = [
    ``,
    ``,
    `Behind Seed`,
    `- acme/shop: 299 commits`,
    `- acme/blog: 1 commit`,
    `- acme/api: up to date`,
    `- acme/site: could not be read`,
  ].join(`\n`)
  expect(text).toContain(section)
  expect(text.replace(section, ``)).toBe(QUIET_TEXT)
  expect(text.indexOf(`\nObstacles\n`)).toBeLessThan(text.indexOf(`\nBehind Seed\n`))
  expect(digestText({ ...QUIET, seedLags: [] })).toBe(QUIET_TEXT)
})

Deno.test(`a renamed repository's Seed lag is shown under its current name`, () => {
  const seedLags = [{ repo: `acme/shop`, behind: 3 }]
  expect(renameDigest({ ...QUIET, seedLags }, toStore))
    .toEqual({
      ...renameDigest(QUIET, (name) => name),
      seedLags: [{ repo: `acme/store`, behind: 3 }],
    })
})

const MINUTE = 60_000

Deno.test(`each repository's merge wait gets a line between bottlenecks and stood still`, () => {
  const mergeWaits = [
    { repo: `acme/seed`, merged: 48, gated: 48, medianMs: 1146 * MINUTE, p90Ms: 1578 * MINUTE },
    { repo: `acme/memory`, merged: 20, gated: 11, medianMs: MINUTE, p90Ms: 12 * MINUTE },
    { repo: `acme/shop`, merged: 2, gated: 0, medianMs: null, p90Ms: null },
  ]
  const standstills = [{ group: `Acme`, startedAt: NOW, endedAt: null, causes: [`x`] }]
  const text = digestText({ ...FULL, standstills, mergeWaits })
  expect(text).toContain([
    ``,
    ``,
    `Wait from passed gate to merge`,
    `- acme/seed: 48 merged, median 19.1 h, 90th percentile 26.3 h`,
    `- acme/memory: 20 merged, 11 with a passed gate, median 1 min, 90th percentile 12 min`,
    `- acme/shop: 2 merged, none with a passed gate`,
    ``,
    `Stood still`,
  ].join(`\n`))
  expect(text.indexOf(`\nBottlenecks\n`)).toBeLessThan(text.indexOf(`\nWait from passed gate`))
})

Deno.test(`a wait that rounds to 60 minutes prints as hours`, () => {
  const wait = (medianMs: number, p90Ms: number) => ({
    ...QUIET,
    mergeWaits: [{ repo: `acme/a`, merged: 1, gated: 1, medianMs, p90Ms }],
  })
  expect(digestText(wait(0, 59.4 * MINUTE))).toContain(`median 0 min, 90th percentile 59 min`)
  expect(digestText(wait(59.5 * MINUTE, 90 * MINUTE)))
    .toContain(`median 1.0 h, 90th percentile 1.5 h`)
})

Deno.test(`merge waits that could not be read say so, and none read adds no section`, () => {
  expect(digestText({ ...QUIET, mergeWaits: null })).toContain(
    `\n\nWait from passed gate to merge\n- the merged pull requests could not be read\n`,
  )
  expect(digestText({ ...QUIET, mergeWaits: [] })).toBe(QUIET_TEXT)
  expect(digestText(QUIET)).toBe(QUIET_TEXT)
})
