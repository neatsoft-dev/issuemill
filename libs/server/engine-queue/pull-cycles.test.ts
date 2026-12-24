import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Rows } from "./build.ts"
import { cyclicPulls, requeueCycles } from "./pull-cycles.ts"
import { blockedReason, type QueueItem, QueueStatus } from "./queue.ts"
import type { NamedPull } from "./refs.ts"

const B = `acme/shop#3`
const P = `acme/shop#8`
const A = `acme/shop#5`
const NOW = new Date(`2026-12-10T00:00:00.000Z`)
const UPDATED = `2026-12-09T00:00:00.000Z`
const asIs = (ref: string) => ref

const pull = (over: Partial<NamedPull> = {}): NamedPull => ({
  state: `OPEN`,
  author: `acme`,
  updatedAt: UPDATED,
  closes: [A],
  files: [`libs/x/tick.ts`],
  ...over,
})

/** A GitHub where each issue of `blocked` is blocked by its list, recording every read. */
function gh(blocked: Record<string, string[] | Error> = { [A]: [B] }) {
  const reads: string[] = []
  return {
    reads,
    openBlockedBy(ref: string) {
      reads.push(ref)
      const found = blocked[ref] ?? []
      return found instanceof Error ? Promise.reject(found) : Promise.resolve(found)
    },
  }
}

/** Whether P is released: cyclic for B, whose body is `body`. */
async function released(
  over: {
    body?: string
    comments?: { author: { login: string }; body: string }[]
    pull?: Partial<NamedPull>
    blocked?: Record<string, string[] | Error>
    canon?: (ref: string) => string
    labels?: string[]
    running?: (string | null)[]
    github?: ReturnType<typeof gh>
  } = {},
): Promise<boolean> {
  return await verdict(over) === `released`
}

type Over = NonNullable<Parameters<typeof released>[0]>

/** What `cyclicPulls` makes of P: released, unsure (only the files keep it) or plain held. */
async function verdict(over: Over = {}): Promise<`released` | `unsure` | `held`> {
  const view = {
    body: over.body ?? `Repairs #8.`,
    comments: over.comments ?? [],
    labels: (over.labels ?? []).map((name) => ({ name })),
  }
  const found = await cyclicPulls(
    over.github ?? gh(over.blocked),
    B,
    view,
    new Map([[P, pull(over.pull)]]),
    [P],
    over.canon ?? asIs,
    (over.running ?? []).map((issue) => ({ issue })),
  )
  return found.released.has(P) ? `released` : found.unsure.has(P) ? `unsure` : `held`
}

const TEST_PULL = { files: [`libs/x/tick.test.ts`] }
const evidence = (inside: string) =>
  `<details><summary>Evidence</summary>\n\n${inside}\n\n</details>\n`
const owner = (body: string) => ({ author: { login: `acme` }, body })
const CITED = `libs/x/tick.test.ts:12 fails`

Deno.test(`a test file named only in an Evidence block does not hold`, async () => {
  const bodies = [
    `Repairs #8.\n\n${evidence(CITED)}`,
    `#8\n<details open>\n<summary><b>EVIDENCE</b></summary>\n${CITED}\n</details>`,
    `#8\n- <details><summary>\n**Evidence**\n</summary>\n${CITED}\n</details>`,
    `#8\n${evidence(`\`\`\`\n</details>\n\`\`\`\n${CITED}`)}`,
  ]
  for (const body of bodies) {
    expect([body, await verdict({ body, pull: TEST_PULL })]).toEqual([body, `released`])
  }
})

Deno.test(`a test file named only under an Evidence heading does not hold`, async () => {
  const bodies = [
    `Repairs #8.\n\n## Evidence\n\n### Log\n\n${CITED}`,
    `#8\n# evidence:\n${CITED}\n## Run\n${CITED}`,
    `#8\r\n### Evidence\r\n\r\n${CITED}\r\n\r\n## Fix\r\nnone`,
  ]
  for (const body of bodies) {
    expect([body, await verdict({ body, pull: TEST_PULL })]).toEqual([body, `released`])
  }
})

Deno.test(`a test file named in an Evidence section and also outside it holds`, async () => {
  const bodies = [
    `Fix tick.test.ts of #8.\n${evidence(CITED)}`,
    `#8\n${evidence(CITED)}Fix tick.test.ts.`,
    `#8\n<details><summary>Evidence</summary>x</details> fix tick.test.ts`,
    `#8\n## Evidence\n${CITED}\n## Fix\ntick.test.ts`,
    `#8\n## Evidence\n${CITED}\n# Fix\ntick.test.ts`,
    `#8\n## Evidence\n${CITED}\nFix\n---\ntick.test.ts`,
  ]
  for (const body of bodies) {
    expect([body, await verdict({ body, pull: TEST_PULL })]).toEqual([body, `unsure`])
  }
})

Deno.test(`a test file named in a section that is no Evidence section holds`, async () => {
  const bodies = [
    `#8\n## Evidence of X\n${CITED}`,
    `#8\n## Fix\n${CITED}`,
    `#8\n<details><summary>Evidence of X</summary>\n${CITED}\n</details>`,
    `#8\n<details>\nLog\n<summary>Evidence</summary>\n${CITED}\n</details>`,
    `#8 writes \`<details><summary>Evidence</summary>\`, fix tick.test.ts\n</details>`,
    `#8\n\`\`\`\n## Evidence\n\`\`\`\n${CITED}`,
    `#8\n<!-- <details><summary>Evidence</summary> -->\n${CITED}\n</details>`,
    `#8\n## Evidence\nlog\n\nChange tick.test.ts\n---\nAdd a case.`,
    `#8\r\n## Evidence\r\nlog\r\n\r\nChange tick.test.ts\r\nfor good\r\n---\r\nAdd a case.`,
    `#8\r## Evidence\rlog\r## Fix\r${CITED}`,
    `#8\r\`\`\`\r## Evidence\r\`\`\`\r${CITED}`,
  ]
  for (const body of bodies) {
    expect([body, await verdict({ body, pull: TEST_PULL })]).toEqual([body, `unsure`])
  }
})

Deno.test(`an unclosed Evidence block is no Evidence section`, async () => {
  const body = `#8\n<details><summary>Evidence</summary>\n\n${CITED}`
  expect(await verdict({ body, pull: TEST_PULL })).toBe(`unsure`)
})

Deno.test(`a source file named only in Evidence holds`, async () => {
  const body = `#8\n${evidence(`libs/x/tick.ts:360 throws`)}`
  expect(await verdict({ body })).toBe(`unsure`)
})

Deno.test(`a cited test beside a source file named outside Evidence holds`, async () => {
  const body = `Fix tick.ts for #8.\n${evidence(CITED)}`
  const files = [`libs/x/tick.test.ts`, `libs/x/tick.ts`]
  expect(await verdict({ body, pull: { files } })).toBe(`unsure`)
})

Deno.test(`a test file named in a fenced log outside Evidence holds`, async () => {
  const body = `#8\n\`\`\`\n${CITED}\n\`\`\``
  expect(await verdict({ body, pull: TEST_PULL })).toBe(`unsure`)
})

Deno.test(`a test file named in an owner's comment's Evidence block does not hold`, async () => {
  const comments = [owner(evidence(CITED))]
  expect(await verdict({ comments, pull: TEST_PULL })).toBe(`released`)
})

Deno.test(`only a name marked as a test is left out of Evidence`, async () => {
  const cases = [
    [`join_test.go`, `released`],
    [`tick.spec.tsx`, `released`],
    [`tick.integration.test.ts`, `released`],
    [`latest.ts`, `unsure`],
    [`test.ts`, `unsure`],
    [`testing.ts`, `unsure`],
    [`contest.ts`, `unsure`],
  ]
  for (const [name, expected] of cases) {
    const files = [`libs/x/${name}`]
    const body = `#8\n${evidence(name)}`
    expect([name, await verdict({ body, pull: { files } })]).toEqual([name, expected])
  }
})

const NAMES_FILE = `Fix libs/x/tick.ts for #8.`
const APART = [
  `Independent of #8`,
  `> independent of acme/shop#8.`,
  `- **Independent of** #8`,
  `Independent of https://github.com/acme/shop/pull/8`,
  `Independent of #9 and #8`,
]

Deno.test(`an item that says it is independent of a pull request is released from it`, async () => {
  for (const line of APART) {
    for (const files of [[`libs/x/tick.ts`], null]) {
      const inBody = { body: `${NAMES_FILE}\n${line}`, pull: { files } }
      expect([line, files, await verdict(inBody)]).toEqual([line, files, `released`])
      const inComment = { body: NAMES_FILE, comments: [owner(line)], pull: { files } }
      expect([line, files, await verdict(inComment)]).toEqual([line, files, `released`])
    }
  }
})

Deno.test(`an independence line that is not the owner's, not a line or about another ref changes nothing`, async () => {
  const overs: Over[] = [
    { comments: [{ author: { login: `eve` }, body: `Independent of #8` }] },
    { comments: [owner(`\`\`\`\nIndependent of #8\n\`\`\``)] },
    { comments: [owner(`<!--\nIndependent of #8\n-->`)] },
    { comments: [owner(`This is independent of #8`)] },
    { comments: [owner(`Independent of #9`)] },
    { comments: [owner(`Independent of #8? Please confirm.`)] },
    { comments: [owner(`Independent of #8 once #9 lands`)] },
    { comments: [owner(`Independent of #8 (I think)`)] },
  ]
  for (const over of overs) {
    expect([over, await verdict({ body: NAMES_FILE, ...over })]).toEqual([over, `unsure`])
  }
})

Deno.test(`a declared wait wins over an independence line`, async () => {
  for (const wait of [`Blocked by #8`, `Base PR: #8`]) {
    const body = `Independent of #8\n${wait}`
    expect([wait, await verdict({ body })]).toEqual([wait, `held`])
  }
})

Deno.test(`an independence line releases nothing where there is no loop`, async () => {
  const body = `Independent of #8`
  expect(await verdict({ body, blocked: {} })).toBe(`held`)
  expect(await verdict({ body, blocked: { [A]: new Error(`HTTP 502`) } })).toBe(`held`)
})

Deno.test(`a pull request whose closed issue waits on the item does not hold it`, async () => {
  expect(await released()).toBe(true)
})

Deno.test(`a pull request holds when its closed issue is blocked by nothing or another issue`, async () => {
  expect(await released({ blocked: {} })).toBe(false)
  expect(await released({ blocked: { [A]: [`acme/shop#4`] } })).toBe(false)
  // The dependency the other way round: the item is blocked by the closed issue.
  expect(await released({ blocked: { [B]: [A] } })).toBe(false)
})

Deno.test(`a pull request that closes nothing holds`, async () => {
  expect(await released({ pull: { closes: [] } })).toBe(false)
})

Deno.test(`one closed issue blocked by the item is enough to release the pull request`, async () => {
  expect(await released({ pull: { closes: [`acme/shop#4`, A] } })).toBe(true)
})

Deno.test(`refs under a renamed repository's new name or in another letter case still release`, async () => {
  const canon = (ref: string) => ref.replace(/^acme\/store#/i, `acme/shop#`)
  expect(
    await released({
      canon,
      pull: { closes: [`acme/store#5`] },
      blocked: { [A]: [`acme/store#3`] },
    }),
  ).toBe(true)
  expect(await released({ blocked: { [A]: [`Acme/Shop#3`] } })).toBe(true)
})

Deno.test(`a pull request the item declares as its blocker holds`, async () => {
  for (const body of [`Blocked by #8`, `Needs first: #8`, `Blocked by Acme/Shop#8`]) {
    expect([body, await released({ body })]).toEqual([body, false])
  }
})

Deno.test(`a pull request the item or the owner names as its base holds`, async () => {
  const bodies = [
    `Base PR: #8`,
    `This is stacked on #8.`,
    `this builds on #8`,
    `Built on top of https://github.com/acme/shop/pull/8`,
    `Branched from Acme/Shop#8`,
  ]
  for (const body of bodies) {
    expect([body, await released({ body })]).toEqual([body, false])
  }
  const comments = [{ author: { login: `acme` }, body: `based on #8` }]
  expect(await released({ comments })).toBe(false)
  const outsider = [{ author: { login: `eve` }, body: `based on #8` }]
  expect(await released({ comments: outsider })).toBe(true)
})

Deno.test(`a base phrase inside a word or about another pull request does not hold`, async () => {
  expect(await released({ body: `database error on #8` })).toBe(true)
  expect(await released({ body: `Base PR: #9\nThe failing one is #8.` })).toBe(true)
  expect(await released({ body: `#8 fails on the base branch` })).toBe(true)
})

Deno.test(`a pull request the item says it waits on holds, by URL or by words`, async () => {
  const url = `https://github.com/acme/shop/pull/8`
  const bodies = [
    `Blocked by ${url}`,
    `Needs first: ${url}`,
    `Needs first:\n- ${url}`,
    `Needs first: #9 and\n${url}`,
    `Waits on ${url}`,
    `Blocked by PR #8`,
    `Blocked by pull request #8`,
    `Blocked on PR #8`,
    `Wait on PR #8`,
    `Waiting on PR #8`,
    `Needs PR #8`,
    `Blocked by [#8](${url})`,
    `This is blocked by #8.`,
    `Blocked by this PR: #8`,
    `Start after #8 merges.`,
    `It lands after #8.`,
    `Merge after #8.`,
    `Measure it after ${url} lands, before adding a worker cap.`,
    `Do it once PR #8 is merged.`,
    `Wait until pull request #8 has merged.`,
    `Run it after #8 has landed.`,
    `Run it after #9 and #8 merge.`,
    `Run it after #8, #9 and #10 are merged.`,
    `Do it after PRs #7 and #8 merge.`,
    `Do it after pull requests #7 and #8 merge.`,
  ]
  for (const body of bodies) {
    expect([body, await released({ body })]).toEqual([body, false])
  }
})

Deno.test(`a phrase that ends its line covers the block after it`, async () => {
  const bodies = [
    `Base PR:\n- #8`,
    `Blocked by:\n- #8`,
    `**Blocked by the following:**\n- #8`,
    `## Blocked by\n\n- #8`,
    `**Waiting on:**\n\n\n- #9\n- #8`,
    `## Blocked by\n\nWaits on:\n\n- #8`,
    `## Blocked by\r\n\r\n- #8`,
  ]
  for (const body of bodies) {
    expect([body, await released({ body })]).toEqual([body, false])
  }
  for (const end of [`\n`, `\r\n`]) {
    const body = [`Blocked by:`, `- #9`, ``, `Repairs #8.`].join(end)
    expect([end, await released({ body })]).toEqual([end, true])
  }
})

Deno.test(`words that only look like a wait do not hold`, async () => {
  const bodies = [
    `Repairs #8.`,
    `#8 fails after the last merge`,
    `This needs to land so #8 goes green`,
    `#5 is blocked by this repair of #8`,
    `This is blocked by it, see #8`,
    `Fails after #8`,
    `Broke after #8 landed`,
    `#8 fails after the last merge`,
    `Fails after #8\nlands nowhere`,
    `Hereafter #8 lands`,
    `After #8 landslides`,
  ]
  for (const body of bodies) {
    expect([body, await released({ body })]).toEqual([body, true])
  }
})

Deno.test(`a changed file named only in fenced code holds the pull request`, async () => {
  const body = `Repairs #8. Log:\n\`\`\`\nerror at libs/x/tick.ts:360\n\`\`\``
  expect(await released({ body })).toBe(false)
  const comments = [{ author: { login: `acme` }, body: `~~~\ntick.ts\n~~~` }]
  expect(await released({ comments })).toBe(false)
})

Deno.test(`a pull request that changes a file the item names holds`, async () => {
  for (
    const body of [
      `Fix libs/x/tick.ts for #8`,
      `See tick.ts:360, from #8`,
      `#8 broke tick.ts.`,
      `#8: [tick.ts](x)`,
    ]
  ) {
    expect([body, await released({ body })]).toEqual([body, false])
  }
  const comments = [{ author: { login: `acme` }, body: `also \`tick.ts\`` }]
  expect(await released({ comments })).toBe(false)
})

Deno.test(`a changed file's name inside a longer name does not hold`, async () => {
  for (const body of [`#8 mytick.ts`, `#8 tick.tsx`, `#8 tick.ts.snap`, `#8 my.tick.ts`]) {
    expect([body, await released({ body })]).toEqual([body, true])
  }
})

Deno.test(`a changed file with brackets, a plus or a dot first is found by its name`, async () => {
  for (const name of [`[id].tsx`, `+lib.ts`, `.env.example`]) {
    const files = [`apps/x/${name}`]
    expect([name, await released({ body: `#8 ${name}`, pull: { files } })]).toEqual([name, false])
    expect([name, await released({ pull: { files } })]).toEqual([name, true])
  }
})

Deno.test(`a pull request whose changed files are not all known holds`, async () => {
  expect(await released({ pull: { files: null } })).toBe(false)
})

Deno.test(`a failed read of a closed issue's blockers leaves the pull request holding`, async () => {
  expect(await released({ blocked: { [A]: new Error(`HTTP 502`) } })).toBe(false)
})

Deno.test(`blockers are read once per issue, and only for pull requests the texts let through`, async () => {
  const github = gh()
  const pulls = new Map([
    [`acme/shop#6`, pull({ closes: [`acme/shop#60`], files: null })],
    [`acme/shop#7`, pull({ closes: [`acme/shop#70`] })],
    [P, pull()],
    [`acme/shop#9`, pull()],
  ])
  const view = { body: `Blocked by #7`, comments: [], labels: [] }
  const cyclic = await cyclicPulls(github, B, view, pulls, [...pulls.keys()], asIs, [])
  expect([...cyclic.released]).toEqual([P, `acme/shop#9`])
  expect(github.reads).toEqual([`acme/shop#60`, A])
})

const TOOLING = [`p1-tooling`]
const NOT_LOOP = {}
/** acme/shop's old name, which {@link renamed} brings under the new one. */
const renamed = (ref: string) => ref.replace(`acme/store#`, `acme/shop#`)

// label, what else holds or runs, result
const TOOLING_CASES: [string, Over, `released` | `unsure` | `held`][] = [
  [`no label, no run, no loop`, { blocked: NOT_LOOP }, `held`],
  [`no run, no loop`, { labels: TOOLING, blocked: NOT_LOOP }, `released`],
  [`no run, P names a changed file`, { labels: TOOLING, body: `Fix tick.ts of #8.` }, `released`],
  [`no run, P's files unknown`, { labels: TOOLING, pull: { files: null } }, `released`],
  [
    `runs on other issues or none`,
    { labels: TOOLING, running: [`acme/shop#44`, null], blocked: NOT_LOOP },
    `released`,
  ],
  [`run on an issue P closes`, { labels: TOOLING, running: [A], blocked: NOT_LOOP }, `held`],
  [`run on P`, { labels: TOOLING, running: [P], blocked: NOT_LOOP }, `held`],
  [
    `run on P in another letter case`,
    { labels: TOOLING, running: [`ACME/Shop#8`], blocked: NOT_LOOP },
    `held`,
  ],
  [
    `run on P under the repository's old name`,
    { labels: TOOLING, running: [`acme/store#8`], canon: renamed, blocked: NOT_LOOP },
    `held`,
  ],
  [`declared blocker`, { labels: TOOLING, body: `Blocked by #8` }, `held`],
  [`declared base`, { labels: TOOLING, body: `This is stacked on #8.` }, `held`],
  [`run on P, in a loop, files apart`, { labels: TOOLING, running: [P] }, `released`],
  [
    `run on P, in a loop, files shared`,
    { labels: TOOLING, running: [P], body: `Fix tick.ts of #8.` },
    `unsure`,
  ],
  [
    `run on P, blockers unread`,
    { labels: TOOLING, running: [P], blocked: { [A]: new Error(`HTTP 502`) } },
    `held`,
  ],
]

for (const [name, over, want] of TOOLING_CASES) {
  Deno.test(`p1-tooling holds: ${name} is ${want}`, async () => {
    expect(await verdict(over)).toBe(want)
  })
}

Deno.test(`an idle pull request releases a p1-tooling item without a blocker read`, async () => {
  const github = gh()
  expect(await verdict({ labels: TOOLING, github })).toBe(`released`)
  expect(github.reads).toEqual([])
})

Deno.test(`of two pull requests only the one a run works on holds a p1-tooling item`, async () => {
  const written = `acme/shop#9`
  const pulls = new Map([[P, pull()], [written, pull({ closes: [`acme/shop#90`] })]])
  const view = { body: `Repairs #8 and #9.`, comments: [], labels: [{ name: `p1-tooling` }] }
  const found = await cyclicPulls(gh({}), B, view, pulls, [...pulls.keys()], asIs, [
    { issue: `acme/shop#90` },
  ])
  expect([...found.released]).toEqual([P])
})

const row = (over: Partial<QueueItem> = {}): QueueItem => ({
  id: `1`,
  issue: B,
  status: QueueStatus.Waiting,
  rank: 1,
  waitsOn: [P],
  reason: blockedReason(over.waitsOn ?? [P]),
  ...over,
} as QueueItem)

/** Runs {@link requeueCycles} on one row, with P cyclic unless `over` says otherwise. */
async function requeue(
  item: QueueItem,
  over: {
    states?: Map<string, { open: boolean; title: string; updatedAt?: string }> | null
    finished?: Map<string, string>
    namedPulls?: () => Promise<Map<string, NamedPull>>
    viewIssue?: () => Promise<{ body: string; comments: ReturnType<typeof owner>[] }>
    blocked?: Record<string, string[] | Error>
    labels?: string[]
    running?: (string | null)[]
  } = {},
) {
  const rows = { items: new Map([[item.issue, item]]), changed: new Set<string>() }
  const calls: string[] = []
  const blockers = gh(over.blocked)
  const github = {
    openBlockedBy: (ref: string) => (calls.push(`blockedBy`), blockers.openBlockedBy(ref)),
    viewIssue: (): never => {
      calls.push(`view`)
      const labels = (over.labels ?? []).map((name) => ({ name }))
      const view = over.viewIssue?.() ?? Promise.resolve({ body: ``, comments: [] })
      return view.then((found) => ({ ...found, labels })) as never
    },
    namedPulls: () => {
      calls.push(`pulls`)
      return over.namedPulls?.() ?? Promise.resolve(new Map([[P, pull()]]))
    },
  }
  const states = over.states === undefined
    ? new Map([[P, { open: true, title: `P`, updatedAt: UPDATED }]])
    : over.states
  const lines = await requeueCycles(
    rows as unknown as Rows,
    github,
    states,
    over.finished ?? new Map(),
    asIs,
    NOW,
    (over.running ?? []).map((issue) => ({ issue })),
  )
  return { lines, item, changed: [...rows.changed], calls }
}

const IDLE_AGAIN = (refs: string) => `queued ${B} again: no run is working on ${refs}`

Deno.test(`a p1-tooling row on an idle pull request is queued again and says why`, async () => {
  const { lines, item, calls } = await requeue(row(), { labels: TOOLING, blocked: {} })
  expect(lines).toEqual([IDLE_AGAIN(P)])
  expect(item).toMatchObject({ status: QueueStatus.Queued, reason: null, waitsOn: [] })
  expect(calls).toEqual([`pulls`, `view`])
})

Deno.test(`a p1-tooling row stays while a run works on its pull request's issue`, async () => {
  const { item } = await requeue(row(), { labels: TOOLING, running: [A], blocked: {} })
  expect(item).toMatchObject(stays)
})

Deno.test(`a p1-tooling row on a loop and an idle pull request names the idle one`, async () => {
  const other = `acme/shop#9`
  const open = { open: true, title: `P`, updatedAt: UPDATED }
  const { lines } = await requeue(row({ waitsOn: [P, other] }), {
    labels: TOOLING,
    running: [P],
    states: new Map([[P, open], [other, open]]),
    namedPulls: () =>
      Promise.resolve(new Map([[P, pull()], [other, pull({ closes: [`acme/shop#90`] })]])),
  })
  expect(lines).toEqual([IDLE_AGAIN(other)])
})

const stays = { status: QueueStatus.Waiting, waitsOn: [P] }

Deno.test(`a row waiting only on a cyclic pull request is queued again`, async () => {
  const { lines, item, changed } = await requeue(row())
  expect(lines).toEqual([`queued ${B} again: ${P} closes an issue that waits on it`])
  expect(item).toMatchObject({ status: QueueStatus.Queued, reason: null, waitsOn: [] })
  expect(changed).toEqual([B])
})

Deno.test(`a row whose reason is a run's summary keeps its wait`, async () => {
  const { item, calls } = await requeue(row({ reason: `Waiting for #8 to merge.` }))
  expect(item).toMatchObject(stays)
  expect(calls).toEqual([])
})

Deno.test(`a row that also waits on an open issue stays, at no gh call`, async () => {
  const waitsOn = [`acme/shop#4`, P]
  const states = new Map([
    [P, { open: true, title: `P`, updatedAt: UPDATED }],
    [`acme/shop#4`, { open: true, title: `4` }],
  ])
  const { item, calls } = await requeue(row({ waitsOn }), { states })
  expect(item).toMatchObject({ status: QueueStatus.Waiting, waitsOn })
  expect(calls).toEqual([])
  // A ref no read answered for is open too.
  const unread = await requeue(row({ waitsOn }))
  expect([unread.item.status, unread.calls]).toEqual([QueueStatus.Waiting, []])
})

Deno.test(`a row that also waits on a closed or finished issue is queued`, async () => {
  const waitsOn = [`acme/shop#4`, P]
  const states = new Map([
    [P, { open: true, title: `P`, updatedAt: UPDATED }],
    [`acme/shop#4`, { open: false, title: `4` }],
  ])
  expect((await requeue(row({ waitsOn }), { states })).item.status).toBe(QueueStatus.Queued)
  const finished = new Map([[`acme/shop#4`, `acme/shop#40`]])
  expect((await requeue(row({ waitsOn }), { finished })).item.status).toBe(QueueStatus.Queued)
})

Deno.test(`a row on a cyclic and a real pull request stays`, async () => {
  const waitsOn = [P, `acme/shop#9`]
  const open = { open: true, title: `P`, updatedAt: UPDATED }
  const { item } = await requeue(row({ waitsOn }), {
    states: new Map([[P, open], [`acme/shop#9`, open]]),
    namedPulls: () =>
      Promise.resolve(new Map([[P, pull()], [`acme/shop#9`, pull({ closes: [`acme/shop#90`] })]])),
  })
  expect(item).toMatchObject({ status: QueueStatus.Waiting, waitsOn })
})

Deno.test(`a row stays when its pull request no longer holds, such as an outsider's`, async () => {
  const namedPulls = () => Promise.resolve(new Map([[P, pull({ author: `eve` })]]))
  expect((await requeue(row(), { namedPulls })).item).toMatchObject(stays)
  const none = () => Promise.resolve(new Map<string, NamedPull>())
  expect((await requeue(row(), { namedPulls: none })).item).toMatchObject(stays)
})

Deno.test(`a row stays, with no throw, when a read fails`, async () => {
  const fail = () => Promise.reject(new Error(`HTTP 502`))
  expect((await requeue(row(), { namedPulls: fail })).item).toMatchObject(stays)
  expect((await requeue(row(), { viewIssue: fail })).item).toMatchObject(stays)
})

Deno.test(`no row is queued when the blocker states could not be read`, async () => {
  const { item, calls } = await requeue(row(), { states: null })
  expect(item).toMatchObject(stays)
  expect(calls).toEqual([])
})

const HINTED = `blocked by ${P}; ${P} also waits on this issue, but may change the same files: ` +
  `comment "Independent of ${P}" to start it`
const viewNaming = (comments: string[] = []) => () =>
  Promise.resolve({ body: NAMES_FILE, comments: comments.map(owner) })

Deno.test(`a row only the files keep says so once, and starts on the owner's comment`, async () => {
  const item = row()
  const first = await requeue(item, { viewIssue: viewNaming() })
  expect([item.status, item.reason, first.lines, first.changed]).toEqual([
    QueueStatus.Waiting,
    HINTED,
    [],
    [B],
  ])
  const second = await requeue(item, { viewIssue: viewNaming() })
  expect([item.reason, second.changed]).toEqual([HINTED, []])
  const third = await requeue(item, { viewIssue: viewNaming([`Independent of #8`]) })
  expect([item.status, item.reason]).toEqual([QueueStatus.Queued, null])
  expect(third.changed).toEqual([B])
})

Deno.test(`a row's hint goes when the loop is gone`, async () => {
  const { item, changed } = await requeue(row({ reason: HINTED }), {
    viewIssue: viewNaming(),
    blocked: {},
  })
  expect([item.reason, changed]).toEqual([blockedReason([P]), [B]])
})

Deno.test(`a row's hint stays when a read fails`, async () => {
  const fail = () => Promise.reject(new Error(`HTTP 502`))
  for (
    const over of [
      { namedPulls: fail },
      { viewIssue: fail },
      { viewIssue: viewNaming(), blocked: { [A]: new Error(`HTTP 502`) } },
    ]
  ) {
    const { item, changed } = await requeue(row({ reason: HINTED }), over)
    expect([item.reason, changed]).toEqual([HINTED, []])
  }
})

Deno.test(`a row that another pull request also holds gets no hint`, async () => {
  const waitsOn = [P, `acme/shop#9`]
  const open = { open: true, title: `P`, updatedAt: UPDATED }
  const { item, changed } = await requeue(row({ waitsOn }), {
    states: new Map([[P, open], [`acme/shop#9`, open]]),
    namedPulls: () =>
      Promise.resolve(new Map([[P, pull()], [`acme/shop#9`, pull({ closes: [`acme/shop#90`] })]])),
    viewIssue: viewNaming(),
  })
  expect([item.reason, changed]).toEqual([blockedReason(waitsOn), []])
})

Deno.test(`a run's summary that ends like the hint is left alone`, async () => {
  const summary = `I stopped: comment "Independent of ${P}" to start it`
  const { item, calls } = await requeue(row({ reason: summary }), { viewIssue: viewNaming() })
  expect([item.reason, calls]).toEqual([summary, []])
})
