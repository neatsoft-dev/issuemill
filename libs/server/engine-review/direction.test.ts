/// <reference lib="deno.ns" />
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { RunMode } from "@domain/engine"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { READ_RUN_REFUSED } from "@server/engine-runs/claude-args.ts"
import { type CommandAnswer, pushCommand, REVIEW_READ_ALLOW } from "./review.ts"
import {
  DIRECTION_BRIEF,
  DIRECTION_BUDGET_MICROS,
  DIRECTION_WEEK_BUDGET_MICROS,
  directionAllow,
  type DirectionDeps,
  directionDryArgs,
  main,
} from "./direction.ts"

const ROOT = TEST_INSTALL.codeRoot
const MEMORY = TEST_INSTALL.memoryDir
const NOW = new Date(`2026-12-07T00:00:00.000Z`)
const DAY = 86_400_000
const PROCEDURE = `# The direction review\n\nCheck each target.\n`
/** Planted in every direction file: it may reach the brief and nothing else. */
const MARKER = `PRIVATE-DIRECTION-MARKER`
const STARTED: Outcome = { code: 0, body: { success: true, output: { id: `r1`, unit: `u1` } } }

const direction = (repos: string | null) =>
  [`---`, ...(repos === null ? [] : [`repos: ${repos}`]), `---`, `# Goal`, ``, `${MARKER} goal.`]
    .join(`\n`)

/** The memory repository's `origin/main`: two directions and the READMEs beside them. */
const TREE: Record<string, string> = {
  "directions/README.md": direction(`acme/readme`),
  "directions/clients/README.md": direction(`acme/readme`),
  "directions/clients/globex.md": direction(`Globex/*, acme/globex-app`),
  "directions/widgets.md": direction(`acme/widgets`),
  "directions/notes/old.md": direction(`acme/widgets`),
}

/** What a test sets; every other read answers a week that lets each review start. */
interface Facts {
  tree?: Record<string, string>
  fetch?: CommandAnswer
  oldState?: string
  pause?: string | null
  groupHold?: Record<string, string>
  lastReview?: Record<string, Date>
  weekCost?: number
  /** Paths that do not exist. */
  missing?: string[]
  start?: (input: StartInput) => Outcome
  answer?: CommandAnswer
}

interface Calls {
  starts: StartInput[]
  asks: { args: string[]; brief: string; cwd: string }[]
  git: string[][]
}

/** The direction review over fakes. */
function deps(facts: Facts = {}): { deps: DirectionDeps; calls: Calls } {
  const calls: Calls = { starts: [], asks: [], git: [] }
  const tree = facts.tree ?? TREE
  const git = (args: string[]): CommandAnswer => {
    calls.git.push(args)
    if (args[0] !== `-C` || args[1] !== MEMORY) return { code: 128, text: `not the memory` }
    const [verb, ...rest] = args.slice(2)
    if (verb === `fetch`) return facts.fetch ?? { code: 0, text: `` }
    if (verb === `ls-tree`) {
      expect(rest).toEqual([`-r`, `--name-only`, `origin/main`, `directions/`])
      return { code: 0, text: Object.keys(tree).sort().join(`\n`) + `\n` }
    }
    if (verb === `show`) {
      const text = tree[rest[0].replace(/^origin\/main:/, ``)]
      return text === undefined ? { code: 128, text: `no such path` } : { code: 0, text }
    }
    return { code: 1, text: `unexpected git ${verb}` }
  }
  return {
    calls,
    deps: {
      oldEngineState: () => Promise.resolve(facts.oldState ?? `inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ownPause: () => Promise.resolve(facts.pause ?? null),
      groupHold: (cwd) => Promise.resolve(facts.groupHold?.[cwd] ?? null),
      lastDirectionReview: (cwd) => Promise.resolve(facts.lastReview?.[cwd] ?? null),
      weekCost: () => Promise.resolve(facts.weekCost ?? 0),
      git: (args) => Promise.resolve(git(args)),
      readText: (path) => Promise.resolve(path === DIRECTION_BRIEF ? PROCEDURE : null),
      exists: (path) => Promise.resolve(!(facts.missing ?? []).includes(path)),
      start: (input) => {
        calls.starts.push(input)
        return Promise.resolve(facts.start?.(input) ?? STARTED)
      },
      ask: (args, brief, cwd) => {
        calls.asks.push({ args, brief, cwd })
        return Promise.resolve(facts.answer ?? { code: 0, text: `Would file: one issue.` })
      },
      now: () => NOW,
    },
  }
}

Deno.test(`never reviews a README, at the top or under clients/, nor a file in another folder`, async () => {
  const { deps: d, calls } = deps()
  const outcome = await main([], d)
  expect(outcome).toEqual({
    code: 0,
    text: `direction clients/globex (globex-app): started {"id":"r1","unit":"u1"}\n` +
      `direction widgets (widgets): started {"id":"r1","unit":"u1"}`,
  })
  expect(calls.git.filter((args) => args[2] === `show`).map((args) => args[3])).toEqual([
    `origin/main:directions/clients/globex.md`,
    `origin/main:directions/widgets.md`,
  ])
})

Deno.test(`a product's file starts one read-only opus run in its repository's checkout, filing only there`, async () => {
  const { deps: d, calls } = deps({
    tree: { "directions/widgets.md": TREE[`directions/widgets.md`] },
  })
  expect((await main([], d)).code).toBe(0)
  expect(calls.starts).toHaveLength(1)
  const [input] = calls.starts
  expect(input).toMatchObject({
    name: `direction-review`,
    mode: RunMode.Read,
    model: `opus`,
    effort: `medium`,
    cwd: `${ROOT}/widgets`,
    deadlineSec: 2700,
    budgetMicros: 4_000_000,
    maxTurns: 100,
    startNote: `direction review of widgets (product)`,
  })
  expect(input.allow).toEqual([
    ...REVIEW_READ_ALLOW,
    `Bash(gitleaks stdin --redact)`,
    `Bash(${pushCommand()}:*)`,
    `Bash(gh issue create --repo acme/widgets *)`,
    `Bash(gh issue comment --repo acme/widgets *)`,
  ])
  expect(input.brief).toContain(`- Kind: product.`)
})

Deno.test(`a client's file runs in its first explicit repository's checkout and may file in each named repository`, async () => {
  const { deps: d, calls } = deps({
    tree: { "directions/clients/globex.md": TREE[`directions/clients/globex.md`] },
  })
  expect((await main([], d)).code).toBe(0)
  const [input] = calls.starts
  expect(input.cwd).toBe(`${ROOT}/globex-app`)
  expect(input.startNote).toBe(`direction review of clients/globex (client)`)
  expect(input.brief).toContain(`- Kind: client.`)
  expect(
    input.allow.filter((rule) =>
      rule.startsWith(`Bash(gh issue`) && !rule.includes(` list`) && !rule.includes(` view`)
    ),
  ).toEqual([
    `Bash(gh issue create --repo Globex/* *)`,
    `Bash(gh issue comment --repo Globex/* *)`,
    `Bash(gh issue create --repo acme/globex-app *)`,
    `Bash(gh issue comment --repo acme/globex-app *)`,
  ])
})

Deno.test(`when the first explicit repository has no checkout, the run goes to the next one that has`, async () => {
  const { deps: d, calls } = deps({
    tree: { "directions/widgets.md": direction(`acme/gone, acme/widgets`) },
    missing: [`${ROOT}/gone`],
  })
  expect((await main([], d)).code).toBe(0)
  expect(calls.starts.map((input) => input.cwd)).toEqual([`${ROOT}/widgets`])
})

Deno.test(`a file with no repos line, an empty one, no checkout or a bad entry is refused, and the others still run`, async () => {
  const { deps: d, calls } = deps({
    tree: {
      "directions/a-none.md": direction(null),
      "directions/b-empty.md": direction(``),
      "directions/c-nowhere.md": direction(`acme/nowhere, Globex/*`),
      "directions/d-bad.md": direction(`acme/x;${MARKER}`),
      "directions/e-dots.md": direction(`acme/..`),
      "directions/f-dot.md": direction(`acme/.`),
      "directions/widgets.md": TREE[`directions/widgets.md`],
    },
    missing: [`${ROOT}/nowhere`],
  })
  const outcome = await main([], d)
  expect(outcome.code).toBe(1)
  expect(outcome.text.split(`\n`)).toEqual([
    `direction a-none: refused: it has no repos: line naming owner/repo or owner/*`,
    `direction b-empty: refused: it has no repos: line naming owner/repo or owner/*`,
    `direction c-nowhere: refused: no repository it names has a checkout in ${ROOT}`,
    `direction d-bad: refused: an entry of its repos: line is not owner/repo or owner/*`,
    `direction e-dots: refused: an entry of its repos: line is not owner/repo or owner/*`,
    `direction f-dot: refused: an entry of its repos: line is not owner/repo or owner/*`,
    `direction widgets (widgets): started {"id":"r1","unit":"u1"}`,
  ])
  expect(calls.starts.map((input) => input.cwd)).toEqual([`${ROOT}/widgets`])
})

Deno.test(`a failed fetch prints one line and still reviews from the last known origin/main`, async () => {
  const { deps: d, calls } = deps({ fetch: { code: 128, text: `could not resolve host` } })
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(outcome.text.split(`\n`)[0]).toBe(
    `direction: the fetch exited 128; reviewing the last known origin/main`,
  )
  expect(calls.starts).toHaveLength(2)
})

Deno.test(`an engine stop starts nothing and exits 0`, async () => {
  for (const facts of [{ oldState: `active\n` }, { pause: `owner` }]) {
    const { deps: d, calls } = deps(facts)
    const outcome = await main([], d)
    expect(outcome.code).toBe(0)
    expect(outcome.text).toMatch(/^direction: /)
    expect(calls.starts).toEqual([])
    expect(calls.git).toEqual([])
  }
})

Deno.test(`a group hold skips only that file`, async () => {
  const { deps: d, calls } = deps({
    groupHold: { [`${ROOT}/widgets`]: `the group is at its limit` },
  })
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(`direction widgets (widgets): the group is at its limit`)
  expect(calls.starts.map((input) => input.cwd)).toEqual([`${ROOT}/globex-app`])
})

Deno.test(`a direction review in that checkout 5 days ago skips only that file`, async () => {
  const { deps: d, calls } = deps({
    lastReview: { [`${ROOT}/widgets`]: new Date(NOW.getTime() - 5 * DAY) },
  })
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(
    `direction widgets (widgets): one already ran at 2026-12-02T00:00:00.000Z`,
  )
  expect(calls.starts.map((input) => input.cwd)).toEqual([`${ROOT}/globex-app`])
})

Deno.test(`a direction review there 7 days ago does not stop the next`, async () => {
  const { deps: d, calls } = deps({
    lastReview: { [`${ROOT}/widgets`]: new Date(NOW.getTime() - 7 * DAY) },
  })
  expect((await main([], d)).code).toBe(0)
  expect(calls.starts).toHaveLength(2)
})

Deno.test(`the week's spend skips a file once this run's $4 would pass $16, and not before`, async () => {
  const room = DIRECTION_WEEK_BUDGET_MICROS - DIRECTION_BUDGET_MICROS
  const fits = deps({ weekCost: room })
  expect((await main([], fits.deps)).code).toBe(0)
  expect(fits.calls.starts).toHaveLength(2)
  const over = deps({ weekCost: room + 1 })
  const outcome = await main([], over.deps)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(
    `direction widgets (widgets): the direction reviews of the last 7 days cost $12.00 of $16`,
  )
  expect(over.calls.starts).toEqual([])
})

Deno.test(`a start the lifecycle refuses exits 1 after the other files had their turn`, async () => {
  const { deps: d, calls } = deps({
    start: (input) =>
      input.cwd.endsWith(`/globex-app`)
        ? { code: 1, body: { success: false, error: `no account` } }
        : STARTED,
  })
  const outcome = await main([], d)
  expect(outcome).toEqual({
    code: 1,
    text: `direction clients/globex (globex-app): could not start: no account\n` +
      `direction widgets (widgets): started {"id":"r1","unit":"u1"}`,
  })
  expect(calls.starts).toHaveLength(2)
})

Deno.test(`the direction text reaches the brief, last, and never the start note or the job's output`, async () => {
  const { deps: d, calls } = deps({ fetch: { code: 1, text: MARKER } })
  const outcome = await main([], d)
  expect(outcome.text).not.toContain(MARKER)
  for (const input of calls.starts) {
    expect(input.startNote).not.toContain(MARKER)
    expect(input.startNote).toMatch(
      /^direction review of (widgets|clients\/globex) \((product|client)\)$/,
    )
    const brief = input.brief
    expect(brief.startsWith(PROCEDURE.trim())).toBe(true)
    const runner = brief.indexOf(`## From the runner`)
    const text = brief.indexOf(`# The owner's private direction`)
    expect(runner).toBeGreaterThan(0)
    expect(text).toBeGreaterThan(runner)
    expect(brief.indexOf(MARKER)).toBeGreaterThan(text)
  }
  const brief = calls.starts[1].brief
  expect(brief).toContain(`- File \`widgets\`, 2026-12-07.`)
  expect(brief).toContain(`You may file and comment only in: \`acme/widgets\`.`)
  expect(brief).toContain(`\`${pushCommand()} --notice "Direction review: widgets"`)
  expect(brief).toContain(
    `https://github.com/search?type=issues&q=` +
      encodeURIComponent(`"From the owner's direction, 2026-12-07" in:body repo:acme/widgets`),
  )
  expect(brief).not.toContain(`dry run`)
})

Deno.test(`a dry run of a known file asks claude once with read tools only and starts nothing`, async () => {
  const { deps: d, calls } = deps()
  const outcome = await main([`--dry-run`, `clients/globex`], d)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(`Would file: one issue.`)
  expect(outcome.text).not.toContain(MARKER)
  expect(calls.starts).toEqual([])
  expect(calls.asks).toHaveLength(1)
  const [ask] = calls.asks
  expect(ask.cwd).toBe(`${ROOT}/globex-app`)
  expect(ask.args).toEqual(directionDryArgs())
  const allowed = ask.args.slice(
    ask.args.indexOf(`--allowedTools`) + 1,
    ask.args.indexOf(`--disallowedTools`),
  )
  expect(allowed).toEqual([...REVIEW_READ_ALLOW])
  expect(ask.args.slice(ask.args.indexOf(`--disallowedTools`) + 1)).toEqual([...READ_RUN_REFUSED])
  expect(ask.args).toEqual(expect.arrayContaining([`--max-turns`, `100`, `--max-budget-usd`, `4`]))
  expect(ask.brief).toContain(`This is a dry run`)
  expect(ask.brief).toContain(MARKER)
})

Deno.test(`a dry run whose claude fails, or cannot sign in, exits 1 with its output`, async () => {
  const { deps: d } = deps({ answer: { code: 1, text: `the dry run cannot sign in as neatsoft` } })
  const outcome = await main([`--dry-run`, `clients/globex`], d)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`the dry run cannot sign in as neatsoft`)
})

Deno.test(`a dry run of an unknown file exits 1 and of a bad argument exits 2, running nothing`, async () => {
  const unknown = deps()
  const outcome = await main([`--dry-run`, `clients/initech`], unknown.deps)
  expect(outcome).toEqual({ code: 1, text: `direction clients/initech: no such direction file` })
  expect(unknown.calls.asks).toEqual([])
  for (
    const args of [[`--dry-run`, `../secrets`], [`--dry-run`, `Clients/x`], [`--dry-run`], [`now`]]
  ) {
    const bad = deps()
    const refused = await main(args, bad.deps)
    expect(refused).toEqual({
      code: 2,
      text: `usage: engine:direction-review [--dry-run <file id>]`,
    })
    expect(bad.calls.git).toEqual([])
    expect(bad.calls.asks).toEqual([])
  }
})

Deno.test(`the shipped procedure keeps the privacy, filing and scanning rules`, async () => {
  const text = await Deno.readTextFile(DIRECTION_BRIEF)
  for (
    const rule of [
      `Never quote or retell the direction text`,
      `--repo`,
      `gitleaks stdin --redact`,
      `at most ten`,
      `<!-- agent -->`,
      `attribution rule for the destination repository`,
      `p3-medium`,
    ]
  ) expect(text).toContain(rule)
  expect(directionAllow([`acme/a`]).some((rule) => rule.includes(`gh issue create:`))).toBe(false)
})

Deno.test(`external product repositories state the work only and report direct links`, async () => {
  const { deps: d, calls } = deps({
    tree: { "directions/widgets.md": direction(`acme-labs/widgets`) },
  })
  d.readText = () => Deno.readTextFile(DIRECTION_BRIEF)
  await main([], d)
  const { brief } = calls.starts[0]
  expect(decodeURIComponent(brief)).not.toContain(`From the owner's direction`)
  expect(brief).toContain(`For \`acme-labs/widgets\`, put the work immediately after the marker`)
  expect(brief).toContain(`State the work only.`)
  expect(brief).toContain(`link directly to each issue you filed`)
})

Deno.test(`mixed reviews assign attribution by destination, including wildcards`, async () => {
  const { deps: d, calls } = deps({
    tree: { "directions/clients/globex.md": direction(`Globex/*, ACME/app`) },
  })
  await main([], d)
  const { brief } = calls.starts[0]
  expect(brief).toContain(`For \`Globex/*\`, put the work immediately after the marker`)
  expect(brief).toContain(`Only for \`ACME/app\`, add \`From the owner's direction, 2026-12-07\``)
  expect(brief).not.toContain(`github.com/search`)
})
