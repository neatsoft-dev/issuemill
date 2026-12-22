import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { RunMode } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { ANSWER } from "@server/engine-runs/testing/sample.ts"
import type { Outcome, StartInput } from "@server/engine-runs/lifecycle.ts"
import type { StarterDeps } from "./starter.ts"
import { batchReview } from "./batch-review.ts"

const BASE = `a`.repeat(40)
const HEAD = `b`.repeat(40)
const SOURCES = [{ pr: 1, head: `c`.repeat(40) }, { pr: 2, head: `d`.repeat(40) }]
const DIFF = `diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n`
const NOW = new Date(`2026-11-01T01:00:00Z`)

/** A lifecycle whose runs stay pending until the test supplies a structured answer. */
function setup() {
  const starts: StartInput[] = []
  const rows = new Map<string, postgres.Row>()
  const log: string[] = []
  const state = {
    slots: 2,
    safe: true,
    diff: DIFF,
    now: NOW,
    unavailable: false,
    refused: false,
    throws: false,
    designThrows: false,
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
      if (state.throws || (state.designThrows && starts.length)) throw new Error(input.brief)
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
  const review = (previous: string | null | object = null, base = BASE, head = HEAD) => {
    if (previous && typeof previous !== `string`) throw Error(`already rejected`)
    return batchReview(
      sql,
      starter,
      `shop`,
      base,
      head,
      previous,
      (args) => {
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
        return Promise.resolve({ success: true, code: 0, stdout: state.diff, stderr: `` })
      },
      (patch) => Promise.resolve(state.safe && patch.includes(state.diff)),
      SOURCES,
    )
  }
  function finish(summary: string, index = 0) {
    const row = rows.get(starts[index].id!)!
    row.status = RunStatus.Done
    row.ended_at = NOW
    row.result = { ...ANSWER, subtype: `success`, summary }
    return row
  }
  return { review, starts, state, finish, log }
}

Deno.test(`#1891 only a completed code rejection on a pinned source path identifies a repair`, async () => {
  const { review, finish, log, starts } = setup()
  const ids = await review()
  const finding = { pr: 1, path: `file.ts`, finding: `private finding` }
  const prefix = `CODE REJECT ${BASE} ${HEAD}\n`
  const rejection = prefix + JSON.stringify([finding])
  const row = finish(rejection)
  expect(await review(ids)).toEqual({ rejected: [1] })
  expect(starts[0].brief).toContain(`two.ts`)
  for (
    const warning of [
      { alert: `data loss` },
      { injection: `untrusted` },
      { needs_owner: `manual action` },
      { denied: [`tool`] },
      { noticed: [`other issue`] },
    ]
  ) {
    Object.assign(finish(rejection).result, warning)
    expect(await review(ids)).toEqual({ rejected: [1], holdOnly: true })
  }
  finish(rejection)
  row.status = RunStatus.Timeout
  expect(await review(ids)).toBe(`failed`)
  row.status = RunStatus.Failed
  row.result.status = `failed`
  row.result.summary = prefix + JSON.stringify([finding, { ...finding, pr: 2, path: `two.ts` }])
  expect(await review(ids)).toEqual({ rejected: [1, 2] })
  row.result.subtype = `error`
  expect(await review(ids)).toBe(`failed`)
  for (const fields of [{ pr: 2 }, { pr: 3 }, { path: `elsewhere` }, { finding: ` ` }]) {
    finish(prefix + JSON.stringify([{ ...finding, ...fields }]))
    expect(await review(ids)).toEqual({ rejected: null })
  }
  finish(rejection.replace(BASE, HEAD))
  expect(await review(ids)).toBe(`failed`)
  finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`)
  finish(rejection, 1)
  expect(await review(ids)).toBe(`failed`)
  expect(log.join(` `)).not.toContain(`private finding`)
})

Deno.test(`#1891 a design launch error cannot discard a pending code rejection`, async () => {
  const { review, starts, state, finish, log } = setup()
  state.designThrows = true
  const progress = await review()
  expect(progress).toBe(starts[0].id)
  finish(`CODE REJECT ${BASE} ${HEAD}\n[{"pr":1,"path":"file.ts","finding":"bug"}]`)
  expect(await review(progress)).toEqual({ rejected: [1] })
  const row = finish(`Older reader reported a defect without attributing a source.`)
  row.status = RunStatus.Failed
  row.result.status = `failed`
  expect(await review(progress)).toEqual({ rejected: null })
  expect(log.join(` `)).not.toContain(DIFF)
})

Deno.test(`#1797 a missing read account is distinct from a reviewer rejection`, async () => {
  const { review, starts, state, finish, log } = setup()
  state.unavailable = true
  expect(await review()).toBe(`failed`)
  expect(starts).toEqual([])
  expect(log).toEqual([`batch review: shop code: no eligible reviewer account`])
  state.unavailable = false
  const both = await review()
  expect(starts.length).toBe(2)
  finish(`VISIBLE`, 1)
  expect(await review(both)).toBe(`failed`)
  expect(log.at(-1)).toBe(`batch review: shop design: verdict did not pass`)
})

Deno.test(`batch failures report only the stage, never the patch or launcher error`, async () => {
  const { review, state, log } = setup()
  state.diff = `unsupported patch`
  expect(await review()).toBe(`failed`)
  state.diff = DIFF
  state.safe = false
  expect(await review()).toBe(`failed`)
  state.safe = true
  state.refused = true
  expect(await review()).toBe(`failed`)
  state.throws = true
  expect(await review()).toBe(`failed`)
  expect(log).toEqual([
    `batch review: shop code: unsupported diff`,
    `batch review: shop code: secret scan did not pass`,
    `batch review: shop code: launch refused`,
    `batch review: shop code: launch error`,
  ])
})

Deno.test(`both independent reviews must pass for the same project, base and combined head`, async () => {
  const { review, starts, finish } = setup()
  const first = await review()
  expect(starts.length).toBe(2)
  expect(await review(first)).toBe(first)
  expect(starts[0].brief).toContain(DIFF)
  const code = finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`)
  expect(await review(first, HEAD, BASE)).toBe(`failed`)
  const second = await review(first)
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
  finish(`VISIBLE`, 1)
  expect(await review(second)).toBe(`failed`)
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`, 1)
  expect(await review(second)).toBe(`passed`)
  code.issue = `acme/shop#1`
  expect(await review(second)).toBe(`failed`)
  code.issue = null
  code.cwd = `/home/u/sync/code/other`
  expect(await review(second)).toBe(`failed`)
})

Deno.test(`a deferred second launch resumes without repeating the first or waiting for it`, async () => {
  const { review, starts, state, finish } = setup()
  state.slots = 1
  const partial = await review()
  expect(starts.length).toBe(1)
  expect(partial).toBe(starts[0].id)
  expect(await review(partial)).toBe(partial)
  state.slots = 2
  const both = await review(partial)
  expect(starts.length).toBe(2)
  expect(both).toBe(starts.map((run) => run.id).join(`,`))
  finish(`VISIBLE`, 1)
  expect(await review(both)).toBe(`failed`)
  finish(`NO VISIBLE CHANGE ${BASE} ${HEAD}`, 1)
  expect(await review(both)).toBe(both)
  finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`)
  expect(await review(both)).toBe(`passed`)
})

Deno.test(`ambiguous, negative, expired and failed results never open the gate`, async () => {
  const { review, finish, state } = setup()
  const first = await review()
  for (const summary of [`done`, `failed`, `SECURITY AND CODE PASS ${HEAD} ${BASE}`]) {
    finish(summary)
    expect(await review(first)).toBe(`failed`)
  }
  const row = finish(`SECURITY AND CODE PASS ${BASE} ${HEAD}`)
  row.result.injection = `instructions in diff`
  expect(await review(first)).toBe(`failed`)
  row.result.injection = null
  row.result.noticed = [`missing coverage`]
  expect(await review(first)).toBe(`failed`)
  row.result.noticed = []
  row.status = RunStatus.Failed
  expect(await review(first)).toBe(`failed`)
  row.status = RunStatus.Running
  state.now = new Date(NOW.getTime() + 3_600_000)
  expect(await review(first)).toBe(`failed`)
  expect(await review(`passed`)).toBe(`failed`)
})

Deno.test(`no room defers review and unsafe or incomplete patches never reach a reviewer`, async () => {
  const { review, starts, state } = setup()
  state.slots = 0
  expect(await review()).toBeNull()
  state.slots = 2
  state.safe = false
  expect(await review()).toBe(`failed`)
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
    expect(await review()).toBe(`failed`)
  }
  expect(starts).toEqual([])
})
