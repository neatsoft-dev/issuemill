import "@server/engine-settings/testing.ts"
import type postgres from "postgres"
import { expect } from "@std/expect"
import { asIs, type Canon, canonOf } from "./aliases.ts"
import type { Rows } from "./build.ts"
import { ghCli } from "./github.ts"
import {
  AFTER_MERGE,
  afterMerge,
  type CutRelease,
  finishesStuckMerge,
  ISSUE_STILL_OPEN,
  landedReason,
  LandingKind,
  landMerges,
  landOnItem,
  landReleases,
  mergedRepos,
  RELEASE_RECORDED,
  RELEASE_STOPPED,
  saveLandings,
} from "./landed.ts"
import { type QueueItem, QueueStatus, type RunMerge } from "./queue.ts"
import { repoOf } from "./refs.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { item, running } from "./testing/inputs.ts"

const NOW = new Date(`2026-11-20T10:00:00Z`)
const ISSUE = `acme/ringmaster-next#261`
const PR_1 = `acme/ringmaster-next#293`
const PR_2 = `acme/ringmaster-next#294`
const HEAD = `a`.repeat(40)
const LIVE = new Set([`ringmaster-next`])

/**
 * A transaction that records each update's values and each release insert's, and answers
 * `count`. `json` passes its value through, so an insert records the recipe itself; a savepoint
 * runs its writes on the same transaction.
 */
function fakeTx(count = 1) {
  const updates: unknown[][] = []
  const inserts: unknown[][] = []
  const tx = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
    ;(strings[0].includes(`INSERT INTO queue_releases`) ? inserts : updates).push(values)
    return Promise.resolve({ count })
  }
  tx.json = (value: unknown) => value
  tx.savepoint = (write: (inner: typeof tx) => unknown) => write(tx)
  return { tx: tx as unknown as postgres.TransactionSql, updates, inserts }
}

/** {@link landMerges} then {@link saveLandings}, as a pass runs them; answers both steps' lines. */
async function mergeAndSave(
  tx: postgres.TransactionSql,
  rows: Rows,
  github: Parameters<typeof landMerges>[1],
  inputs: Partial<Parameters<typeof landMerges>[2]>,
  live: ReadonlySet<string>,
  at: { canon?: Canon; unread?: boolean } = {},
) {
  const merged = await landMerges(
    rows,
    github,
    { running: [], stops: new Map(), ...inputs },
    live,
    { now: NOW, canon: asIs, unread: false, ...at },
  )
  return [...merged.lines, ...(await saveLandings(tx, merged.writes, NOW, new Set())).lines]
}

interface Setup {
  merges?: RunMerge[]
  over?: Partial<QueueItem>
  states?: Record<string, string>
  issue?: `open` | `closed`
  count?: number
  live?: ReadonlySet<string>
  runningIssue?: string
  failing?: string[]
  /** Files of the repositories' default branches, as `FakeGh.mainFiles` keys them. */
  files?: Record<string, string>
  /** When the head commit of each open PR was made. */
  committed?: Record<string, string>
  /** Each PR's head at the state read, when it is not its gate view's. */
  heads?: Record<string, string>
  /** What the gate read answers, by PR ({@link gateView}). */
  gates?: Record<string, unknown>
  /** Stopped projects with why. */
  stops?: Record<string, string>
  canon?: Canon
  unread?: boolean
}

/** One queued row of {@link ISSUE} with `merges`, landed once against a fake `gh`. */
async function land(setup: Setup = {}) {
  const fake: FakeGh = fakeGh()
  for (const ref of setup.failing ?? []) fake.failing.add(ref)
  for (const [key, text] of Object.entries(setup.files ?? {})) fake.mainFiles.set(key, text)
  for (const [pr, state] of Object.entries(setup.states ?? {})) {
    const committedDate = setup.committed?.[pr]
    fake.prStates.set(pr, { state, committedDate, headRefOid: setup.heads?.[pr] })
  }
  for (const [pr, view] of Object.entries(setup.gates ?? {})) fake.gateViews.set(pr, view)
  if (setup.issue) {
    fake.restIssues.set(ISSUE, { number: 261, state: setup.issue, repository_url: `x` })
  }
  const row = item(ISSUE, {
    rank: 4,
    handoff: `## Handoff\n\nThe earlier run's notes.`,
    merges: setup.merges ?? [{ pr: PR_1, head: HEAD }],
    ...setup.over,
  })
  const rows: Rows = { items: new Map([[ISSUE, row]]), changed: new Set(), handoffGone: new Set() }
  const { tx, updates, inserts } = fakeTx(setup.count)
  const runs = setup.runningIssue
    ? [running({ issue: setup.runningIssue, project: `ringmaster-next` })]
    : []
  const lines = await mergeAndSave(
    tx,
    rows,
    ghCli(fake.exec),
    { running: runs, stops: new Map(Object.entries(setup.stops ?? {})) },
    setup.live ?? LIVE,
    { canon: setup.canon ?? asIs, unread: setup.unread ?? false },
  )
  return { row, rows, lines, updates, inserts, fake }
}

const untouched = (row: QueueItem, merges: RunMerge[] = [{ pr: PR_1, head: HEAD }]) => {
  expect(row.merges).toEqual(merges)
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.rank).toBe(4)
  expect(row.reason).toBeNull()
}

Deno.test(`#1566 landing reads each distinct PR once in batches and leaves incomplete rows alone`, async () => {
  const fake = fakeGh()
  const rows: Rows = { items: new Map(), changed: new Set(), handoffGone: new Set() }
  for (let n = 1; n <= 105; n++) {
    const issue = `acme/ringmaster-next#${n}`
    const pr = `acme/ringmaster-next#${n + 300}`
    const merges = [{ pr, head: HEAD }, { pr: PR_1, head: HEAD }]
    rows.items.set(issue, item(issue, { merges }))
    if (n !== 51) fake.prStates.set(pr, { state: n === 105 ? `CLOSED` : `OPEN` })
  }
  fake.prStates.set(PR_1, { state: `OPEN` })
  const { tx, updates } = fakeTx()
  const lines = await mergeAndSave(tx, rows, ghCli(fake.exec), { running: [] }, LIVE)
  expect(lines).toHaveLength(2)
  expect(lines[0]).toContain(`#51 stays merging`)
  expect(lines[1]).toContain(`#405 was closed unmerged`)
  expect(updates).toHaveLength(1)
  expect(fake.calls).toHaveLength(3)
  expect(fake.calls.map((args) => args.join(` `).match(/pullRequest\(/g)?.length))
    .toEqual([50, 50, 6])
})

Deno.test(`a project in shadow mode keeps its merging item untouched and reads no PR`, async () => {
  const { row, lines, updates, fake } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    live: new Set([`seed`]),
  })
  untouched(row)
  expect([lines, updates, fake.calls]).toEqual([[], [], []])
})

Deno.test(`an item that is not queued keeps its merges`, async () => {
  for (const status of [QueueStatus.Waiting, QueueStatus.Blocked, QueueStatus.Done]) {
    const { row, updates, fake } = await land({
      states: { [PR_1]: `MERGED` },
      issue: `closed`,
      over: { status },
    })
    expect(row.status).toBe(status)
    expect(row.merges).not.toBeNull()
    expect([updates, fake.calls]).toEqual([[], []])
  }
})

Deno.test(`an item a running run holds keeps its merges`, async () => {
  const { row, updates, fake } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    runningIssue: ISSUE,
  })
  untouched(row)
  expect([updates, fake.calls]).toEqual([[], []])
})

Deno.test(`a PR that cannot be read keeps the item merging with one line`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  // PR_2 closed unmerged, but PR_1's read fails first: nothing is decided on half the answers.
  for (const answer of [undefined, `merged`]) {
    const states: Record<string, string> = { [PR_2]: `CLOSED` }
    if (answer) states[PR_1] = answer
    const { row, lines, updates } = await land({ merges, states })
    untouched(row, merges)
    expect(updates).toEqual([])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^landed: ${ISSUE} stays merging: gh api graphql`))
  }
})

Deno.test(`stored merges that are no list of PRs keep the item merging with one line`, async () => {
  for (const merges of [[], [{ pr: 12 }], { pr: PR_1 }] as unknown as RunMerge[][]) {
    const { row, lines, updates } = await land({ merges, states: { [PR_1]: `MERGED` } })
    expect(row.merges).toEqual(merges)
    expect(updates).toEqual([])
    expect(lines).toEqual([`landed: ${ISSUE} stays merging: its stored merges are no list of PRs`])
  }
})

Deno.test(`a PR closed unmerged queues the item first with that reason and every PR's state`, async () => {
  const pr3 = `acme/ringmaster-next#295`
  const merges = [
    { pr: PR_1, head: HEAD },
    { pr: PR_2, head: HEAD },
    { pr: pr3, head: HEAD },
  ]
  const { row, lines, updates, fake } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [PR_2]: `CLOSED`, [pr3]: `OPEN` },
  })
  const reason = `its PR ${PR_2} was closed unmerged`
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0, reason })
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## A PR closed unmerged`,
      `The tick saw the PRs this item asked to merge:`,
      `- Closed unmerged: ${PR_2}\n- Merged: ${PR_1}\n- Still open: ${pr3}`,
    ].join(`\n\n`),
  )
  expect(updates).toHaveLength(1)
  expect(lines).toEqual([`landed: ${ISSUE}: ${reason}`])
  expect(landedReason(row)).toBe(reason)
  // The issue is not read: the lead starts on the closed PR whatever its state.
  expect(fake.calls.some((argv) => argv[2]?.includes(`/issues/`))).toBe(false)
})

const STEPS_INTRO = `Steps of the merge entries, not done yet. Do each once its PR has merged, ` +
  `a closed PR's only if its changes landed through another PR; keep an open PR's step in its ` +
  `entry when you park with \`merge\` again:`

Deno.test(`a PR closed unmerged keeps every merged entry's steps, before the list of PRs`, async () => {
  const pr3 = `spy4x/ts-libs#7`
  const merges: RunMerge[] = [
    { pr: PR_1, head: HEAD, after: `deploy` },
    { pr: PR_2, head: HEAD },
    { pr: pr3, head: HEAD, release: `minor` },
  ]
  const { row } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [PR_2]: `CLOSED`, [pr3]: `MERGED` },
  })
  const reason = `its PR ${PR_2} was closed unmerged; steps of its merges are left`
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0, reason })
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## A PR closed unmerged`,
      STEPS_INTRO,
      `- ${PR_1}: deploy\n- ${pr3}: cut a minor release of spy4x/ts-libs`,
      `The tick saw the PRs this item asked to merge:`,
      `- Closed unmerged: ${PR_2}\n- Merged: ${PR_1}, ${pr3}\n- Still open: none`,
    ].join(`\n\n`),
  )
})

Deno.test(`a closed PR's own step is listed, and a still open PR's`, async () => {
  const { row } = await land({
    merges: [
      { pr: PR_1, head: HEAD, after: `tell the app` },
      { pr: PR_2, head: HEAD, after: `announce` },
    ],
    states: { [PR_1]: `CLOSED`, [PR_2]: `OPEN` },
  })
  expect(row.handoff).toContain(`${STEPS_INTRO}\n\n- ${PR_1}: tell the app\n- ${PR_2}: announce`)
  expect(row.reason).toBe(`its PR ${PR_1} was closed unmerged; steps of its merges are left`)
})

Deno.test(`only a closed-unmerged reason with steps left is exempt from the drops`, () => {
  const plain = `its PR ${PR_1}, ${PR_2} was closed unmerged`
  const withSteps = `${plain}; steps of its merges are left`
  for (const reason of [plain, withSteps]) {
    expect(landedReason(item(ISSUE, { reason }))).toBe(reason)
  }
  expect(finishesStuckMerge(item(ISSUE, { reason: withSteps }))).toBe(true)
  expect(finishesStuckMerge(item(ISSUE, { reason: plain }))).toBe(false)
})

Deno.test(`every closed PR is named in the reason`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  const { row } = await land({ merges, states: { [PR_1]: `CLOSED`, [PR_2]: `CLOSED` } })
  expect(row.reason).toBe(`its PR ${PR_1}, ${PR_2} was closed unmerged`)
  expect(landedReason(row)).toBe(row.reason)
})

Deno.test(`a PR still open keeps the item merging`, async () => {
  const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
  const { row, lines, updates } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [PR_2]: `OPEN` },
    issue: `closed`,
  })
  untouched(row, merges)
  expect([lines, updates]).toEqual([[], []])
})

Deno.test(`a landing that adds no section keeps the unpushed work note on a done item`, async () => {
  const handoff = `## Unpushed work\n\n- \`/w/fix/a\`: 1 commit after ${HEAD} is only local.`
  const { row, updates } = await land({
    over: { handoff },
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
  })
  expect(row.status).toBe(QueueStatus.Done)
  expect(row.handoff).toBe(handoff)
  expect(updates).toHaveLength(1)
  expect(updates[0]).toContain(handoff)
})

Deno.test(`merged PRs with steps after them queue the item first with those steps`, async () => {
  const merges: RunMerge[] = [
    { pr: PR_1, head: HEAD, after: `check the deploy` },
    { pr: `spy4x/ts-libs#7`, head: HEAD, release: `minor` },
    { pr: PR_2, head: HEAD },
  ]
  const { row, rows, lines, fake } = await land({
    merges,
    states: { [PR_1]: `MERGED`, [`spy4x/ts-libs#7`]: `MERGED`, [PR_2]: `MERGED` },
    issue: `closed`,
  })
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0 })
  expect(row.reason).toBe(AFTER_MERGE)
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## After the merge`,
      `The tick saw these PRs merged. Do what each one leaves:`,
      `- ${PR_1}: check the deploy`,
      `- spy4x/ts-libs#7: cut a minor release of spy4x/ts-libs by hand (the tick cannot: ` +
      `no release recipe in spy4x/ts-libs)`,
      `- ${PR_2}: merged, nothing after it`,
    ].join(`\n\n`),
  )
  expect(lines).toEqual([`landed: ${ISSUE}: ${AFTER_MERGE}`])
  expect(afterMerge(rows)).toEqual([ISSUE])
  // The steps decide alone: a closed issue does not end the item.
  expect(fake.calls.some((argv) => argv[2]?.includes(`/issues/`))).toBe(false)
})

const RECIPE = {
  bump: [`deno`, `task`, `bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/platform`],
}
const TS_LIBS = `spy4x/ts-libs`
const TS_LIBS_PR = `${TS_LIBS}#7`
const recipeKey = (repo: string) => `${repo}:.ringmaster/release.json`
/** The values {@link landMerges} inserts for the release `source` asks for, the id left out. */
const insertOf = (source: string, level: string, after: string | null) => [
  source,
  repoOf(source),
  ISSUE,
  level,
  RECIPE,
  after,
  NOW,
  NOW,
  level === `major` ? [`patch`, `minor`] : level === `minor` ? [`patch`] : [],
]
/** `inserts` without the UUID v7 each starts with, after checking it is one. */
const withoutIds = (inserts: unknown[][]) =>
  inserts.map(([id, ...rest]) => {
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    return rest
  })

Deno.test(`a merged release with a valid recipe records one queued release and needs no lead`, async () => {
  const merges: RunMerge[] = [
    { pr: TS_LIBS_PR, head: HEAD, release: `minor` },
    { pr: PR_1, head: HEAD },
  ]
  const { row, rows, lines, updates, inserts, fake } = await land({
    merges,
    states: { [TS_LIBS_PR]: `MERGED`, [PR_1]: `MERGED` },
    issue: `closed`,
    files: { [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE) },
  })
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0 })
  expect(row.reason).toBe(RELEASE_RECORDED)
  expect(row.handoff).toBe(`## Handoff\n\nThe earlier run's notes.`)
  expect(updates).toHaveLength(1)
  expect(withoutIds(inserts)).toEqual([insertOf(TS_LIBS_PR, `minor`, null)])
  expect(lines).toEqual([
    `landed: ${ISSUE}: ${RELEASE_RECORDED}`,
    `landed: queued a minor release of ${TS_LIBS} for ${ISSUE}`,
  ])
  // Not a lead's: no limit lets it through, and the walk does not take it for one.
  expect(afterMerge(rows)).toEqual([])
  expect(landedReason(row)).toBeNull()
  expect(fake.calls.some((argv) => argv[2]?.includes(`/issues/`))).toBe(false)
})

Deno.test(`a release and a step after it on the same entry record one release with that step`, async () => {
  const { row, inserts } = await land({
    merges: [{ pr: TS_LIBS_PR, head: HEAD, release: `patch`, after: `tell the app` }],
    states: { [TS_LIBS_PR]: `MERGED` },
    files: { [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE) },
  })
  expect(row.reason).toBe(RELEASE_RECORDED)
  expect(withoutIds(inserts)).toEqual([insertOf(TS_LIBS_PR, `patch`, `tell the app`)])
})

Deno.test(`a valid release beside a step no recipe does goes to a lead and records nothing`, async () => {
  const { row, rows, inserts } = await land({
    merges: [
      { pr: TS_LIBS_PR, head: HEAD, release: `minor` },
      { pr: PR_1, head: HEAD, after: `check the deploy` },
    ],
    states: { [TS_LIBS_PR]: `MERGED`, [PR_1]: `MERGED` },
    files: { [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE) },
  })
  expect(row.reason).toBe(AFTER_MERGE)
  expect(inserts).toEqual([])
  expect(afterMerge(rows)).toEqual([ISSUE])
  expect(row.handoff).toContain(
    `- ${TS_LIBS_PR}: cut a minor release of ${TS_LIBS} by its recipe .ringmaster/release.json`,
  )
  expect(row.handoff).toContain(`- ${PR_1}: check the deploy`)
})

Deno.test(`a release whose recipe is missing, not JSON or invalid goes to a lead with the reason`, async () => {
  const cases: [string | undefined, string][] = [
    [undefined, `no release recipe in ${TS_LIBS}`],
    [`{`, `the release recipe in ${TS_LIBS} is not JSON`],
    [JSON.stringify({ ...RECIPE, extra: 1 }), `the release recipe in ${TS_LIBS} is invalid: `],
    [JSON.stringify({ ...RECIPE, tag: `v1` }), `the release recipe in ${TS_LIBS} is invalid: `],
    [JSON.stringify({ ...RECIPE, bump: [] }), `the release recipe in ${TS_LIBS} is invalid: `],
  ]
  for (const [text, reason] of cases) {
    const { row, inserts } = await land({
      merges: [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }],
      states: { [TS_LIBS_PR]: `MERGED` },
      files: text === undefined ? {} : { [recipeKey(TS_LIBS)]: text },
    })
    expect(row.reason).toBe(AFTER_MERGE)
    expect(inserts).toEqual([])
    expect(row.handoff).toContain(
      `- ${TS_LIBS_PR}: cut a minor release of ${TS_LIBS} by hand (the tick cannot: ${reason}`,
    )
  }
})

Deno.test(`a recipe that cannot be read keeps the item merging with one line`, async () => {
  const { row, lines, updates, inserts } = await land({
    merges: [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }],
    states: { [TS_LIBS_PR]: `MERGED` },
    failing: [TS_LIBS],
  })
  untouched(row, [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }])
  expect([updates, inserts]).toEqual([[], []])
  expect(lines).toEqual([`landed: ${ISSUE} stays merging: gh api failed: HTTP 502: Bad Gateway`])
})

Deno.test(`releases of two repositories record two rows, reading each recipe once`, async () => {
  const oko = `acme/oko`
  const merges: RunMerge[] = [
    { pr: TS_LIBS_PR, head: HEAD, release: `minor` },
    { pr: `${TS_LIBS}#8`, head: HEAD, release: `patch` },
    { pr: `${oko}#2`, head: HEAD, release: `major` },
  ]
  const { lines, inserts, fake } = await land({
    merges,
    states: { [TS_LIBS_PR]: `MERGED`, [`${TS_LIBS}#8`]: `MERGED`, [`${oko}#2`]: `MERGED` },
    files: {
      [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE),
      [recipeKey(oko)]: JSON.stringify(RECIPE),
    },
  })
  expect(withoutIds(inserts)).toEqual([
    insertOf(TS_LIBS_PR, `minor`, null),
    insertOf(`${TS_LIBS}#8`, `patch`, null),
    insertOf(`${oko}#2`, `major`, null),
  ])
  expect(lines.slice(1)).toEqual([
    `landed: queued a minor release of ${TS_LIBS} for ${ISSUE}`,
    `landed: queued a patch release of ${TS_LIBS} for ${ISSUE}`,
    `landed: queued a major release of ${oko} for ${ISSUE}`,
  ])
  const reads = fake.calls.filter((argv) => argv[2]?.includes(`/contents/`))
  expect(reads.map((argv) => argv[2])).toEqual([
    `repos/${TS_LIBS}/contents/.ringmaster/release.json`,
    `repos/${oko}/contents/.ringmaster/release.json`,
  ])
})

Deno.test(`a row the update no longer finds records no release`, async () => {
  const { row, lines, inserts } = await land({
    merges: [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }],
    states: { [TS_LIBS_PR]: `MERGED` },
    files: { [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE) },
    count: 0,
  })
  untouched(row, [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }])
  expect([lines, inserts]).toEqual([[], []])
})

Deno.test(`a project in shadow mode reads no recipe and records no release`, async () => {
  const { row, lines, updates, inserts, fake } = await land({
    merges: [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }],
    states: { [TS_LIBS_PR]: `MERGED` },
    files: { [recipeKey(TS_LIBS)]: JSON.stringify(RECIPE) },
    live: new Set([`seed`]),
  })
  untouched(row, [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` }])
  expect([lines, updates, inserts, fake.calls]).toEqual([[], [], [], []])
})

Deno.test(`merged PRs with nothing after them and a closed or gone issue end the item done`, async () => {
  for (const issue of [`closed`, undefined] as const) {
    const merges = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]
    const { row, rows, lines } = await land({
      merges,
      states: { [PR_1]: `MERGED`, [PR_2]: `MERGED` },
      issue,
    })
    const reason = `its PRs merged: ${PR_1}, ${PR_2}`
    expect(row).toMatchObject({ status: QueueStatus.Done, merges: null, rank: 4, reason })
    expect(row.handoff).toBe(`## Handoff\n\nThe earlier run's notes.`)
    expect(lines).toEqual([`landed: ${ISSUE}: ${reason}`])
    expect(afterMerge(rows)).toEqual([])
  }
})

Deno.test(`merged PRs with an issue still open queue the item first for a lead`, async () => {
  const { row, rows } = await land({ states: { [PR_1]: `MERGED` }, issue: `open` })
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0 })
  expect(row.reason).toBe(ISSUE_STILL_OPEN)
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## PRs merged, issue open`,
      `The tick saw these PRs merged, but ${ISSUE} is still open: ${PR_1}.`,
    ].join(`\n\n`),
  )
  expect(landedReason(row)).toBe(ISSUE_STILL_OPEN)
  expect(afterMerge(rows)).toEqual([])
})

Deno.test(`an issue that cannot be read keeps the item merging with one line`, async () => {
  const { row, lines, updates } = await land({
    states: { [PR_1]: `MERGED` },
    issue: `closed`,
    failing: [ISSUE],
  })
  untouched(row)
  expect(updates).toEqual([])
  expect(lines).toEqual([`landed: ${ISSUE} stays merging: gh api failed: HTTP 502: Bad Gateway`])
})

Deno.test(`a row the update no longer finds stays as it was in memory`, async () => {
  const { row, lines } = await land({ states: { [PR_1]: `MERGED` }, issue: `closed`, count: 0 })
  untouched(row)
  expect(lines).toEqual([])
})

Deno.test(`landedReason names only this step's reasons on a queued row`, () => {
  expect(landedReason(item(ISSUE, { reason: AFTER_MERGE }))).toBe(AFTER_MERGE)
  expect(landedReason(item(ISSUE, { reason: `next in the queue: backlog` }))).toBeNull()
  expect(landedReason(item(ISSUE, { reason: AFTER_MERGE, status: QueueStatus.Claimed }))).toBeNull()
  expect(landedReason(item(ISSUE))).toBeNull()
})

const BUMP = `spy4x/preact-components#7`

/** A release of the item, `done` with its bump PR {@link BUMP} and tag `v1.4.3`, unless `over`. */
const cut = (over: Partial<CutRelease> = {}): CutRelease => ({
  source: `spy4x/preact-components#6`,
  recipe: RECIPE,
  repo: `spy4x/preact-components`,
  version: `1.4.3`,
  pr: BUMP,
  tag: `v1.4.3`,
  stage: `done`,
  after: null,
  error: null,
  ...over,
})

interface ReleasedSetup {
  releases: CutRelease[]
  /** Each failed release's PR, `OPEN` by default; `null` cannot be read. */
  prState?: `OPEN` | `MERGED` | `CLOSED` | null
  issue?: `open` | `closed`
  failing?: boolean
  over?: Partial<QueueItem>
  live?: ReadonlySet<string>
}

/**
 * One queued row of {@link ISSUE} waiting on its recorded releases, settled once by
 * {@link landReleases} over a transaction whose select answers `releases`.
 */
async function settle(setup: ReleasedSetup) {
  const fake = fakeGh()
  if (setup.issue) {
    fake.restIssues.set(ISSUE, { number: 261, state: setup.issue, repository_url: `x` })
  }
  if (setup.failing) fake.failing.add(ISSUE)
  for (const r of setup.releases) {
    fake.bumpViews.set(r.source, {
      state: `MERGED`,
      headRefOid: `e`.repeat(40),
      headRefName: `fix/bug`,
      baseRefName: `main`,
      author: { login: `acme` },
      title: `fix: a bug`,
      isDraft: false,
      mergeable: `UNKNOWN`,
      statusCheckRollup: [],
      mergeCommit: null,
      comments: [],
    })
    const state = setup.prState === undefined ? `OPEN` : setup.prState
    if (r.stage === `failed` && r.pr && state) fake.prStates.set(r.pr, { state })
  }
  const row = item(ISSUE, {
    rank: 4,
    reason: RELEASE_RECORDED,
    handoff: `## Handoff\n\nThe earlier run's notes.`,
    ...setup.over,
  })
  const rows: Rows = { items: new Map([[ISSUE, row]]), changed: new Set(), handoffGone: new Set() }
  const updates: unknown[][] = []
  const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (strings[0].includes(`SELECT`)) return Promise.resolve(setup.releases)
    updates.push(values)
    return Promise.resolve({ count: 1 })
  }
  tx.savepoint = (write: (inner: typeof tx) => unknown) => write(tx)
  const db = tx as unknown as postgres.TransactionSql
  const landed = await landReleases(db, rows, ghCli(fake.exec), setup.live ?? LIVE)
  const saved = await saveLandings(db, landed.writes, NOW, new Set())
  return { row, lines: [...landed.lines, ...saved.lines], updates, fake }
}

Deno.test(`an item whose releases are all done, one with after steps, goes to a lead with them`, async () => {
  const other = cut({
    repo: `spy4x/ts-libs`,
    version: `2.0.0`,
    pr: `spy4x/ts-libs#3`,
    tag: `v2.0.0`,
  })
  const { row, lines, fake } = await settle({
    releases: [cut({ after: `bump the pins of shop` }), other],
  })
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toBe(AFTER_MERGE)
  expect(row.rank).toBe(0)
  expect(row.handoff).toContain(`## Handoff\n\nThe earlier run's notes.`)
  expect(row.handoff).toContain(
    `## Release done\n\n- The tick released spy4x/preact-components 1.4.3 in code ` +
      `(https://github.com/spy4x/preact-components/pull/7, tag v1.4.3); now: bump the pins of ` +
      `shop\n\n- The tick released spy4x/ts-libs 2.0.0 in code ` +
      `(https://github.com/spy4x/ts-libs/pull/3, tag v2.0.0); nothing after it`,
  )
  expect(lines).toEqual([`landed: ${ISSUE}: ${AFTER_MERGE}`])
  expect(fake.calls).toEqual([])
  expect(afterMerge({ items: new Map([[ISSUE, row]]), changed: new Set(), handoffGone: new Set() }))
    .toEqual([ISSUE])
})

Deno.test(`an item whose releases are done with no after steps ends done when its issue is closed`, async () => {
  const { row, updates } = await settle({ releases: [cut()], issue: `closed` })
  expect(row.status).toBe(QueueStatus.Done)
  expect(row.reason).toBe(`its release spy4x/preact-components 1.4.3 is out`)
  expect(row.rank).toBe(4)
  expect(row.handoff).toBe(`## Handoff\n\nThe earlier run's notes.`)
  expect(updates).toHaveLength(1)
})

Deno.test(`an item whose releases are done with no after steps and an open issue goes to a lead`, async () => {
  const { row } = await settle({ releases: [cut()], issue: `open` })
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toBe(ISSUE_STILL_OPEN)
  expect(row.rank).toBe(0)
  expect(row.handoff).toContain(
    `## Release done, issue open\n\nThe tick released spy4x/preact-components 1.4.3 in code, ` +
      `but ${ISSUE} is still open.`,
  )
})

Deno.test(`an item with a release still unfinished stays waiting on it, a failed one among them too`, async () => {
  for (const stage of [`queued`, `bump-pr`, `checks`, `tag-build`, `publish`]) {
    const { row, lines, updates, fake } = await settle({
      releases: [cut({ stage: `failed` }), cut({ stage })],
      issue: `closed`,
    })
    expect(row.reason).toBe(RELEASE_RECORDED)
    expect(row.rank).toBe(4)
    expect([lines, updates, fake.calls]).toEqual([[], [], []])
  }
})

Deno.test(`an item whose releases all ended, one failed, goes to a lead with each one's state and the way out`, async () => {
  const failed = cut({
    repo: `spy4x/ts-libs`,
    version: `2.0.0`,
    pr: `spy4x/ts-libs#3`,
    tag: null,
    stage: `failed`,
    after: `bump the pins of shop`,
    error: `the checks step stopped: the check deno task check failed: lint`,
  })
  const early = cut({
    repo: `acme/oko`,
    version: null,
    pr: null,
    tag: null,
    stage: `resolved`,
    error: `the queued step stopped: the saved version is no x.y.z`,
  })
  const { row, lines, fake } = await settle({ releases: [cut(), failed, early], issue: `closed` })
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toBe(RELEASE_STOPPED)
  expect(row.rank).toBe(0)
  expect(row.handoff).toContain(`## Handoff\n\nThe earlier run's notes.`)
  expect(row.handoff).toContain(
    `## Release in code stopped\n\nThe tick stopped releasing in code. Finish each stopped ` +
      `release by hand from the step its error names, so its version shows on JSR, then do what ` +
      `is after it. Until then the tick opens no other release of that repository.\n\n` +
      `- The tick released spy4x/preact-components 1.4.3 in code ` +
      `(https://github.com/spy4x/preact-components/pull/7, tag v1.4.3); nothing after it\n\n` +
      `- spy4x/ts-libs (failed): the checks step stopped: the check deno task check failed: ` +
      `lint. State: version 2.0.0, branch release/v2.0.0, bump PR ` +
      `https://github.com/spy4x/ts-libs/pull/3, tag not made, after it: bump the pins of ` +
      `shop. Or close its bump PR unmerged to abandon it.\n\n` +
      `- acme/oko (resolved): the queued step stopped: the saved version is no x.y.z. State: ` +
      `version not chosen, branch none, bump PR none, tag not made, after it: nothing.`,
  )
  expect(lines).toEqual([`landed: ${ISSUE}: ${RELEASE_STOPPED}`])
  // No issue read: the lead finishes the release whatever its issue's state. One PR read, the
  // failed release's.
  expect(fake.calls.map((argv) => argv.slice(0, 4))).toEqual([[`gh`, `pr`, `view`, `3`]])
  const rows = {
    items: new Map([[ISSUE, row]]),
    changed: new Set<string>(),
    handoffGone: new Set<string>(),
  }
  expect(afterMerge(rows)).toEqual([ISSUE])
  expect(landedReason(row)).toBe(RELEASE_STOPPED)
})

Deno.test(`a stopped release offers only the ways out its bump PR still has`, async () => {
  const close = `close its bump PR unmerged`
  const newer = `A newer version of its packages published by hand also frees the repository.`
  const held = `Until then the tick opens no other release of that repository.`
  const cases = [
    [`OPEN`, [true, false, true]],
    [`MERGED`, [false, true, true]],
    [`CLOSED`, [false, false, false]],
  ] as const
  for (const [prState, expected] of cases) {
    const { row } = await settle({ releases: [cut({ stage: `failed` })], prState })
    const has = [close, newer, held].map((text) => row.handoff!.includes(text))
    expect([prState, has]).toEqual([prState, expected])
  }
})

Deno.test(`a stopped release whose bump PR cannot be read leaves the item for the next pass`, async () => {
  const { row, lines, updates } = await settle({
    releases: [cut({ stage: `failed` })],
    prState: null,
  })
  expect(row.reason).toBe(RELEASE_RECORDED)
  expect(updates).toEqual([])
  expect(lines.length).toBe(1)
  expect(lines[0]).toContain(`landed: ${ISSUE} stays releasing: gh pr view failed`)
})

/** A release settled `done` with no bump, since its version had already shipped the change. */
const shipped = (over: Partial<CutRelease> = {}) =>
  cut({ version: `1.4.2`, pr: null, tag: null, ...over })

Deno.test(`a sufficient shipped version needs no tag read, even for a major request`, async () => {
  const { row, fake } = await settle({
    releases: [shipped({ version: `2.0.0`, level: `major`, after: `update pins` })],
  })
  expect(row.reason).toBe(AFTER_MERGE)
  expect(fake.calls).toEqual([])
})

Deno.test(`a missing shipped version asks for verification before another release`, async () => {
  const { row, fake } = await settle({
    releases: [shipped({ version: null, level: `major`, after: `update pins` })],
  })
  expect(row.reason).toBe(RELEASE_STOPPED)
  expect(row.handoff).toContain(`Verify whether`)
  expect(row.handoff).toContain(`update pins`)
  expect(row.handoff).not.toContain(`Cut a major`)
  expect(fake.calls).toEqual([])
})

Deno.test(`a shipped patch cannot close an issue that requested a minor even alongside another failure`, async () => {
  const request = { ...shipped(), level: `minor` as const }
  const { row } = await settle({ releases: [request], issue: `closed` })
  expect(row.status).toBe(QueueStatus.Queued)
  expect(row.reason).toBe(RELEASE_STOPPED)
  expect(row.handoff).toContain(`1.4.2`)
  expect(row.handoff).toContain(`minor`)
  const mixed = await settle({
    releases: [request, cut({ stage: `failed`, error: `checks failed` })],
  })
  expect(mixed.row.handoff).toContain(`minor`)
  expect(mixed.row.handoff).toContain(`checks failed`)
})

Deno.test(`a release that had already shipped the change is named so in the release done section`, async () => {
  const { row } = await settle({
    releases: [shipped({ after: `bump the pins of shop` }), cut({ repo: `spy4x/ts-libs` })],
  })
  expect(row.reason).toBe(AFTER_MERGE)
  expect(row.handoff).toContain(
    `## Release done\n\n- spy4x/preact-components 1.4.2 already shipped this change, so the ` +
      `tick released nothing; now: bump the pins of shop\n\n- The tick released spy4x/ts-libs`,
  )
  const stopped = await settle({ releases: [shipped(), cut({ stage: `failed` })] })
  expect(stopped.row.handoff).toContain(
    `- spy4x/preact-components 1.4.2 already shipped this change, so the tick released ` +
      `nothing; nothing after it\n\n- spy4x/preact-components (failed)`,
  )
})

Deno.test(`an item with a release that had already shipped the change ends done on a closed issue and names it on an open one`, async () => {
  const closed = await settle({ releases: [shipped()], issue: `closed` })
  expect(closed.row.status).toBe(QueueStatus.Done)
  expect(closed.row.reason).toBe(`its release spy4x/preact-components 1.4.2 is out`)
  const open = await settle({
    releases: [shipped(), cut({ repo: `spy4x/ts-libs` })],
    issue: `open`,
  })
  expect(open.row.reason).toBe(ISSUE_STILL_OPEN)
  expect(open.row.handoff).toContain(
    `## Release done, issue open\n\n${ISSUE} is still open after its releases:\n\n` +
      `- spy4x/preact-components 1.4.2 already shipped this change, so the tick released ` +
      `nothing; nothing after it\n\n- The tick released spy4x/ts-libs 1.4.3 in code`,
  )
  expect(open.row.handoff).not.toContain(`in code, but`)
})

Deno.test(`an item whose every release was resolved goes to a lead too`, async () => {
  const { row } = await settle({ releases: [cut({ stage: `resolved` })], issue: `closed` })
  expect(row.reason).toBe(RELEASE_STOPPED)
  expect(row.handoff).not.toContain(`Until then`)
})

Deno.test(`a release that failed before its bump PR existed is not said to hold its repository`, async () => {
  const releases = [cut({ stage: `failed`, pr: null, error: `the queued step stopped: x` })]
  const { row } = await settle({ releases, issue: `closed` })
  expect(row.reason).toBe(RELEASE_STOPPED)
  expect(row.handoff).not.toContain(`Until then`)
})

Deno.test(`an item of a project in shadow mode, or not waiting on its releases, is not settled`, async () => {
  const cases: Partial<ReleasedSetup>[] = [
    { live: new Set([`seed`]) },
    { over: { reason: AFTER_MERGE } },
    { over: { status: QueueStatus.Waiting } },
  ]
  for (const each of cases) {
    const { lines, updates } = await settle({ releases: [cut()], issue: `closed`, ...each })
    expect([lines, updates]).toEqual([[], []])
  }
})

Deno.test(`an item with no recorded release row is not settled`, async () => {
  const { row, updates } = await settle({ releases: [], issue: `closed` })
  expect([row.reason, updates]).toEqual([RELEASE_RECORDED, []])
})

Deno.test(`a refused landing puts the item back and refuses its later landing, as does a kept issue`, async () => {
  for (const kept of [new Set<string>(), new Set([ISSUE])]) {
    const row = item(ISSUE, { rank: 4, merges: [{ pr: PR_1, head: HEAD }] })
    const values = { status: QueueStatus.Done, reason: `landed`, handoff: null, rank: 0 }
    const writes = [
      landOnItem(LandingKind.Merge, row, values, [`landed: merge`]),
      landOnItem(LandingKind.Watch, row, { ...values, reason: `watched` }),
    ]
    const { tx, updates } = fakeTx(0)
    const saved = await saveLandings(tx, writes, NOW, kept)
    untouched(row)
    expect([saved.lines, saved.refused, updates.length]).toEqual([[], [row], kept.size ? 0 : 1])
  }
})

Deno.test(`of two items merging one PR with a release, both are answered releasing`, async () => {
  const fake = fakeGh()
  const merges = [{ pr: TS_LIBS_PR, head: HEAD, release: `minor` as const }]
  const other = `acme/ringmaster-next#262`
  const rows: Rows = {
    items: new Map([ISSUE, other].map((issue) => [issue, item(issue, { merges })])),
    changed: new Set(),
    handoffGone: new Set(),
  }
  fake.prStates.set(TS_LIBS_PR, { state: `MERGED` })
  fake.mainFiles.set(recipeKey(TS_LIBS), JSON.stringify(RECIPE))
  const inputs = { running: [], stops: new Map() }
  const at = { now: NOW, canon: asIs, unread: false }
  const landed = await landMerges(rows, ghCli(fake.exec), inputs, LIVE, at)
  expect(landed.releasing).toEqual([ISSUE, other])
})

Deno.test(`an item whose release this pass records is not settled on its older ones`, async () => {
  const row = item(ISSUE, { reason: RELEASE_RECORDED })
  const rows: Rows = { items: new Map([[ISSUE, row]]), changed: new Set(), handoffGone: new Set() }
  const tx = (() => Promise.resolve([cut()])) as unknown as postgres.TransactionSql
  const github = ghCli(fakeGh().exec)
  const landed = await landReleases(tx, rows, github, LIVE, new Set([ISSUE]))
  expect([landed.writes, row.reason]).toEqual([[], RELEASE_RECORDED])
})

Deno.test(`an unreadable issue state keeps the item on its releases with one line`, async () => {
  const { row, lines, updates } = await settle({ releases: [cut()], failing: true })
  expect([row.reason, updates]).toEqual([RELEASE_RECORDED, []])
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(/^landed: acme\/ringmaster-next#261 stays releasing: /)
})

Deno.test(`mergedRepos reads the PR lines of the last After the merge section only`, () => {
  const handoff = [
    `## After the merge`,
    `- acme/old#1: deploy`,
    `## After the merge`,
    `The tick saw these PRs merged. Do what each one leaves:`,
    `- acme/rostok#12: deploy after acme/other#3; see - acme/inline#4: note`,
    `- acme/shop#2: merged, nothing after it`,
    `- acme/rostok#13: check`,
    `## Decision`,
    `- acme/later#5: not a merged PR`,
  ].join(`\n\n`)
  expect(mergedRepos(handoff)).toEqual([`acme/rostok`, `acme/shop`])
})

Deno.test(`mergedRepos is empty without a handoff or an After the merge section`, () => {
  expect(mergedRepos(null)).toEqual([])
  expect(mergedRepos(`Next: deploy.\n\n- acme/rostok#12: check`)).toEqual([])
})

/** The head a PR moved to after its hand-off stored {@link HEAD}. */
const MOVED = `b`.repeat(40)
/** A commit long past the grace period at {@link NOW}. */
const OLD = `2026-11-20T05:00:00Z`
const OPEN = { [PR_1]: `OPEN` }
const PR_1_OLD = { [PR_1]: OLD }
const STUCK = `its PR ${PR_1} cannot merge on green`

/** A comment that passes the gate on `head`, by `login`. */
const passed = (head = HEAD, login = `acme`) => ({
  author: { login },
  body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
  createdAt: OLD,
})

/** What the gate read answers for a PR by `author` whose head is `head`. */
const gateView = (comments: unknown[] = [], head = HEAD, author = `acme`) => ({
  title: `fix: it`,
  url: `https://github.com/acme/ringmaster-next/pull/293`,
  author: { login: author },
  headRefOid: head,
  comments,
  closingIssuesReferences: [],
})

/** {@link land} on an open {@link PR_1} with an old head and no gate, unless `setup` says else. */
const landOpen = (setup: Setup = {}) =>
  land({ states: OPEN, committed: PR_1_OLD, gates: { [PR_1]: gateView() }, ...setup })

/** The item left for a lead: merges cleared, first in the queue. */
function expectRequeued(row: QueueItem, reason = STUCK) {
  expect(row).toMatchObject({ status: QueueStatus.Queued, merges: null, rank: 0, reason })
}

/** The item still merging, with no write and no line. */
function expectMerging(
  { row, lines, updates }: Awaited<ReturnType<typeof land>>,
  merges?: RunMerge[],
) {
  untouched(row, merges)
  expect([lines, updates]).toEqual([[], []])
}

Deno.test(`#2174 a PR whose head moved with no gate on it requeues the item for a lead`, async () => {
  const { row, lines, updates } = await landOpen({
    gates: { [PR_1]: gateView([passed(HEAD)], MOVED) },
  })
  expectRequeued(row)
  expect(row.handoff).toContain(
    `- ${PR_1}: no passed gate on its head bbbbbbb: review the new head, comment ` +
      `\`<!-- agent -->\` then \`<!-- gate-passed <full head commit> -->\` ` +
      `once it passes, park with \`merge\` again`,
  )
  expect(updates).toHaveLength(1)
  expect(lines).toEqual([`landed: ${ISSUE}: ${STUCK}`])
})

for (const marker of [{ title: `[Batch] fixes` }, { headRefName: `batch/old` }]) {
  Deno.test(`#2772 a gated combined PR (${Object.values(marker)}) returns its steps to a lead`, async () => {
    const { row } = await landOpen({
      gates: { [PR_1]: { ...gateView([passed()]), ...marker } },
      merges: [{ pr: PR_1, head: HEAD, after: `verify deploy`, release: `minor` }],
    })
    expectRequeued(row)
    expect(row.handoff).toContain(`The earlier run's notes.`)
    expect(row.handoff).toContain(`verify deploy; cut a minor release`)
    expect(row.handoff).toContain(`${PR_1}: retired combined PR`)
    expect(row.handoff).toContain(`do not squash`)
  })
}

for (const marker of [{ title: `[Train] Merge 2 reviewed PRs` }, { headRefName: `train/abc-1` }]) {
  Deno.test(`an automatic merge train PR (${Object.values(marker)}) is never squashed by landed`, async () => {
    const { row } = await landOpen({
      gates: { [PR_1]: { ...gateView([passed()]), ...marker } },
      merges: [{ pr: PR_1, head: HEAD, after: `verify deploy` }],
    })
    expectRequeued(row)
    expect(row.handoff).toContain(`${PR_1}: automatic merge train PR`)
    expect(row.handoff).toContain(`do not squash`)
  })
}

Deno.test(`a PR with a passed gate on its head stays merging, moved or not`, async () => {
  for (const head of [MOVED, HEAD]) {
    expectMerging(await landOpen({ gates: { [PR_1]: gateView([passed(head)], head) } }))
  }
})

Deno.test(`an old head with no gate, a malformed one or one not the owner's is requeued`, async () => {
  const comment = (body: string) => ({ ...passed(), body })
  for (
    const view of [
      gateView(),
      gateView([comment(`<!-- agent -->\n<!-- gate-passed abc123 -->`)]),
      gateView([comment(`<!-- gate-passed ${HEAD} -->`)]),
      gateView([passed(HEAD, `mallory`)]),
    ]
  ) {
    expectRequeued((await landOpen({ gates: { [PR_1]: view } })).row)
  }
})

Deno.test(`a PR outside the owner's repositories is requeued, never to be merged by hand`, async () => {
  const pr = `mallory/tool#5`
  const setup = { merges: [{ pr, head: HEAD }], states: { [pr]: `OPEN` } }
  const { row } = await land(setup)
  expectRequeued(row, `its PR ${pr} cannot merge on green`)
  expect(row.handoff).toContain(`do not merge it, end \`blocked\``)
  expect(row.handoff).not.toContain(`merge it yourself`)
})

Deno.test(`an ungated head committed 2 hours ago or less stays merging`, async () => {
  for (const at of [`2026-11-20T09:59:00Z`, `2026-11-20T08:00:00Z`]) {
    expectMerging(await landOpen({ committed: { [PR_1]: at } }))
  }
  expectRequeued((await landOpen({ committed: { [PR_1]: `2026-11-20T07:59:59Z` } })).row)
})

Deno.test(`a head pushed between the state read and the gate read stays merging`, async () => {
  expectMerging(await landOpen({ heads: { [PR_1]: HEAD }, gates: { [PR_1]: gateView([], MOVED) } }))
})

Deno.test(`a PR a running run holds stays merging, under its old name too`, async () => {
  expectMerging(await landOpen({ runningIssue: PR_1 }))
  const old = `acme/old-next#293`
  const canon = canonOf(new Map([[`acme/old-next`, `acme/ringmaster-next`]]))
  const merges = [{ pr: old, head: HEAD }]
  const setup = {
    merges,
    canon,
    states: { [old]: `OPEN` },
    committed: { [old]: OLD },
    gates: { [old]: gateView() },
  }
  expectMerging(await land({ ...setup, runningIssue: PR_1 }), merges)
  expectMerging(await land({ ...setup, gates: { [old]: gateView([passed()]) } }), merges)
  expectRequeued((await land(setup)).row, `its PR ${old} cannot merge on green`)
})

const ELSEWHERE = `acme/elsewhere#5`
const elsewhere = {
  merges: [{ pr: ELSEWHERE, head: HEAD }],
  states: { [ELSEWHERE]: `OPEN` },
}
const NOT_MERGED = `the tick never merges there`
const ELSEWHERE_STUCK = `its PR ${ELSEWHERE} cannot merge on green`
/** A project the tick never merges in: unregistered, or stopped whether live or not. */
const BOTH_LIVE = new Set([`ringmaster-next`, `elsewhere`])
const stops = { elsewhere: `no deploys\nuntil Monday` }
const STOPPED = [{ live: BOTH_LIVE, stops }, { stops }]
const BY_HAND = `merge it yourself once its checks pass, do not park with \`merge\` for it`
const GATED = `its gate passed on`
const ELSE_REVIEW = `(review a newer head first)`
const LEAVE =
  `${NOT_MERGED}, its project is stopped (no deploys until Monday): leave it unmerged ` +
  `while the stop holds, end \`blocked\` and name it`
/** {@link land} on {@link elsewhere} with its gate passed, unless `setup` says else. */
const landElsewhere = (setup: Setup = {}) =>
  land({ ...elsewhere, gates: { [ELSEWHERE]: gateView([passed()]) }, ...setup })

Deno.test(`a PR by another author is requeued, as merge on green never merges it`, async () => {
  const gates = (ref: string) => ({ [ref]: gateView([passed()], HEAD, `mallory`) })
  const lands = [
    await landOpen({ gates: gates(PR_1) }),
    ...await Promise.all(
      [{}, ...STOPPED].map((setup) => landElsewhere({ ...setup, gates: gates(ELSEWHERE) })),
    ),
  ]
  for (const { row } of lands) {
    expect(row.merges).toBeNull()
    expect(row.handoff).toContain(`its author is not acme, so merge on green never merges it`)
    expect(row.handoff).toContain(`do not merge it, end \`blocked\``)
    expect(row.handoff).not.toContain(`merge it yourself`)
  }
})

Deno.test(`#2174 a PR in an unregistered project requeues the item and says so`, async () => {
  const { row } = await landElsewhere()
  expectRequeued(row, ELSEWHERE_STUCK)
  expect(row.handoff).toContain(
    `- ${ELSEWHERE}: ${NOT_MERGED}: ${GATED} aaaaaaa ${ELSE_REVIEW}: ${BY_HAND}`,
  )
})

Deno.test(`an ungated PR in an unregistered project is reviewed before it is merged`, async () => {
  const { row } = await landElsewhere({ gates: { [ELSEWHERE]: gateView() } })
  expectRequeued(row, ELSEWHERE_STUCK)
  expect(row.handoff).toContain(
    `- ${ELSEWHERE}: ${NOT_MERGED}: review its head aaaaaaa and comment ` +
      `\`<!-- agent -->\` then \`<!-- gate-passed <full head commit> -->\`, then ${BY_HAND}`,
  )
})

Deno.test(`#2174 a PR in a stopped project requeues the item with the stop's reason`, async () => {
  for (const setup of STOPPED) {
    for (const comments of [[passed()], []]) {
      const { row } = await landElsewhere({
        ...setup,
        gates: { [ELSEWHERE]: gateView(comments) },
      })
      expectRequeued(row, ELSEWHERE_STUCK)
      expect(row.handoff).toContain(`- ${ELSEWHERE}: ${LEAVE}`)
      expect(row.handoff).not.toContain(`merge it yourself`)
    }
  }
})

Deno.test(`a head pushed between the reads is judged anew where the tick never merges`, async () => {
  const moved = (comments: unknown[]) => ({
    heads: { [ELSEWHERE]: HEAD },
    gates: { [ELSEWHERE]: gateView(comments, MOVED) },
  })
  const old = await landElsewhere(moved([passed(HEAD)]))
  expectRequeued(old.row, ELSEWHERE_STUCK)
  expect(old.row.handoff).toContain(`review its head bbbbbbb`)
  const fresh = await landElsewhere(moved([passed(MOVED)]))
  expect(fresh.row.handoff).toContain(`${NOT_MERGED}: ${GATED} bbbbbbb ${ELSE_REVIEW}: ${BY_HAND}`)
  const stopped = await landElsewhere({ ...moved([]), stops })
  expectRequeued(stopped.row, ELSEWHERE_STUCK)
})

Deno.test(`an unread repository identity never judges a PR's project unregistered`, async () => {
  expectMerging(await land({ ...elsewhere, unread: true }), elsewhere.merges)
})

Deno.test(`an item whose own project is stopped stays merging`, async () => {
  const stops = { [`ringmaster-next`]: `paused` }
  expectMerging(await landOpen({ stops }))
  expectMerging(await land({ ...elsewhere, stops }), elsewhere.merges)
})

const BOTH = [{ pr: PR_1, head: HEAD }, { pr: PR_2, head: HEAD }]

Deno.test(`one open PR that can still merge keeps the item merging`, async () => {
  expectMerging(
    await landOpen({
      merges: BOTH,
      states: { [PR_1]: `OPEN`, [PR_2]: `OPEN` },
      committed: { [PR_1]: OLD, [PR_2]: OLD },
      gates: { [PR_1]: gateView(), [PR_2]: gateView([passed()]) },
    }),
    BOTH,
  )
})

Deno.test(`a requeued item keeps every merge entry's steps in its handoff`, async () => {
  const merges: RunMerge[] = [
    { pr: PR_2, head: HEAD, after: `check the deploy`, release: `minor` },
    { pr: PR_1, head: HEAD, after: `tell the app` },
  ]
  const { row } = await landOpen({ merges, states: { [PR_1]: `OPEN`, [PR_2]: `MERGED` } })
  expectRequeued(row)
  expect(row.handoff).toBe(
    [
      `## Handoff`,
      `The earlier run's notes.`,
      `## PRs that cannot merge on green`,
      `Merged: ${PR_2}`,
      `Steps of the merge entries, not done yet. Do each after its PR merges, or keep it in that ` +
      `PR's entry when you park with \`merge\` again:`,
      `- ${PR_2}: check the deploy; cut a minor release of acme/ringmaster-next\n` +
      `- ${PR_1}: tell the app`,
      `- ${PR_1}: no passed gate on its head aaaaaaa: review the new head, comment ` +
      `\`<!-- agent -->\` then \`<!-- gate-passed <full head commit> -->\` ` +
      `once it passes, park with \`merge\` again`,
    ].join(`\n\n`),
  )
})

Deno.test(`a PR closed unmerged reads no gate`, async () => {
  const { row, fake } = await landOpen({
    merges: BOTH,
    states: { [PR_1]: `OPEN`, [PR_2]: `CLOSED` },
    committed: { [PR_1]: OLD, [PR_2]: OLD },
  })
  expect(row.reason).toBe(`its PR ${PR_2} was closed unmerged`)
  expect(fake.calls).toHaveLength(1)
})

Deno.test(`a gate that cannot be read keeps the item merging with one line`, async () => {
  const { row, lines, updates } = await landOpen({ gates: {} })
  untouched(row)
  expect(updates).toEqual([])
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(new RegExp(`^landed: ${ISSUE} stays merging: gh api graphql`))
  for (const setup of [{}, ...STOPPED]) {
    const other = await landElsewhere({ ...setup, gates: {} })
    untouched(other.row, elsewhere.merges)
    expect(other.lines).toHaveLength(1)
  }
})

Deno.test(`a failed gate page holds back only the items on it`, async () => {
  const fake = fakeGh()
  const rows: Rows = { items: new Map(), changed: new Set(), handoffGone: new Set() }
  for (let n = 1; n <= 21; n++) {
    const issue = `acme/ringmaster-next#${n}`
    const pr = `acme/ringmaster-next#${n + 300}`
    rows.items.set(issue, item(issue, { merges: [{ pr, head: HEAD }] }))
    fake.prStates.set(pr, { state: `OPEN`, committedDate: OLD })
    fake.gateViews.set(pr, gateView())
  }
  let gateReads = 0
  const github = ghCli((argv, options) =>
    argv.join(` `).includes(`comments(`) && ++gateReads === 1
      ? Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 502` })
      : fake.exec(argv, options)
  )
  const { tx, updates } = fakeTx()
  const lines = await mergeAndSave(tx, rows, github, {}, LIVE)
  expect(updates).toHaveLength(1)
  expect(rows.items.get(`acme/ringmaster-next#21`)!.merges).toBeNull()
  expect(lines.filter((line) => line.includes(`stays merging`))).toHaveLength(20)
})

Deno.test(`a gate past 100 comments is read whole with the single-PR view`, async () => {
  const filler = Array.from({ length: 100 }, () => ({ ...passed(), body: `noise` }))
  const long = (last: unknown) => ({ [PR_1]: gateView([...filler, last]) })
  expectMerging(await landOpen({ gates: long(passed()) }))
  expectRequeued((await landOpen({ gates: long(filler[0]) })).row)
})

Deno.test(`landedReason recognises the reason of PRs that cannot merge on green`, () => {
  const reason = `its PR ${PR_1}, ${PR_2} cannot merge on green`
  expect(landedReason(item(ISSUE, { reason }))).toBe(reason)
})
