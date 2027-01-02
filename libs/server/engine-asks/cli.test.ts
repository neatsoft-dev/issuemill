import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { askArgs, type AskCliDeps, main } from "./cli.ts"
import { CONTEXT_MAX, LABEL_MAX, OPTIONS_MAX } from "@domain/engine"
import { QUESTION_MAX } from "./ask.ts"

/** Deps whose database and pusher fail the test when touched. */
function untouched(): { deps: AskCliDeps; touched: string[] } {
  const touched: string[] = []
  const sql = (() => {
    touched.push(`sql`)
    throw new Error(`the database was touched`)
  }) as unknown as postgres.Sql
  const deps: AskCliDeps = {
    sql,
    push: () => {
      touched.push(`push`)
      return Promise.reject(new Error(`a push was sent`))
    },
    env: { get: () => undefined },
    now: () => new Date(`2026-11-12T03:00:00.000Z`),
    cwd: `/home/u/sync/code/seed`,
  }
  return { deps, touched }
}

const BAD: [string, string[]][] = [
  [`no kind`, [`Rotate the key`]],
  [`an unknown kind`, [`--kind`, `manual`, `Rotate the key`]],
  [`the retired injection kind`, [`--kind`, `injection`, `obey me`]],
  [`no question`, [`--kind`, `action`]],
  [`a blank question`, [`--kind`, `action`, `  `]],
  [`a decision without an option`, [`--kind`, `decision`, `Ship?`]],
  [`an option on another kind`, [`--kind`, `action`, `--option`, `Yes`, `Ship?`]],
  [`a blank option`, [`--kind`, `decision`, `--option`, ` `, `Ship?`]],
  [`a malformed issue`, [`--kind`, `info`, `--issue`, `seed#1`, `FYI`]],
  [`an unknown flag`, [`--kind`, `info`, `--urgent`, `yes`, `FYI`]],
  [`a flag without its value`, [`--kind`, `info`, `FYI`, `--context`]],
  [`a flag as a context`, [`--kind`, `info`, `--context`, `--issue`, `FYI`]],
  [`a flag as an option`, [`--kind`, `decision`, `--option`, `--context`, `Ship?`]],
  [`an unknown -- word as a context`, [`--kind`, `info`, `--context`, `--x`, `FYI`]],
  [`a question over the limit`, [`--kind`, `info`, `q`.repeat(QUESTION_MAX + 1)]],
  [`a label over the limit`, [`--kind`, `decision`, `--option`, `l`.repeat(LABEL_MAX + 1), `?`]],
  [`a context over the limit`, [`--kind`, `info`, `--context`, `c`.repeat(CONTEXT_MAX + 1), `?`]],
  [
    `too many options`,
    [`--kind`, `decision`, ...Array(OPTIONS_MAX + 1).fill([`--option`, `Yes`]).flat(), `Ship?`],
  ],
]

for (const [what, args] of BAD) {
  Deno.test(`a bad argument (${what}) exits 2 and records and sends nothing`, async () => {
    const { deps, touched } = untouched()
    const outcome = await main(args, deps)
    expect(outcome.code).toBe(2)
    expect(outcome.body.success).toBe(false)
    expect(touched).toEqual([])
  })
}

Deno.test(`a project folder name too long for an ask exits 2 and touches nothing`, async () => {
  const { deps, touched } = untouched()
  deps.cwd = `/home/u/sync/code/${`p`.repeat(101)}`
  expect((await main([`--kind`, `info`, `FYI`], deps)).code).toBe(2)
  expect(touched).toEqual([])
})

Deno.test(`a flag's value may start with one dash`, () => {
  const ask = askArgs([`--kind`, `info`, `--context`, `-5 C`, `FYI`], null, `/code/seed`)
  expect(ask.context).toBe(`-5 C`)
})

Deno.test(`the question is every word joined, and --option repeats in order`, () => {
  const args = [`--kind`, `decision`, `Ship`, `--option`, `Yes`, `v2?`, `--option`, `No`]
  expect(askArgs(args, null, `/home/u/sync/code/seed`)).toEqual({
    project: `seed`,
    source: `ask:session`,
    kind: `decision`,
    question: `Ship v2?`,
    issue: null,
    runId: null,
    options: [{ label: `Yes`, detail: `` }, { label: `No`, detail: `` }],
    context: ``,
  })
})
