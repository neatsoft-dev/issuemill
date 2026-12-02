/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { focusedLines } from "./only-check.ts"

// Built from parts, so this file never holds a focused test the check would report.
const ONLY = `.only`
const ONLY_OPTION = [`only`, `true`].join(`: `)

Deno.test(`finds each focused test with its line`, () => {
  const source = [
    `import { describe, it } from "@std/testing/bdd"`,
    `describe${ONLY}("store", () => {`,
    `  it${ONLY}("saves", () => {})`,
    `  test${ONLY} ("playwright", () => {})`,
    `})`,
    `Deno.test${ONLY}("deno", () => {})`,
    `test.describe${ONLY}("group", () => {})`,
    `Deno.test({ name: "x", ${ONLY_OPTION}, fn() {} })`,
  ].join(`\n`)
  expect(focusedLines(source)).toEqual([2, 3, 4, 6, 7, 8])
})

Deno.test(`ignores only in prose, names and other options`, () => {
  const source = [
    `// Mark it${ONLY} for the run, then remove it.`,
    `const onlyActive = items.filter((item) => item.active)`,
    `expect(line).toMatchObject({ only: \`new\` })`,
    `Deno.test({ name: "x", only: false, fn() {} })`,
    `const commitOnly = (x) => x`,
  ].join(`\n`)
  expect(focusedLines(source)).toEqual([])
})
