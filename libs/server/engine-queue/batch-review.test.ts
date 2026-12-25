import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { RunMode } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { runCommand } from "@spy4x/platform/server/run-command"
import { ANSWER } from "@server/engine-runs/testing/sample.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import { PLAN_DEADLINE_SEC, type StarterDeps } from "./starter.ts"
import { batchReview } from "./batch-review.ts"

const BASE = `a`.repeat(40)
const HEAD = `b`.repeat(40)
const SOURCES = [{ pr: 1, head: `c`.repeat(40) }, { pr: 2, head: `d`.repeat(40) }]
const DIFF = `diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n`
const NOW = new Date(`2026-11-01T01:00:00Z`)

const need = (...entries: [number, string][]) =>
  `NEED FILES ${BASE} ${HEAD}\n` +
  JSON.stringify(entries.map(([pr, path]) => ({ pr, path, finding: `private words` })))

/** A lifecycle whose runs stay pending until the test supplies a structured answer. */
function setup(expanded?: string | null, middle = expanded) {
  const starts: StartInput[] = []
  const scans: string[] = []
  const contexts: string[] = []
  const rows = new Map<string, postgres.Row>()
  const log: string[] = []
  const reads: string[] = []
  const state = {
    slots: 4,
    /** The files at the combined head; `null` is a folder, which has a size but no content. */
    files: { [`lib.ts`]: `export const lib = 1\n` } as Record<string, string | null>,
    /** Answers `cat-file` in place of {@link files}. */
    git: undefined as ((argv: string[]) => ReturnType<typeof runCommand>) | undefined,
    safe: true,
    diff: DIFF,
    now: NOW,
    unavailable: false,
    refused: false,
    throws: false,
  }
  const sql = Object.assign(
    (query: TemplateStringsArray, id: string) =>
      Promise.resolve(query.join(``).includes(`SELECT * FROM runs WHERE id`) ? [rows.get(id)] : []),
    { begin: () => Promise.resolve(starts.length < state.slots) },
  ) as unknown as postgres.Sql
  const starter = {
    log(line: string) {
      log.push(line)
    },
    oldEngineState: () => Promise.resolve(`inactive`),
    deployRefusal: () => Promise.resolve(null),
    now: () => state.now,
    async start(input: StartInput): Promise<Outcome> {
      if (state.throws) throw new Error(input.brief)
      if (state.unavailable || state.refused) {
        return {
          code: 1,
          body: { success: false, error: `private account detail` },
          accountUnavailable: state.unavailable,
        }
      }
      starts.push(input)
      rows.set(input.id!, {
        ...input,
        status: RunStatus.Running,
        started_at: NOW,
        deadline_sec: input.deadlineSec,
      })
      return { code: 0, body: { success: true, output: { id: input.id } } }
    },
  } as StarterDeps
  const review = (
    previous: string | null | object = null,
    base = BASE,
    head = HEAD,
    poll = false,
  ) => {
    if (previous && typeof previous !== `string`) throw Error(`already rejected`)
    return batchReview(
      sql,
      starter,
      `shop`,
      base,
      head,
      previous,
      (args) => {
        if (args.includes(`cat-file`)) {
          if (state.git) return state.git(args)
          const [kind, object] = args.slice(5)
          const content = state.files[object.slice(head.length + 1)]
          const found = args.slice(0, 5).join(` `) ===
              `git --no-replace-objects -C /home/u/sync/code/shop cat-file` &&
            object.startsWith(`${head}:`) && content !== undefined &&
            (kind === `-s` || content !== null)
          reads.push(`${kind} ${object.slice(head.length + 1)}`)
          return Promise.resolve({
            success: found,
            code: found ? 0 : 128,
            stdout: !found
              ? ``
              : kind === `-s`
              ? `${new TextEncoder().encode(content ?? `tree`).length}\n`
              : content!,
            stderr: ``,
          })
        }
        expect(args).toContain(`--no-ext-diff`)
        expect(args).toContain(`--no-textconv`)
        if (args.includes(`--name-only`)) {
          const first = args.includes(`${BASE}...${SOURCES[0].head}`)
          return Promise.resolve({
            success: true,
            code: 0,
            stdout: first ? `file.ts\0` : `two.ts\0`,
            stderr: ``,
          })
        }
        expect(args.slice(-3)).toEqual([base, head, `--`])
        const context = args.find((arg) => arg.startsWith(`-U`)) ?? `default`
        contexts.push(context)
        const patch = context === `-U80` ? expanded : context === `-U12` ? middle : state.diff
        if (patch === null) throw Error(`private read failure`)
        const stdout = patch ?? state.diff
        return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
      },
      (patch) => {
        scans.push(patch)
        const complete = patch.startsWith(`Requested file `) ||
          [state.diff, expanded, middle].some((diff) => diff && patch.includes(diff))
        return Promise.resolve(state.safe && complete && !patch.includes(`unsafe context`))
      },
      SOURCES,
      poll,
    )
  }
  function finish(summary: string, index = 0) {
    const row = rows.get(starts[index].id!)!
    row.status = RunStatus.Done
    row.ended_at = NOW
    row.result = { ...ANSWER, subtype: `success`, summary }
    return row
  }
  /** Reader `index` asks for files, as its brief tells it to. */
  function ask(index: number, ...entries: [number, string][]) {
    const row = finish(need(...entries), index)
    row.status = RunStatus.Failed
    row.result.status = `failed`
    return row
  }
  /** A review brought to "design passed, code started": the progress holding both runs. */
  async function both() {
    const design = await review() as string
    finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`)
    return await review(design) as string
  }
  return { review, both, starts, state, finish, ask, log, scans, contexts, reads }
}

Deno.test(`#2012 both readers get the same scanned surrounding code and source paths`, async () => {
  const expanded = DIFF.replace(`-1 +1 @@`, `-1,2 +1,2 @@\n function caller()`)
  const { both, starts, scans, contexts } = setup(expanded)
  await both()
  expect(contexts).toEqual([`-U80`, `-U80`])
  expect(scans).toEqual([scans[0], scans[0]])
  expect(scans[0]).toContain(`two.ts`)
  expect(scans[0].endsWith(expanded)).toBe(true)
  expect(starts.map(({ brief }) => brief.endsWith(scans[0]))).toEqual([true, true])
})

const OVERSIZED = DIFF + `😀`.repeat(50_000)

Deno.test(`#2012 both readers get 12 lines of context when 80 exceed the limit`, async () => {
  const middle = DIFF + ` return value\n`
  const { both, starts, scans, contexts } = setup(OVERSIZED, middle)
  await both()
  expect(contexts).toEqual([`-U80`, `-U12`, `-U80`, `-U12`])
  expect(scans).toEqual([scans[0], scans[0]])
  expect(scans[0].endsWith(middle)).toBe(true)
  expect(starts.map(({ brief }) => brief.endsWith(scans[0]))).toEqual([true, true])
})

Deno.test(`#2012 oversized, unsupported or unreadable context falls back to the complete patch`, async () => {
  for (const expanded of [OVERSIZED, OVERSIZED + `\0`, DIFF + `\0`, null]) {
    const { both, starts, scans, contexts, log } = setup(expanded)
    await both()
    const reads = expanded === OVERSIZED ? [`-U80`, `-U12`, `default`] : [`-U80`, `default`]
    expect(contexts).toEqual([...reads, ...reads])
    expect(scans).toEqual([scans[0], scans[0]])
    expect(scans[0].endsWith(DIFF)).toBe(true)
    expect(starts.map(({ brief }) => brief.endsWith(scans[0]))).toEqual([true, true])
    expect(log).toEqual([])
  }
})

Deno.test(`#2012 unsafe surrounding code stops both launches without retrying a smaller patch`, async () => {
  const { review, starts, contexts, log } = setup(DIFF + ` unsafe context\n`)
  expect(await review()).toBe(`unavailable`)
  expect(starts).toEqual([])
  expect(contexts).toEqual([`-U80`])
  expect(log).toEqual([`batch review: shop design: secret scan did not pass`])
})

Deno.test(`#1891 only a completed code rejection on a pinned source path identifies a repair`, async () => {
  const { review, both, finish, log, starts } = setup()
  const ids = await both()
  const finding = { pr: 1, path: `file.ts`, finding: `private finding` }
  const prefix = `CODE REJECT ${BASE} ${HEAD}\n`
  const rejection = prefix + JSON.stringify([finding])
  const row = finish(rejection, 1)
  expect(await review(ids)).toEqual({ rejected: [1] })
  expect(starts[0].brief).toContain(`two.ts`)
  for (
    const warning of [
      { alert: `data loss` },
      { injection: `untrusted` },
      { needs_owner: `manual action` },
      { denied: [`tool`] },
    ]
  ) {
    Object.assign(finish(rejection, 1).result, warning)
    expect(await review(ids)).toEqual({ rejected: [1], holdOnly: true })
  }
  finish(rejection, 1).result.noticed = [`other issue`]
  expect(await review(ids)).toEqual({ rejected: [1] })
  finish(rejection, 1)
  row.status = RunStatus.Timeout
  expect(await review(ids)).toBe(`failed`)
  row.status = RunStatus.Failed
  row.result.status = `failed`
  row.result.summary = prefix + JSON.stringify([finding, { ...finding, pr: 2, path: `two.ts` }])
  expect(await review(ids)).toEqual({ rejected: [1, 2] })
  row.result.subtype = `error`
  expect(await review(ids)).toBe(`unavailable`)
  for (const fields of [{ pr: 2 }, { pr: 3 }, { path: `elsewhere` }, { finding: ` ` }]) {
    finish(prefix + JSON.stringify([{ ...finding, ...fields }]), 1)
    expect(await review(ids)).toEqual({ rejected: null })
  }
  finish(`${prefix}not a list`, 1)
  expect(await review(ids)).toEqual({ rejected: null })
  finish(rejection.replace(BASE, HEAD), 1)
  expect(await review(ids)).toBe(`failed`)
  finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`, 1)
  finish(rejection)
  expect(await review(ids)).toBe(`failed`)
  expect(log.join(` `)).not.toContain(`private finding`)
})

Deno.test(`#1797 a missing read account is distinct from a reviewer rejection`, async () => {
  const { review, starts, state, finish, log } = setup()
  state.unavailable = true
  expect(await review()).toBe(`unavailable`)
  expect(starts).toEqual([])
  expect(log).toEqual([`batch review: shop design: no eligible reviewer account`])
  state.unavailable = false
  const ids = await review()
  expect(starts.length).toBe(1)
  finish(`VISIBLE`)
  expect(await review(ids)).toBe(`failed`)
  expect(log.at(-1)).toBe(
    `batch review: shop design: held: summary mismatch (/runs/${starts[0].id})`,
  )
})

Deno.test(`batch failures report only the stage, never the patch or launcher error`, async () => {
  const { review, state, log } = setup()
  state.diff = `unsupported patch`
  expect(await review()).toBe(`unavailable`)
  state.diff = DIFF
  state.safe = false
  expect(await review()).toBe(`unavailable`)
  state.safe = true
  state.refused = true
  expect(await review()).toBe(`unavailable`)
  state.throws = true
  expect(await review()).toBe(`unavailable`)
  expect(log).toEqual([
    `batch review: shop design: unsupported diff`,
    `batch review: shop design: secret scan did not pass`,
    `batch review: shop design: launch refused`,
    `batch review: shop design: launch error`,
  ])
})

Deno.test(`both independent reviews must pass for the same project, base and combined head`, async () => {
  const { review, both, starts, finish } = setup()
  const ids = await both()
  expect(starts.length).toBe(2)
  expect(await review(ids)).toBe(ids)
  expect(starts[0].brief).toContain(DIFF)
  const code = finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`, 1)
  expect(await review(ids, HEAD, BASE)).toBe(`unavailable`)
  expect(starts.length).toBe(2)
  expect(starts[0].id).not.toBe(starts[1].id)
  for (const input of starts) {
    expect(input.mode).toBe(RunMode.Read)
    expect(input.batchReview).toBe(true)
    expect(input.noTools).toBe(true)
    expect(input.allow).toEqual([])
    expect(input.resume).toBeUndefined()
    expect(input.cwd).toBe(`/home/u/sync/code/shop`)
  }
  finish(`VISIBLE`)
  expect(await review(ids)).toBe(`failed`)
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`)
  expect(await review(ids)).toBe(`passed`)
  code.issue = `acme/shop#1`
  expect(await review(ids)).toBe(`unavailable`)
  code.issue = null
  code.cwd = `/home/u/sync/code/other`
  expect(await review(ids)).toBe(`unavailable`)
})

Deno.test(`a deferred second launch resumes without repeating the first or waiting for it`, async () => {
  const { review, starts, state, finish } = setup()
  state.slots = 1
  const partial = await review()
  expect(starts.length).toBe(1)
  expect(partial).toBe(starts[0].id)
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`)
  expect(await review(partial)).toBe(partial)
  expect(starts.length).toBe(1)
  state.slots = 2
  const both = await review(partial)
  expect(starts.length).toBe(2)
  expect(both).toBe(starts.map((run) => run.id).join(`,`))
  finish(`VISIBLE`)
  expect(await review(both)).toBe(`failed`)
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`)
  expect(await review(both)).toBe(both)
  finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`, 1)
  expect(await review(both)).toBe(`passed`)
})

Deno.test(`#1953 both readers pass with notes, and the log counts them once without the text`, async () => {
  const { review, both, finish, log, starts } = setup()
  const ids = await both()
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`).result.noticed = [`private one`, `private two`]
  expect(await review(ids)).toBe(ids)
  expect(log).toEqual([])
  finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`, 1).result.noticed = [`private note`]
  expect(await review(ids)).toBe(`passed`)
  expect(log).toEqual([
    `batch review: shop design: passed with 2 observations (/runs/${starts[0].id})`,
    `batch review: shop code: passed with 1 observation (/runs/${starts[1].id})`,
  ])
})

Deno.test(`ambiguous, negative, expired and failed results never open the gate`, async () => {
  const { review, both, finish, state } = setup()
  const ids = await both()
  for (const summary of [`done`, `failed`, `SECURITY AND CODE PASS ${HEAD} ${BASE}`]) {
    finish(summary, 1)
    expect(await review(ids)).toBe(`failed`)
  }
  const row = finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`, 1)
  row.result.injection = `instructions in diff`
  expect(await review(ids)).toBe(`failed`)
  row.result.injection = null
  row.status = RunStatus.Failed
  expect(await review(ids)).toBe(`failed`)
  row.status = RunStatus.Running
  state.now = new Date(NOW.getTime() + 3_600_000)
  expect(await review(ids)).toBe(`failed`)
  expect(await review(`passed`)).toBe(`unavailable`)
})

Deno.test(`no room defers review and unsafe or incomplete patches never reach a reviewer`, async () => {
  const { review, starts, state } = setup()
  state.slots = 0
  expect(await review()).toBeNull()
  state.slots = 2
  state.safe = false
  expect(await review()).toBe(`unavailable`)
  state.safe = true
  for (
    const diff of [
      ``,
      DIFF.repeat(10_000),
      DIFF + `Binary files a/img and b/img differ\n`,
      DIFF + `GIT binary patch\n`,
      DIFF + `+${`x`.repeat(8192)}\0tail\n`,
      DIFF + `+�\n`,
      DIFF + `new file mode 160000\n`,
      DIFF + `index abcd123..dcba321 160000\n`,
    ]
  ) {
    state.diff = diff
    expect(await review()).toBe(`unavailable`)
  }
  expect(starts).toEqual([])
})

const PASSES = [`NO VISIBLE CHANGE ${BASE} ${HEAD}`, `SECURITY AND CODE PASS ${BASE} ${HEAD}`]
const ROLES = [`design`, `code`]
const LATE = new Date(NOW.getTime() + PLAN_DEADLINE_SEC * 1000 + 1)

/** One thing wrong with an otherwise exact pass, and the reason the log must give for it. */
const HOLDS: [string, (row: postgres.Row, state: { now: Date }) => void, string][] = [
  [`an injection report`, (row) => row.result.injection = `x`, `held: injection report`],
  [`an alert`, (row) => row.result.alert = `x`, `held: alert`],
  [`an owner request`, (row) => row.result.needs_owner = `x`, `held: owner request`],
  [`refused tool calls`, (row) => row.result.denied = [`x`], `held: refused tool calls`],
  [`a mismatched summary`, (row) => row.result.summary = `x`, `held: summary mismatch`],
  ...([[RunStatus.Blocked, `blocked`], [RunStatus.Parked, `parked`]] as const).map((
    [status, name],
  ): (typeof HOLDS)[number] => [
    `a ${name} run with a mismatched summary, leaving observations out`,
    (row) => {
      row.status = status
      Object.assign(row.result, { status: name, summary: `x`, noticed: [`a`, `b`] })
    },
    `held: status ${name}, summary mismatch`,
  ]),
  [
    `every reason at once`,
    (row) => {
      row.status = RunStatus.Blocked
      Object.assign(row.result, {
        status: `blocked`,
        summary: `x`,
        noticed: [`a`, `b`, `c`],
        injection: `x`,
        alert: `x`,
        needs_owner: `x`,
        denied: [`x`],
      })
    },
    `held: status blocked, summary mismatch, injection report, alert, owner request, ` +
    `refused tool calls`,
  ],
  [
    `a run still going past its deadline`,
    (row, state) => {
      row.status = RunStatus.Running
      state.now = LATE
    },
    `review expired`,
  ],
  [
    `a timed-out run with no result or end time`,
    (row) => Object.assign(row, { status: RunStatus.Timeout, result: null, ended_at: undefined }),
    `review expired`,
  ],
  [`a run that ended after its deadline`, (row) => row.ended_at = LATE, `review expired`],
  [`a missing end time`, (row) => row.ended_at = undefined, `invalid run times`],
  [
    `an end before the start`,
    (row) => row.ended_at = new Date(NOW.getTime() - 1),
    `invalid run times`,
  ],
  ...([
    [RunStatus.Stopped, `stopped`],
    [RunStatus.Budget, `budget`],
    [RunStatus.Turns, `turns`],
    [RunStatus.Limited, `limited`],
  ] as const).map(([status, name]): (typeof HOLDS)[number] => [
    `a ${name} run`,
    (row) => row.status = status,
    `run ended ${name}`,
  ]),
  [
    `a run without a result`,
    (row) => Object.assign(row, { status: RunStatus.Failed, result: null }),
    `run ended failed`,
  ],
  [`an error subtype`, (row) => row.result.subtype = `error`, `run ended done`],
  [`a status mismatch`, (row) => row.result.status = `failed`, `invalid output`],
  [`an answer missing a field`, (row) => delete row.result.noticed, `invalid output`],
  [`another run's row`, (row) => row.issue = `acme/shop#1`, `run mismatch`],
  [
    `a failed lookup`,
    (row) =>
      Object.defineProperty(row, `name`, {
        get() {
          throw Error(`private`)
        },
      }),
    `run lookup failed`,
  ],
]

/** The reasons above that say nothing about the change, so the same heads are asked again. */
const UNAVAILABLE = [
  `run ended limited`,
  `run ended stopped`,
  `run ended failed`,
  `run ended done`,
  `run mismatch`,
  `run lookup failed`,
  `invalid run times`,
]

for (const [index, role] of ROLES.entries()) {
  for (const [name, edit, reason] of HOLDS) {
    Deno.test(`#1916 the ${role} review log names ${name} and links the run`, async () => {
      const { review, both, starts, state, finish, log } = setup()
      const ids = index ? await both() : await review()
      edit(finish(PASSES[index], index), state)
      expect(await review(ids)).toBe(UNAVAILABLE.includes(reason) ? `unavailable` : `failed`)
      expect(log).toEqual([`batch review: shop ${role}: ${reason} (/runs/${starts[index].id})`])
    })
  }

  Deno.test(`#1916 the ${role} review log never repeats the reviewer's words or the patch`, async () => {
    const { review, both, state, finish, log } = setup()
    state.diff = DIFF + `+MARK-diff\n`
    const ids = index ? await both() : await review()
    const row = finish(`MARK-summary`, index)
    Object.assign(row.result, {
      noticed: [`MARK-noticed`],
      alert: `MARK-alert`,
      injection: `MARK-injection`,
      needs_owner: `MARK-owner`,
      denied: [`MARK-denied`],
    })
    expect(await review(ids)).toBe(`failed`)
    row.result.answer_error = `MARK-answer`
    delete row.result.noticed
    expect(await review(ids)).toBe(`failed`)
    row.result.subtype = `MARK-subtype`
    expect(await review(ids)).toBe(`unavailable`)
    expect(log.length).toBe(3)
    expect(log.join(`\n`)).not.toContain(`MARK`)
  })
}

Deno.test(`#1916 an exact clean pass from both reviewers logs nothing`, async () => {
  const { review, both, finish, log } = setup()
  const ids = await both()
  finish(PASSES[1], 1)
  expect(await review(ids)).toBe(`passed`)
  expect(log).toEqual([])
})

Deno.test(`#1916 a second reviewer that never started is logged without the first one's run`, async () => {
  const { review, state, finish, log } = setup()
  const progress = await review()
  finish(PASSES[0])
  state.refused = true
  expect(await review(progress)).toBe(`unavailable`)
  state.refused = false
  state.throws = true
  expect(await review(progress)).toBe(`unavailable`)
  state.throws = false
  state.safe = false
  expect(await review(progress)).toBe(`unavailable`)
  expect(log).toEqual([
    `batch review: shop code: launch refused`,
    `batch review: shop code: launch error`,
    `batch review: shop code: secret scan did not pass`,
  ])
})

/** Makes the next read of `target[key]` throw. */
function broken(target: object, key: string) {
  Object.defineProperty(target, key, {
    configurable: true,
    get() {
      throw Error(`private`)
    },
  })
}

Deno.test(`#2061 invalid input answers unavailable`, async () => {
  const { review, log } = setup()
  expect(await review(null, `main`)).toBe(`unavailable`)
  expect(log).toEqual([`batch review: invalid input`])
})

Deno.test(`#2061 an unavailable checkout answers unavailable`, async () => {
  const { review, log } = setup()
  setInstall({ ...TEST_INSTALL, projects: new Map([[`shop`, `acme/shop`]]) })
  try {
    expect(await review()).toBe(`unavailable`)
  } finally {
    setInstall(TEST_INSTALL)
  }
  expect(log).toEqual([`batch review: shop: checkout unavailable`])
})

Deno.test(`#2061 a failed diff read answers unavailable`, async () => {
  const { review, state, log } = setup(null)
  broken(state, `diff`)
  expect(await review()).toBe(`unavailable`)
  expect(log).toEqual([`batch review: shop design: diff read failed`])
})

Deno.test(`#2061 failed launch checks answer unavailable`, async () => {
  const { review, state, log } = setup()
  broken(state, `slots`)
  expect(await review()).toBe(`unavailable`)
  expect(log).toEqual([`batch review: shop design: launch checks failed`])
})

const NO_VERDICT = `NO VERDICT ${BASE} ${HEAD}\n`
const names = (...prs: number[]) =>
  NO_VERDICT + JSON.stringify(prs.map((pr) => ({ pr, path: `any`, finding: `private words` })))

/** What one reader's run looks like. `none`: it has no run yet. */
type Reader =
  | `reject`
  | `running`
  | `none`
  | `passed`
  | `failed`
  | `expired`
  | `outage`
  | number[]

/** Design, code, the answer of the call, and how many lines it logs (named PRs: the poll only). */
const TABLE: [Reader, Reader, object | string, number][] = [
  [`running`, `none`, `wait`, 0],
  [[1], `none`, { unjudged: [1] }, 1],
  [[2, 1], `none`, { unjudged: [1, 2] }, 1],
  [`failed`, `none`, `failed`, 1],
  [`expired`, `none`, `failed`, 1],
  [`outage`, `none`, `unavailable`, 1],
  [`passed`, `running`, `wait`, 0],
  [`passed`, `passed`, `passed`, 0],
  [`passed`, `reject`, { rejected: [1] }, 0],
  [`passed`, [2], { unjudged: [2] }, 1],
  [`passed`, `failed`, `failed`, 1],
  [`passed`, `expired`, `failed`, 1],
  [`passed`, `outage`, `unavailable`, 1],
  // The design run is read again on every call, and it decides before the code run.
  [`failed`, `passed`, `failed`, 1],
  [`outage`, `passed`, `unavailable`, 1],
  [[2], `passed`, { unjudged: [2] }, 1],
]

for (const poll of [false, true]) {
  for (const [design, code, expected, lines] of TABLE) {
    const name = `#2339 design ${design} and code ${code}, poll ${poll}: ${
      JSON.stringify(expected)
    }`
    Deno.test(name, async () => {
      const { review, both, starts, finish, log } = setup()
      const ids = code === `none` ? await review() as string : await both()
      for (const [index, reader] of [design, code].entries()) {
        if (reader === `running` || reader === `none`) continue
        if (reader === `passed`) finish(PASSES[index], index)
        else if (reader === `reject`) {
          finish(`CODE REJECT ${BASE} ${HEAD}\n[{"pr":1,"path":"file.ts","finding":"bug"}]`, index)
        } else if (reader === `failed`) finish(`I cannot tell.`, index)
        else if (reader === `expired`) finish(PASSES[index], index).ended_at = LATE
        else if (reader === `outage`) finish(``, index).status = RunStatus.Limited
        else {
          const row = finish(names(...reader), index)
          row.status = RunStatus.Failed
          row.result.status = `failed`
        }
      }
      expect(await review(ids, BASE, HEAD, poll)).toEqual(expected === `wait` ? ids : expected)
      expect(starts.length).toBe(code === `none` ? 1 : 2)
      expect(log.length).toBe(typeof expected === `object` && !poll ? 0 : lines)
    })
  }
}

Deno.test(`#2339 the first sweep launches the design reader only, and polling launches nothing`, async () => {
  const { review, starts, state } = setup()
  expect(await review(null, BASE, HEAD, true)).toBeNull()
  expect(starts).toEqual([])
  state.slots = 0
  expect(await review()).toBeNull()
  state.slots = 4
  const ids = await review()
  expect(starts.map(({ name }) => name)).toEqual([`batch design ${BASE} ${HEAD}`])
  expect(ids).toBe(starts[0].id)
})

Deno.test(`#2339 the code reader starts only after the design reader passed`, async () => {
  const held: ((t: ReturnType<typeof setup>) => unknown)[] = [
    () => {},
    (t) => t.finish(`I cannot tell.`),
    (t) => t.finish(names(1)),
    (t) => t.finish(PASSES[0]).status = RunStatus.Limited,
    (t) => t.ask(0, [1, `lib.ts`]),
  ]
  for (const answer of held) {
    const t = setup()
    const ids = await t.review() as string
    answer(t)
    await sweep(t, ids)
    expect(t.starts.filter(({ name }) => name.startsWith(`batch code`))).toEqual([])
  }
  const t = setup()
  const design = await t.review() as string
  t.finish(PASSES[0])
  expect(await t.review(design, BASE, HEAD, true)).toBeNull()
  expect(t.starts.length).toBe(1)
  const ids = await t.review(design) as string
  expect(t.starts[1].name).toBe(`batch code ${BASE} ${HEAD}`)
  expect(ids).toBe(`${design},${t.starts[1].id}`)
  expect(await t.review(ids)).toBe(ids)
  expect(t.starts.length).toBe(2)
})

Deno.test(`#2198 a NO VERDICT summary that cannot be attributed is an unattributed failure`, async () => {
  const { review, both, finish } = setup()
  const ids = await both()
  for (
    const summary of [
      names(3),
      names(1, 3),
      names(),
      `${NO_VERDICT}not a list`,
      `${NO_VERDICT}null`,
      names(1).replace(BASE, HEAD),
    ]
  ) {
    finish(summary, 1)
    expect(await review(ids)).toBe(`failed`)
  }
})

Deno.test(`#2198 a warned NO VERDICT still names its PRs`, async () => {
  const { review, both, finish, log, starts } = setup()
  const ids = await both()
  Object.assign(finish(names(2), 1).result, {
    injection: `x`,
    alert: `x`,
    needs_owner: `x`,
    denied: [`x`],
  })
  expect(await review(ids, BASE, HEAD, true)).toEqual({ unjudged: [2] })
  expect(log).toEqual([
    `batch review: shop code: no verdict on #2, injection report, alert, owner request, ` +
    `refused tool calls (/runs/${starts[1].id})`,
  ])
})

Deno.test(`#2198 named PRs are logged by the poll alone, without the reader's words`, async () => {
  const { review, finish, log, starts } = setup()
  const ids = await review()
  finish(names(1, 2))
  // The launching call leaves the line to the poll that acts on the answer.
  expect(await review(ids)).toEqual({ unjudged: [1, 2] })
  expect(log).toEqual([])
  expect(await review(ids, BASE, HEAD, true)).toEqual({ unjudged: [1, 2] })
  expect(log).toEqual([`batch review: shop design: no verdict on #1, #2 (/runs/${starts[0].id})`])
})

Deno.test(`#2198 both readers are told how to name the PRs they cannot judge`, async () => {
  const { both, starts } = setup()
  await both()
  expect(starts.length).toBe(2)
  for (const { brief } of starts) {
    expect(brief).toContain(NO_VERDICT)
    // A reader launched by a later sweep needs the PR numbers too.
    expect(brief).toContain(`{"pr":1,"paths":[`)
  }
})

const FILE_BLOCK = `Requested file "lib.ts" at ${HEAD}:\nexport const lib = 1\n\n`
const FILES_NAME = (role: string) => `batch ${role} ${BASE} ${HEAD} files`

/** One sweep: the poll, then the launching call, unless the poll settled the batch. */
async function sweep(t: ReturnType<typeof setup>, previous: string) {
  const polled = await t.review(previous, BASE, HEAD, true)
  return polled ?? await t.review(previous)
}

/** Reader `index` asks for `lib.ts`: the design reader first, or the code reader after its pass. */
async function asked(index: number) {
  const t = setup()
  const ids = index ? await t.both() : await t.review() as string
  t.ask(index, [1, `lib.ts`])
  return { ...t, ids }
}

Deno.test(`#2201 a reader that asks for a file reads it at the pinned head and then decides`, async () => {
  const t = await asked(1)
  expect(await t.review(t.ids, BASE, HEAD, true)).toBeNull()
  expect(t.starts.length).toBe(2)
  const second = await t.review(t.ids) as string
  expect(second).toBe(`${t.starts[0].id},${t.starts[2].id}`)
  const [, first, files] = t.starts
  expect(files.name).toBe(FILES_NAME(`code`))
  expect(files.noTools).toBe(true)
  expect(files.allow).toEqual([])
  expect(files.brief).toContain(FILE_BLOCK)
  expect(files.brief.endsWith(t.scans[0])).toBe(true)
  expect(files.brief).not.toContain(`NEED FILES`)
  expect(files.brief).toContain(`No further file request is possible`)
  expect(first.brief).toContain(`NEED FILES ${BASE} ${HEAD}\n[`)
  expect(first.brief).not.toContain(FILE_BLOCK)
  expect(t.scans).toContain(FILE_BLOCK)
  expect(t.reads.slice(-2)).toEqual([`-s lib.ts`, `blob lib.ts`])
  expect(await sweep(t, second)).toBe(second)
  t.finish(PASSES[1], 2)
  expect(await sweep(t, second)).toBe(`passed`)
  expect(t.log).toEqual([])
})

Deno.test(`#2201 the design reader's request replaces its own slot`, async () => {
  const t = await asked(0)
  expect(await t.review(t.ids, BASE, HEAD, true)).toBeNull()
  expect(t.starts.length).toBe(1)
  expect(await sweep(t, t.ids)).toBe(t.starts[1].id)
  expect(t.starts[1].name).toBe(FILES_NAME(`design`))
})

Deno.test(`#2201 both readers ask in turn and each gets its second round`, async () => {
  const t = await asked(0)
  const design = await sweep(t, t.ids) as string
  t.finish(PASSES[0], 1)
  const ids = await sweep(t, design) as string
  t.ask(2, [1, `lib.ts`])
  const second = await sweep(t, ids) as string
  expect(second).toBe(`${t.starts[1].id},${t.starts[3].id}`)
  expect([t.starts[1].name, t.starts[3].name]).toEqual([FILES_NAME(`design`), FILES_NAME(`code`)])
  t.finish(PASSES[1], 3)
  expect(await sweep(t, second)).toBe(`passed`)
})

Deno.test(`#2339 a code request for an unavailable file leaves its PR unjudged`, async () => {
  const t = await asked(1)
  t.ask(1, [1, `gone.ts`])
  expect(await t.review(t.ids)).toBe(t.ids)
  expect(await t.review(t.ids, BASE, HEAD, true)).toEqual({ unjudged: [1] })
  expect(t.starts.length).toBe(2)
  expect(t.log).toEqual([
    `batch review: shop code: no verdict on #1, a requested file is not available ` +
    `(/runs/${t.starts[1].id})`,
  ])
})

Deno.test(`#2201 every PR on a request with one unavailable file is unjudged`, async () => {
  const t = setup()
  const ids = await t.review() as string
  t.ask(0, [2, `lib.ts`], [1, `gone.ts`])
  expect(await t.review(ids, BASE, HEAD, true)).toEqual({ unjudged: [1, 2] })
  expect(t.log).toEqual([
    `batch review: shop design: no verdict on #2, #1, a requested file is not available ` +
    `(/runs/${t.starts[0].id})`,
  ])
})

const UNFIT: [string, Record<string, string | null>, string[]][] = [
  [`is missing`, {}, [`gone.ts`]],
  [`is a folder`, { libs: null }, [`libs`]],
  [`is over the size`, { big: `x`.repeat(300_001) }, [`big`]],
  [`is binary`, { nul: `a\0b` }, [`nul`]],
  [`is not text`, { latin: `a\uFFFDb` }, [`latin`]],
  [`is flagged by the scan`, { env: `unsafe context` }, [`env`]],
  [`is too long beside another`, { a: `x`.repeat(60_000), b: `y`.repeat(60_000) }, [`a`, `b`]],
]

for (const [what, files, paths] of UNFIT) {
  Deno.test(`#2201 a requested file that ${what} leaves its PR unjudged, launching nothing`, async () => {
    const t = setup()
    const ids = await t.review() as string
    Object.assign(t.state.files, files)
    t.ask(0, ...paths.map((path): [number, string] => [1, path]))
    expect(await t.review(ids, BASE, HEAD, true)).toEqual({ unjudged: [1] })
    expect(await t.review(ids)).toBe(ids)
    expect(t.starts.length).toBe(1)
    expect(t.log.length).toBe(1)
    expect(t.log[0]).toContain(`a requested file is not available`)
    if (what === `is over the size`) expect(t.reads).not.toContain(`blob big`)
  })
}

Deno.test(`#2201 a path listed twice is read once`, async () => {
  const t = await asked(0)
  t.ask(0, [1, `lib.ts`], [2, `lib.ts`])
  await t.review(t.ids)
  expect(t.reads).toEqual([`-s lib.ts`, `blob lib.ts`])
})

Deno.test(`#2201 a request that is malformed, outside the batch or warned fails the review`, async () => {
  const t = await asked(0)
  const entry: [number, string] = [1, `lib.ts`]
  for (
    const summary of [
      need(),
      need(...Array(33).fill(entry)),
      need([3, `lib.ts`]),
      `NEED FILES ${BASE} ${HEAD}\nnot a list`,
      need(entry).replace(BASE, HEAD),
    ]
  ) {
    t.finish(summary)
    expect(await t.review(t.ids)).toBe(`failed`)
  }
  for (
    const warning of [{ alert: `x` }, { injection: `x` }, { needs_owner: `x` }, { denied: [`x`] }]
  ) {
    Object.assign(t.ask(0, entry).result, warning)
    expect(await t.review(t.ids)).toBe(`failed`)
  }
  expect(t.starts.length).toBe(1)
})

/** A code reader in its second round, the design reader passed. */
async function secondRound() {
  const t = await asked(1)
  return { ...t, ids: await sweep(t, t.ids) as string }
}

Deno.test(`#2201 a second request is refused: its PRs are unjudged and no third run starts`, async () => {
  for (const warning of [{}, { alert: `x` }]) {
    const t = await secondRound()
    Object.assign(t.ask(2, [2, `lib.ts`]).result, warning)
    expect(await sweep(t, t.ids)).toEqual({ unjudged: [2] })
    expect(t.starts.length).toBe(3)
  }
})

Deno.test(`#2339 a design reader that asks twice leaves its PRs unjudged, polled or not`, async () => {
  const t = await asked(0)
  const ids = await sweep(t, t.ids) as string
  t.ask(1, [2, `lib.ts`])
  for (const poll of [true, false]) {
    expect(await t.review(ids, BASE, HEAD, poll)).toEqual({ unjudged: [2] })
  }
  expect(t.starts.length).toBe(2)
})

Deno.test(`#2201 the second round's other answers count as the first's`, async () => {
  const cases: [(t: Awaited<ReturnType<typeof secondRound>>) => void, object | string][] = [
    [
      (t) =>
        t.finish(`CODE REJECT ${BASE} ${HEAD}\n[{"pr":1,"path":"file.ts","finding":"bug"}]`, 2),
      { rejected: [1] },
    ],
    [(t) => t.finish(names(2), 2), { unjudged: [2] }],
    [(t) => t.finish(`I cannot tell.`, 2), `failed`],
    [(t) => t.finish(PASSES[1], 2).ended_at = LATE, `failed`],
    [() => {}, `wait`],
  ]
  for (const [answer, expected] of cases) {
    const t = await secondRound()
    answer(t)
    expect(await sweep(t, t.ids)).toEqual(expected === `wait` ? t.ids : expected)
    expect(t.starts.length).toBe(3)
  }
})

Deno.test(`#2201 no room for the second round tries again on the next sweep`, async () => {
  const t = await asked(1)
  t.state.slots = 2
  expect(await sweep(t, t.ids)).toBe(t.ids)
  expect(t.starts.length).toBe(2)
  t.state.slots = 4
  expect(await sweep(t, t.ids)).toBe(`${t.starts[0].id},${t.starts[2].id}`)
})

Deno.test(`#2201 a refused or failed second round is unavailable`, async () => {
  for (const failure of [`refused`, `throws`] as const) {
    const t = await asked(1)
    t.state[failure] = true
    expect(await sweep(t, t.ids)).toBe(`unavailable`)
    expect(t.starts.length).toBe(2)
  }
})
