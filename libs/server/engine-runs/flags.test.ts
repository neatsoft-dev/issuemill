import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parseFlags, runId, startFlags, startInput } from "./flags.ts"
import { RunMode } from "@domain/engine"
import { RUN } from "./testing/sample.ts"

const START = [`--mode`, `read`, `--model`, `haiku`, `--cwd`, `/work`, `--brief`, `-`]
const flags = (...extra: string[]) => startFlags(parseFlags([...START, ...extra]))

Deno.test(`parseFlags keeps words, the last value and every repeated --allow`, () => {
  const parsed = parseFlags([`id`, `--now`, `--allow`, `A`, `--allow`, `B`, `--name`, `x`])
  expect(parsed.rest).toEqual([`id`])
  expect(parsed.flags.get(`now`)).toEqual([`true`])
  expect(parsed.flags.get(`allow`)).toEqual([`A`, `B`])
  expect(() => parseFlags([`--name`])).toThrow(`--name needs a value`)
})

Deno.test(`start takes the defaults the old engine had`, () => {
  expect(startInput(flags(), `Do it.`)).toEqual({
    name: `run`,
    mode: RunMode.Read,
    model: `haiku`,
    effort: `medium`,
    cwd: `/work`,
    deadlineSec: 7200,
    budgetMicros: 20_000_000,
    maxTurns: 300,
    allow: [],
    brief: `Do it.`,
  })
})

Deno.test(`start reads every flag`, () => {
  const input = startInput(
    flags(
      `--name`,
      `proof 1`,
      `--effort`,
      `low`,
      `--deadline`,
      `5m`,
      `--budget-usd`,
      `0.5`,
      `--max-turns`,
      `3`,
      `--allow`,
      `Bash(git log:*)`,
      `--allow`,
      `WebFetch`,
      `--mode`,
      `write`,
    ),
    `x`,
  )
  expect(input).toMatchObject({
    name: `proof 1`,
    mode: RunMode.Write,
    effort: `low`,
    deadlineSec: 300,
    budgetMicros: 500_000,
    maxTurns: 3,
    allow: [`Bash(git log:*)`, `WebFetch`],
  })
})

Deno.test(`start refuses missing, unknown and malformed flags`, () => {
  const bad: string[][] = [
    [`--mode`, `lead`],
    [`--model`, `Opus; rm -rf /`],
    [`--cwd`, `relative`],
    [`--cwd`, `/a%h`],
    [`--cwd`, `/a\nb`],
    [`--effort`, `huge`],
    [`--deadline`, `soon`],
    [`--budget-usd`, `-1`],
    [`--budget-usd`, `1e3`],
    [`--max-turns`, `0`],
    [`--allow`, ``],
    [`--allow`, `a\u0000b`],
    [`--issue`, `x/y#1`],
    [`--name`, `-x`],
  ]
  for (const extra of bad) expect(() => flags(...extra)).toThrow()
  expect(() => startFlags(parseFlags([`--mode`, `read`, `--model`, `haiku`, `--cwd`, `/w`])))
    .toThrow(`brief`)
  expect(() => startFlags(parseFlags([...START, `word`]))).toThrow(`no words`)
  const allows = Array.from({ length: 101 }, () => [`--allow`, `A`]).flat()
  expect(() => flags(...allows)).toThrow()
})

Deno.test(`start refuses an empty brief and a deadline over a week`, () => {
  expect(() => startInput(flags(), `  \n`)).toThrow(`empty`)
  expect(() => startInput(flags(`--deadline`, `8d`), `x`)).toThrow()
})

Deno.test(`start's flags take a budget over 0 and at most 1000 dollars`, () => {
  expect(() => flags(`--budget-usd`, `0`)).toThrow(`must be over 0 and at most 1000 (was 0)`)
  expect(() => flags(`--budget-usd`, `1000.5`)).toThrow(
    `must be over 0 and at most 1000 (was 1000.5)`,
  )
  expect(startInput(flags(`--budget-usd`, `1000`), `x`).budgetMicros).toBe(1_000_000_000)
  expect(startInput(flags(`--budget-usd`, `0.000001`), `x`).budgetMicros).toBe(1)
})

Deno.test(`start's flags take max turns from 1 to 99999 as a number`, () => {
  expect(() => flags(`--max-turns`, `100000`)).toThrow(`max-turns`)
  expect(() => flags(`--max-turns`, `01`)).toThrow(`max-turns`)
  expect(flags(`--max-turns`, `99999`)[`max-turns`]).toBe(99_999)
})

Deno.test(`a run id is one UUID with only the flags the command allows`, () => {
  expect(runId(parseFlags([RUN.id.toUpperCase()]))).toBe(RUN.id)
  expect(runId(parseFlags([RUN.id, `--now`]), [`now`])).toBe(RUN.id)
  expect(() => runId(parseFlags([RUN.id, `--now`]))).toThrow(`unknown flag --now`)
  expect(() => runId(parseFlags([]))).toThrow(`one run id`)
  expect(() => runId(parseFlags([RUN.id, RUN.id]))).toThrow(`one run id`)
  expect(() => runId(parseFlags([`../etc`]))).toThrow(`not a run id`)
})

Deno.test(`#1782 start accepts only one valid named account`, () => {
  expect(startInput(flags(`--account`, `team-2`), `work`)).toHaveProperty(`account`, `team-2`)
  expect(() => flags(`--account`, `../other`)).toThrow()
  expect(() => flags(`--account`, `team`, `--account`, `other`)).toThrow()
})

Deno.test(`start accepts --no-tools only on read runs without --allow`, () => {
  expect(startInput(flags(`--no-tools`), `Judge.`)).toHaveProperty(`noTools`, true)
  expect(startInput(flags(), `Judge.`)).not.toHaveProperty(`noTools`)
  expect(() => flags(`--mode`, `write`, `--no-tools`)).toThrow(`--no-tools needs --mode read`)
  expect(() => flags(`--no-tools`, `--allow`, `WebFetch`)).toThrow(`--no-tools takes no --allow`)
})
