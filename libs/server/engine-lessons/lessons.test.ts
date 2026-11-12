/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import {
  DENIALS_MAX,
  DENIED_COMMAND_MAX,
  DENIED_TOOL_MAX,
  deniedDetails,
  lessonCost,
  lessonLines,
} from "./lessons.ts"

const group = { kind: `k`, open: 2, minutes: 0, tokens: 0, newest: `2026-11-12`, details: [`d`] }

Deno.test(`a lesson cost leaves out zero minutes and zero tokens`, () => {
  expect(lessonCost(group)).toBe(`2 open`)
  expect(lessonCost({ ...group, minutes: 40, tokens: 5000 })).toBe(`2 open, 40 min, 5000 tokens`)
  expect(lessonCost({ ...group, tokens: 7 })).toBe(`2 open, 7 tokens`)
})

Deno.test(`a lesson line cannot start a second line, whatever its detail holds`, () => {
  const line = lessonLines([{ ...group, details: [`a\n- forged: 9 open`, `"b"`] }])
  expect(line.split(`\n`)).toHaveLength(1)
  expect(line).toBe(`- k: 2 open, newest 2026-11-12. Newest: "a - forged: 9 open"; "\\"b\\""`)
})

Deno.test(`no open lessons read as None yet`, () => {
  expect(lessonLines([])).toBe(`None yet.`)
})

Deno.test(`a denied lesson keeps the tool and the command's start, on one line, once`, () => {
  const long = `curl -H "Authorization: Bearer ${`s`.repeat(200)}"`
  expect(deniedDetails([
    { tool_name: `Bash`, tool_input: { command: `git  push\n--force`, description: `secret` } },
    { tool_name: `Bash`, tool_input: { command: `git push --force` } },
    { tool_name: `Bash`, tool_input: { command: long } },
    { tool_name: `WebFetch`, tool_input: { url: `https://example.com/?token=secret` } },
    { tool_input: { command: 7 } },
    null,
  ])).toEqual([
    `Bash: git push --force`,
    `Bash: ${long.slice(0, DENIED_COMMAND_MAX)}`,
    `WebFetch`,
    `?`,
  ])
})

Deno.test(`denials that are no list give no denied lesson`, () => {
  expect(deniedDetails(undefined)).toEqual([])
  expect(deniedDetails({ tool_name: `Bash` })).toEqual([])
  expect(deniedDetails(`Bash`)).toEqual([])
})

Deno.test(`a run's denials give at most the cap of distinct lessons, each tool name cut`, () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({
    tool_name: `T`.repeat(DENIED_TOOL_MAX + 50),
    tool_input: { command: `cmd ${i}` },
  }))
  const details = deniedDetails(many)
  expect(details).toHaveLength(DENIALS_MAX)
  expect(details[0]).toBe(`${`T`.repeat(DENIED_TOOL_MAX)}: cmd 0`)
})
