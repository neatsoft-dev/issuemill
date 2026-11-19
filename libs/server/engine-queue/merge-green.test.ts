/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ghCli, type MainCommit } from "./github.ts"
import {
  MergeAct,
  type MergeCandidate,
  mergeCandidates,
  mergeGreen,
  REQUIRED_CHECKS,
  verdict,
} from "./merge-green.ts"
import { type Decision, DecisionKind } from "./queue.ts"
import { TEXT_MAX } from "./refs.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { inputs, running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const HEAD = `a`.repeat(40)
const OTHER = `b`.repeat(40)
const PR = `spy4x/rostok#5`
const REPO = `spy4x/rostok`
const NEXT = `spy4x/ringmaster-next#7`
const GREEN_MAIN: MainCommit[] = [{ oid: `c`.repeat(40), state: `SUCCESS` }]

const passed = (head = HEAD) => ({
  author: { login: `spy4x` },
  body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${head} -->`,
})
const check = (name: string, conclusion: string | null = `SUCCESS`) => ({ name, conclusion })
const status = (context: string, state = `SUCCESS`) => ({ context, state })

/** A fresh read of {@link PR} that every row lets through. */
const view = (over: Record<string, unknown> = {}) => ({
  title: `feat: thing`,
  author: { login: `spy4x` },
  state: `OPEN`,
  headRefOid: HEAD,
  isDraft: false,
  mergeable: `MERGEABLE`,
  comments: [passed()],
  statusCheckRollup: [check(`ci/woodpecker/pr/ci`)],
  ...over,
})

const candidate = (over: Partial<MergeCandidate> = {}): MergeCandidate => ({
  pr: PR,
  head: HEAD,
  item: `spy4x/rostok#1`,
  title: `feat: thing`,
  fixesRedMain: false,
  builtFor: null,
  ...over,
})

/** The fake `gh` and the log of one {@link mergeGreen} over `candidates`. */
async function run(
  candidates: MergeCandidate[],
  setup: (fake: FakeGh) => void = () => {},
  oldEngine: () => Promise<string> = () => Promise.resolve(`inactive\n`),
) {
  const fake = fakeGh()
  fake.mainCommits.set(REPO, GREEN_MAIN)
  fake.mergeViews.set(PR, view())
  setup(fake)
  const log: string[] = []
  await mergeGreen(candidates, {
    github: ghCli(fake.exec),
    oldEngineState: oldEngine,
    log: (line) => log.push(line),
  })
  const writes = fake.calls.filter((argv) => argv[1] === `pr` && argv[2] !== `view`)
  return { fake, log, writes }
}

const mergeOf = (pr = `5`, repo = REPO, head = HEAD) => [
  `gh`,
  `pr`,
  `merge`,
  pr,
  `--repo`,
  repo,
  `--squash`,
  `--delete-branch`,
  `--match-head-commit`,
  head,
]

/** Whether `over` on the fresh read holds {@link PR}, naming `why`. */
function held(over: Record<string, unknown>, why: string, main = GREEN_MAIN) {
  expect(verdict(candidate(), view(over), { commits: main })).toEqual({ act: MergeAct.Hold, why })
}

const merges = (commits: MainCommit[], pr = candidate()) =>
  expect(verdict(pr, view(), { commits })).toEqual({ act: MergeAct.Merge })

const commit = (state: string | null, oid = `d`.repeat(40)): MainCommit => ({ oid, state })

// Row 1: the old engine.

for (const state of [`active\n`, `activating\n`, ``, `\n`]) {
  Deno.test(`an old engine printing ${JSON.stringify(state)} refuses the pass's merges`, async () => {
    const { fake, log, writes } = await run([candidate()], () => {}, () => Promise.resolve(state))
    expect(writes).toEqual([])
    expect(fake.calls).toEqual([])
    expect(log.length).toBe(1)
    expect(log[0]).toContain(`merge-green: refused 1 PR(s): runs-dashboard.service`)
  })
}

Deno.test(`an old engine whose state cannot be read refuses the pass's merges`, async () => {
  const { fake, log } = await run(
    [candidate()],
    () => {},
    () => Promise.reject(new Error(`systemctl is missing`)),
  )
  expect(fake.calls).toEqual([])
  expect(log).toEqual([
    `merge-green: refused 1 PR(s): the state of runs-dashboard.service could not be read: ` +
    `systemctl is missing`,
  ])
})

Deno.test(`the old engine's state is read once per pass, and a stopped one lets merges on`, async () => {
  let reads = 0
  const { writes } = await run(
    [candidate(), candidate({ pr: `spy4x/rostok#6` })],
    (fake) => fake.mergeViews.set(`spy4x/rostok#6`, view()),
    () => {
      reads++
      return Promise.resolve(`failed\n`)
    },
  )
  expect(reads).toBe(1)
  expect(writes).toEqual([mergeOf(), mergeOf(`6`)])
})

Deno.test(`a pass with no PR to merge reads nothing and logs nothing`, async () => {
  let reads = 0
  const { fake, log } = await run([], () => {}, () => {
    reads++
    return Promise.resolve(`active\n`)
  })
  expect(reads).toBe(0)
  expect(fake.calls).toEqual([])
  expect(log).toEqual([])
})

// Rows 2 and 3: what the tick hands over.

const found = { pr: PR, head: HEAD, item: `spy4x/rostok#1`, title: `feat: thing` }
const LIVE = new Set([`rostok`])

Deno.test(`a PR of a project in shadow mode is not handed over`, () => {
  expect(mergeCandidates([found], inputs(), new Set([`financy`]), [])).toEqual([])
})

Deno.test(`a PR of a live project is handed over`, () => {
  expect(mergeCandidates([found], inputs(), LIVE, [])).toEqual([{
    ...found,
    fixesRedMain: false,
    builtFor: null,
  }])
})

Deno.test(`a PR whose item a running run holds is not handed over`, () => {
  const held = inputs({ running: [running({ issue: found.item })] })
  expect(mergeCandidates([found], held, LIVE, [])).toEqual([])
})

Deno.test(`a PR whose item this pass starts a run on is not handed over`, () => {
  const start: Decision = {
    kind: DecisionKind.Start,
    reason: `next`,
    project: `rostok`,
    issue: found.item,
    rank: 1,
    waitsOn: [],
  }
  expect(mergeCandidates([found], inputs(), LIVE, [start])).toEqual([])
  expect(mergeCandidates([found], inputs(), LIVE, [{ ...start, kind: DecisionKind.WouldStart }]))
    .toHaveLength(1)
})

Deno.test(`a PR is built for the queue item whose stored merge entries name it`, () => {
  const items = [
    { issue: `spy4x/rostok#2`, merges: [{ pr: `spy4x/rostok#9`, head: HEAD }] },
    { issue: `spy4x/rostok#3`, merges: null },
    { issue: `spy4x/rostok#4`, merges: [{ pr: PR, head: HEAD }] },
  ]
  expect(mergeCandidates([found], inputs(), LIVE, [], items)[0].builtFor).toBe(`spy4x/rostok#4`)
  expect(mergeCandidates([found], inputs(), LIVE, [], items.slice(0, 2))[0].builtFor).toBeNull()
})

Deno.test(`a paused pass hands over no PR`, () => {
  expect(mergeCandidates([found], inputs({ paused: `owner away` }), LIVE, [])).toEqual([])
})

Deno.test(`a PR says whether its item is the fix issue of a red main`, () => {
  const redMains = [{ repo: REPO, pipeline: 3, issue: found.item }]
  expect(mergeCandidates([found], inputs({ redMains }), LIVE, [])[0].fixesRedMain).toBe(true)
  const other = [{ repo: REPO, pipeline: 3, issue: `spy4x/rostok#2` }]
  expect(mergeCandidates([found], inputs({ redMains: other }), LIVE, [])[0].fixesRedMain).toBe(
    false,
  )
})

// Row 4: a failed read.

Deno.test(`a PR that cannot be read is one line, and the next PR still merges`, async () => {
  const next = `spy4x/rostok#6`
  const { log, writes } = await run([candidate(), candidate({ pr: next })], (fake) => {
    fake.failing.add(PR)
    fake.mergeViews.set(next, view())
  })
  expect(writes).toEqual([mergeOf(`6`)])
  expect(log.length).toBe(2)
  expect(log[0]).toContain(`merge-green: spy4x/rostok#5 failed: gh pr view failed`)
  expect(log[1]).toBe(`merge-green: spy4x/rostok#6 merged at aaaaaaa`)
})

Deno.test(`a merge closes the narrowed issue the PR finished, and logs it after the merge`, async () => {
  const narrowed = `spy4x/rostok#1`
  const { fake, log } = await run([candidate({ builtFor: narrowed })], (fake) => {
    fake.mergeViews.set(PR, view({ body: `Narrows #1 to its first step.` }))
    fake.views.set(narrowed, fake.view(issue(1), REPO))
    fake.stepHits.set(REPO, [{ number: 2, body: `Step of #1`, author: { login: `spy4x` } }])
  })
  expect(log).toEqual([
    `merge-green: spy4x/rostok#5 merged at aaaaaaa`,
    `merge-green: closed ${narrowed}: ${PR} finished its narrowed scope`,
  ])
  expect(fake.views.get(narrowed)?.state).toBe(`CLOSED`)
})

Deno.test(`a held PR closes no narrowed issue`, async () => {
  const { fake } = await run([candidate({ builtFor: `spy4x/rostok#1` })], (fake) => {
    fake.mergeViews.set(PR, view({ isDraft: true, body: `Narrows #1 to its first step.` }))
    fake.stepHits.set(REPO, [{ number: 2, body: `Step of #1`, author: { login: `spy4x` } }])
  })
  expect(fake.calls.some((argv) => argv[2] === `close`)).toBe(false)
})

Deno.test(`a fresh read of the wrong shape is one line and no merge`, async () => {
  const { log, writes } = await run([candidate()], (fake) => {
    fake.mergeViews.set(PR, { title: `feat: thing` })
  })
  expect(writes).toEqual([])
  expect(log.length).toBe(1)
  expect(log[0]).toContain(`answered an unexpected shape`)
})

// Rows 5 to 10: the PR itself.

Deno.test(`a PR by another author does not merge`, () => {
  held({ author: { login: `stranger` } }, `its author is not spy4x`)
})

Deno.test(`a PR by a deleted account does not merge`, () => {
  held({ author: null }, `its author is not spy4x`)
})

Deno.test(`a closed or merged PR does not merge`, () => {
  held({ state: `CLOSED` }, `it is CLOSED`)
  held({ state: `MERGED` }, `it is MERGED`)
})

Deno.test(`a PR whose head moved after the gate does not merge`, () => {
  held({ headRefOid: OTHER, comments: [passed(OTHER)] }, `its head moved after the gate`)
})

Deno.test(`a PR whose newest gate marker names another commit does not merge`, () => {
  held({ comments: [passed(), passed(OTHER)] }, `its head has no passed gate`)
})

Deno.test(`a PR with a newer agent comment saying the gate failed does not merge`, () => {
  const failed = { author: { login: `spy4x` }, body: `<!-- agent -->\nThe gate failed.` }
  held({ comments: [passed(), failed] }, `its head has no passed gate`)
})

Deno.test(`a PR whose comments were removed does not merge`, () => {
  held({ comments: null }, `its head has no passed gate`)
})

Deno.test(`a gate marker another account wrote does not count`, () => {
  held(
    { comments: [{ ...passed(), author: { login: `stranger` } }] },
    `its head has no passed gate`,
  )
})

Deno.test(`a huge comment body hides no gate marker past the cut`, () => {
  const late = passed()
  late.body = `<!-- agent -->${` `.repeat(TEXT_MAX)}<!-- gate-passed ${HEAD} -->`
  held({ comments: [late] }, `its head has no passed gate`)
})

Deno.test(`a draft does not merge`, () => {
  held({ isDraft: true }, `it is a draft`)
})

for (const mergeable of [`CONFLICTING`, `UNKNOWN`, `SOMETHING_NEW`]) {
  Deno.test(`a PR GitHub calls ${mergeable} does not merge`, () => {
    held({ mergeable }, `GitHub says it is ${mergeable}`)
  })
}

// Rows 11 and 12: the title.

Deno.test(`a [WIP] title is dropped and the PR does not merge this pass`, async () => {
  const { log, writes } = await run([candidate()], (fake) => {
    fake.mergeViews.set(PR, view({ title: `[WIP] feat: thing` }))
  })
  expect(writes).toEqual([[`gh`, `pr`, `edit`, `5`, `--repo`, REPO, `--title`, `feat: thing`]])
  expect(log).toEqual([`merge-green: spy4x/rostok#5 dropped [WIP], the full pipeline runs next`])
})

Deno.test(`a [WIP] title is dropped before the checks are looked at`, () => {
  expect(verdict(candidate(), view({ title: `[WIP] x`, statusCheckRollup: [] }), {
    error: `away`,
  })).toEqual({ act: MergeAct.DropWip, title: `x` })
})

Deno.test(`a title of only [WIP] is left alone`, () => {
  held({ title: `[WIP] ` }, `its title is only [WIP]`)
})

Deno.test(`a failed title edit is one line, no merge, and the next PR goes on`, async () => {
  const next = `spy4x/rostok#6`
  const { log, writes } = await run([candidate(), candidate({ pr: next })], (fake) => {
    fake.mergeViews.set(PR, view({ title: `[WIP] feat: thing` }))
    fake.mergeViews.set(next, view())
    fake.refused.add(`edit ${PR}`)
  })
  expect(writes.map((argv) => argv[2])).toEqual([`edit`, `merge`])
  expect(log[0]).toContain(`merge-green: spy4x/rostok#5 failed: gh pr edit failed`)
  expect(log[1]).toBe(`merge-green: spy4x/rostok#6 merged at aaaaaaa`)
})

Deno.test(`a huge title reaches no log line`, async () => {
  const title = `[WIP] ${`x`.repeat(100_000)}`
  const { log } = await run([candidate()], (fake) => {
    fake.mergeViews.set(PR, view({ title }))
    fake.refused.add(`edit ${PR}`)
  })
  expect(log.length).toBe(1)
  expect(log[0].length).toBeLessThanOrEqual(500)
  expect(log[0]).not.toContain(`xxx`)
})

// Rows 13 to 16: the checks.

Deno.test(`a head with no checks does not merge`, () => {
  held({ statusCheckRollup: [] }, `its head has no checks`)
  held({ statusCheckRollup: null }, `its head has no checks`)
})

Deno.test(`a head with only wip checks does not merge`, () => {
  held({ statusCheckRollup: [status(`ci/woodpecker/pr/wip`)] }, `only its wip check ran`)
})

for (
  const [name, rollup] of [
    [`failed`, check(`ci`, `FAILURE`)],
    [`cancelled`, check(`ci`, `CANCELLED`)],
    [`still running with an empty conclusion`, check(`ci`, ``)],
    [`still running with no conclusion`, check(`ci`, null)],
    [`a pending status`, status(`ci`, `PENDING`)],
    [`an errored status`, status(`ci`, `ERROR`)],
  ] as const
) {
  Deno.test(`a check that is ${name} holds the merge`, () => {
    held({ statusCheckRollup: [check(`other`), rollup] }, `1 check(s) are not green`)
  })
}

for (const conclusion of [`SUCCESS`, `NEUTRAL`, `SKIPPED`]) {
  Deno.test(`a check concluding ${conclusion} counts as green`, () => {
    expect(verdict(candidate(), view({ statusCheckRollup: [check(`ci`, conclusion)] }), {
      commits: GREEN_MAIN,
    })).toEqual({ act: MergeAct.Merge })
  })
}

const nextPr = candidate({ pr: NEXT, item: NEXT })
const [CI, BROWSER] = REQUIRED_CHECKS.get(`spy4x/ringmaster-next`)!

Deno.test(`ringmaster-next does not merge without its browser check`, () => {
  expect(verdict(nextPr, view({ statusCheckRollup: [status(CI)] }), { commits: GREEN_MAIN }))
    .toEqual({ act: MergeAct.Hold, why: `${BROWSER} not green` })
})

Deno.test(`ringmaster-next does not merge without its main check`, () => {
  expect(verdict(nextPr, view({ statusCheckRollup: [status(BROWSER)] }), { commits: GREEN_MAIN }))
    .toEqual({ act: MergeAct.Hold, why: `${CI} not green` })
})

Deno.test(`ringmaster-next merges with both checks green by name`, () => {
  const rollup = [status(CI), status(BROWSER)]
  expect(verdict(nextPr, view({ statusCheckRollup: rollup }), { commits: GREEN_MAIN }))
    .toEqual({ act: MergeAct.Merge })
})

Deno.test(`another repository needs no check by name`, () => {
  expect(REQUIRED_CHECKS.has(REPO)).toBe(false)
  merges(GREEN_MAIN)
})

Deno.test(`a huge rollup with one red check holds the merge on one short line`, async () => {
  const statusCheckRollup = [
    ...Array.from({ length: 20_000 }, (_, n) => check(`check-${n}`)),
    check(`x`.repeat(100_000), `FAILURE`),
  ]
  const { log, writes } = await run([candidate()], (fake) => {
    fake.mergeViews.set(PR, view({ statusCheckRollup }))
  })
  expect(writes).toEqual([])
  expect(log).toEqual([`merge-green: spy4x/rostok#5 held: 1 check(s) are not green`])
})

// Rows 17 to 20: main.

Deno.test(`a red main holds the merge`, () => {
  held({}, `main is red at ddddddd`, [commit(`FAILURE`)])
  held({}, `main is red at ddddddd`, [commit(`ERROR`)])
})

Deno.test(`a red main under a newer pending commit still holds the merge`, () => {
  held({}, `main is red at ddddddd`, [commit(`PENDING`, `e`.repeat(40)), commit(`FAILURE`)])
})

Deno.test(`a red main older than a green commit does not hold the merge`, () => {
  merges([commit(`SUCCESS`), commit(`FAILURE`)])
})

Deno.test(`a red main lets its own fix issue through`, () => {
  merges([commit(`FAILURE`)], candidate({ fixesRedMain: true }))
})

Deno.test(`the fix issue of a red main does not merge while main is unknown`, () => {
  expect(verdict(candidate({ fixesRedMain: true }), view(), { commits: [commit(`PENDING`)] }))
    .toEqual({ act: MergeAct.Hold, why: `no commit of main has finished checks` })
})

Deno.test(`a main that cannot be read holds the merge, on one line`, async () => {
  const { log, writes } = await run([candidate()], (fake) => fake.mainCommits.delete(REPO))
  expect(writes).toEqual([])
  expect(log.length).toBe(1)
  expect(log[0]).toContain(`merge-green: spy4x/rostok#5 held: main could not be read`)
})

Deno.test(`a main with no finished commit holds the merge`, () => {
  const why = `no commit of main has finished checks`
  held({}, why, [])
  held({}, why, [commit(null), commit(`PENDING`), commit(`EXPECTED`)])
})

Deno.test(`a main state nobody knows holds the merge`, () => {
  held({}, `main reports SOMETHING_NEW at ddddddd`, [commit(`SOMETHING_NEW`), commit(`SUCCESS`)])
})

Deno.test(`a newer pending commit on a green main does not hold the merge`, () => {
  merges([commit(`PENDING`, `e`.repeat(40)), commit(null, `f`.repeat(40)), commit(`SUCCESS`)])
})

// Rows 21 and 22: the merge.

Deno.test(`a gate-passed PR with green checks merges at its swept head`, async () => {
  const { log, writes } = await run([candidate()])
  expect(writes).toEqual([mergeOf()])
  expect(log).toEqual([`merge-green: spy4x/rostok#5 merged at aaaaaaa`])
})

Deno.test(`a held PR writes nothing to GitHub`, async () => {
  const { log, writes } = await run([candidate()], (fake) => {
    fake.mergeViews.set(PR, view({ headRefOid: OTHER }))
  })
  expect(writes).toEqual([])
  expect(log).toEqual([`merge-green: spy4x/rostok#5 held: its head moved after the gate`])
})

Deno.test(`a refused merge is one line, and the next PR still merges`, async () => {
  const next = `spy4x/rostok#6`
  const { log, writes } = await run([candidate(), candidate({ pr: next })], (fake) => {
    fake.mergeViews.set(next, view())
    fake.refused.add(`merge ${PR}`)
  })
  expect(writes).toEqual([mergeOf(), mergeOf(`6`)])
  expect(log[0]).toContain(`merge-green: spy4x/rostok#5 failed: gh pr merge failed`)
  expect(log[1]).toBe(`merge-green: spy4x/rostok#6 merged at aaaaaaa`)
})

Deno.test(`a port that throws something odd is still one line`, async () => {
  const log: string[] = []
  const github = {
    ...ghCli(fakeGh().exec),
    mergeView: () => Promise.reject(`line one\nline two`),
  }
  await mergeGreen([candidate()], {
    github,
    oldEngineState: () => Promise.resolve(`inactive`),
    log: (line) => log.push(line),
  })
  expect(log).toEqual([`merge-green: spy4x/rostok#5 failed: line one line two`])
})
