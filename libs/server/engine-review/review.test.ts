import { setInstall } from "@server/engine-settings/install.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import {
  fetchHookCommand,
  INSTALL_DIR,
  type Outcome,
  type StartInput,
} from "@server/engine-runs/+lib.ts"
import { expect } from "@std/expect"
import { dirname } from "@std/path"
import { AGE_KEY, RunMode } from "@domain/engine"
import { OLD_ENGINE_UNIT } from "@server/engine-queue/+lib.ts"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import {
  type CommandAnswer,
  dryArgs,
  main,
  milestoneReads,
  pushCommand,
  REVIEW_BUDGET_MICROS,
  REVIEW_DAY_BUDGET_MICROS,
  REVIEW_READ_ALLOW,
  reviewAllow,
  type ReviewDeps,
  SIGNALS_BRIEF,
} from "./review.ts"
import { FakeTime } from "@std/testing/time"
import { deployBeforeLaunch, reviewDeployTests } from "./deploy.testing.ts"

const HOME = `/home/owner`
const NOW = new Date(`2026-12-02T00:00:00.000Z`)
const HOUR = 3_600_000
const BRIEF = `# Improve this product\n\nRead the bundle.\n`
const SUMMARY = `# Signals\n\n640 visitors.`
const PROJECTS = [`ledger`, `seed`]
const STARTED: Outcome = { code: 0, body: { success: true, output: { id: `r1`, unit: `u1` } } }

const cwdOf = (project: string) => `/home/u/sync/code/${project}`

/** What a test sets; every other read answers a day that lets each review start. */
interface Facts {
  oldState?: string
  deploy?: string | null
  pause?: string | null
  groupHold?: Record<string, string>
  lastReview?: Record<string, Date>
  dayCost?: number
  reviews?: string[]
  /** Checkouts with no brief. */
  briefless?: string[]
  /** Paths that do not exist. */
  missing?: string[]
  signals?: CommandAnswer
  start?: Outcome
  answer?: CommandAnswer
  /** When the newest review run of each checkout started. */
  lastStarts?: Record<string, Date>
  /** What a start throws. */
  startThrows?: string
  /** What reading the projects throws. */
  reviewsThrows?: string
  push?: PushOutcome
  /** `SIGNALS_SITE_HOST` of each checkout; none unless set. */
  hosts?: Record<string, string>
}

interface Calls {
  pushes: Push[]
  starts: StartInput[]
  signals: { cwd: string; out: string }[]
  asks: { args: string[]; brief: string; cwd: string }[]
  /** Every path `exists` was asked about. */
  exists: string[]
  /** The lock, the stop's reads and the start, in the order they happened. */
  order: string[]
}

/** The review over fakes. */
function deps(facts: Facts = {}): { deps: ReviewDeps; calls: Calls } {
  const calls: Calls = { pushes: [], starts: [], signals: [], asks: [], exists: [], order: [] }
  const text = (path: string): string | null => {
    const project = [...PROJECTS, `apex`, `mill`].find((name) => path.startsWith(`${cwdOf(name)}/`))
    if (!project || (facts.briefless ?? []).includes(project)) return null
    if (path === `${cwdOf(project)}/${SIGNALS_BRIEF}`) return BRIEF
    if (path === `${cwdOf(project)}/.signals/2026-12-02/signals.md`) return SUMMARY
    return null
  }
  return {
    calls,
    deps: {
      oldEngineState: () => Promise.resolve(facts.oldState ?? `inactive\n`),
      deployRefusal: () => Promise.resolve(facts.deploy ?? null),
      ownPause: () => Promise.resolve(facts.pause ?? null),
      groupHold: (cwd) => Promise.resolve(facts.groupHold?.[cwd] ?? null),
      lastReview: (cwd) => {
        calls.order.push(`last review ${cwd}`)
        return Promise.resolve(facts.lastReview?.[cwd] ?? null)
      },
      dayCost: () => Promise.resolve(facts.dayCost ?? 0),
      reviews: () =>
        facts.reviewsThrows
          ? Promise.reject(new Error(facts.reviewsThrows))
          : Promise.resolve(facts.reviews ?? PROJECTS),
      lastStarts: () => Promise.resolve(new Map(Object.entries(facts.lastStarts ?? {}))),
      push: (push) => {
        calls.pushes.push(push)
        return Promise.resolve(facts.push ?? { sent: true, detail: `sent to ENGINE_NTFY_TOPIC` })
      },
      readText: (path) => Promise.resolve(text(path)),
      siteHost: (cwd) => Promise.resolve(facts.hosts?.[cwd] ?? null),
      exists: (path) => {
        calls.exists.push(path)
        return Promise.resolve(!(facts.missing ?? []).includes(path))
      },
      signals: (cwd, out) => {
        calls.signals.push({ cwd, out })
        return Promise.resolve(facts.signals ?? { code: 0, text: `written` })
      },
      start: (input) => {
        calls.starts.push(input)
        calls.order.push(`start ${input.cwd}`)
        if (facts.startThrows) return Promise.reject(new Error(facts.startThrows))
        return Promise.resolve(facts.start ?? STARTED)
      },
      exclusive: async (project, fn) => {
        calls.order.push(`lock ${project}`)
        try {
          return await fn()
        } finally {
          calls.order.push(`unlock ${project}`)
        }
      },
      ask: (args, brief, cwd) => {
        calls.asks.push({ args, brief, cwd })
        return Promise.resolve(facts.answer ?? { code: 0, text: `Would file: one issue.` })
      },
      now: () => NOW,
      home: HOME,
    },
  }
}

Deno.test(`starts one read-only opus review run per project whose review is on, in its checkout, at $2 and 30 minutes`, async () => {
  const { deps: d, calls } = deps()
  const outcome = await main([], d)
  expect(outcome).toEqual({
    code: 0,
    text: `review ledger: started {"id":"r1","unit":"u1"}\n` +
      `review seed: started {"id":"r1","unit":"u1"}`,
  })
  expect(calls.starts.map((input) => input.cwd)).toEqual([cwdOf(`ledger`), cwdOf(`seed`)])
  const [input] = calls.starts
  expect(input).toMatchObject({
    name: `review`,
    mode: RunMode.Read,
    model: `opus`,
    effort: `medium`,
    deadlineSec: 1800,
    budgetMicros: REVIEW_BUDGET_MICROS,
    maxTurns: 60,
  })
  expect(input.allow).toEqual(reviewAllow(`ledger`))
  expect(calls.starts[1].allow).toEqual(reviewAllow(`seed`))
})

Deno.test(`each project's stop check and start happen inside that project's lock, so a second job waits and then sees the first's run`, async () => {
  const { deps: d, calls } = deps({ reviews: [`seed`] })
  expect((await main([], d)).code).toBe(0)
  expect(calls.order).toEqual([
    `lock seed`,
    `last review ${cwdOf(`seed`)}`,
    `last review ${cwdOf(`seed`)}`,
    `start ${cwdOf(`seed`)}`,
    `unlock seed`,
  ])
})

Deno.test(`a project name from the database that is not a slug is refused with exit 1, builds no path, and the other projects still start`, async () => {
  for (const bad of [`../x`, `..`, `a/b`]) {
    const { deps: d, calls } = deps({ reviews: [bad, `seed`] })
    expect(await main([], d)).toEqual({
      code: 1,
      text: `review ${bad}: refused: not a project name\n` +
        `review seed: started {"id":"r1","unit":"u1"}`,
    })
    expect(calls.exists.every((path) => path.startsWith(cwdOf(`seed`)))).toBe(true)
    expect(calls.signals.map((call) => call.cwd)).toEqual([cwdOf(`seed`)])
    expect(calls.starts.map((input) => input.cwd)).toEqual([cwdOf(`seed`)])
    expect(calls.order.filter((line) => line.startsWith(`lock`))).toEqual([`lock seed`])
  }
})

Deno.test(`writes the day's bundle in each checkout first, and the brief is the checkout's own with the runner's notes after it`, async () => {
  const { deps: d, calls } = deps()
  await main([], d)
  expect(calls.signals).toEqual([
    { cwd: cwdOf(`ledger`), out: `.signals/2026-12-02` },
    { cwd: cwdOf(`seed`), out: `.signals/2026-12-02` },
  ])
  const brief = calls.starts[1].brief
  expect(brief.startsWith(BRIEF.trim())).toBe(true)
  expect(brief).toContain(`## From the runner`)
  expect(brief).toContain(
    `<!-- agent -->\n<!-- issue-origin {"v":1,"provider":"anthropic","model":"opus","effort":"medium"`,
  )
  expect(brief).toContain(`"actor":"issuemill","trigger":"daily"`)
  expect(brief).toContain(`Project \`seed\`, 2026-12-02.`)
  expect(brief).toContain(`\`.signals/2026-12-02/signals.md\``)
  expect(brief).toContain(`Do not run \`deno task signals\` again.`)
  expect(brief).toContain(`\`${pushCommand()} --notice "Decided: <issue title>"`)
  expect(brief).toContain(
    `\`gh issue create --repo acme/seed --title '…' --body '…' --label <label>\``,
  )
  expect(brief).toContain(`\`gh issue comment --repo acme/seed <number> --body '…'\``)
  expect(brief).not.toContain(`dry run`)
})

Deno.test(`a review run may read, file and comment with its own product's --repo, scan and push, and nothing else`, () => {
  expect(reviewAllow(`seed`)).toEqual([
    `Read(./**)`,
    `Grep(./**)`,
    `Glob(./**)`,
    `Bash(gh issue list:*)`,
    `Bash(gh issue view:*)`,
    `Bash(gh pr list:*)`,
    `Bash(gh pr view:*)`,
    `Bash(gh search:*)`,
    `Bash(gh label list:*)`,
    `Bash(gh run list:*)`,
    `Bash(gh api repos/acme/seed/milestones)`,
    `Bash(gh issue create --repo acme/seed *)`,
    `Bash(gh issue comment --repo acme/seed *)`,
    `Bash(gitleaks stdin --redact)`,
    `Bash(deno task --config ${INSTALL_DIR}/deno.jsonc engine:agent-run push:*)`,
  ])
})

Deno.test(`a review's brief names every gh read its allow list has, and asks what stayed unread (#2835)`, async () => {
  const { deps: d, calls } = deps({ reviews: [`seed`] })
  await main([], d)
  const { allow, brief } = calls.starts[0]
  const reads = allow.flatMap((rule) =>
    /^Bash\((gh (?!issue create|issue comment).+?)(?::\*)?\)$/.exec(rule)?.[1] ?? []
  )
  expect(reads).toContain(`gh api repos/acme/seed/milestones`)
  for (const read of reads) expect(brief).toContain(`\`${read}`)
  expect(brief).toContain(`- These notes win over the brief above whenever the two differ.`)
  expect(brief).toContain(`\`gitleaks stdin --redact <<'EOF'\``)
  expect(brief).toContain(
    `Any command these notes do not name is refused: do not try variants of it.`,
  )
  expect(brief).not.toContain(`Any other command is refused`)
  expect(brief).toContain(`Could not read:`)
})

Deno.test(`each review may open pages of its own product's site only, and its brief gives that address`, async () => {
  const { deps: d, calls } = deps({
    hosts: { [cwdOf(`ledger`)]: `ledger.example.com`, [cwdOf(`seed`)]: `example.org` },
  })
  await main([], d)
  expect(calls.starts.map((input) => input.allow)).toEqual([
    [...reviewAllow(`ledger`), `WebFetch(domain:ledger.example.com)`],
    [...reviewAllow(`seed`), `WebFetch(domain:example.org)`],
  ])
  const { brief } = calls.starts[1]
  expect(brief).toContain(`own address is \`https://example.org\``)
  expect(brief).toContain(`with WebFetch`)
  expect(brief).not.toContain(`ledger.example.com`)
})

Deno.test(`a review of a product with no site host, or a blank one, gets no fetch rule and no address line`, async () => {
  for (const host of [undefined, ``, `  `]) {
    const { deps: d, calls } = deps({
      reviews: [`seed`],
      hosts: host === undefined ? {} : { [cwdOf(`seed`)]: host },
    })
    expect((await main([], d)).code).toBe(0)
    expect(calls.starts[0].allow).toEqual(reviewAllow(`seed`))
    expect(calls.starts[0].brief).not.toContain(`WebFetch`)
    expect(calls.starts[0].brief).not.toContain(`own address`)
  }
})

Deno.test(`a site host that is not one public host name is refused before the signals run, without its value, and the other projects still start`, async () => {
  const bad = [
    `https://example.com`,
    `example.com:8443`,
    `example.com/pricing`,
    `*.example.com`,
    `example.com,example.org`,
    `example.com example.org`,
    `example.com)`,
    `"example.com"`,
    `Example.com`,
    `192.0.2.1`,
    `localhost`,
    `-a.example.com`,
    `a-.example.com`,
    `${`a`.repeat(64)}.example.com`,
    `${`abcdefg.`.repeat(32)}com`,
  ]
  for (const host of bad) {
    const { deps: d, calls } = deps({ hosts: { [cwdOf(`ledger`)]: host } })
    const line = `review ledger: could not start: SIGNALS_SITE_HOST in ` +
      `${cwdOf(`ledger`)}/infra/envs/.env.signals is not a host name such as example.com`
    expect(await main([], d)).toEqual({
      code: 1,
      text: `${line}\nreview seed: started {"id":"r1","unit":"u1"}`,
    })
    expect(calls.signals.map((call) => call.cwd)).toEqual([cwdOf(`seed`)])
    expect(calls.starts.map((input) => input.cwd)).toEqual([cwdOf(`seed`)])
    expect(calls.pushes).toEqual([notice(line)])
  }
})

Deno.test(`a dry run of a product with a site host gets the fetch rule, the hook and the address`, async () => {
  const { deps: d, calls } = deps({ hosts: { [cwdOf(`seed`)]: `example.com` } })
  expect((await main([`--dry-run`, `seed`], d)).code).toBe(0)
  const [{ args, brief }] = calls.asks
  expect(args.slice(args.indexOf(`--allowedTools`) + 1, args.indexOf(`--disallowedTools`)))
    .toEqual([
      ...REVIEW_READ_ALLOW,
      ...milestoneReads([`acme/seed`]),
      `WebFetch(domain:example.com)`,
    ])
  expect(args.indexOf(`--settings`)).toBeGreaterThan(-1)
  expect(args.indexOf(`--settings`)).toBeLessThan(args.indexOf(`--allowedTools`))
  expect(JSON.parse(args[args.indexOf(`--settings`) + 1])).toEqual({
    hooks: {
      PreToolUse: [{
        matcher: `WebFetch`,
        hooks: [{ type: `command`, command: fetchHookCommand([`example.com`]) }],
      }],
    },
  })
  expect(brief).toContain(`own address is \`https://example.com\``)
})

Deno.test(`daily review releases the lock and stops on a hold between projects (#2732)`, async () => {
  const { deps: d, calls } = deps({ reviews: [`../bad`, ...PROJECTS, `mill`] })
  d.deployRefusal = () => Promise.resolve(calls.starts.length ? `held` : null)
  const result = await main([], d)
  const fault = `review ../bad: refused: not a project name`
  expect(calls.starts).toHaveLength(1)
  expect(calls.order.at(-1)).toBe(`unlock seed`)
  expect(result).toEqual({
    code: 1,
    text: `${fault}\nreview ledger: started {"id":"r1","unit":"u1"}\nreview: held`,
  })
  expect(calls.pushes).toEqual([notice(fault)])
})

reviewDeployTests(`daily`, () => {
  const { deps: d, calls } = deps({ reviews: [`ledger`] })
  return { deps: d, run: () => main([], d), starts: calls.starts, work: calls.signals }
})

for (
  const [reason, change] of Object.entries({
    disabled: { reviews: [] },
    held: { groupHold: { [cwdOf(`ledger`)]: `held` } },
    recent: { lastReview: { [cwdOf(`ledger`)]: NOW } },
    over: { dayCost: REVIEW_DAY_BUDGET_MICROS - REVIEW_BUDGET_MICROS + 1 },
  })
) {
  Deno.test(`daily review skips a project now ${reason} after deployment (#2774)`, async () => {
    using time = new FakeTime()
    const facts: Facts = { reviews: [`ledger`] }
    const { deps: d, calls } = deps(facts)
    deployBeforeLaunch(d, calls.signals)
    const result = main([], d)
    await time.tickAsync(59_999)
    expect(calls.signals).toHaveLength(1)
    Object.assign(facts, change)
    await time.tickAsync(1)
    expect((await result).code).toBe(0)
    expect(calls.starts).toHaveLength(0)
    expect(calls.pushes).toEqual([])
  })
}

Deno.test(`the old engine, a deploy or the engine's pause stops every review, with exit 0`, async () => {
  for (
    const [facts, line] of [
      [{ oldState: `active\n` }, OLD_ENGINE_UNIT],
      [{ deploy: `a deploy runs` }, `a deploy runs`],
      [{ pause: `the owner paused it` }, `paused: the owner paused it`],
    ] as const
  ) {
    const { deps: d, calls } = deps(facts)
    const outcome = await main([], d)
    expect(outcome.code).toBe(0)
    expect(outcome.text).toContain(line)
    expect(outcome.text.startsWith(`review: `)).toBe(true)
    expect(calls.starts).toEqual([])
    expect(calls.signals).toEqual([])
    expect(calls.pushes).toEqual([])
  }
})

Deno.test(`a project's group hold, or a review there in the last 20 hours, skips that project only, before its signals run`, async () => {
  const { deps: d, calls } = deps({
    groupHold: { [cwdOf(`ledger`)]: `group neatsoft reached its daily limit` },
    lastReview: { [cwdOf(`seed`)]: new Date(NOW.getTime() - 19 * HOUR) },
  })
  expect(await main([], d)).toEqual({
    code: 0,
    text: `review ledger: group neatsoft reached its daily limit\n` +
      `review seed: one already ran at ${new Date(NOW.getTime() - 19 * HOUR).toISOString()}`,
  })
  expect(calls.starts).toEqual([])
  expect(calls.signals).toEqual([])
  expect(calls.pushes).toEqual([])
})

Deno.test(`a review that started 21 hours ago lets the next one start`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`seed`],
    lastReview: { [cwdOf(`seed`)]: new Date(NOW.getTime() - 21 * HOUR) },
  })
  expect((await main([], d)).code).toBe(0)
  expect(calls.starts.length).toBe(1)
})

Deno.test(`the day's review spend stops a review whose budget would pass the cap`, async () => {
  const under = deps({ dayCost: REVIEW_DAY_BUDGET_MICROS - REVIEW_BUDGET_MICROS })
  await main([], under.deps)
  expect(under.calls.starts.length).toBe(2)
  const over = deps({ dayCost: REVIEW_DAY_BUDGET_MICROS - REVIEW_BUDGET_MICROS + 1 })
  const outcome = await main([], over.deps)
  expect(outcome.code).toBe(0)
  expect(outcome.text).toContain(`review seed: today's reviews cost $4.00 of $6`)
  expect(over.calls.starts).toEqual([])
  expect(over.calls.pushes).toEqual([])
})

Deno.test(`a secret cut in half by a failed signals task's excerpt is masked`, async () => {
  const text = `postgres://app:${`hunter2`.repeat(20)}@db.example.com/app ${`x `.repeat(100)}`
  const { deps: d, calls } = deps({ reviews: [`seed`], signals: { code: 1, text } })
  await main([], d)
  expect(calls.pushes[0].body).toContain(`x x x`)
  expect(calls.pushes[0].body).not.toContain(`hunter2`)
})

Deno.test(`a secret whose label padding pushes far from the end of a failed signals task's output is masked`, async () => {
  const text = `authorization: bearer hunter2hunter2${` `.repeat(3_979)}\nfailed`
  const { deps: d, calls } = deps({ reviews: [`seed`], signals: { code: 1, text } })
  await main([], d)
  expect(calls.pushes[0].body).toContain(`failed`)
  expect(calls.pushes[0].body).not.toContain(`hunter2`)
})

Deno.test(`a missing checkout, a checkout without the brief, a failed signals task or a refused start is exit 1, after the other projects had their turn`, async () => {
  const missing = deps({ missing: [cwdOf(`ledger`)] })
  expect(await main([], missing.deps)).toEqual({
    code: 1,
    text: `review ledger: could not start: no checkout at ${cwdOf(`ledger`)}\n` +
      `review seed: started {"id":"r1","unit":"u1"}`,
  })
  const briefless = deps({ briefless: [`ledger`] })
  const unsynced = await main([], briefless.deps)
  expect(unsynced.code).toBe(1)
  expect(unsynced.text).toContain(
    `review ledger: could not start: no ${SIGNALS_BRIEF} in ${cwdOf(`ledger`)}`,
  )
  expect(briefless.calls.signals.map((call) => call.cwd)).toEqual([cwdOf(`seed`)])
  expect(briefless.calls.starts.length).toBe(1)
  const failed = deps({ signals: { code: 1, text: `no collector\n  is configured` } })
  const signals = await main([], failed.deps)
  expect(signals.code).toBe(1)
  expect(signals.text).toContain(
    `review seed: could not start: deno task signals exited 1: no collector is configured`,
  )
  expect(failed.calls.starts).toEqual([])
  const refused = deps({ start: { code: 1, body: { success: false, error: `no account` } } })
  const outcome = await main([], refused.deps)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`review seed: could not start: no account`)
  expect(refused.calls.starts.length).toBe(2)
})

Deno.test(`no project with its review on starts nothing, with exit 0`, async () => {
  const { deps: d, calls } = deps({ reviews: [] })
  expect(await main([], d)).toEqual({ code: 0, text: `review: no project has its review on` })
  expect(calls.starts).toEqual([])
  expect(calls.pushes).toEqual([])
})

Deno.test(`a dry run writes the bundle, asks claude with read tools only, in the project's checkout, and starts no run`, async () => {
  const { deps: d, calls } = deps({ reviews: [] })
  const outcome = await main([`--dry-run`, `seed`], d)
  expect(outcome.code).toBe(0)
  expect(calls.starts).toEqual([])
  expect(calls.signals).toEqual([{ cwd: cwdOf(`seed`), out: `.signals/2026-12-02` }])
  expect(calls.asks.length).toBe(1)
  const [ask] = calls.asks
  expect(ask.cwd).toBe(cwdOf(`seed`))
  expect(ask.args).toEqual(dryArgs(milestoneReads([`acme/seed`])))
  expect(ask.args).not.toContain(`--settings`)
  const allowed = ask.args.slice(
    ask.args.indexOf(`--allowedTools`) + 1,
    ask.args.indexOf(`--disallowedTools`),
  )
  expect(allowed.some((tool) => /create|comment|push|gitleaks/.test(tool))).toBe(false)
  expect(ask.args.slice(ask.args.indexOf(`--disallowedTools`) + 1)).toEqual([
    `Edit`,
    `Write`,
    `NotebookEdit`,
    `Read(**/.env)`,
    `Read(**/.env.*)`,
    `Read(//**/.env)`,
    `Read(//**/.env.*)`,
    `Read(**/${dirname(AGE_KEY)}/**)`,
    `Read(//**/${dirname(AGE_KEY)}/**)`,
    `Bash(* --body-file*)`,
    `Bash(* -F*)`,
    `Bash(* --recover*)`,
  ])
  expect(ask.brief).toContain(`This is a dry run`)
  expect(outcome.text).toBe(
    `# Dry run of the daily review: seed, 2026-12-02\n\n## The signals\n\n${SUMMARY}\n\n` +
      `## What the review would file\n\nWould file: one issue.`,
  )
})

Deno.test(`a dry run whose checkout lacks the brief, or whose claude fails, is exit 1`, async () => {
  const briefless = deps({ briefless: [`seed`] })
  const unsynced = await main([`--dry-run`, `seed`], briefless.deps)
  expect(unsynced.code).toBe(1)
  expect(unsynced.text).toContain(`take Seed's self-improving feature first`)
  expect(briefless.calls.asks).toEqual([])
  const { deps: d } = deps({ answer: { code: 1, text: `usage limit` } })
  const outcome = await main([`--dry-run`, `seed`], d)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`usage limit`)
})

Deno.test(`refuses unknown arguments or a bad project, with exit 2, and runs nothing`, async () => {
  for (
    const args of [[`--now`], [`--dry-run`], [`--dry-run`, `../etc`], [`--dry-run`, `seed`, `x`]]
  ) {
    const { deps: d, calls } = deps()
    const outcome = await main(args, d)
    expect(outcome).toEqual({
      code: 2,
      text: `usage: engine:review [--dry-run <project> | --check-briefs]`,
    })
    expect(calls.starts).toEqual([])
    expect(calls.signals).toEqual([])
    expect(calls.asks).toEqual([])
    expect(calls.pushes).toEqual([])
  }
})

/** The one notice a daily job sends for the lines of the reviews that could not start. */
const notice = (...lines: string[]): Push => ({
  kind: PushKind.Notice,
  title: `Daily review could not start`,
  body: lines.join(`\n`),
})

Deno.test(`each way a project's review cannot start sends one notice naming the project and the reason`, async () => {
  const ledger = cwdOf(`ledger`)
  for (
    const [facts, line] of [
      [{ reviews: [`../x`] }, `review ../x: refused: not a project name`],
      [{ missing: [ledger] }, `review ledger: could not start: no checkout at ${ledger}`],
      [
        { briefless: [`ledger`] },
        `review ledger: could not start: no ${SIGNALS_BRIEF} in ${ledger}: ` +
        `take Seed's self-improving feature first`,
      ],
      [
        { signals: { code: 1, text: `no collector` } },
        `review ledger: could not start: deno task signals exited 1: no collector`,
      ],
      [
        { start: { code: 1, body: { success: false, error: `no account` } } },
        `review ledger: could not start: no account`,
      ],
      [{ startThrows: `no runner` }, `review ledger: could not start: no runner`],
    ] as [Facts, string][]
  ) {
    const { deps: d, calls } = deps({ reviews: [`ledger`], ...facts })
    expect((await main([], d)).code).toBe(1)
    expect(calls.pushes).toEqual([notice(line)])
  }
})

Deno.test(`two reviews that could not start share one notice, which leaves out the started one`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`apex`, `ledger`, `seed`],
    missing: [cwdOf(`apex`), cwdOf(`seed`)],
  })
  expect((await main([], d)).code).toBe(1)
  expect(calls.starts.length).toBe(1)
  expect(calls.pushes).toEqual([
    notice(
      `review apex: could not start: no checkout at ${cwdOf(`apex`)}`,
      `review seed: could not start: no checkout at ${cwdOf(`seed`)}`,
    ),
  ])
})

Deno.test(`a day on which every review starts sends no notice`, async () => {
  const { deps: d, calls } = deps()
  expect((await main([], d)).code).toBe(0)
  expect(calls.pushes).toEqual([])
})

Deno.test(`a notice that does not go out adds one last line saying why, and the job still exits 1`, async () => {
  const { deps: d } = deps({
    reviews: [`ledger`],
    missing: [cwdOf(`ledger`)],
    push: { sent: false, detail: `ntfy is down` },
  })
  expect(await main([], d)).toEqual({
    code: 1,
    text: `review ledger: could not start: no checkout at ${cwdOf(`ledger`)}\n` +
      `review: the owner was not told: ntfy is down`,
  })
})

Deno.test(`a daily job that fails as a whole sends its line, and a dry run that fails sends none`, async () => {
  const daily = deps({ reviewsThrows: `the database is gone` })
  expect((await main([], daily.deps)).code).toBe(1)
  expect(daily.calls.pushes).toEqual([notice(`the review could not run: the database is gone`)])
  const dryRun = deps()
  dryRun.deps.signals = () => Promise.reject(new Error(`no deno`))
  expect((await main([`--dry-run`, `seed`], dryRun.deps)).code).toBe(1)
  expect(dryRun.calls.pushes).toEqual([])
})

Deno.test(`reviews start with the never reviewed project, then the oldest review, ties by name`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`apex`, `ledger`, `mill`, `seed`],
    lastStarts: {
      [cwdOf(`apex`)]: new Date(NOW.getTime() - 24 * HOUR),
      [cwdOf(`ledger`)]: new Date(NOW.getTime() - 48 * HOUR),
      [cwdOf(`mill`)]: new Date(NOW.getTime() - 48 * HOUR),
    },
  })
  await main([], d)
  expect(calls.starts.map((input) => input.cwd)).toEqual(
    [`seed`, `ledger`, `mill`, `apex`].map(cwdOf),
  )
})

Deno.test(`a name that is not a slug is refused before the others are ordered, and builds no path`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`../x`, `ledger`, `seed`],
    lastStarts: { [cwdOf(`ledger`)]: new Date(NOW.getTime() - 24 * HOUR) },
  })
  expect((await main([], d)).text).toBe(
    `review ../x: refused: not a project name\n` +
      `review seed: started {"id":"r1","unit":"u1"}\n` +
      `review ledger: started {"id":"r1","unit":"u1"}`,
  )
  expect(calls.exists.some((path) => path.includes(`..`))).toBe(false)
})

Deno.test(`--check-briefs reports an empty enabled list and exits 0 without touching the machine`, async () => {
  const { deps: d, calls } = deps({ reviews: [] })
  const outcome = await main([`--check-briefs`], d)
  expect(outcome).toEqual({ code: 0, text: `review: no project has its review on` })
  expect(calls.exists).toEqual([])
  expect(calls.signals).toEqual([])
  expect(calls.starts).toEqual([])
  expect(calls.asks).toEqual([])
  expect(calls.pushes).toEqual([])
  expect(calls.order).toEqual([])
})

Deno.test(`--check-briefs checks healthy projects read-only and never leaks brief content or paths`, async () => {
  const { deps: d, calls } = deps({ reviews: [`ledger`, `seed`] })
  const readPaths: string[] = []
  const origRead = d.readText
  d.readText = (path) => {
    readPaths.push(path)
    return path.endsWith(SIGNALS_BRIEF)
      ? Promise.resolve(`SECRET_MARKER do not leak`)
      : origRead(path)
  }
  const outcome = await main([`--check-briefs`], d)
  expect(outcome).toEqual({
    code: 0,
    text: `review ledger: ok (${SIGNALS_BRIEF} available)\n` +
      `review seed: ok (${SIGNALS_BRIEF} available)`,
  })
  expect(outcome.text).not.toContain(`SECRET_MARKER`)
  expect(outcome.text).not.toContain(`/home/`)
  expect(calls.exists).toEqual([cwdOf(`ledger`), cwdOf(`seed`)])
  expect(readPaths).toEqual([
    `${cwdOf(`ledger`)}/${SIGNALS_BRIEF}`,
    `${cwdOf(`seed`)}/${SIGNALS_BRIEF}`,
  ])
  expect(calls.signals).toEqual([])
  expect(calls.starts).toEqual([])
  expect(calls.asks).toEqual([])
  expect(calls.pushes).toEqual([])
  expect(calls.order).toEqual([])
})

Deno.test(`--check-briefs skips disabled projects not returned by reviews()`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`seed`],
    missing: [cwdOf(`ledger`)],
    briefless: [`apex`],
  })
  const outcome = await main([`--check-briefs`], d)
  expect(outcome).toEqual({
    code: 0,
    text: `review seed: ok (${SIGNALS_BRIEF} available)`,
  })
  expect(calls.exists).toEqual([cwdOf(`seed`)])
})

Deno.test(`--check-briefs distinguishes missing checkout and missing brief without absolute paths`, async () => {
  const missing = deps({ reviews: [`ledger`, `seed`], missing: [cwdOf(`ledger`)] })
  const missingOutcome = await main([`--check-briefs`], missing.deps)
  expect(missingOutcome).toEqual({
    code: 1,
    text: `review ledger: missing checkout: clone the repository into the configured code root\n` +
      `review seed: ok (${SIGNALS_BRIEF} available)`,
  })
  expect(missingOutcome.text).not.toContain(`/home/`)
  expect(missing.calls.pushes).toEqual([])

  const briefless = deps({ reviews: [`ledger`, `seed`], briefless: [`ledger`] })
  const brieflessOutcome = await main([`--check-briefs`], briefless.deps)
  expect(brieflessOutcome).toEqual({
    code: 1,
    text: `review ledger: missing ${SIGNALS_BRIEF}: take Seed's self-improving feature first\n` +
      `review seed: ok (${SIGNALS_BRIEF} available)`,
  })
  expect(brieflessOutcome.text).not.toContain(`/home/`)
  expect(briefless.calls.pushes).toEqual([])
})

Deno.test(`--check-briefs visits every enabled project across mixed failures and invalid names`, async () => {
  const { deps: d, calls } = deps({
    reviews: [`../x`, `a/b`, `Seed`, `bad\nline`, `ledger`, `apex`, `seed`],
    missing: [cwdOf(`ledger`)],
    briefless: [`apex`],
  })
  const outcome = await main([`--check-briefs`], d)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toBe(
    `review ../x: refused: not a project name\n` +
      `review a/b: refused: not a project name\n` +
      `review Seed: refused: not a project name\n` +
      `review bad line: refused: not a project name\n` +
      `review ledger: missing checkout: clone the repository into the configured code root\n` +
      `review apex: missing ${SIGNALS_BRIEF}: take Seed's self-improving feature first\n` +
      `review seed: ok (${SIGNALS_BRIEF} available)`,
  )
  expect(calls.exists).toEqual([cwdOf(`ledger`), cwdOf(`apex`), cwdOf(`seed`)])
  expect(calls.pushes).toEqual([])
})

Deno.test(`--check-briefs hides raw errors from checkoutOf, exists, readText, and reviews`, async () => {
  const collision = deps({ reviews: [`ledger`, `seed`] })
  setInstall({
    ...TEST_INSTALL,
    projects: new Map([[`ledger`, `other/repo`]]),
  })
  try {
    const out = await main([`--check-briefs`], collision.deps)
    expect(out.code).toBe(1)
    expect(out.text).toBe(
      `review ledger: checkout unavailable: verify ENGINE_CHECKOUTS and clone the repository\n` +
        `review seed: ok (${SIGNALS_BRIEF} available)`,
    )
    expect(out.text).not.toContain(`No checkout for`)
    expect(out.text).not.toContain(`/home/`)
  } finally {
    setInstall(TEST_INSTALL)
  }

  const fsFail = deps({ reviews: [`ledger`, `seed`] })
  fsFail.deps.exists = (path) =>
    path === cwdOf(`ledger`)
      ? Promise.reject(new Error(`EACCES: /home/u/sync/code/ledger`))
      : Promise.resolve(true)
  fsFail.deps.readText = (path) =>
    path === `${cwdOf(`seed`)}/${SIGNALS_BRIEF}`
      ? Promise.reject(new Error(`EISDIR: /home/u/sync/code/seed/${SIGNALS_BRIEF}`))
      : Promise.resolve(BRIEF)
  const fsOut = await main([`--check-briefs`], fsFail.deps)
  expect(fsOut.code).toBe(1)
  expect(fsOut.text).toBe(
    `review ledger: could not check checkout: check host permissions\n` +
      `review seed: could not read ${SIGNALS_BRIEF}: verify it is a readable file`,
  )
  expect(fsOut.text).not.toContain(`EACCES`)
  expect(fsOut.text).not.toContain(`EISDIR`)
  expect(fsOut.text).not.toContain(`/home/`)

  const dbFail = deps({ reviewsThrows: `ECONNREFUSED db.internal:5432` })
  const dbOut = await main([`--check-briefs`], dbFail.deps)
  expect(dbOut).toEqual({ code: 1, text: `review: could not list enabled projects` })
  expect(dbOut.text).not.toContain(`db.internal`)
  expect(dbFail.calls.pushes).toEqual([])
})

Deno.test(`--check-briefs refuses extra arguments with exit 2 and runs nothing`, async () => {
  for (const args of [[`--check-briefs`, `seed`], [`--check-briefs`, `--dry-run`, `seed`]]) {
    const { deps: d, calls } = deps()
    const outcome = await main(args, d)
    expect(outcome).toEqual({
      code: 2,
      text: `usage: engine:review [--dry-run <project> | --check-briefs]`,
    })
    expect(calls.exists).toEqual([])
    expect(calls.signals).toEqual([])
    expect(calls.starts).toEqual([])
    expect(calls.asks).toEqual([])
    expect(calls.pushes).toEqual([])
  }
})

Deno.test(`a live review ensures origin-review before start, ignores its failure, and names it in the brief`, async () => {
  const { deps: d, calls } = deps()
  const ensured: [string, readonly string[]][] = []
  d.ensureLabels = (repo, labels) => {
    ensured.push([repo, labels])
    calls.order.push(`ensure ${repo}`)
    return Promise.reject(new Error(`forbidden`))
  }
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(ensured).toEqual([
    [`acme/ledger`, [`origin-review`]],
    [`acme/seed`, [`origin-review`]],
  ])
  expect(calls.starts[0].brief).toContain(`--label origin-review`)
  expect(calls.starts[0].brief).toContain(`if GitHub refuses that label, file without it`)
})

Deno.test(`a project with package.json signals runs bun run signals and names it in the brief`, async () => {
  const runners: (string | undefined)[] = []
  const { deps: d, calls } = deps({ reviews: [`ledger`] })
  const origRead = d.readText
  d.readText = (path) =>
    path === `${cwdOf(`ledger`)}/package.json`
      ? Promise.resolve(JSON.stringify({ scripts: { signals: `bun run scripts/signals.ts` } }))
      : origRead(path)
  d.signals = (cwd, out, runner) => {
    runners.push(runner)
    calls.signals.push({ cwd, out })
    return Promise.resolve({ code: 0, text: `written` })
  }
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(runners).toEqual([`bun`])
  expect(calls.starts[0].brief).toContain(`Do not run \`bun run signals\` again.`)
})

Deno.test(`a project without package.json runs deno task signals and names it in the brief`, async () => {
  const runners: (string | undefined)[] = []
  const { deps: d, calls } = deps({ reviews: [`ledger`] })
  d.signals = (cwd, out, runner) => {
    runners.push(runner)
    calls.signals.push({ cwd, out })
    return Promise.resolve({ code: 0, text: `written` })
  }
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(runners).toEqual([`deno`])
  expect(calls.starts[0].brief).toContain(`Do not run \`deno task signals\` again.`)
})

Deno.test(`a project with both package.json signals and deno.jsonc prefers bun run signals`, async () => {
  const runners: (string | undefined)[] = []
  const { deps: d, calls } = deps({ reviews: [`ledger`] })
  const origRead = d.readText
  d.readText = (path) => {
    if (path === `${cwdOf(`ledger`)}/package.json`) {
      return Promise.resolve(JSON.stringify({ scripts: { signals: `bun scripts/signals.ts` } }))
    }
    if (path === `${cwdOf(`ledger`)}/deno.jsonc`) {
      return Promise.resolve(`{ "tasks": { "signals": "deno run signals.ts" } }`)
    }
    return origRead(path)
  }
  d.signals = (cwd, out, runner) => {
    runners.push(runner)
    calls.signals.push({ cwd, out })
    return Promise.resolve({ code: 0, text: `written` })
  }
  const outcome = await main([], d)
  expect(outcome.code).toBe(0)
  expect(runners).toEqual([`bun`])
})

Deno.test(`package.json without a usable signals script falls back to deno task signals`, async () => {
  for (
    const pkg of [
      JSON.stringify({ scripts: {} }),
      JSON.stringify({ scripts: { signals: `   ` } }),
      JSON.stringify({ scripts: { signals: 42 } }),
      `not json{`,
      `null`,
      `[]`,
    ]
  ) {
    const runners: (string | undefined)[] = []
    const { deps: d, calls } = deps({ reviews: [`ledger`] })
    const origRead = d.readText
    d.readText = (path) =>
      path === `${cwdOf(`ledger`)}/package.json` ? Promise.resolve(pkg) : origRead(path)
    d.signals = (cwd, out, runner) => {
      runners.push(runner)
      calls.signals.push({ cwd, out })
      return Promise.resolve({ code: 0, text: `written` })
    }
    const outcome = await main([], d)
    expect(outcome.code).toBe(0)
    expect(runners).toEqual([`deno`])
  }
})

Deno.test(`a failing bun run signals refuses naming bun run signals and its exit code`, async () => {
  const { deps: d, calls } = deps({ reviews: [`ledger`] })
  const origRead = d.readText
  d.readText = (path) =>
    path === `${cwdOf(`ledger`)}/package.json`
      ? Promise.resolve(JSON.stringify({ scripts: { signals: `bun scripts/signals.ts` } }))
      : origRead(path)
  d.signals = () => Promise.resolve({ code: 2, text: `boom` })
  const outcome = await main([], d)
  expect(outcome.code).toBe(1)
  expect(outcome.text).toContain(`bun run signals exited 2: boom`)
  expect(calls.starts).toEqual([])
})
